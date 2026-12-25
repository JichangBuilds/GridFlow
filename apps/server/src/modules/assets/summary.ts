import { Prisma } from '@prisma/client'
import { hasPermission, type AssetEnv, type AssetSummary, type PermissionSubject } from '@proj-manager/shared'
import dayjs from 'dayjs'

export function assetWindow() {
  const now = dayjs()
  const date = (days: number) => now.add(days, 'day').format('YYYY-MM-DD')
  return { today: date(0), review: date(30), expiry: date(60) }
}

export async function assetSummary(
  db: Prisma.TransactionClient,
  user: (PermissionSubject & { id?: number }) | null | undefined,
  window = assetWindow()
): Promise<AssetSummary> {
  const { today, expiry, review } = window
  const summary: AssetSummary = {
    servers: { total: 0, active: 0, deprecated: 0, expiringCount: 0, expiredCount: 0 },
    services: { total: 0, hostCount: 0 },
    miniPrograms: { total: 0, expiringCount: 0, expiredCount: 0 },
    domains: { total: 0, active: 0, accountCount: 0, expiringCount: 0, expiredCount: 0 },
    databases: { total: 0, onlineCount: 0, failedCount: 0, prodCount: 0 },
    cloudAccounts: null
  }
  const canViewServers = hasPermission(user, 'asset:server:view')
  const canViewServices = hasPermission(user, 'asset:service:view')
  // 未授权表不参与查询；统一列顺序为类型、总量、有效数、临期数、过期数、去重计数。
  const parts: Prisma.Sql[] = []
  if (canViewServers) parts.push(Prisma.sql`
    SELECT 'servers' AS kind, COUNT(*) AS total, COUNT(IF(status <> 'DEPRECATED', 1, NULL)) AS active,
      COUNT(IF(status <> 'DEPRECATED' AND expire_at BETWEEN ${today} AND ${expiry}, 1, NULL)) AS expiring,
      COUNT(IF(status <> 'DEPRECATED' AND expire_at < ${today}, 1, NULL)) AS expired, 0 AS uniqueCount
    FROM asset_servers`)
  if (canViewServices) parts.push(Prisma.sql`
    SELECT 'services' AS kind, COUNT(*) AS total, 0 AS active, 0 AS expiring, 0 AS expired,
      COUNT(DISTINCT BINARY host_ip) AS uniqueCount FROM asset_services`)
  if (hasPermission(user, 'asset:miniprogram:view')) parts.push(Prisma.sql`
    SELECT 'miniPrograms' AS kind, COUNT(*) AS total, 0 AS active,
      COUNT(IF(annual_review_date BETWEEN ${today} AND ${review}, 1, NULL)) AS expiring,
      COUNT(IF(annual_review_date < ${today}, 1, NULL)) AS expired, 0 AS uniqueCount FROM asset_mini_programs`)
  if (hasPermission(user, 'asset:domain:view')) parts.push(Prisma.sql`
    SELECT 'domains' AS kind, COUNT(*) AS total, COUNT(IF(sync_status = 'ACTIVE', 1, NULL)) AS active,
      COUNT(IF(sync_status <> 'REMOVED' AND expire_at BETWEEN ${today} AND ${expiry}, 1, NULL)) AS expiring,
      COUNT(IF(sync_status <> 'REMOVED' AND expire_at < ${today}, 1, NULL)) AS expired,
      COUNT(DISTINCT cloud_account_id) AS uniqueCount FROM asset_domains`)
  if (hasPermission(user, 'asset:database:view')) parts.push(Prisma.sql`
    SELECT 'databases' AS kind, COUNT(*) AS total,
      COUNT(IF(last_check_ok = 1, 1, NULL)) AS active,
      COUNT(IF(env = 'PROD', 1, NULL)) AS expiring,
      COUNT(IF(last_check_ok = 0, 1, NULL)) AS expired,
      0 AS uniqueCount FROM asset_databases d
      ${user?.isSuperAdmin ? Prisma.empty : Prisma.sql`WHERE EXISTS (
        SELECT 1 FROM asset_database_access a WHERE a.database_id = d.id AND a.user_id = ${user?.id ?? -1}
      ) ${hasPermission(user, 'asset:database:production') ? Prisma.empty : Prisma.sql`AND d.env <> 'PROD'`}`}`)
  if (hasPermission(user, 'asset:cloud_account:view')) parts.push(Prisma.sql`
    SELECT 'cloudAccounts' AS kind, COUNT(*) AS total, 0 AS active, 0 AS expiring, 0 AS expired,
      0 AS uniqueCount FROM asset_cloud_accounts`)
  if (!parts.length) return summary
  const [rows, envRows, serviceHostRows] = await Promise.all([
    db.$queryRaw<Array<{
      kind: keyof AssetSummary; total: bigint; active: bigint; expiring: bigint; expired: bigint; uniqueCount: bigint
    }>>(Prisma.sql`${Prisma.join(parts, ' UNION ALL ')}`),
    canViewServers
      ? db.$queryRaw<Array<{ env: AssetEnv; cnt: bigint }>>(Prisma.sql`
          SELECT env, COUNT(*) AS cnt FROM asset_servers WHERE status <> 'DEPRECATED' GROUP BY env`)
      : Promise.resolve([]),
    canViewServices
      ? db.$queryRaw<Array<{ hostIp: string; serverId: number | null; serverName: string | null; cnt: bigint }>>(Prisma.sql`
          SELECT s.host_ip AS hostIp, MAX(sv.id) AS serverId, MAX(sv.name) AS serverName, COUNT(*) AS cnt
          FROM asset_services s
          LEFT JOIN asset_servers sv ON sv.id = s.server_id OR sv.ip = s.host_ip
          GROUP BY s.host_ip
          ORDER BY cnt DESC, s.host_ip ASC`)
      : Promise.resolve([])
  ])
  const byEnv: Partial<Record<AssetEnv, number>> = {}
  for (const er of envRows) {
    byEnv[er.env] = Number(er.cnt)
  }
  const hosts = serviceHostRows.map((hr) => ({
    hostIp: hr.hostIp,
    serverId: hr.serverId != null ? Number(hr.serverId) : null,
    serverName: hr.serverName ?? null,
    count: Number(hr.cnt)
  }))
  for (const row of rows) {
    const total = Number(row.total), active = Number(row.active)
    const expiryCounts = { expiringCount: Number(row.expiring), expiredCount: Number(row.expired) }
    switch (row.kind) {
      case 'servers': summary.servers = { total, active, deprecated: total - active, ...expiryCounts, byEnv }; break
      case 'services': summary.services = { total, hostCount: Number(row.uniqueCount), hosts }; break
      case 'miniPrograms': summary.miniPrograms = { total, ...expiryCounts }; break
      case 'domains': summary.domains = { total, active, accountCount: Number(row.uniqueCount), ...expiryCounts }; break
      case 'databases': summary.databases = { total, onlineCount: active, failedCount: Number(row.expired), prodCount: Number(row.expiring) }; break
      case 'cloudAccounts': summary.cloudAccounts = { total }; break
    }
  }
  return summary
}

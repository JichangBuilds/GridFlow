import { Prisma } from '@prisma/client'
import type { AlidnsDomainItem, RegisteredDomainItem } from './aliyun-client.js'

// 仅使用固定的同步字段，不写入项目归属、只读设置和其他人工维护字段。
const columns = {
  provider: 'provider', punycode: 'punycode', source: 'source', syncStatus: 'sync_status',
  alidnsDomainId: 'alidns_domain_id', domainInstanceId: 'domain_instance_id', dnsServersJson: 'dns_servers_json',
  recordCount: 'record_count', versionCode: 'version_code', registerAt: 'register_at', expireAt: 'expire_at',
  domainStatus: 'domain_status', remark: 'remark'
} as const
const fields = Object.keys(columns) as Array<keyof typeof columns>
type Patch = Partial<Record<keyof typeof columns, Date | string | number | null>>

export async function applyDomainSync(
  tx: Prisma.TransactionClient, account: { id: number }, alidnsItems: AlidnsDomainItem[] | null,
  regItems: RegisteredDomainItem[] | null, warnings: string[]
) {
  if (!alidnsItems && !regItems) throw new Error('未获取到可同步的域名数据')
  const alidnsMap = new Map((alidnsItems ?? []).map((d) => [d.domainName.toLowerCase(), d]))
  const regMap = new Map((regItems ?? []).map((d) => [d.domainName.toLowerCase(), d]))
  const allDomainNames = new Set<string>([...alidnsMap.keys(), ...regMap.keys()])

  const now = new Date()
  const additions: Prisma.AssetDomainCreateManyInput[] = []
  const changes: Array<{ id: number; patch: Patch }> = []
  const touched: number[] = [], removed: number[] = []
  await tx.$queryRaw`SELECT id FROM asset_cloud_accounts WHERE id = ${account.id} FOR UPDATE`
  const existingRows = await tx.assetDomain.findMany({
    where: { cloudAccountId: account.id }
  })
  const existingMap = new Map(existingRows.map((r) => [r.domainName.toLowerCase(), r]))

  for (const domainName of allDomainNames) {
    const dns = alidnsMap.get(domainName)
    const reg = regMap.get(domainName)
    const exist = existingMap.get(domainName)

    const source: 'BOTH' | 'ALIDNS_ONLY' | 'DOMAIN_ONLY' =
      dns && reg
        ? 'BOTH'
        : dns
          ? exist?.source === 'BOTH' && !regItems
            ? 'BOTH'
            : 'ALIDNS_ONLY'
          : exist?.source === 'BOTH' && !alidnsItems
            ? 'BOTH'
            : 'DOMAIN_ONLY'

    const payload = {
      provider: '阿里云',
      punycode: dns?.punycode ?? exist?.punycode ?? null,
      source,
      syncStatus: 'ACTIVE' as const,
      alidnsDomainId: dns?.domainId ?? exist?.alidnsDomainId ?? null,
      domainInstanceId: reg?.instanceId ?? exist?.domainInstanceId ?? null,
      dnsServersJson: dns ? JSON.stringify(dns.dnsServers) : (exist?.dnsServersJson ?? null),
      recordCount: dns ? dns.recordCount : (exist?.recordCount ?? 0),
      versionCode: dns?.versionCode ?? exist?.versionCode ?? null,
      registerAt: reg?.registerAt ? new Date(reg.registerAt) : (exist?.registerAt ?? null),
      expireAt: reg?.expireAt ? new Date(reg.expireAt) : (exist?.expireAt ?? null),
      domainStatus: reg?.domainStatus ?? exist?.domainStatus ?? null,
      remark: exist?.remark ? exist.remark : (dns?.remark ?? reg?.remark ?? null),
      lastSyncedAt: now
    }

    if (exist) {
      const patch: Patch = {}
      for (const field of fields) {
        const next = payload[field]
        if (exist[field]?.valueOf() !== next?.valueOf()) patch[field] = next
      }
      if (Object.keys(patch).length) changes.push({ id: exist.id, patch })
      else touched.push(exist.id)
    } else {
      additions.push({ cloudAccountId: account.id, domainName, ...payload })
    }
  }

  // Only soft-mark REMOVED when the corresponding API succeeded cleanly
  for (const exist of existingRows) {
    if (exist.source === 'MANUAL' || exist.syncStatus === 'REMOVED') continue
    const key = exist.domainName.toLowerCase()
    if (allDomainNames.has(key)) continue
    const canConfirmRemoved =
      (exist.source === 'ALIDNS_ONLY' && Boolean(alidnsItems)) ||
      (exist.source === 'DOMAIN_ONLY' && Boolean(regItems)) ||
      (exist.source === 'BOTH' && Boolean(alidnsItems) && Boolean(regItems))
    if (canConfirmRemoved) removed.push(exist.id)
  }

  for (let i = 0; i < additions.length; i += 200) {
    await tx.assetDomain.createMany({ data: additions.slice(i, i + 200) })
  }
  for (let i = 0; i < changes.length; i += 100) {
    const batch = changes.slice(i, i + 100)
    const assignments: Prisma.Sql[] = []
    for (const field of fields) {
      const changed = batch.filter(row => field in row.patch)
      if (!changed.length) continue
      const col = Prisma.raw('`' + columns[field] + '`')
      const cases = changed.map(row => Prisma.sql`WHEN ${row.id} THEN ${row.patch[field]}`)
      assignments.push(Prisma.sql`${col} = CASE id ${Prisma.join(cases, ' ')} ELSE ${col} END`)
    }
    await tx.$executeRaw`UPDATE asset_domains SET ${Prisma.join(assignments)}, last_synced_at = ${now}, updated_at = ${now}
      WHERE cloud_account_id = ${account.id} AND id IN (${Prisma.join(batch.map(r => r.id))})`
  }
  for (const ids of [touched, removed]) {
    for (let i = 0; i < ids.length; i += 500) {
      await tx.assetDomain.updateMany({
        where: { cloudAccountId: account.id, id: { in: ids.slice(i, i + 500) } },
        data: { lastSyncedAt: now, ...(ids === removed ? { syncStatus: 'REMOVED' as const } : {}) }
      })
    }
  }
  await tx.assetCloudAccount.update({
    where: { id: account.id },
    data: {
      apiLastSyncAt: now,
      apiLastSyncStatus: 'SUCCESS',
      apiLastSyncError: warnings.length ? warnings.join('；') : null
    }
  })
  // 保持同步回执中的 updated 表示已刷新（含仅刷新同步时间）的已有域名。
  return { created: additions.length, updated: changes.length + touched.length, removed: removed.length }
}

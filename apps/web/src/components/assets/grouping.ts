import type {
  AssetCloudAccountDTO,
  AssetEnv,
  AssetMiniProgramDTO,
  AssetServerDTO,
  AssetServiceDTO,
  AssetUrgency
} from '@proj-manager/shared'

const ENV_GROUP_META: Record<AssetEnv, { label: string; dot: string }> = {
  PROD: { label: '生产', dot: '#dc2626' },
  STAGING: { label: '预发布', dot: '#d97706' },
  TEST: { label: '测试', dot: '#2563eb' },
  GRAY: { label: '灰度', dot: '#7c3aed' }
}

function getProviderDot(provider: string): string {
  const p = provider.trim()
  if (p.includes('华为')) return '#e11d48'
  if (p.includes('阿里')) return '#ea580c'
  if (p.includes('腾讯')) return '#0284c7'
  return '#64748b'
}

export interface AssetGroup<T> {
  key: string
  label: string
  subtitle?: string
  dotColor?: string
  metaText?: string
  hostIp?: string
  serverId?: number | null
  items: T[]
}

export type ServerGroupBy = 'none' | 'env' | 'project' | 'provider'
export type ServerSortBy = 'default' | 'expiry' | 'name' | 'services'

export type ServiceGroupBy = 'host' | 'project' | 'env' | 'none'
export type ServiceSortBy = 'host_port' | 'port' | 'env' | 'name'

export type MiniProgramGroupBy = 'none' | 'customer' | 'project'

export type CloudAccountGroupBy = 'provider' | 'none'
export type CloudAccountViewMode = 'table' | 'cards'

const URGENCY_RANK: Record<AssetUrgency, number> = {
  EXPIRED: 0,
  URGENT: 1,
  WARNING: 2,
  EXPIRING: 2,
  NORMAL: 3,
  NONE: 4
}

const ENV_RANK: Record<AssetEnv, number> = {
  PROD: 0,
  STAGING: 1,
  GRAY: 2,
  TEST: 3
}

const PROVIDER_RANK: Record<string, number> = {
  阿里云: 0,
  华为云: 1,
  腾讯云: 2
}

export function readAssetPref<T extends string>(key: string, allowed: readonly T[], fallback: T): T {
  try {
    const raw = localStorage.getItem(`pm_asset_pref_${key}`)
    if (raw && (allowed as readonly string[]).includes(raw)) return raw as T
  } catch {
    // ignore storage errors
  }
  return fallback
}

export function writeAssetPref(key: string, value: string): void {
  try {
    localStorage.setItem(`pm_asset_pref_${key}`, value)
  } catch {
    // ignore storage errors
  }
}

export function sortServers(rows: AssetServerDTO[], sortBy: ServerSortBy): AssetServerDTO[] {
  const list = [...rows]
  if (sortBy === 'expiry') {
    return list.sort((a, b) => {
      const aDep = a.status === 'DEPRECATED' ? 1 : 0
      const bDep = b.status === 'DEPRECATED' ? 1 : 0
      if (aDep !== bDep) return aDep - bDep
      const da = a.daysToExpire ?? Number.MAX_SAFE_INTEGER
      const db = b.daysToExpire ?? Number.MAX_SAFE_INTEGER
      if (da !== db) return da - db
      return a.name.localeCompare(b.name, 'zh-CN')
    })
  }
  if (sortBy === 'name') {
    return list.sort((a, b) => a.name.localeCompare(b.name, 'zh-CN', { numeric: true }))
  }
  if (sortBy === 'services') {
    return list.sort(
      (a, b) => b.serviceCount - a.serviceCount || a.name.localeCompare(b.name, 'zh-CN')
    )
  }
  return list.sort((a, b) => {
    const aDep = a.status === 'DEPRECATED' ? 1 : 0
    const bDep = b.status === 'DEPRECATED' ? 1 : 0
    if (aDep !== bDep) return aDep - bDep
    const ea = ENV_RANK[a.env] ?? 9
    const eb = ENV_RANK[b.env] ?? 9
    if (ea !== eb) return ea - eb
    if (!aDep) {
      const ua = URGENCY_RANK[a.expireUrgency] ?? 4
      const ub = URGENCY_RANK[b.expireUrgency] ?? 4
      if (ua !== ub) return ua - ub
      if (a.daysToExpire != null && b.daysToExpire != null && a.daysToExpire !== b.daysToExpire) {
        return a.daysToExpire - b.daysToExpire
      }
    }
    return a.name.localeCompare(b.name, 'zh-CN')
  })
}

export function groupServers(
  rows: AssetServerDTO[],
  groupBy: ServerGroupBy,
  sortBy: ServerSortBy,
  getProjectColor?: (projectId: number) => string
): AssetGroup<AssetServerDTO>[] {
  const sorted = sortServers(rows, sortBy)
  if (groupBy === 'none') {
    return [{ key: 'all', label: '全部服务器', items: sorted }]
  }

  const buckets = new Map<string, AssetGroup<AssetServerDTO>>()
  for (const row of sorted) {
    let key: string
    let label: string
    let dotColor: string | undefined
    if (groupBy === 'env') {
      const meta = ENV_GROUP_META[row.env]
      key = `env:${row.env}`
      label = `${meta.label}环境`
      dotColor = meta.dot
    } else if (groupBy === 'project') {
      key = row.project ? `proj:${row.project.id}` : 'proj:unassigned'
      label = row.project ? row.project.name : '未关联项目'
      dotColor = row.project ? getProjectColor?.(row.project.id) ?? '#2563eb' : '#94a3b8'
    } else {
      key = `provider:${row.provider || '其他'}`
      label = row.provider || '其他云厂商'
      dotColor = getProviderDot(row.provider)
    }
    const existing = buckets.get(key)
    if (existing) existing.items.push(row)
    else buckets.set(key, { key, label, dotColor, items: [row] })
  }

  const groups = Array.from(buckets.values()).map((g) => {
    const totalServices = g.items.reduce((sum, item) => sum + item.serviceCount, 0)
    const warnCount = g.items.filter((item) =>
      ['EXPIRED', 'URGENT', 'WARNING'].includes(item.expireUrgency)
    ).length
    const metaParts: string[] = []
    if (totalServices > 0) metaParts.push(`${totalServices} 个部署服务`)
    if (warnCount > 0) metaParts.push(`${warnCount} 台临期/过期`)
    if (metaParts.length > 0) g.metaText = metaParts.join(' · ')
    return g
  })
  if (groupBy === 'env') {
    return groups.sort(
      (a, b) =>
        (ENV_RANK[a.key.slice(4) as AssetEnv] ?? 9) - (ENV_RANK[b.key.slice(4) as AssetEnv] ?? 9)
    )
  }
  if (groupBy === 'provider') {
    return groups.sort((a, b) => {
      const ra = PROVIDER_RANK[a.label] ?? 9
      const rb = PROVIDER_RANK[b.label] ?? 9
      return ra !== rb ? ra - rb : a.label.localeCompare(b.label, 'zh-CN')
    })
  }
  return groups.sort((a, b) => {
    if (a.key === 'proj:unassigned') return 1
    if (b.key === 'proj:unassigned') return -1
    return b.items.length - a.items.length || a.label.localeCompare(b.label, 'zh-CN')
  })
}

export function sortServices(rows: AssetServiceDTO[], sortBy: ServiceSortBy): AssetServiceDTO[] {
  const list = [...rows]
  if (sortBy === 'port') {
    return list.sort(
      (a, b) =>
        a.port - b.port ||
        a.hostIp.localeCompare(b.hostIp, undefined, { numeric: true }) ||
        a.name.localeCompare(b.name, 'zh-CN')
    )
  }
  if (sortBy === 'env') {
    return list.sort((a, b) => {
      const ea = ENV_RANK[a.env] ?? 9
      const eb = ENV_RANK[b.env] ?? 9
      if (ea !== eb) return ea - eb
      const ipCmp = a.hostIp.localeCompare(b.hostIp, undefined, { numeric: true })
      if (ipCmp !== 0) return ipCmp
      return a.port - b.port || a.name.localeCompare(b.name, 'zh-CN')
    })
  }
  if (sortBy === 'name') {
    return list.sort(
      (a, b) =>
        a.name.localeCompare(b.name, 'zh-CN', { numeric: true }) ||
        a.port - b.port
    )
  }
  return list.sort((a, b) => {
    const ipCmp = a.hostIp.localeCompare(b.hostIp, undefined, { numeric: true })
    if (ipCmp !== 0) return ipCmp
    return a.port - b.port || a.name.localeCompare(b.name, 'zh-CN')
  })
}

export function groupServices(
  rows: AssetServiceDTO[],
  groupBy: ServiceGroupBy,
  getProjectColor?: (projectId: number) => string
): AssetGroup<AssetServiceDTO>[] {
  const byPort = (a: AssetServiceDTO, b: AssetServiceDTO) =>
    a.port - b.port || a.name.localeCompare(b.name, 'zh-CN')

  if (groupBy === 'none') {
    return [
      {
        key: 'all',
        label: '全部服务',
        items: [...rows].sort((a, b) => {
          const hostCmp = (a.server?.name || a.hostIp).localeCompare(
            b.server?.name || b.hostIp,
            'zh-CN',
            { numeric: true }
          )
          return hostCmp !== 0 ? hostCmp : byPort(a, b)
        })
      }
    ]
  }

  const buckets = new Map<string, AssetGroup<AssetServiceDTO>>()
  for (const row of rows) {
    let key: string
    let label: string
    let subtitle: string | undefined
    let dotColor: string | undefined
    let hostIp: string | undefined
    let serverId: number | null | undefined

    if (groupBy === 'host') {
      key = `host:${row.hostIp}`
      label = row.server?.name || row.hostIp
      subtitle = row.server?.name ? row.hostIp : '未登记宿主机'
      hostIp = row.hostIp
      serverId = row.serverId ?? row.server?.id ?? null
      const hostEnv = row.server?.env ?? row.env
      dotColor = ENV_GROUP_META[hostEnv]?.dot ?? '#64748b'
    } else if (groupBy === 'project') {
      key = row.project ? `proj:${row.project.id}` : 'proj:unassigned'
      label = row.project ? row.project.name : '未关联项目'
      dotColor = row.project ? getProjectColor?.(row.project.id) ?? '#2563eb' : '#94a3b8'
    } else {
      const meta = ENV_GROUP_META[row.env]
      key = `env:${row.env}`
      label = `${meta.label}环境`
      dotColor = meta.dot
    }

    const existing = buckets.get(key)
    if (existing) existing.items.push(row)
    else buckets.set(key, { key, label, subtitle, dotColor, hostIp, serverId, items: [row] })
  }

  const groups = Array.from(buckets.values()).map((g) => {
    g.items.sort(byPort)
    if (groupBy === 'host' && g.items.length > 0) {
      const minPort = g.items[0].port
      const maxPort = g.items[g.items.length - 1].port
      g.metaText = minPort === maxPort ? `:${minPort}` : `:${minPort} – :${maxPort}`
    }
    return g
  })

  if (groupBy === 'env') {
    return groups.sort(
      (a, b) =>
        (ENV_RANK[a.key.slice(4) as AssetEnv] ?? 9) - (ENV_RANK[b.key.slice(4) as AssetEnv] ?? 9)
    )
  }
  if (groupBy === 'project') {
    return groups.sort((a, b) => {
      if (a.key === 'proj:unassigned') return 1
      if (b.key === 'proj:unassigned') return -1
      return b.items.length - a.items.length || a.label.localeCompare(b.label, 'zh-CN')
    })
  }
  return groups.sort(
    (a, b) =>
      b.items.length - a.items.length || a.label.localeCompare(b.label, 'zh-CN', { numeric: true })
  )
}

export function groupMiniPrograms(
  rows: AssetMiniProgramDTO[],
  groupBy: MiniProgramGroupBy,
  getProjectColor?: (projectId: number) => string
): AssetGroup<AssetMiniProgramDTO>[] {
  const byReview = (a: AssetMiniProgramDTO, b: AssetMiniProgramDTO) => {
    const ua = URGENCY_RANK[a.reviewUrgency] ?? 4
    const ub = URGENCY_RANK[b.reviewUrgency] ?? 4
    if (ua !== ub) return ua - ub
    const da = a.daysToReview ?? Number.MAX_SAFE_INTEGER
    const db = b.daysToReview ?? Number.MAX_SAFE_INTEGER
    if (da !== db) return da - db
    return a.name.localeCompare(b.name, 'zh-CN')
  }

  if (groupBy === 'none') {
    return [{ key: 'all', label: '全部小程序', items: [...rows].sort(byReview) }]
  }

  const buckets = new Map<string, AssetGroup<AssetMiniProgramDTO>>()
  for (const row of rows) {
    const key =
      groupBy === 'customer'
        ? `cust:${row.customerName || '未填写客户'}`
        : row.project
          ? `proj:${row.project.id}`
          : 'proj:unassigned'
    const label =
      groupBy === 'customer'
        ? row.customerName || '未填写客户'
        : row.project
          ? row.project.name
          : '未关联项目'
    const dotColor =
      groupBy === 'project'
        ? row.project
          ? getProjectColor?.(row.project.id) ?? '#2563eb'
          : '#94a3b8'
        : '#0ea5e9'
    const existing = buckets.get(key)
    if (existing) existing.items.push(row)
    else buckets.set(key, { key, label, dotColor, items: [row] })
  }

  return Array.from(buckets.values())
    .map((g) => {
      g.items.sort(byReview)
      return g
    })
    .sort((a, b) => {
      if (a.key === 'proj:unassigned') return 1
      if (b.key === 'proj:unassigned') return -1
      const aUrgent = Math.min(...a.items.map((i) => URGENCY_RANK[i.reviewUrgency] ?? 4))
      const bUrgent = Math.min(...b.items.map((i) => URGENCY_RANK[i.reviewUrgency] ?? 4))
      if (aUrgent !== bUrgent) return aUrgent - bUrgent
      return b.items.length - a.items.length || a.label.localeCompare(b.label, 'zh-CN')
    })
}

export function groupCloudAccounts(
  rows: AssetCloudAccountDTO[],
  groupBy: CloudAccountGroupBy
): AssetGroup<AssetCloudAccountDTO>[] {
  const byAccount = (a: AssetCloudAccountDTO, b: AssetCloudAccountDTO) => {
    if (a.apiEnabled !== b.apiEnabled) return a.apiEnabled ? -1 : 1
    return a.entityName.localeCompare(b.entityName, 'zh-CN')
  }

  if (groupBy === 'none') {
    return [{ key: 'all', label: '全部云账号', items: [...rows].sort(byAccount) }]
  }

  const buckets = new Map<string, AssetGroup<AssetCloudAccountDTO>>()
  for (const row of rows) {
    const provider = row.provider.trim() || '其他'
    const key = `provider:${provider}`
    const existing = buckets.get(key)
    if (existing) existing.items.push(row)
    else buckets.set(key, { key, label: provider, dotColor: getProviderDot(provider), items: [row] })
  }

  return Array.from(buckets.values())
    .map((g) => {
      g.items.sort(byAccount)
      const totalHosts = g.items.reduce((sum, item) => sum + item.serverCount, 0)
      const totalDomains = g.items.reduce((sum, item) => sum + item.domainCount, 0)
      const parts: string[] = []
      if (totalHosts > 0) parts.push(`${totalHosts} 台主机`)
      if (totalDomains > 0) parts.push(`${totalDomains} 个域名`)
      if (parts.length > 0) g.metaText = parts.join(' · ')
      return g
    })
    .sort((a, b) => {
      const ra = PROVIDER_RANK[a.label] ?? 9
      const rb = PROVIDER_RANK[b.label] ?? 9
      return ra !== rb ? ra - rb : a.label.localeCompare(b.label, 'zh-CN')
    })
}

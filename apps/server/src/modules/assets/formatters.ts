import { ASSET_SECRET_MASK } from '../../lib/crypto.js'
import { databaseScope, type DatabaseActor } from './databases/access.js'
import dayjs from 'dayjs'
import type {
  AssetAuditTargetType,
  AssetDomain,
  AssetMiniProgram,
  AssetServer,
  Prisma
} from '@prisma/client'
import {
  isDatabaseOnlineSupported,
  type AssetDomainDTO,
  type AssetServiceDTO,
  type AssetUrgency,
  type RedisHostDTO
} from '@proj-manager/shared'
import { prisma } from '../../lib/prisma.js'

export const project = { select: { id: true, name: true } } as const
export const serverInclude = {
  project,
  cloudAccount: { select: { id: true, account: true, entityName: true } },
  _count: { select: { services: true } }
} as const
export const serviceInclude = (user: DatabaseActor) => ({
  project,
  server: { select: { id: true, name: true, ip: true, purpose: true, env: true } },
  databaseLinks: {
    where: { database: databaseScope(user) },
    include: {
      database: {
        select: {
          id: true,
          name: true,
          engine: true,
          env: true,
          host: true,
          port: true,
          databaseName: true,
          isReadOnly: true,
          lastCheckOk: true
        }
      }
    },
    orderBy: [{ usageRole: 'asc' }, { database: { name: 'asc' } }]
  }
} satisfies Prisma.AssetServiceInclude)

export function serviceDTO(
  row: Prisma.AssetServiceGetPayload<{ include: ReturnType<typeof serviceInclude> }>
): AssetServiceDTO {
  const { databaseLinks, ...rest } = row
  return {
    ...rest,
    databases: databaseLinks.map((link) => ({
      databaseId: link.database.id,
      name: link.database.name,
      engine: link.database.engine,
      env: link.database.env,
      host: link.database.host,
      port: link.database.port,
      databaseName: link.database.databaseName,
      usageRole: link.usageRole,
      isReadOnly: link.database.isReadOnly,
      onlineSupported: isDatabaseOnlineSupported(link.database.engine),
      lastCheckOk: link.database.lastCheckOk,
      remark: link.remark
    }))
  }
}
export const cloudInclude = { _count: { select: { servers: true, domains: true } } } as const
export const domainProjectsInclude = {
  select: { project },
  orderBy: [{ project: { sortOrder: 'asc' } }, { projectId: 'asc' }] as Prisma.AssetDomainProjectOrderByWithRelationInput[]
}
export const domainInclude = {
  project,
  domainProjects: domainProjectsInclude,
  cloudAccount: {
    select: {
      id: true,
      entityName: true,
      provider: true,
      apiEnabled: true,
      apiDnsReadOnly: true
    }
  }
} satisfies Prisma.AssetDomainInclude
export const iso = (date: Date | null) => date?.toISOString().slice(0, 10) ?? null
function days(date: Date | null) {
  return date ? dayjs(iso(date)).diff(dayjs().startOf('day'), 'day') : null
}
export function serverExpiry(row: Pick<AssetServer, 'expireAt' | 'status'>) {
  const daysToExpire = row.status === 'DEPRECATED' ? null : days(row.expireAt)
  let expireUrgency: AssetUrgency = 'NONE'
  if (daysToExpire !== null) {
    expireUrgency =
      daysToExpire < 0 ? 'EXPIRED' : daysToExpire <= 30 ? 'URGENT' : daysToExpire <= 60 ? 'WARNING' : 'NORMAL'
  }
  return { daysToExpire, expireUrgency }
}
export function miniExpiry(row: Pick<AssetMiniProgram, 'annualReviewDate'>) {
  const daysToReview = days(row.annualReviewDate)
  const reviewUrgency: AssetUrgency =
    daysToReview === null ? 'NONE' : daysToReview < 0 ? 'EXPIRED' : daysToReview <= 30 ? 'EXPIRING' : 'NORMAL'
  return { daysToReview, reviewUrgency }
}
export function domainExpiry(row: Pick<AssetDomain, 'expireAt' | 'syncStatus'>) {
  const daysToExpire = row.syncStatus === 'REMOVED' ? null : days(row.expireAt)
  let expireUrgency: AssetUrgency = 'NONE'
  if (daysToExpire !== null) {
    expireUrgency =
      daysToExpire < 0 ? 'EXPIRED' : daysToExpire <= 30 ? 'URGENT' : daysToExpire <= 60 ? 'WARNING' : 'NORMAL'
  }
  return { daysToExpire, expireUrgency }
}
export function parseDnsServers(raw: string | null | undefined): string[] {
  if (!raw) return []
  try {
    const arr = JSON.parse(raw)
    return Array.isArray(arr) ? arr.filter((v): v is string => typeof v === 'string' && v.trim().length > 0) : []
  } catch {
    return []
  }
}
export function domainDTO(
  row: Prisma.AssetDomainGetPayload<{ include: typeof domainInclude }>,
  multiDomainSet: Set<string> = new Set()
): AssetDomainDTO {
  const { dnsServersJson, domainProjects, ...rest } = row
  const projects =
    domainProjects.length > 0
      ? domainProjects.map((dp) => dp.project)
      : row.project
        ? [row.project]
        : []
  const projectIds = projects.map((p) => p.id)
  const primaryProject = projects[0] ?? null
  const effectiveReadOnly = Boolean(row.isReadOnly || row.cloudAccount?.apiDnsReadOnly)
  const canManageRecords = Boolean(
    row.cloudAccountId &&
      row.cloudAccount?.apiEnabled &&
      row.syncStatus === 'ACTIVE' &&
      (row.source === 'BOTH' || row.source === 'ALIDNS_ONLY')
  )
  return {
    ...rest,
    projectId: primaryProject?.id ?? null,
    project: primaryProject,
    projectIds,
    projects,
    dnsServers: parseDnsServers(dnsServersJson),
    registerAt: iso(row.registerAt),
    expireAt: iso(row.expireAt),
    lastSyncedAt: row.lastSyncedAt ? row.lastSyncedAt.toISOString() : null,
    effectiveReadOnly,
    canManageRecords,
    isMultiAccount: multiDomainSet.has(row.domainName.toLowerCase()),
    ...domainExpiry(row)
  }
}
export const isWarning = (urgency: AssetUrgency) =>
  ['EXPIRED', 'URGENT', 'WARNING', 'EXPIRING'].includes(urgency)

const URGENCY_SORT_RANK: Record<AssetUrgency, number> = {
  EXPIRED: 0,
  URGENT: 1,
  WARNING: 2,
  EXPIRING: 2,
  NORMAL: 3,
  NONE: 4
}

const ENV_SORT_RANK: Record<string, number> = {
  PROD: 0,
  STAGING: 1,
  GRAY: 2,
  TEST: 3
}

const PROVIDER_SORT_RANK: Record<string, number> = {
  阿里云: 0,
  华为云: 1,
  腾讯云: 2
}

export function compareServersDefault(
  a: { status: string; expireUrgency: AssetUrgency; daysToExpire: number | null; env: string; name: string },
  b: { status: string; expireUrgency: AssetUrgency; daysToExpire: number | null; env: string; name: string }
): number {
  const aDep = a.status === 'DEPRECATED' ? 1 : 0
  const bDep = b.status === 'DEPRECATED' ? 1 : 0
  if (aDep !== bDep) return aDep - bDep
  const ea = ENV_SORT_RANK[a.env] ?? 9
  const eb = ENV_SORT_RANK[b.env] ?? 9
  if (ea !== eb) return ea - eb
  if (!aDep) {
    const ua = URGENCY_SORT_RANK[a.expireUrgency] ?? 4
    const ub = URGENCY_SORT_RANK[b.expireUrgency] ?? 4
    if (ua !== ub) return ua - ub
    if (a.daysToExpire != null && b.daysToExpire != null && a.daysToExpire !== b.daysToExpire) {
      return a.daysToExpire - b.daysToExpire
    }
  }
  return a.name.localeCompare(b.name, 'zh-CN')
}

export function compareServicesDefault(
  a: { hostIp: string; port: number; name: string; server?: { name: string } | null },
  b: { hostIp: string; port: number; name: string; server?: { name: string } | null }
): number {
  const ha = a.server?.name || a.hostIp
  const hb = b.server?.name || b.hostIp
  const hostCmp = ha.localeCompare(hb, 'zh-CN', { numeric: true })
  if (hostCmp !== 0) return hostCmp
  const ipCmp = a.hostIp.localeCompare(b.hostIp, undefined, { numeric: true })
  if (ipCmp !== 0) return ipCmp
  if (a.port !== b.port) return a.port - b.port
  return a.name.localeCompare(b.name, 'zh-CN')
}

export function compareCloudAccountsDefault(
  a: { provider: string; apiEnabled: boolean; entityName: string },
  b: { provider: string; apiEnabled: boolean; entityName: string }
): number {
  const pa = PROVIDER_SORT_RANK[a.provider.trim()] ?? 9
  const pb = PROVIDER_SORT_RANK[b.provider.trim()] ?? 9
  if (pa !== pb) return pa - pb
  if (a.provider !== b.provider) return a.provider.localeCompare(b.provider, 'zh-CN')
  if (a.apiEnabled !== b.apiEnabled) return a.apiEnabled ? -1 : 1
  return a.entityName.localeCompare(b.entityName, 'zh-CN')
}
export function serverDTO(
  row: Prisma.AssetServerGetPayload<{ include: typeof serverInclude }>,
  admin: boolean
) {
  const { sshPasswordEncrypted, panelPasswordEncrypted, cloudAccount, _count, ...data } = row
  return {
    ...data,
    ...serverExpiry(row),
    expireAt: iso(row.expireAt),
    cloudAccount: admin ? cloudAccount : null,
    sshPasswordMask: sshPasswordEncrypted ? ASSET_SECRET_MASK : null,
    panelPasswordMask: panelPasswordEncrypted ? ASSET_SECRET_MASK : null,
    hasSshPassword: !!sshPasswordEncrypted,
    hasPanelPassword: !!panelPasswordEncrypted,
    serviceCount: _count.services
  }
}
export function miniDTO<T extends AssetMiniProgram>(row: T) {
  const { appSecretEncrypted, ...data } = row
  return {
    ...data,
    ...miniExpiry(row),
    annualReviewDate: iso(row.annualReviewDate),
    appSecretMask: appSecretEncrypted ? ASSET_SECRET_MASK : null,
    hasAppSecret: !!appSecretEncrypted
  }
}
export function cloudDTO(row: Prisma.AssetCloudAccountGetPayload<{ include: typeof cloudInclude }>) {
  const { passwordEncrypted, apiAccessKeyIdEnc, apiAccessKeySecEnc, _count, ...data } = row
  return {
    ...data,
    apiLastSyncAt: row.apiLastSyncAt ? row.apiLastSyncAt.toISOString() : null,
    passwordMask: passwordEncrypted ? ASSET_SECRET_MASK : null,
    apiAccessKeySecMask: apiAccessKeySecEnc ? ASSET_SECRET_MASK : null,
    hasPassword: !!passwordEncrypted,
    hasApiKey: Boolean(apiAccessKeyIdEnc && apiAccessKeySecEnc),
    serverCount: _count.servers,
    domainCount: _count.domains
  }
}
export async function recordAssetAudit(
  db: Prisma.TransactionClient,
  operatorId: number,
  targetType: AssetAuditTargetType,
  targetId: number | null,
  targetLabel: string,
  action: string,
  detail?: string
) {
  await db.assetAuditLog.create({ data: { operatorId, targetType, targetId, targetLabel, action, detail } })
}
export async function redisMap(): Promise<RedisHostDTO[]> {
  const rows = await prisma.assetService.findMany({
    where: { redisHost: { not: null }, redisDb: { not: null } },
    select: { redisHost: true, redisDb: true, id: true, hostIp: true, port: true, env: true, name: true },
    orderBy: { port: 'asc' }
  })
  const servers = await prisma.assetServer.findMany({ select: { name: true, ip: true } })
  const groups = new Map<string, Map<number, RedisHostDTO['slots'][number]['services']>>()
  for (const { redisHost, redisDb, ...service } of rows) {
    if (!redisHost || redisDb === null) continue
    const group = groups.get(redisHost) ?? new Map()
    const services = group.get(redisDb) ?? []
    services.push(service)
    group.set(redisDb, services)
    groups.set(redisHost, group)
  }
  return [...groups].map(([redisHost, group]) => {
    const numbers = new Set([...Array(16).keys(), ...group.keys()])
    const slots = [...numbers]
      .sort((a, b) => a - b)
      .map((db) => {
        const services = group.get(db) ?? []
        const status = services.length > 1 ? 'SHARED' : services.length ? 'SINGLE' : 'FREE'
        return { db, status, services } as RedisHostDTO['slots'][number]
      })
    return {
      redisHost,
      serverName: servers.find((s) => s.ip === redisHost)?.name ?? null,
      slots,
      usedDbCount: group.size,
      serviceCount: slots.reduce((n, s) => n + s.services.length, 0)
    }
  })
}

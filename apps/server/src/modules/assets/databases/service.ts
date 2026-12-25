import type { Prisma } from '@prisma/client'
import {
  isDatabaseOnlineSupported,
  type AssetDatabaseDTO,
  type DatabaseConnectionTestResultDTO,
  type DatabaseLinkedServiceDTO,
  type DatabaseQueryLogDTO,
  type DatabaseServiceBindingInput,
  type DatabaseSnippetDTO
} from '@proj-manager/shared'
import { prisma } from '../../../lib/prisma.js'
import { project, recordAssetAudit } from '../formatters.js'
import { fail } from '../schema.js'
import { getDriverForEngine, loadResolvedDatabaseTarget, withDatabaseTransport } from './connector.js'
import { DatabaseOpError } from './sql-guard.js'

export const databaseInclude = {
  project,
  server: { select: { id: true, name: true, ip: true, internalIp: true, env: true } },
  sshServer: { select: { id: true, name: true, ip: true, internalIp: true, sshPort: true } },
  cloudAccount: { select: { id: true, entityName: true, provider: true } },
  serviceLinks: {
    include: {
      service: {
        select: {
          id: true,
          name: true,
          hostIp: true,
          port: true,
          env: true,
          project: { select: { name: true } }
        }
      }
    },
    orderBy: [{ service: { env: 'asc' } }, { service: { name: 'asc' } }]
  }
} satisfies Prisma.AssetDatabaseInclude

export type DatabaseRowWithInclude = Prisma.AssetDatabaseGetPayload<{
  include: typeof databaseInclude
}>

const ENV_SORT_RANK: Record<string, number> = {
  PROD: 0,
  STAGING: 1,
  GRAY: 2,
  TEST: 3
}

export function databaseDTO(
  row: DatabaseRowWithInclude,
  canViewCloudAccount: boolean
): AssetDatabaseDTO {
  const services: DatabaseLinkedServiceDTO[] = row.serviceLinks.map((link) => ({
    serviceId: link.service.id,
    name: link.service.name,
    hostIp: link.service.hostIp,
    port: link.service.port,
    env: link.service.env,
    usageRole: link.usageRole,
    projectName: link.service.project?.name ?? null,
    remark: link.remark,
    envMismatch: link.service.env !== row.env
  }))

  return {
    id: row.id,
    name: row.name,
    engine: row.engine,
    env: row.env,
    host: row.host,
    port: row.port,
    databaseName: row.databaseName,
    username: row.username,
    hasPassword: Boolean(row.passwordEncrypted),
    passwordMask: row.passwordMask,
    useSsl: row.useSsl,
    connectionMode: row.connectionMode,
    serverId: row.serverId,
    sshServerId: row.sshServerId,
    sshHost: row.sshHost,
    sshPort: row.sshPort,
    sshAccount: row.sshAccount,
    hasSshPassword: Boolean(row.sshPasswordEncrypted),
    sshPasswordMask: row.sshPasswordMask,
    cloudAccountId: canViewCloudAccount ? row.cloudAccountId : null,
    projectId: row.projectId,
    isReadOnly: row.isReadOnly,
    maxQueryRows: row.maxQueryRows,
    queryTimeoutSec: row.queryTimeoutSec,
    lastCheckAt: row.lastCheckAt ? row.lastCheckAt.toISOString() : null,
    lastCheckOk: row.lastCheckOk,
    lastCheckLatencyMs: row.lastCheckLatencyMs,
    lastCheckVersion: row.lastCheckVersion,
    lastCheckError: row.lastCheckError,
    remark: row.remark,
    onlineSupported: isDatabaseOnlineSupported(row.engine),
    serviceCount: services.length,
    envMismatchCount: services.filter((s) => s.envMismatch).length,
    services,
    project: row.project,
    server: row.server,
    sshServer: row.sshServer,
    cloudAccount: canViewCloudAccount ? row.cloudAccount : null,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString()
  }
}

export function compareDatabasesDefault(a: AssetDatabaseDTO, b: AssetDatabaseDTO): number {
  const ea = ENV_SORT_RANK[a.env] ?? 9
  const eb = ENV_SORT_RANK[b.env] ?? 9
  if (ea !== eb) return ea - eb
  const oa = a.onlineSupported ? 0 : 1
  const ob = b.onlineSupported ? 0 : 1
  if (oa !== ob) return oa - ob
  return a.name.localeCompare(b.name, 'zh-CN')
}

export async function validateDatabaseReferences(
  tx: Prisma.TransactionClient,
  input: {
    serverId?: number | null
    sshServerId?: number | null
    cloudAccountId?: number | null
    projectId?: number | null
  }
) {
  if (input.serverId) {
    const exists = await tx.assetServer.findUnique({ where: { id: input.serverId }, select: { id: true } })
    if (!exists) fail(400, '所选部署宿主机不存在')
  }
  if (input.sshServerId) {
    const exists = await tx.assetServer.findUnique({ where: { id: input.sshServerId }, select: { id: true } })
    if (!exists) fail(400, '所选 SSH 跳板服务器不存在')
  }
  if (input.cloudAccountId) {
    const exists = await tx.assetCloudAccount.findUnique({
      where: { id: input.cloudAccountId },
      select: { id: true }
    })
    if (!exists) fail(400, '所选云账号不存在')
  }
  if (input.projectId) {
    const exists = await tx.project.findUnique({ where: { id: input.projectId }, select: { id: true } })
    if (!exists) fail(400, '所选关联项目不存在')
  }
}

export async function syncDatabaseServiceBindings(
  tx: Prisma.TransactionClient,
  databaseId: number,
  bindings: DatabaseServiceBindingInput[]
) {
  const dedup = new Map<number, DatabaseServiceBindingInput>()
  for (const item of bindings) {
    dedup.set(item.serviceId, item)
  }
  const uniqueIds = Array.from(dedup.keys())
  if (uniqueIds.length > 0) {
    const found = await tx.assetService.findMany({
      where: { id: { in: uniqueIds } },
      select: { id: true }
    })
    if (found.length !== uniqueIds.length) {
      fail(400, '包含不存在的关联服务，请刷新后重试')
    }
  }

  await tx.assetServiceDatabase.deleteMany({ where: { databaseId } })
  if (uniqueIds.length > 0) {
    await tx.assetServiceDatabase.createMany({
      data: uniqueIds.map((serviceId) => {
        const b = dedup.get(serviceId)!
        return {
          databaseId,
          serviceId,
          usageRole: b.usageRole ?? 'PRIMARY',
          remark: b.remark ?? null
        }
      })
    })
  }
}

export async function testAndPersistDatabaseConnection(
  databaseId: number,
  userId: number
): Promise<DatabaseConnectionTestResultDTO> {
  const target = await loadResolvedDatabaseTarget(databaseId, userId)
  const driver = getDriverForEngine(target.engine)

  let result: DatabaseConnectionTestResultDTO
  try {
    result = await withDatabaseTransport(target, (resolved) => driver.testConnection(resolved))
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err)
    result = {
      ok: false,
      latencyMs: 0,
      version: null,
      message: msg,
      checkedAt: new Date().toISOString()
    }
  }

  await prisma.assetDatabase.update({
    where: { id: databaseId },
    data: {
      lastCheckAt: new Date(result.checkedAt),
      lastCheckOk: result.ok,
      lastCheckLatencyMs: result.latencyMs,
      lastCheckVersion: result.version ? result.version.slice(0, 128) : undefined,
      lastCheckError: result.ok ? null : result.message.slice(0, 1000)
    }
  })

  await recordAssetAudit(
    prisma,
    userId,
    'DATABASE',
    databaseId,
    target.dbRecord.name,
    'TEST_CONNECTION',
    result.ok ? `连接成功 (${result.latencyMs}ms)` : `连接失败：${result.message.slice(0, 200)}`
  )

  return result
}

export async function deleteDatabaseRecord(
  databaseId: number,
  userId: number,
  force: boolean
): Promise<{ id: number; name: string }> {
  return prisma.$transaction(async (tx) => {
    const row = await tx.assetDatabase.findUnique({
      where: { id: databaseId },
      include: {
        serviceLinks: {
          include: {
            service: { select: { id: true, name: true, hostIp: true, port: true, env: true } }
          }
        }
      }
    })
    if (!row) fail(404, '数据库连接记录不存在')
    if (row.serviceLinks.length > 0 && !force) {
      throw new DatabaseOpError(
        409,
        'DB_IN_USE',
        `当前数据库仍被 ${row.serviceLinks.length} 个服务关联（${row.serviceLinks
          .slice(0, 3)
          .map((l) => l.service.name)
          .join('、')}${row.serviceLinks.length > 3 ? ' 等' : ''}），请确认是否解除关联并删除`,
        {
          services: row.serviceLinks.map((l) => ({
            serviceId: l.service.id,
            name: l.service.name,
            hostIp: l.service.hostIp,
            port: l.service.port,
            env: l.service.env
          }))
        }
      )
    }

    await tx.assetDatabase.delete({ where: { id: databaseId } })
    await recordAssetAudit(
      tx,
      userId,
      'DATABASE',
      databaseId,
      row.name,
      'DELETE',
      row.serviceLinks.length > 0 ? `已解除 ${row.serviceLinks.length} 个服务关联并删除` : undefined
    )
    return { id: databaseId, name: row.name }
  })
}

export async function recordQueryLog(input: {
  databaseId: number
  operatorId: number
  schemaName: string | null
  sqlText: string
  statementType: 'SELECT' | 'SHOW' | 'EXPLAIN' | 'DML' | 'DDL' | 'OTHER'
  status: 'SUCCESS' | 'ERROR' | 'BLOCKED' | 'TIMEOUT' | 'CANCELLED'
  durationMs: number
  rowCount?: number | null
  affectedRows?: number | null
  errorMessage?: string | null
  clientIp?: string | null
}) {
  try {
    await prisma.assetDatabaseQueryLog.create({
      data: {
        databaseId: input.databaseId,
        operatorId: input.operatorId,
        schemaName: input.schemaName ? input.schemaName.slice(0, 128) : null,
        sqlText: input.sqlText.slice(0, 100_000),
        statementType: input.statementType,
        status: input.status,
        durationMs: Math.max(0, Math.round(input.durationMs)),
        rowCount: input.rowCount ?? null,
        affectedRows: input.affectedRows ?? null,
        errorMessage: input.errorMessage ? input.errorMessage.slice(0, 2000) : null,
        clientIp: input.clientIp ? input.clientIp.slice(0, 64) : null
      }
    })
  } catch {
    // Audit write failure should not crash query response
  }
}

export function queryLogDTO(
  row: Prisma.AssetDatabaseQueryLogGetPayload<{
    include: {
      database: { select: { name: true } }
      operator: { select: { realName: true } }
    }
  }>
): DatabaseQueryLogDTO {
  return {
    id: row.id,
    databaseId: row.databaseId,
    databaseName: row.database.name,
    operatorId: row.operatorId,
    operatorName: row.operator?.realName || '系统',
    schemaName: row.schemaName,
    sqlText: row.sqlText,
    statementType: row.statementType,
    status: row.status,
    durationMs: row.durationMs,
    rowCount: row.rowCount,
    affectedRows: row.affectedRows,
    errorMessage: row.errorMessage,
    clientIp: row.clientIp,
    createdAt: row.createdAt.toISOString()
  }
}

export function snippetDTO(
  row: Prisma.AssetDatabaseSnippetGetPayload<{
    include: { owner: { select: { realName: true } } }
  }>,
  currentUserId: number,
  canManageAll: boolean
): DatabaseSnippetDTO {
  return {
    id: row.id,
    title: row.title,
    databaseId: row.databaseId,
    projectId: row.projectId,
    sqlText: row.sqlText,
    scope: row.scope,
    ownerId: row.ownerId,
    ownerName: row.owner?.realName || '系统',
    remark: row.remark,
    canEdit: canManageAll || row.ownerId === currentUserId,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString()
  }
}

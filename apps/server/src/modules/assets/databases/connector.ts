import crypto from 'node:crypto'
import type { Duplex } from 'node:stream'
import { Client } from 'ssh2'
import { hasPermission, isDatabaseOnlineSupported, type DatabaseEngine } from '@proj-manager/shared'
import { prisma } from '../../../lib/prisma.js'
import { decryptAssetSecret } from '../../../lib/crypto.js'
import { connectSsh, loadServerSshContext, ServerSshError } from '../server-logs.js'
import { sshHostVerifier } from '../trusted-hosts.js'
import { productionConnection, validateTransport } from './connection-policy.js'
import { assertDatabasePermissions, databaseKey, type DatabaseActor } from './access.js'
import { assertSafeHost } from './schema.js'
import { DatabaseOpError } from './sql-guard.js'
import type { DatabaseDriver, ResolvedDatabaseTarget } from './drivers/types.js'

// Note: driver registry imported lazily/explicitly below
import { mysqlDriver } from './drivers/mysql.js'

const SSH_TUNNEL_TIMEOUT_MS = 10_000
const MAX_CONCURRENT_QUERIES_PER_USER = 2

const DRIVERS: DatabaseDriver[] = [mysqlDriver]

export function getDriverForEngine(engine: DatabaseEngine): DatabaseDriver {
  if (!isDatabaseOnlineSupported(engine)) {
    throw new DatabaseOpError(
      400,
      'DB_ENGINE_UNSUPPORTED',
      `当前引擎（${engine}）暂仅支持台账托管、凭据加密与服务关联，在线连接与 SQL 工作台一期仅支持 MySQL / MariaDB`
    )
  }
  const driver = DRIVERS.find((d) => d.engines.includes(engine))
  if (!driver) {
    throw new DatabaseOpError(400, 'DB_ENGINE_UNSUPPORTED', `未找到引擎 ${engine} 对应的数据库驱动`)
  }
  return driver
}

function connectCustomSsh(host: string, port: number, username: string, password: string): Promise<Client> {
  return new Promise((resolve, reject) => {
    const conn = new Client()
    let settled = false
    const onError = (err: Error) => {
      if (settled) return
      settled = true
      conn.end()
      const msg = err.message || String(err)
      if (/authentication|auth/i.test(msg)) {
        reject(new DatabaseOpError(400, 'DB_SSH_FAILED', `自定义 SSH 跳板机认证失败（${host}:${port}），请检查账号密码`))
      } else {
        reject(new DatabaseOpError(502, 'DB_SSH_FAILED', `无法连接自定义 SSH 跳板机（${host}:${port}），请检查网络和主机指纹`))
      }
    }
    conn.once('ready', () => {
      if (settled) return
      settled = true
      conn.removeListener('error', onError)
      resolve(conn)
    })
    conn.once('error', onError)
    conn.connect({
      host,
      port,
      username,
      password,
      hostVerifier: sshHostVerifier(host, port),
      readyTimeout: SSH_TUNNEL_TIMEOUT_MS
    })
  })
}

function openSshForwardStream(
  sshConn: Client,
  destHost: string,
  destPort: number
): Promise<Duplex> {
  return new Promise((resolve, reject) => {
    sshConn.forwardOut('127.0.0.1', 0, destHost, destPort, (err, stream) => {
      if (err) {
        reject(
          new DatabaseOpError(
            502,
            'DB_SSH_FAILED',
            `SSH 隧道转发至 ${destHost}:${destPort} 失败`
          )
        )
        return
      }
      resolve(stream)
    })
  })
}

export async function loadResolvedDatabaseTarget(
  databaseId: number,
  actor: DatabaseActor,
  forExport = false
): Promise<ResolvedDatabaseTarget & { dbRecord: { id: number; name: string; env: 'PROD' | 'STAGING' | 'TEST' | 'GRAY'; isReadOnly: boolean; maxQueryRows: number; queryTimeoutSec: number } }> {
  const row = await prisma.assetDatabase.findUnique({
    where: databaseKey(databaseId, actor, forExport)
  })
  if (!row) {
    throw Object.assign(new Error('数据库连接记录不存在'), { statusCode: 404 })
  }

  assertDatabasePermissions(actor, row)
  if ((!actor.isSuperAdmin || productionConnection(row.env)) && !row.databaseName) {
    throw new DatabaseOpError(403, 'DB_CONNECT_FAILED', '成员访问需要绑定单个业务库及专用数据库账号')
  }
  let password = ''
  if (row.passwordEncrypted) {
    try {
      password = decryptAssetSecret(row.passwordEncrypted)
    } catch {
      throw new DatabaseOpError(400, 'DB_AUTH_FAILED', '已保存的数据库密码解密失败，请重新编辑录入')
    }
  }

  let sshPassword: string | null = null
  if (row.connectionMode === 'SSH_CUSTOM' && row.sshPasswordEncrypted) {
    try {
      sshPassword = decryptAssetSecret(row.sshPasswordEncrypted)
    } catch {
      throw new DatabaseOpError(400, 'DB_SSH_FAILED', '已保存的跳板机 SSH 密码解密失败，请重新编辑录入')
    }
  }

  assertSafeHost(row.host, '数据库主机地址')
  if (row.sshHost) assertSafeHost(row.sshHost, '跳板机主机地址')

  return {
    databaseId: row.id,
    env: row.env,
    restrictSchema: !actor.isSuperAdmin || productionConnection(row.env),
    allowWriteAccount: !row.isReadOnly && hasPermission(actor, 'asset:database:execute'),
    engine: row.engine,
    host: row.host,
    port: row.port,
    databaseName: row.databaseName,
    username: row.username,
    password,
    useSsl: row.useSsl,
    connectionMode: row.connectionMode,
    sshServerId: row.sshServerId,
    sshHost: row.sshHost,
    sshPort: row.sshPort,
    sshAccount: row.sshAccount,
    sshPassword,
    userId: actor.id,
    dbRecord: {
      id: row.id,
      name: row.name,
      env: row.env,
      isReadOnly: row.isReadOnly,
      maxQueryRows: row.maxQueryRows,
      queryTimeoutSec: row.queryTimeoutSec
    }
  }
}

/**
 * 按连接模式建立（或跳过）SSH 内存隧道，自动托管并释放 SSH 句柄。
 */
export async function withDatabaseTransport<T>(
  target: ResolvedDatabaseTarget,
  run: (resolved: ResolvedDatabaseTarget) => Promise<T>
): Promise<T> {
  validateTransport(target)
  if (target.connectionMode === 'DIRECT') {
    return run({ ...target, usedSshTunnel: false, connectedSshHost: null })
  }

  let sshConn: Client | null = null
  let connectedSshHost: string | null = null

  try {
    if (target.connectionMode === 'SSH_SERVER') {
      if (!target.sshServerId) {
        throw new DatabaseOpError(400, 'DB_SSH_FAILED', '未指定用于 SSH 隧道的台账服务器')
      }
      try {
        const sshCtx = await loadServerSshContext(target.sshServerId, target.userId)
        sshConn = await connectSsh(sshCtx)
        connectedSshHost = sshCtx.connectedHost ?? sshCtx.ip
      } catch (err) {
        if (err instanceof ServerSshError) {
          throw new DatabaseOpError(err.statusCode, 'DB_SSH_FAILED', `SSH 隧道建立失败：${err.message}`)
        }
        throw err
      }
    } else {
      if (!target.sshHost || !target.sshAccount) {
        throw new DatabaseOpError(400, 'DB_SSH_FAILED', '自定义 SSH 跳板机缺少主机地址或账号')
      }
      if (!target.sshPassword) {
        throw new DatabaseOpError(400, 'DB_SSH_FAILED', '自定义 SSH 跳板机未配置密码')
      }
      assertSafeHost(target.sshHost, '跳板机主机地址')
      sshConn = await connectCustomSsh(
        target.sshHost,
        target.sshPort || 22,
        target.sshAccount,
        target.sshPassword
      )
      connectedSshHost = target.sshHost
    }

    const tunnelStream = await openSshForwardStream(sshConn, target.host, target.port)
    try {
      return await run({
        ...target,
        tunnelStream,
        usedSshTunnel: true,
        connectedSshHost
      })
    } finally {
      try {
        tunnelStream.destroy()
      } catch {
        // ignore
      }
    }
  } finally {
    if (sshConn) {
      try {
        sshConn.end()
      } catch {
        // ignore
      }
    }
  }
}

// ============================================================
// 活跃查询并发限制与取消（KILL QUERY）注册表
// ============================================================

interface ActiveQueryEntry {
  queryId: string
  userId: number
  databaseId: number
  startedAt: number
  threadId: number | null
  cancelled: boolean
  cancel: () => Promise<void>
}

const activeQueries = new Map<string, ActiveQueryEntry>()

export function allocateQuerySlot(
  userId: number,
  databaseId: number,
  cancelFn: () => Promise<void>
): { queryId: string; setThreadId: (tid: number) => void; isCancelled: () => boolean; release: () => void } {
  let userCount = 0
  for (const entry of activeQueries.values()) {
    if (entry.userId === userId) userCount++
  }
  if (userCount >= MAX_CONCURRENT_QUERIES_PER_USER) {
    throw new DatabaseOpError(
      429,
      'DB_CONCURRENCY_LIMIT',
      `您当前已有 ${userCount} 条 SQL 正在执行，请等待完成或先取消后再发起新查询`
    )
  }

  const queryId = crypto.randomUUID()
  const entry: ActiveQueryEntry = {
    queryId,
    userId,
    databaseId,
    startedAt: Date.now(),
    threadId: null,
    cancelled: false,
    cancel: cancelFn
  }
  activeQueries.set(queryId, entry)

  return {
    queryId,
    setThreadId: (tid: number) => {
      entry.threadId = tid
    },
    isCancelled: () => entry.cancelled,
    release: () => {
      activeQueries.delete(queryId)
    }
  }
}

export async function cancelActiveQuery(
  queryId: string,
  userId: number,
  isAdmin: boolean
): Promise<{ cancelled: boolean; message: string }> {
  const entry = activeQueries.get(queryId)
  if (!entry) {
    return { cancelled: false, message: '查询已结束或不存在' }
  }
  if (!isAdmin && entry.userId !== userId) {
    throw Object.assign(new Error('无权取消其他成员正在执行的查询'), { statusCode: 403 })
  }
  entry.cancelled = true
  try {
    await entry.cancel()
  } catch {
    // ignore cancel transport errors
  }
  return { cancelled: true, message: '已发送终止查询指令' }
}

export function getActiveQueryThreadId(queryId: string): number | null {
  return activeQueries.get(queryId)?.threadId ?? null
}

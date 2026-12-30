import type { FastifyInstance } from 'fastify'
import { env } from '../../config/env.js'
import { decryptSecret } from '../../lib/crypto.js'
import { prisma as defaultPrisma } from '../../lib/prisma.js'
import { runWithConcurrency, YunxiaoApiError } from './client.js'
import {
  ACTIVE_YUNXIAO_USERS_KEY,
  removeActiveYunxiaoUser,
  touchActiveYunxiaoUser,
  yunxiaoStore,
  type YunxiaoCacheBackend
} from './cache-store.js'
import { lookupVisibleGroupNames } from './group-names.js'
import {
  syncUserFlowCatalogIncremental,
  syncUserFlowRunsIncremental
} from './flow-snapshot.js'
import { syncUserCodeupIncremental } from './codeup-snapshot.js'
import { getEnterpriseConfig, resolveOrgAccountNamesFast } from './routes.js'

export { removeActiveYunxiaoUser, touchActiveYunxiaoUser }

const USER_SYNC_CONCURRENCY = 2

export interface ActiveUserSyncBinding {
  userId: number
  apiBaseUrl: string
  orgId: string
  token: string
  yunxiaoUserId: string | null
  yunxiaoName: string | null
}

export interface YunxiaoSyncCycleDeps {
  store?: YunxiaoCacheBackend
  now?: () => number
  activeWindowMs?: number
  runsIntervalMs?: number
  catalogIntervalMs?: number
  loadBindings?: (userIds: number[]) => Promise<ActiveUserSyncBinding[]>
  lookupGroupNames?: typeof lookupVisibleGroupNames
  resolveAccountNames?: (
    ctx: Pick<ActiveUserSyncBinding, 'apiBaseUrl' | 'orgId' | 'token'>,
    accountIds: Array<string | null | undefined>
  ) => Promise<Map<string, string>>
  logger?: { info?: (...args: unknown[]) => void; warn?: (...args: unknown[]) => void }
}

async function defaultLoadBindings(userIds: number[]): Promise<ActiveUserSyncBinding[]> {
  if (userIds.length === 0) return []
  const [config, rows] = await Promise.all([
    getEnterpriseConfig(),
    defaultPrisma.userYunxiaoBinding.findMany({
      where: {
        userId: { in: userIds },
        user: { isActive: true }
      },
      select: {
        userId: true,
        orgId: true,
        tokenEncrypted: true,
        yunxiaoUserId: true,
        yunxiaoName: true
      }
    })
  ])

  const bindings: ActiveUserSyncBinding[] = []
  for (const row of rows) {
    try {
      const token = decryptSecret(row.tokenEncrypted)
      bindings.push({
        userId: row.userId,
        apiBaseUrl: config.apiBaseUrl,
        orgId: row.orgId || config.defaultOrgId,
        token,
        yunxiaoUserId: row.yunxiaoUserId,
        yunxiaoName: row.yunxiaoName
      })
    } catch {
      // 令牌解密失败时跳过，交由用户下次界面交互重新绑定
    }
  }
  return bindings
}

async function collectActiveBindings(
  store: YunxiaoCacheBackend,
  nowTs: number,
  activeWindowMs: number,
  loadBindings: (userIds: number[]) => Promise<ActiveUserSyncBinding[]>
): Promise<ActiveUserSyncBinding[]> {
  const cutoff = nowTs - activeWindowMs
  await store.zremRangeByScore(ACTIVE_YUNXIAO_USERS_KEY, Number.NEGATIVE_INFINITY, cutoff - 1).catch(() => {})
  const rawIds = await store.zrangeByScore(ACTIVE_YUNXIAO_USERS_KEY, cutoff, Number.POSITIVE_INFINITY)
  const userIds = Array.from(
    new Set(rawIds.map((s) => Number(s)).filter((n) => Number.isInteger(n) && n > 0))
  )
  if (userIds.length === 0) return []
  return loadBindings(userIds)
}

function isRevoked(err: unknown): boolean {
  return (
    err instanceof YunxiaoApiError &&
    (err.code === 'YUNXIAO_AUTH_FAILED' || err.code === 'YUNXIAO_FORBIDDEN')
  )
}

/**
 * 定时任务 1（默认每 60 秒）：针对近期活跃用户增量检测云效流水线运行态变更并原子热写 Redis。
 */
export async function runYunxiaoRunsSyncCycle(
  deps: YunxiaoSyncCycleDeps = {}
): Promise<{ locked: boolean; activeUsers: number; syncedUsers: number; updatedPipelines: number }> {
  const store = deps.store ?? yunxiaoStore
  const now = deps.now ?? (() => Date.now())
  const activeWindowMs = deps.activeWindowMs ?? env.YUNXIAO_SYNC_ACTIVE_WINDOW_MS
  const lockTtlMs = Math.max(25_000, (deps.runsIntervalMs ?? env.YUNXIAO_SYNC_RUNS_INTERVAL_MS) - 5_000)

  const release = await store.acquireLock('lock:sync:runs', lockTtlMs)
  if (!release) {
    return { locked: false, activeUsers: 0, syncedUsers: 0, updatedPipelines: 0 }
  }

  try {
    const loadBindings = deps.loadBindings ?? defaultLoadBindings
    const bindings = await collectActiveBindings(store, now(), activeWindowMs, loadBindings)
    let syncedUsers = 0
    let updatedPipelines = 0

    await runWithConcurrency(bindings, USER_SYNC_CONCURRENCY, async (binding) => {
      try {
        const res = await syncUserFlowRunsIncremental(binding, {
          store,
          now,
          lookupGroupNames: deps.lookupGroupNames ?? lookupVisibleGroupNames,
          resolveAccountNames: (ids) =>
            (deps.resolveAccountNames ?? resolveOrgAccountNamesFast)(binding, ids)
        })
        if (!res.skipped) {
          syncedUsers++
          updatedPipelines += res.changedCount
        }
      } catch (err) {
        if (isRevoked(err)) {
          await removeActiveYunxiaoUser(binding.userId, store)
          return
        }
        const msg = err instanceof Error ? err.message : String(err)
        deps.logger?.warn?.(`[YunxiaoSync] 用户 #${binding.userId} 流水线运行态增量同步失败: ${msg}`)
      }
    })

    return {
      locked: true,
      activeUsers: bindings.length,
      syncedUsers,
      updatedPipelines
    }
  } finally {
    await release()
  }
}

/**
 * 定时任务 2（默认每 5 分钟）：针对近期活跃用户检测流水线目录及代码库增删改并原子热更新 Redis。
 */
export async function runYunxiaoCatalogSyncCycle(
  deps: YunxiaoSyncCycleDeps = {}
): Promise<{
  locked: boolean
  activeUsers: number
  flowChangedUsers: number
  codeupChangedUsers: number
}> {
  const store = deps.store ?? yunxiaoStore
  const now = deps.now ?? (() => Date.now())
  const activeWindowMs = deps.activeWindowMs ?? env.YUNXIAO_SYNC_ACTIVE_WINDOW_MS
  const lockTtlMs = Math.max(
    45_000,
    (deps.catalogIntervalMs ?? env.YUNXIAO_SYNC_CATALOG_INTERVAL_MS) - 10_000
  )

  const release = await store.acquireLock('lock:sync:catalog', lockTtlMs)
  if (!release) {
    return { locked: false, activeUsers: 0, flowChangedUsers: 0, codeupChangedUsers: 0 }
  }

  try {
    const loadBindings = deps.loadBindings ?? defaultLoadBindings
    const bindings = await collectActiveBindings(store, now(), activeWindowMs, loadBindings)
    let flowChangedUsers = 0
    let codeupChangedUsers = 0

    await runWithConcurrency(bindings, USER_SYNC_CONCURRENCY, async (binding) => {
      try {
        const flowRes = await syncUserFlowCatalogIncremental(binding, {
          store,
          now,
          lookupGroupNames: deps.lookupGroupNames ?? lookupVisibleGroupNames,
          resolveAccountNames: (ids) =>
            (deps.resolveAccountNames ?? resolveOrgAccountNamesFast)(binding, ids)
        })
        if (flowRes.changed) flowChangedUsers++
      } catch (err) {
        if (isRevoked(err)) {
          await removeActiveYunxiaoUser(binding.userId, store)
          return
        }
        const msg = err instanceof Error ? err.message : String(err)
        deps.logger?.warn?.(`[YunxiaoSync] 用户 #${binding.userId} 流水线目录同步失败: ${msg}`)
      }

      try {
        const codeupRes = await syncUserCodeupIncremental(binding, { store, now })
        if (codeupRes.changed) codeupChangedUsers++
      } catch (err) {
        if (isRevoked(err)) {
          await removeActiveYunxiaoUser(binding.userId, store)
          return
        }
        const msg = err instanceof Error ? err.message : String(err)
        deps.logger?.warn?.(`[YunxiaoSync] 用户 #${binding.userId} 代码库增量同步失败: ${msg}`)
      }
    })

    return {
      locked: true,
      activeUsers: bindings.length,
      flowChangedUsers,
      codeupChangedUsers
    }
  } finally {
    await release()
  }
}

export function registerYunxiaoSyncScheduler(app: FastifyInstance): void {
  if (!env.YUNXIAO_SYNC_ENABLED) return

  let runsTimer: NodeJS.Timeout | null = null
  let catalogTimer: NodeJS.Timeout | null = null
  let runsBusy = false
  let catalogBusy = false

  const logger = {
    info: (msg: unknown) => app.log.info(String(msg)),
    warn: (msg: unknown) => app.log.warn(String(msg))
  }

  const tickRuns = async () => {
    if (runsBusy) return
    runsBusy = true
    try {
      await runYunxiaoRunsSyncCycle({ logger })
    } catch (err) {
      app.log.warn({ err }, '云效流水线运行态后台增量同步异常')
    } finally {
      runsBusy = false
    }
  }

  const tickCatalog = async () => {
    if (catalogBusy) return
    catalogBusy = true
    try {
      await runYunxiaoCatalogSyncCycle({ logger })
    } catch (err) {
      app.log.warn({ err }, '云效目录与代码库后台增量同步异常')
    } finally {
      catalogBusy = false
    }
  }

  app.addHook('onReady', async () => {
    runsTimer = setInterval(() => {
      void tickRuns()
    }, env.YUNXIAO_SYNC_RUNS_INTERVAL_MS)
    runsTimer.unref()

    catalogTimer = setInterval(() => {
      void tickCatalog()
    }, env.YUNXIAO_SYNC_CATALOG_INTERVAL_MS)
    catalogTimer.unref()

    app.log.info(
      `[YunxiaoSync] 已启动后台增量同步（运行态 ${Math.round(env.YUNXIAO_SYNC_RUNS_INTERVAL_MS / 1000)}s / 目录与代码库 ${Math.round(env.YUNXIAO_SYNC_CATALOG_INTERVAL_MS / 1000)}s / 活跃窗口 ${Math.round(env.YUNXIAO_SYNC_ACTIVE_WINDOW_MS / 60000)}m）`
    )
  })

  app.addHook('onClose', async () => {
    if (runsTimer) clearInterval(runsTimer)
    if (catalogTimer) clearInterval(catalogTimer)
  })
}

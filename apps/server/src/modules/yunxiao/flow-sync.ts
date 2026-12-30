import { env } from '../../config/env.js'
import { readVisiblePipelines } from './client.js'
import { buildYunxiaoScopeKey } from './cache.js'
import { getYunxiaoScopeVersion, yunxiaoStore } from './cache-store.js'
import { isActivePipelineStatus, type RecentPipelineContext } from './recent-pipelines.js'
import {
  buildFlowCatalog,
  CLOCK_SKEW_BUFFER_MS,
  DAY_MS,
  fetchLatestRunsIntoStore,
  flowKey,
  handleFlowRevocationIfNeeded,
  patchFlowMeta,
  readFlowMeta,
  type CachedLatestRunEntry,
  type FlowCatalogSnapshot,
  type FlowSnapshotDeps
} from './flow-catalog.js'

const RUN_PROBE_OVERLAP_MS = 2 * 60_000

/**
 * 后台快频增量探针（默认每 60 秒）：
 * 仅发 1 次带时间窗的 ListPipelines 检测是否有近期运行的流水线；
 * 无变化直接跳过；有变化仅对受影响的少数条目拉取 latestRun 并原子热写 Redis，绝不清空缓存。
 */
export async function syncUserFlowRunsIncremental(
  ctx: RecentPipelineContext,
  deps: FlowSnapshotDeps = {}
): Promise<{ skipped: boolean; changedCount: number; catalogRefreshed: boolean }> {
  const store = deps.store ?? yunxiaoStore
  const ttlMs = deps.cacheTtlMs ?? env.YUNXIAO_CACHE_TTL_MS
  const now = deps.now ?? (() => Date.now())
  const scope = buildYunxiaoScopeKey(ctx.apiBaseUrl, ctx.orgId, ctx.token)

  const [meta, catalog] = await Promise.all([
    readFlowMeta(scope, store),
    store.getJson<FlowCatalogSnapshot>(flowKey(scope, 'catalog'))
  ])
  if (!meta && !catalog) {
    return { skipped: true, changedCount: 0, catalogRefreshed: false }
  }

  const startVer = await getYunxiaoScopeVersion(scope, store)
  const nowTs = now()
  const baseSince = meta?.runsSyncedAt
    ? meta.runsSyncedAt - RUN_PROBE_OVERLAP_MS
    : nowTs - 10 * 60_000
  const executeStartTime = Math.max(baseSince, nowTs - DAY_MS)
  const executeEndTime = nowTs + CLOCK_SKEW_BUFFER_MS

  try {
    const probed = await readVisiblePipelines(
      ctx.apiBaseUrl,
      ctx.token,
      ctx.orgId,
      { executeStartTime, executeEndTime },
      undefined,
      { maxPages: 3, skipGroupFill: true }
    )

    const runsMap = await store.hgetallJson<CachedLatestRunEntry>(flowKey(scope, 'latest-runs'))
    const targetIds = new Set<string>()
    for (const p of probed.items) {
      targetIds.add(p.id)
    }
    for (const [id, entry] of Object.entries(runsMap)) {
      if (isActivePipelineStatus(entry.run?.status)) {
        targetIds.add(id)
      }
    }

    if (targetIds.size === 0) {
      if ((await getYunxiaoScopeVersion(scope, store)) === startVer) {
        await patchFlowMeta(scope, { runsSyncedAt: nowTs, runsCheckedAt: nowTs }, store, ttlMs)
      }
      return { skipped: false, changedCount: 0, catalogRefreshed: false }
    }

    const idsToFetch = Array.from(targetIds).slice(0, 50)
    await fetchLatestRunsIntoStore(ctx, scope, idsToFetch, deps, {
      store,
      ttlMs,
      now,
      startVer
    })

    if ((await getYunxiaoScopeVersion(scope, store)) === startVer) {
      await patchFlowMeta(scope, { runsSyncedAt: nowTs, runsCheckedAt: nowTs }, store, ttlMs)
    }

    let catalogRefreshed = false
    if (catalog) {
      const knownIds = new Set(catalog.pipelines.map((p) => p.id))
      const hasNewPipeline = probed.items.some((p) => !knownIds.has(p.id))
      if (hasNewPipeline) {
        await syncUserFlowCatalogIncremental(ctx, deps)
        catalogRefreshed = true
      }
    }

    return { skipped: false, changedCount: idsToFetch.length, catalogRefreshed }
  } catch (err) {
    return handleFlowRevocationIfNeeded(err, scope, store)
  }
}

/**
 * 后台慢频目录结构探针（默认每 5 分钟）：
 * 仅对已存在 `flow:catalog` 缓存的活跃用户比对可见流水线增删改名与分组变动；
 * 有变化则原子替换快照并清理已删除流水线的残留字段，绝不删除缓存制造冷穿透。
 */
export async function syncUserFlowCatalogIncremental(
  ctx: RecentPipelineContext,
  deps: FlowSnapshotDeps = {}
): Promise<{ skipped: boolean; changed: boolean; addedCount: number; removedCount: number }> {
  const store = deps.store ?? yunxiaoStore
  const ttlMs = deps.cacheTtlMs ?? env.YUNXIAO_CACHE_TTL_MS
  const now = deps.now ?? (() => Date.now())
  const scope = buildYunxiaoScopeKey(ctx.apiBaseUrl, ctx.orgId, ctx.token)

  const prevCatalog = await store.getJson<FlowCatalogSnapshot>(flowKey(scope, 'catalog'))
  if (!prevCatalog) {
    return { skipped: true, changed: false, addedCount: 0, removedCount: 0 }
  }

  const startVer = await getYunxiaoScopeVersion(scope, store)
  const nextCatalog = await buildFlowCatalog(ctx, scope, deps, {
    forceRefresh: false,
    rotateStaleGroupMap: true
  })

  const changed = nextCatalog.fingerprint !== prevCatalog.fingerprint
  if (!changed) {
    return { skipped: false, changed: false, addedCount: 0, removedCount: 0 }
  }

  const prevIds = new Set(prevCatalog.pipelines.map((p) => p.id))
  const nextIds = new Set(nextCatalog.pipelines.map((p) => p.id))
  const removedIds = Array.from(prevIds).filter((id) => !nextIds.has(id))
  const addedIds = Array.from(nextIds).filter((id) => !prevIds.has(id))

  if ((await getYunxiaoScopeVersion(scope, store)) === startVer) {
    if (removedIds.length > 0) {
      await store.hdel(flowKey(scope, 'latest-runs'), ...removedIds).catch(() => {})
      await store.hdel(flowKey(scope, 'group-map'), ...removedIds).catch(() => {})
    }
    if (addedIds.length > 0) {
      await fetchLatestRunsIntoStore(ctx, scope, addedIds.slice(0, 30), deps, {
        store,
        ttlMs,
        now,
        startVer
      }).catch(() => {})
    }
  }

  return {
    skipped: false,
    changed: true,
    addedCount: addedIds.length,
    removedCount: removedIds.length
  }
}

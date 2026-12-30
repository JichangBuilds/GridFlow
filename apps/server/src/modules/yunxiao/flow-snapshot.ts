import type {
  YunxiaoCacheMetaDTO,
  YunxiaoLatestRunsResponseDTO,
  YunxiaoPipelineDTO,
  YunxiaoPipelinesByIdsResponseDTO,
  YunxiaoRecentPipelinesResponseDTO,
  YunxiaoRecentWindowDays
} from '@proj-manager/shared'
import { env } from '../../config/env.js'
import { readVisiblePipelines } from './client.js'
import { buildYunxiaoScopeKey, computeYunxiaoFingerprint } from './cache.js'
import { getYunxiaoScopeVersion, yunxiaoStore } from './cache-store.js'
import {
  buildPipelineListFingerprint,
  enrichPipelinesMeta,
  isActivePipelineStatus,
  matchesMine,
  sortPipelinesByRecentExecution,
  type RecentPipelineContext
} from './recent-pipelines.js'
import {
  buildFlowCatalog,
  CLOCK_SKEW_BUFFER_MS,
  clonePipeline,
  DAY_MS,
  ensureFlowCatalog,
  fetchLatestRunsIntoStore,
  fillPipelineGroupsWithStore,
  flowKey,
  flowSingleflight,
  handleFlowRevocationIfNeeded,
  matchesKeyword,
  matchesStatusFilter,
  patchFlowMeta,
  readFlowMeta,
  type CachedLatestRunEntry,
  type FlowCatalogSnapshot,
  type FlowSnapshotDeps
} from './flow-catalog.js'

export {
  ensureFlowCatalog,
  getFlowPipelineDetailCached,
  getFlowPipelineGroupsCached,
  invalidateFlowCatalogAfterCreate,
  patchFlowAfterRunMutation,
  type FlowCatalogSnapshot,
  type FlowSnapshotDeps,
  type FlowSyncMeta
} from './flow-catalog.js'
export { syncUserFlowCatalogIncremental, syncUserFlowRunsIncremental } from './flow-sync.js'

const MAX_RECENT_SCAN = 90
const MAX_BY_IDS = 50
const MAX_LATEST_RUN_IDS = 20
const MAX_STATUS_BACKFILL = 60
const RECENT_BOOT_FALLBACK_TTL_MS = 5 * 60_000

interface RecentBootFallbackSnapshot {
  items: YunxiaoPipelineDTO[]
  actualWindowDays: YunxiaoRecentWindowDays
  fallbackApplied: boolean
  truncated: boolean
  syncedAt: number
}

/**
 * 获取「全部流水线 / 指定分组」列表：
 * 基于 Redis `flow:catalog` 本地过滤与分页，仅对当前页尚未缓存过 `latestRun` 的条目补拉一次并落库。
 */
export async function listFlowPipelinesCached(
  ctx: RecentPipelineContext,
  params: {
    groupId?: number
    pipelineName?: string
    statusList?: string
    page?: number
    perPage?: number
    refresh?: boolean
  } = {},
  deps: FlowSnapshotDeps = {}
): Promise<{
  items: YunxiaoPipelineDTO[]
  total: number
  page: number
  perPage: number
  cache: YunxiaoCacheMetaDTO
}> {
  const store = deps.store ?? yunxiaoStore
  const ttlMs = deps.cacheTtlMs ?? env.YUNXIAO_CACHE_TTL_MS
  const now = deps.now ?? (() => Date.now())
  const scope = buildYunxiaoScopeKey(ctx.apiBaseUrl, ctx.orgId, ctx.token)
  const page = Math.max(1, Math.floor(params.page ?? 1))
  const perPage = Math.min(30, Math.max(1, Math.floor(params.perPage ?? 20)))
  const forceRefresh = Boolean(params.refresh)

  const { catalog, hit: catalogHit } = await ensureFlowCatalog(ctx, { forceRefresh }, deps)
  const baseMatched = catalog.pipelines.filter((p) => {
    if (params.groupId !== undefined && p.groupId !== params.groupId) return false
    return matchesKeyword(p, params.pipelineName)
  })

  const runsKey = flowKey(scope, 'latest-runs')
  let allHit = catalogHit
  let pageItems: YunxiaoPipelineDTO[] = []
  let total = baseMatched.length
  let safePage = page

  if (!params.statusList) {
    const totalPages = Math.max(1, Math.ceil(total / perPage))
    safePage = Math.min(page, totalPages)
    const slice = baseMatched.slice((safePage - 1) * perPage, safePage * perPage).map(clonePipeline)

    const cachedRuns = forceRefresh
      ? ({} as Record<string, CachedLatestRunEntry | null>)
      : await store.hmgetJson<CachedLatestRunEntry>(
          runsKey,
          slice.map((p) => p.id)
        )

    const missingRunIds: string[] = []
    for (const p of slice) {
      const entry = cachedRuns[p.id]
      if (entry) {
        p.latestRun = entry.run ? { ...entry.run } : null
      } else {
        missingRunIds.push(p.id)
      }
    }

    if (missingRunIds.length > 0) {
      allHit = false
      const fetched = await fetchLatestRunsIntoStore(ctx, scope, missingRunIds, deps, {
        store,
        ttlMs,
        now
      })
      for (const p of slice) {
        if (p.id in fetched) {
          p.latestRun = fetched[p.id] ? { ...fetched[p.id]! } : null
        }
      }
    }
    pageItems = slice
  } else {
    const cachedAllRuns = forceRefresh
      ? ({} as Record<string, CachedLatestRunEntry>)
      : await store.hgetallJson<CachedLatestRunEntry>(runsKey)

    const missingRunIds = baseMatched
      .filter((p) => !(p.id in cachedAllRuns))
      .slice(0, MAX_STATUS_BACKFILL)
      .map((p) => p.id)

    if (missingRunIds.length > 0) {
      allHit = false
      const fetched = await fetchLatestRunsIntoStore(ctx, scope, missingRunIds, deps, {
        store,
        ttlMs,
        now
      })
      const fetchedAt = now()
      for (const [id, run] of Object.entries(fetched)) {
        cachedAllRuns[id] = { run, fetchedAt }
      }
    }

    const statusFiltered = baseMatched
      .map((p) => {
        const cloned = clonePipeline(p)
        const entry = cachedAllRuns[p.id]
        cloned.latestRun = entry?.run ? { ...entry.run } : null
        return cloned
      })
      .filter((p) => matchesStatusFilter(p.latestRun?.status, params.statusList))

    total = statusFiltered.length
    const totalPages = Math.max(1, Math.ceil(total / perPage))
    safePage = Math.min(page, totalPages)
    pageItems = statusFiltered.slice((safePage - 1) * perPage, safePage * perPage)
  }

  const meta = await readFlowMeta(scope, store)
  const syncedAt = Math.max(catalog.syncedAt, meta?.runsSyncedAt ?? 0) || now()
  const fingerprint = computeYunxiaoFingerprint({
    total,
    page: safePage,
    perPage,
    list: buildPipelineListFingerprint(pageItems)
  })

  return {
    items: pageItems,
    total,
    page: safePage,
    perPage,
    cache: {
      hit: allHit,
      stale: false,
      syncedAt,
      fingerprint
    }
  }
}

/**
 * 获取「最近执行」视图：
 * - 命中 Redis 快照（catalog + latest-runs 已覆盖当前时间窗）：完全本地计算，毫秒级返回；
 * - 首次冷启动或手动强刷：仅对窗口内活跃的少数流水线查运行记录并写入 Redis，不阻塞等待全量目录。
 */
export async function listRecentFlowPipelinesCached(
  ctx: RecentPipelineContext,
  params: {
    windowDays?: YunxiaoRecentWindowDays
    pipelineName?: string
    statusList?: string
    mineOnly?: boolean
    page?: number
    perPage?: number
    refresh?: boolean
  } = {},
  deps: FlowSnapshotDeps = {}
): Promise<YunxiaoRecentPipelinesResponseDTO> {
  const store = deps.store ?? yunxiaoStore
  const now = deps.now ?? (() => Date.now())
  const scope = buildYunxiaoScopeKey(ctx.apiBaseUrl, ctx.orgId, ctx.token)
  const windowDays: YunxiaoRecentWindowDays = params.windowDays ?? 1
  const page = Math.max(1, Math.floor(params.page ?? 1))
  const perPage = Math.min(30, Math.max(1, Math.floor(params.perPage ?? 20)))
  const forceRefresh = Boolean(params.refresh)

  const [catalog, meta] = await Promise.all([
    store.getJson<FlowCatalogSnapshot>(flowKey(scope, 'catalog')),
    readFlowMeta(scope, store)
  ])

  const canServeFromRedis =
    !forceRefresh &&
    Boolean(catalog) &&
    Boolean(meta && meta.runsWindowDaysBootstrapped >= windowDays && meta.runsSyncedAt > 0)

  if (canServeFromRedis && catalog && meta) {
    const runsMap = await store.hgetallJson<CachedLatestRunEntry>(flowKey(scope, 'latest-runs'))
    const nowTs = now()
    let actualWindowDays: YunxiaoRecentWindowDays = windowDays
    let fallbackApplied = false

    const assembleWindow = (days: YunxiaoRecentWindowDays) => {
      const cutoffMs = nowTs - days * DAY_MS
      const out: YunxiaoPipelineDTO[] = []
      for (const base of catalog.pipelines) {
        const run = runsMap[base.id]?.run ?? null
        if (!run) continue
        if (!isActivePipelineStatus(run.status)) {
          const refTs = run.startTime ?? run.endTime ?? 0
          if (refTs < cutoffMs) continue
        }
        const p = clonePipeline(base)
        p.latestRun = { ...run }
        out.push(p)
      }
      return sortPipelinesByRecentExecution(out)
    }

    let windowItems = assembleWindow(windowDays)
    if (
      windowDays === 7 &&
      windowItems.length === 0 &&
      !params.pipelineName?.trim() &&
      !params.statusList?.trim()
    ) {
      if (meta.runsWindowDaysBootstrapped >= 30) {
        const widened = assembleWindow(30)
        if (widened.length > 0) {
          windowItems = widened
          actualWindowDays = 30
          fallbackApplied = true
        }
      } else {
        return bootstrapRecentWindow(ctx, scope, { ...params, windowDays: 7, page, perPage }, deps)
      }
    }

    return shapeRecentResponse(
      ctx,
      windowItems,
      {
        windowDays,
        actualWindowDays,
        fallbackApplied,
        truncated: false,
        mineOnly: Boolean(params.mineOnly),
        pipelineName: params.pipelineName,
        statusList: params.statusList,
        page,
        perPage
      },
      { hit: true, syncedAt: Math.max(meta.runsSyncedAt, catalog.syncedAt) }
    )
  }

  // 冷启动全量 catalog 尚未构建完成前的短窗口兜底：允许立即切换「仅看我触发」与翻页，零重复回源
  if (!forceRefresh) {
    const bootSnap = await store.getJson<RecentBootFallbackSnapshot>(
      flowKey(scope, `recent-boot:${windowDays}`)
    )
    if (bootSnap) {
      return shapeRecentResponse(
        ctx,
        bootSnap.items,
        {
          windowDays,
          actualWindowDays: bootSnap.actualWindowDays,
          fallbackApplied: bootSnap.fallbackApplied,
          truncated: bootSnap.truncated,
          mineOnly: Boolean(params.mineOnly),
          pipelineName: params.pipelineName,
          statusList: params.statusList,
          page,
          perPage
        },
        { hit: true, syncedAt: bootSnap.syncedAt }
      )
    }
  }

  return bootstrapRecentWindow(ctx, scope, { ...params, windowDays, page, perPage }, deps)
}

async function bootstrapRecentWindow(
  ctx: RecentPipelineContext,
  scope: string,
  params: {
    windowDays: YunxiaoRecentWindowDays
    pipelineName?: string
    statusList?: string
    mineOnly?: boolean
    page: number
    perPage: number
    refresh?: boolean
  },
  deps: FlowSnapshotDeps
): Promise<YunxiaoRecentPipelinesResponseDTO> {
  const store = deps.store ?? yunxiaoStore
  const ttlMs = deps.cacheTtlMs ?? env.YUNXIAO_CACHE_TTL_MS
  const now = deps.now ?? (() => Date.now())
  const startVer = await getYunxiaoScopeVersion(scope, store)

  const flightKey = `flow:recent-boot:${scope}:${params.windowDays}:${params.refresh ? 'force' : 'boot'}:${startVer}`
  const bootstrapped = await flowSingleflight(flightKey, async () => {
    try {
      const nowTs = now()
      const executeEndTime = nowTs + CLOCK_SKEW_BUFFER_MS
      let actualWindowDays: YunxiaoRecentWindowDays = params.windowDays
      let fallbackApplied = false

      const statusIncludesRunning = Boolean(
        params.statusList && /(RUNNING|WAITING)/i.test(params.statusList)
      )
      const initialStart =
        statusIncludesRunning && params.windowDays < 7
          ? nowTs - 7 * DAY_MS
          : nowTs - params.windowDays * DAY_MS

      let visible = await readVisiblePipelines(
        ctx.apiBaseUrl,
        ctx.token,
        ctx.orgId,
        { executeStartTime: initialStart, executeEndTime },
        undefined,
        { maxPages: 3, skipGroupFill: true }
      )

      if (params.windowDays === 7 && visible.items.length === 0) {
        const widened = await readVisiblePipelines(
          ctx.apiBaseUrl,
          ctx.token,
          ctx.orgId,
          { executeStartTime: nowTs - 30 * DAY_MS, executeEndTime },
          undefined,
          { maxPages: 3, skipGroupFill: true }
        )
        if (widened.items.length > 0) {
          visible = widened
          actualWindowDays = 30
          fallbackApplied = true
        }
      }

      const truncated = visible.items.length > MAX_RECENT_SCAN
      const candidates = visible.items.slice(0, MAX_RECENT_SCAN).map(clonePipeline)

      await fillPipelineGroupsWithStore(ctx, scope, candidates, {
        store,
        ttlMs,
        now,
        forceRefresh: Boolean(params.refresh)
      })

      // 强刷时顺带把 Redis 中仍标记运行中的旧条目一起校验，避免幽灵 RUNNING 状态残留
      const candidateIdSet = new Set(candidates.map((c) => c.id))
      const extraActiveIds: string[] = []
      if (params.refresh) {
        const existingRuns = await store.hgetallJson<CachedLatestRunEntry>(
          flowKey(scope, 'latest-runs')
        )
        for (const [id, entry] of Object.entries(existingRuns)) {
          if (!candidateIdSet.has(id) && isActivePipelineStatus(entry.run?.status)) {
            extraActiveIds.push(id)
          }
        }
      }

      const runMap = await fetchLatestRunsIntoStore(
        ctx,
        scope,
        [...candidates.map((c) => c.id), ...extraActiveIds],
        deps,
        { store, ttlMs, now, startVer }
      )

      for (const p of candidates) {
        p.latestRun = runMap[p.id] ? { ...runMap[p.id]! } : null
      }

      const cutoffMs = nowTs - actualWindowDays * DAY_MS
      const executed = candidates.filter((p) => {
        const run = p.latestRun
        if (!run) return false
        if (isActivePipelineStatus(run.status)) return true
        const refTs = run.startTime ?? run.endTime ?? 0
        return refTs >= cutoffMs
      })

      await enrichPipelinesMeta(ctx, executed, {
        lookupGroupNames: deps.lookupGroupNames
      })
      const sorted = sortPipelinesByRecentExecution(executed)
      const syncedAt = now()

      if ((await getYunxiaoScopeVersion(scope, store)) === startVer) {
        await patchFlowMeta(
          scope,
          {
            runsSyncedAt: syncedAt,
            runsCheckedAt: syncedAt,
            runsWindowDaysBootstrapped: actualWindowDays
          },
          store,
          ttlMs
        )
        await store
          .setJson<RecentBootFallbackSnapshot>(
            flowKey(scope, `recent-boot:${params.windowDays}`),
            {
              items: sorted,
              actualWindowDays,
              fallbackApplied,
              truncated,
              syncedAt
            },
            RECENT_BOOT_FALLBACK_TTL_MS
          )
          .catch(() => {})
      }

      const existingCatalog = await store.getJson<FlowCatalogSnapshot>(flowKey(scope, 'catalog'))
      if (!existingCatalog) {
        void buildFlowCatalog(ctx, scope, deps).catch(() => {})
      }

      return {
        items: sorted,
        actualWindowDays,
        fallbackApplied,
        truncated,
        syncedAt
      }
    } catch (err) {
      return handleFlowRevocationIfNeeded(err, scope, store)
    }
  })

  return shapeRecentResponse(
    ctx,
    bootstrapped.items,
    {
      windowDays: params.windowDays,
      actualWindowDays: bootstrapped.actualWindowDays,
      fallbackApplied: bootstrapped.fallbackApplied,
      truncated: bootstrapped.truncated,
      mineOnly: Boolean(params.mineOnly),
      pipelineName: params.pipelineName,
      statusList: params.statusList,
      page: params.page,
      perPage: params.perPage
    },
    { hit: false, syncedAt: bootstrapped.syncedAt }
  )
}

function shapeRecentResponse(
  ctx: RecentPipelineContext,
  windowItems: YunxiaoPipelineDTO[],
  opts: {
    windowDays: YunxiaoRecentWindowDays
    actualWindowDays: YunxiaoRecentWindowDays
    fallbackApplied: boolean
    truncated: boolean
    mineOnly: boolean
    pipelineName?: string
    statusList?: string
    page: number
    perPage: number
  },
  cacheInfo: { hit: boolean; syncedAt: number }
): YunxiaoRecentPipelinesResponseDTO {
  const filtered = windowItems.filter((p) => {
    if (opts.mineOnly && !matchesMine(ctx, p)) return false
    if (!matchesKeyword(p, opts.pipelineName)) return false
    if (!matchesStatusFilter(p.latestRun?.status, opts.statusList)) return false
    return true
  })

  const total = filtered.length
  const totalPages = Math.max(1, Math.ceil(total / opts.perPage))
  const safePage = Math.min(opts.page, totalPages)
  const startIdx = (safePage - 1) * opts.perPage
  const pageItems = filtered.slice(startIdx, startIdx + opts.perPage)
  const runningCount = filtered.filter((p) => isActivePipelineStatus(p.latestRun?.status)).length

  const fingerprint = computeYunxiaoFingerprint({
    total,
    page: safePage,
    perPage: opts.perPage,
    mineOnly: opts.mineOnly,
    list: buildPipelineListFingerprint(pageItems)
  })

  return {
    items: pageItems,
    total,
    page: safePage,
    perPage: opts.perPage,
    windowDays: opts.windowDays,
    actualWindowDays: opts.actualWindowDays,
    fallbackApplied: opts.fallbackApplied,
    truncated: opts.truncated,
    runningCount,
    cache: {
      hit: cacheInfo.hit,
      stale: false,
      syncedAt: cacheInfo.syncedAt,
      fingerprint
    }
  }
}

/**
 * 获取「常用置顶」列表：复用 Redis `flow:catalog` 与 `flow:latest-runs`。
 */
export async function listFlowPipelinesByIdsCached(
  ctx: RecentPipelineContext,
  params: {
    ids: string[]
    pipelineName?: string
    statusList?: string
    page?: number
    perPage?: number
    refresh?: boolean
  },
  deps: FlowSnapshotDeps = {}
): Promise<YunxiaoPipelinesByIdsResponseDTO> {
  const store = deps.store ?? yunxiaoStore
  const ttlMs = deps.cacheTtlMs ?? env.YUNXIAO_CACHE_TTL_MS
  const now = deps.now ?? (() => Date.now())
  const page = Math.max(1, Math.floor(params.page ?? 1))
  const perPage = Math.min(50, Math.max(1, Math.floor(params.perPage ?? 20)))
  const normalizedIds = Array.from(
    new Set(params.ids.map((id) => id.trim()).filter((id) => id.length > 0))
  ).slice(0, MAX_BY_IDS)

  if (normalizedIds.length === 0) {
    return {
      items: [],
      total: 0,
      page: 1,
      perPage,
      missingIds: [],
      cache: { hit: true, stale: false, syncedAt: now(), fingerprint: 'empty' }
    }
  }

  const scope = buildYunxiaoScopeKey(ctx.apiBaseUrl, ctx.orgId, ctx.token)
  const forceRefresh = Boolean(params.refresh)
  const { catalog, hit: catalogHit } = await ensureFlowCatalog(ctx, { forceRefresh }, deps)

  const catalogMap = new Map(catalog.pipelines.map((p) => [p.id, p]))
  const matched: YunxiaoPipelineDTO[] = []
  const missingIds: string[] = []
  for (const id of normalizedIds) {
    const found = catalogMap.get(id)
    if (found) matched.push(clonePipeline(found))
    else missingIds.push(id)
  }

  const nameFiltered = matched.filter((p) => matchesKeyword(p, params.pipelineName))
  const runsKey = flowKey(scope, 'latest-runs')
  const cachedRuns = forceRefresh
    ? ({} as Record<string, CachedLatestRunEntry | null>)
    : await store.hmgetJson<CachedLatestRunEntry>(
        runsKey,
        nameFiltered.map((p) => p.id)
      )

  let allHit = catalogHit
  const needRunIds: string[] = []
  for (const p of nameFiltered) {
    const entry = cachedRuns[p.id]
    if (entry) {
      p.latestRun = entry.run ? { ...entry.run } : null
    } else {
      needRunIds.push(p.id)
    }
  }

  if (needRunIds.length > 0) {
    allHit = false
    const fetched = await fetchLatestRunsIntoStore(ctx, scope, needRunIds, deps, {
      store,
      ttlMs,
      now
    })
    for (const p of nameFiltered) {
      if (p.id in fetched) {
        p.latestRun = fetched[p.id] ? { ...fetched[p.id]! } : null
      }
    }
  }

  const finalItems = nameFiltered.filter((p) =>
    matchesStatusFilter(p.latestRun?.status, params.statusList)
  )
  const total = finalItems.length
  const totalPages = Math.max(1, Math.ceil(total / perPage))
  const safePage = Math.min(page, totalPages)
  const pageItems = finalItems.slice((safePage - 1) * perPage, safePage * perPage)
  const meta = await readFlowMeta(scope, store)
  const syncedAt = Math.max(catalog.syncedAt, meta?.runsSyncedAt ?? 0) || now()

  return {
    items: pageItems,
    total,
    page: safePage,
    perPage,
    missingIds,
    cache: {
      hit: allHit,
      stale: false,
      syncedAt,
      fingerprint: computeYunxiaoFingerprint({
        total,
        page: safePage,
        perPage,
        missingIds,
        list: buildPipelineListFingerprint(pageItems)
      })
    }
  }
}

/**
 * 运行中流水线增量轮询（前端 6 秒轮询调用）：
 * 直连云效拉取指定 1~20 条运行记录，并同步原子写入 Redis `flow:latest-runs`。
 */
export async function pollLatestFlowRunsAndPersist(
  ctx: RecentPipelineContext,
  ids: string[],
  deps: FlowSnapshotDeps = {}
): Promise<YunxiaoLatestRunsResponseDTO> {
  const store = deps.store ?? yunxiaoStore
  const ttlMs = deps.cacheTtlMs ?? env.YUNXIAO_CACHE_TTL_MS
  const now = deps.now ?? (() => Date.now())
  const normalizedIds = Array.from(
    new Set(ids.map((id) => id.trim()).filter((id) => id.length > 0))
  ).slice(0, MAX_LATEST_RUN_IDS)

  if (normalizedIds.length === 0) {
    return { items: {}, syncedAt: now() }
  }

  const scope = buildYunxiaoScopeKey(ctx.apiBaseUrl, ctx.orgId, ctx.token)
  const items = await fetchLatestRunsIntoStore(ctx, scope, normalizedIds, deps, {
    store,
    ttlMs,
    now
  })
  const syncedAt = now()
  await patchFlowMeta(scope, { runsSyncedAt: syncedAt, runsCheckedAt: syncedAt }, store, ttlMs)
  return { items, syncedAt }
}

import type {
  YunxiaoCacheMetaDTO,
  YunxiaoPipelineDetailDTO,
  YunxiaoPipelineDTO,
  YunxiaoPipelineGroupDTO,
  YunxiaoPipelineRunSummaryDTO
} from '@proj-manager/shared'
import { env } from '../../config/env.js'
import {
  getYunxiaoPipeline,
  listYunxiaoPipelineRuns,
  readVisiblePipelines,
  readYunxiaoGroupDirectory,
  runWithConcurrency,
  YunxiaoApiError
} from './client.js'
import { buildYunxiaoScopeKey, computeYunxiaoFingerprint } from './cache.js'
import {
  bumpYunxiaoScopeVersion,
  getYunxiaoScopeVersion,
  invalidateYunxiaoScopeStore,
  yunxiaoStore,
  type YunxiaoCacheBackend
} from './cache-store.js'
import { isActivePipelineStatus, type RecentPipelineContext } from './recent-pipelines.js'

export const DAY_MS = 86_400_000
export const CLOCK_SKEW_BUFFER_MS = 60_000
export const RUN_FETCH_CONCURRENCY = 8

const DETAIL_CACHE_TTL_MS = 3 * 60_000
const GROUP_MAP_STALE_REFRESH_MS = 2 * 60 * 60 * 1000
const GROUP_MAP_ROTATE_BATCH = 5

export interface FlowSnapshotDeps {
  store?: YunxiaoCacheBackend
  cacheTtlMs?: number
  now?: () => number
  lookupGroupNames?: (
    apiBaseUrl: string,
    orgId: string,
    ids: number[]
  ) => Promise<ReadonlyMap<number, string>>
  resolveAccountNames?: (
    accountIds: Array<string | null | undefined>
  ) => Promise<Map<string, string>>
}

interface CachedGroupMapping {
  groupId: number | null
  groupName: string | null
  cachedAt: number
}

export interface CachedLatestRunEntry {
  run: YunxiaoPipelineRunSummaryDTO | null
  fetchedAt: number
}

export interface FlowCatalogSnapshot {
  pipelines: YunxiaoPipelineDTO[]
  groups: YunxiaoPipelineGroupDTO[]
  syncedAt: number
  fingerprint: string
  version: number
}

export interface FlowSyncMeta {
  catalogSyncedAt: number
  catalogCheckedAt: number
  catalogFingerprint: string
  runsSyncedAt: number
  runsCheckedAt: number
  runsWindowDaysBootstrapped: number
}

export function flowKey(scope: string, suffix: string): string {
  return `u:${scope}:flow:${suffix}`
}

export function isFlowAuthRevokedError(err: unknown): boolean {
  return (
    err instanceof YunxiaoApiError &&
    (err.code === 'YUNXIAO_AUTH_FAILED' || err.code === 'YUNXIAO_FORBIDDEN')
  )
}

export function clonePipeline(p: YunxiaoPipelineDTO): YunxiaoPipelineDTO {
  return {
    ...p,
    latestRun: p.latestRun ? { ...p.latestRun } : null
  }
}

function pipelineGroupLabel(id: number, items: YunxiaoPipelineDTO[]): string {
  const words = items.map((p) => p.name.toLowerCase().split(/[-_./\s]+/).filter(Boolean))
  const common = words[0].filter(
    (word) =>
      !/^(frontend|backend|prod|pre|test|dev|staging)$/.test(word) &&
      words.every((parts) => parts.includes(word))
  )
  return `${common.join('-') || '分组'} #${id}`
}

export function matchesStatusFilter(
  status: string | null | undefined,
  statusList: string | undefined
): boolean {
  if (!statusList) return true
  const allowed = new Set(
    statusList
      .split(',')
      .map((s) => s.trim().toUpperCase())
      .filter(Boolean)
  )
  if (allowed.size === 0) return true
  const st = (status || '').toUpperCase()
  if (allowed.has(st)) return true
  if (allowed.has('RUNNING') && isActivePipelineStatus(st)) return true
  if (allowed.has('FAIL') && (st === 'FAILED' || st === 'ERROR')) return true
  if (allowed.has('SUCCESS') && st === 'FINISH') return true
  return false
}

export function matchesKeyword(p: YunxiaoPipelineDTO, pipelineName?: string): boolean {
  const kw = pipelineName?.trim().toLowerCase()
  if (!kw) return true
  return p.name.toLowerCase().includes(kw) || p.id.toLowerCase().includes(kw)
}

function computeCatalogFingerprint(
  pipelines: YunxiaoPipelineDTO[],
  groups: YunxiaoPipelineGroupDTO[]
): string {
  return computeYunxiaoFingerprint({
    pipelines: pipelines.map((p) => [p.id, p.name, p.groupId, p.groupName ?? null]),
    groups: groups.map((g) => [g.id, g.name, g.pipelineCount, g.derived])
  })
}

const inFlightTasks = new Map<string, Promise<unknown>>()

export function flowSingleflight<T>(key: string, fn: () => Promise<T>): Promise<T> {
  const existing = inFlightTasks.get(key) as Promise<T> | undefined
  if (existing) return existing
  const promise = fn().finally(() => {
    if (inFlightTasks.get(key) === promise) {
      inFlightTasks.delete(key)
    }
  })
  inFlightTasks.set(key, promise)
  return promise
}

export async function handleFlowRevocationIfNeeded(
  err: unknown,
  scope: string,
  store: YunxiaoCacheBackend
): Promise<never> {
  if (isFlowAuthRevokedError(err)) {
    await invalidateYunxiaoScopeStore(scope, undefined, store).catch(() => {})
  }
  throw err
}

/**
 * 利用 24h Redis Hash `flow:group-map` 补齐云效列表缺失的 groupId，
 * 避免原实现每 60 秒对全部流水线逐条请求详情造成的 N+1 风暴。
 * 严格按个人 PAT scope 隔离，详情拒绝访问（403）时不误归入未分组。
 */
export async function fillPipelineGroupsWithStore(
  ctx: RecentPipelineContext,
  scope: string,
  items: YunxiaoPipelineDTO[],
  options: {
    store: YunxiaoCacheBackend
    ttlMs: number
    now: () => number
    forceRefresh?: boolean
    rotateStale?: boolean
  }
): Promise<void> {
  if (items.length === 0) return
  const mapKey = flowKey(scope, 'group-map')
  const nowTs = options.now()

  const directUpdates: Record<string, CachedGroupMapping> = {}
  const missingItems: YunxiaoPipelineDTO[] = []

  for (const item of items) {
    if (item.groupId !== null) {
      directUpdates[item.id] = {
        groupId: item.groupId,
        groupName: item.groupName ?? null,
        cachedAt: nowTs
      }
    } else {
      missingItems.push(item)
    }
  }

  if (Object.keys(directUpdates).length > 0) {
    await options.store.hsetJson(mapKey, directUpdates, options.ttlMs).catch(() => {})
  }

  if (missingItems.length === 0) return

  const cachedMap = options.forceRefresh
    ? ({} as Record<string, CachedGroupMapping | null>)
    : await options.store.hmgetJson<CachedGroupMapping>(
        mapKey,
        missingItems.map((p) => p.id)
      )

  const needDetail: YunxiaoPipelineDTO[] = []
  let rotatedCount = 0

  for (const item of missingItems) {
    const cached = cachedMap[item.id]
    if (cached && cached.groupId !== undefined) {
      const isStaleForRotate =
        Boolean(options.rotateStale) &&
        rotatedCount < GROUP_MAP_ROTATE_BATCH &&
        nowTs - cached.cachedAt >= GROUP_MAP_STALE_REFRESH_MS
      if (!isStaleForRotate) {
        item.groupId = cached.groupId
        if (!item.groupName && cached.groupName) {
          item.groupName = cached.groupName
        }
        continue
      }
      rotatedCount++
    }
    needDetail.push(item)
  }

  if (needDetail.length === 0) return

  const fetchedUpdates: Record<string, CachedGroupMapping> = {}
  await runWithConcurrency(needDetail, RUN_FETCH_CONCURRENCY, async (item) => {
    try {
      const detail = await getYunxiaoPipeline(ctx.apiBaseUrl, ctx.token, ctx.orgId, item.id)
      const resolvedGroupId: number | null =
        detail.groupId === null || detail.groupId === undefined ? 0 : detail.groupId
      const resolvedGroupName = detail.groupName ?? item.groupName ?? null
      item.groupId = resolvedGroupId
      if (resolvedGroupName) item.groupName = resolvedGroupName
      fetchedUpdates[item.id] = {
        groupId: resolvedGroupId,
        groupName: resolvedGroupName,
        cachedAt: nowTs
      }
    } catch (err) {
      if (err instanceof YunxiaoApiError && err.code === 'YUNXIAO_AUTH_FAILED') {
        throw err
      }
      if (!(err instanceof YunxiaoApiError)) throw err
    }
  })

  if (Object.keys(fetchedUpdates).length > 0) {
    await options.store.hsetJson(mapKey, fetchedUpdates, options.ttlMs).catch(() => {})
  }
}

export async function fetchLatestRunsIntoStore(
  ctx: RecentPipelineContext,
  scope: string,
  pipelineIds: string[],
  deps: FlowSnapshotDeps,
  options: { store: YunxiaoCacheBackend; ttlMs: number; now: () => number; startVer?: number }
): Promise<Record<string, YunxiaoPipelineRunSummaryDTO | null>> {
  const uniqueIds = Array.from(new Set(pipelineIds.filter(Boolean)))
  const result: Record<string, YunxiaoPipelineRunSummaryDTO | null> = {}
  if (uniqueIds.length === 0) return result

  await runWithConcurrency(uniqueIds, RUN_FETCH_CONCURRENCY, async (pipelineId) => {
    try {
      const runRes = await listYunxiaoPipelineRuns(ctx.apiBaseUrl, ctx.token, ctx.orgId, pipelineId, {
        page: 1,
        perPage: 1
      })
      result[pipelineId] = runRes.items[0] || null
    } catch (err) {
      if (isFlowAuthRevokedError(err)) {
        await handleFlowRevocationIfNeeded(err, scope, options.store)
      }
      result[pipelineId] = null
    }
  })

  if (deps.resolveAccountNames) {
    const accountIds = Object.values(result)
      .map((r) => r?.creatorAccountId)
      .filter((id): id is string => Boolean(id))
    if (accountIds.length > 0) {
      const nameMap = await deps.resolveAccountNames(accountIds).catch(() => new Map<string, string>())
      for (const run of Object.values(result)) {
        if (run?.creatorAccountId) {
          run.creatorName = nameMap.get(run.creatorAccountId) || run.creatorName || null
        }
      }
    }
  }

  const nowTs = options.now()
  if (
    options.startVer === undefined ||
    (await getYunxiaoScopeVersion(scope, options.store)) === options.startVer
  ) {
    const entries: Record<string, CachedLatestRunEntry> = {}
    for (const [id, run] of Object.entries(result)) {
      entries[id] = { run, fetchedAt: nowTs }
    }
    await options.store.hsetJson(flowKey(scope, 'latest-runs'), entries, options.ttlMs)
  }

  return result
}

export async function readFlowMeta(
  scope: string,
  store: YunxiaoCacheBackend
): Promise<FlowSyncMeta | null> {
  return store.getJson<FlowSyncMeta>(flowKey(scope, 'meta'))
}

export async function patchFlowMeta(
  scope: string,
  patch: Partial<FlowSyncMeta>,
  store: YunxiaoCacheBackend,
  ttlMs: number
): Promise<FlowSyncMeta> {
  const prev = await readFlowMeta(scope, store)
  const next: FlowSyncMeta = {
    catalogSyncedAt: patch.catalogSyncedAt ?? prev?.catalogSyncedAt ?? 0,
    catalogCheckedAt: patch.catalogCheckedAt ?? prev?.catalogCheckedAt ?? 0,
    catalogFingerprint: patch.catalogFingerprint ?? prev?.catalogFingerprint ?? '',
    runsSyncedAt: patch.runsSyncedAt ?? prev?.runsSyncedAt ?? 0,
    runsCheckedAt: patch.runsCheckedAt ?? prev?.runsCheckedAt ?? 0,
    runsWindowDaysBootstrapped: Math.max(
      prev?.runsWindowDaysBootstrapped ?? 0,
      patch.runsWindowDaysBootstrapped ?? 0
    )
  }
  await store.setJson(flowKey(scope, 'meta'), next, ttlMs)
  return next
}

export async function buildFlowCatalog(
  ctx: RecentPipelineContext,
  scope: string,
  deps: FlowSnapshotDeps,
  options: { forceRefresh?: boolean; rotateStaleGroupMap?: boolean } = {}
): Promise<FlowCatalogSnapshot> {
  const store = deps.store ?? yunxiaoStore
  const ttlMs = deps.cacheTtlMs ?? env.YUNXIAO_CACHE_TTL_MS
  const now = deps.now ?? (() => Date.now())
  const startVer = await getYunxiaoScopeVersion(scope, store)

  const flightKey = `flow:catalog:${scope}:${options.forceRefresh ? 'force' : 'normal'}:${startVer}`
  return flowSingleflight(flightKey, async () => {
    try {
      const [visible, directory] = await Promise.all([
        readVisiblePipelines(ctx.apiBaseUrl, ctx.token, ctx.orgId, {}, undefined, {
          skipGroupFill: true
        }),
        readYunxiaoGroupDirectory(ctx.apiBaseUrl, ctx.token, ctx.orgId).catch((err) => {
          if (!(err instanceof YunxiaoApiError)) throw err
          return null
        })
      ])

      const pipelines = visible.items.map(clonePipeline)
      await fillPipelineGroupsWithStore(ctx, scope, pipelines, {
        store,
        ttlMs,
        now,
        forceRefresh: options.forceRefresh,
        rotateStale: options.rotateStaleGroupMap
      })

      const grouped = new Map<number, YunxiaoPipelineDTO[]>()
      for (const p of pipelines) {
        if (p.groupId === null || p.groupId <= 0) continue
        const members = grouped.get(p.groupId) ?? []
        members.push(p)
        grouped.set(p.groupId, members)
      }

      const groups: YunxiaoPipelineGroupDTO[] = Array.from(grouped, ([id, members]) => {
        const row = directory?.get(id)
        const name = row?.name || members.find((p) => p.groupName)?.groupName
        return {
          id,
          name: name || pipelineGroupLabel(id, members),
          derived: !name,
          pipelineCount: members.length,
          createTime: row?.createTime ?? null
        }
      })

      const missingGroups = groups.filter((g) => g.derived)
      if (deps.lookupGroupNames && missingGroups.length > 0) {
        const names = await deps
          .lookupGroupNames(
            ctx.apiBaseUrl,
            ctx.orgId,
            missingGroups.map((g) => g.id)
          )
          .catch(() => new Map<number, string>())
        for (const group of missingGroups) {
          const resolved = names.get(group.id)?.trim()
          if (resolved) {
            group.name = resolved
            group.derived = false
          }
        }
      }

      const groupNameById = new Map<number, string>()
      for (const g of groups) {
        if (!g.derived) groupNameById.set(g.id, g.name)
      }
      for (const p of pipelines) {
        if (p.groupId !== null && p.groupId > 0 && !p.groupName) {
          const resolved = directory?.get(p.groupId)?.name || groupNameById.get(p.groupId)
          if (resolved) p.groupName = resolved
        }
      }

      const syncedAt = now()
      const fingerprint = computeCatalogFingerprint(pipelines, groups)
      const snapshot: FlowCatalogSnapshot = {
        pipelines,
        groups,
        syncedAt,
        fingerprint,
        version: startVer
      }

      if ((await getYunxiaoScopeVersion(scope, store)) === startVer) {
        await store.setJson(flowKey(scope, 'catalog'), snapshot, ttlMs)
        await patchFlowMeta(
          scope,
          {
            catalogSyncedAt: syncedAt,
            catalogCheckedAt: syncedAt,
            catalogFingerprint: fingerprint
          },
          store,
          ttlMs
        )
      }

      return snapshot
    } catch (err) {
      return handleFlowRevocationIfNeeded(err, scope, store)
    }
  })
}

export async function ensureFlowCatalog(
  ctx: RecentPipelineContext,
  options: { forceRefresh?: boolean } = {},
  deps: FlowSnapshotDeps = {}
): Promise<{ catalog: FlowCatalogSnapshot; hit: boolean }> {
  const store = deps.store ?? yunxiaoStore
  const scope = buildYunxiaoScopeKey(ctx.apiBaseUrl, ctx.orgId, ctx.token)

  if (!options.forceRefresh) {
    const cached = await store.getJson<FlowCatalogSnapshot>(flowKey(scope, 'catalog'))
    if (cached) {
      return { catalog: cached, hit: true }
    }
  }

  const catalog = await buildFlowCatalog(ctx, scope, deps, {
    forceRefresh: Boolean(options.forceRefresh)
  })
  return { catalog, hit: false }
}

/**
 * 获取可见流水线分组：直接读取 Redis 中的 `flow:catalog` 快照，毫秒级响应。
 */
export async function getFlowPipelineGroupsCached(
  ctx: RecentPipelineContext,
  options: { forceRefresh?: boolean } = {},
  deps: FlowSnapshotDeps = {}
): Promise<{ items: YunxiaoPipelineGroupDTO[]; total: number; cache: YunxiaoCacheMetaDTO }> {
  const { catalog, hit } = await ensureFlowCatalog(ctx, options, deps)
  return {
    items: catalog.groups,
    total: catalog.groups.length,
    cache: {
      hit,
      stale: false,
      syncedAt: catalog.syncedAt,
      fingerprint: catalog.fingerprint
    }
  }
}

/**
 * 触发弹窗流水线详情短期缓存（3 分钟），减少打开触发弹窗时的等待。
 */
export async function getFlowPipelineDetailCached(
  ctx: RecentPipelineContext,
  pipelineId: string,
  options: { forceRefresh?: boolean } = {},
  deps: FlowSnapshotDeps = {}
): Promise<YunxiaoPipelineDetailDTO> {
  const store = deps.store ?? yunxiaoStore
  const scope = buildYunxiaoScopeKey(ctx.apiBaseUrl, ctx.orgId, ctx.token)
  const key = flowKey(scope, `detail:${pipelineId}`)

  if (!options.forceRefresh) {
    const cached = await store.getJson<YunxiaoPipelineDetailDTO>(key)
    if (cached) return cached
  }

  try {
    const detail = await getYunxiaoPipeline(ctx.apiBaseUrl, ctx.token, ctx.orgId, pipelineId)
    await store.setJson(key, detail, DETAIL_CACHE_TTL_MS).catch(() => {})
    return detail
  } catch (err) {
    return handleFlowRevocationIfNeeded(err, scope, store)
  }
}

/**
 * 写操作（触发/终止流水线）后的精准就地修补：
 * 不清空整份目录缓存，递增版本防并发覆盖，并仅刷新受影响的单条流水线最新运行态。
 */
export async function patchFlowAfterRunMutation(
  ctx: RecentPipelineContext,
  pipelineId: string,
  optimistic?: { pipelineRunId?: string; status?: string },
  deps: FlowSnapshotDeps = {}
): Promise<void> {
  const store = deps.store ?? yunxiaoStore
  const ttlMs = deps.cacheTtlMs ?? env.YUNXIAO_CACHE_TTL_MS
  const now = deps.now ?? (() => Date.now())
  const scope = buildYunxiaoScopeKey(ctx.apiBaseUrl, ctx.orgId, ctx.token)

  await bumpYunxiaoScopeVersion(scope, store)

  const runsKey = flowKey(scope, 'latest-runs')
  const nowTs = now()
  let latestRun: YunxiaoPipelineRunSummaryDTO | null = null
  try {
    const runRes = await listYunxiaoPipelineRuns(ctx.apiBaseUrl, ctx.token, ctx.orgId, pipelineId, {
      page: 1,
      perPage: 1
    })
    latestRun = runRes.items[0] || null
  } catch {
    latestRun = null
  }

  if (
    optimistic?.pipelineRunId &&
    (!latestRun || latestRun.pipelineRunId !== optimistic.pipelineRunId)
  ) {
    latestRun = {
      pipelineId,
      pipelineRunId: optimistic.pipelineRunId,
      status: optimistic.status || 'RUNNING',
      triggerMode: 4,
      startTime: nowTs,
      endTime: null,
      creatorAccountId: ctx.yunxiaoUserId ?? null,
      creatorName: ctx.yunxiaoName ?? null
    }
  } else if (latestRun && latestRun.creatorAccountId && deps.resolveAccountNames) {
    const names = await deps
      .resolveAccountNames([latestRun.creatorAccountId])
      .catch(() => new Map<string, string>())
    latestRun.creatorName = names.get(latestRun.creatorAccountId) || latestRun.creatorName || null
  }

  if (latestRun) {
    await store.hsetJson(runsKey, { [pipelineId]: { run: latestRun, fetchedAt: nowTs } }, ttlMs)
    await patchFlowMeta(scope, { runsSyncedAt: nowTs, runsCheckedAt: nowTs }, store, ttlMs)
  }
}

/**
 * 新建/复制流水线后的精准失效：仅重建目录快照，保留其余流水线的 group-map 与 latest-runs。
 */
export async function invalidateFlowCatalogAfterCreate(
  ctx: RecentPipelineContext,
  createdPipelineId?: string,
  deps: FlowSnapshotDeps = {}
): Promise<void> {
  const store = deps.store ?? yunxiaoStore
  const scope = buildYunxiaoScopeKey(ctx.apiBaseUrl, ctx.orgId, ctx.token)
  await bumpYunxiaoScopeVersion(scope, store)
  await store.del(flowKey(scope, 'catalog'))
  if (createdPipelineId) {
    await store.hdel(flowKey(scope, 'group-map'), createdPipelineId)
  }
}

import type {
  YunxiaoLatestRunsResponseDTO,
  YunxiaoPipelineDTO,
  YunxiaoPipelineRunSummaryDTO,
  YunxiaoPipelinesByIdsResponseDTO,
  YunxiaoRecentPipelinesResponseDTO,
  YunxiaoRecentWindowDays
} from '@proj-manager/shared'
import {
  listYunxiaoPipelineRuns,
  readVisiblePipelines,
  runWithConcurrency,
  YunxiaoApiError
} from './client.js'
import {
  buildYunxiaoScopeKey,
  computeYunxiaoFingerprint,
  FLOW_RUN_DOMAINS,
  yunxiaoSwrCache,
  type YunxiaoSwrCache
} from './cache.js'

const DAY_MS = 86_400_000
const CLOCK_SKEW_BUFFER_MS = 60_000
const MAX_RECENT_SCAN = 90
const RECENT_RUN_CONCURRENCY = 6
const MAX_BY_IDS = 50
const MAX_LATEST_RUN_IDS = 20

export interface RecentPipelineContext {
  apiBaseUrl: string
  orgId: string
  token: string
  yunxiaoUserId?: string | null
  yunxiaoName?: string | null
}

export interface RecentPipelineDeps {
  cache?: YunxiaoSwrCache
  lookupGroupNames?: (
    apiBaseUrl: string,
    orgId: string,
    ids: number[]
  ) => Promise<ReadonlyMap<number, string>>
  resolveAccountNames?: (accountIds: Array<string | null | undefined>) => Promise<Map<string, string>>
  now?: () => number
}

export function normalizeRecentWindowDays(raw: unknown): YunxiaoRecentWindowDays {
  const n = Number(raw)
  if (n === 7) return 7
  if (n === 30) return 30
  return 1
}

export function isActivePipelineStatus(status: string | null | undefined): boolean {
  const s = (status || '').toUpperCase()
  return s === 'RUNNING' || s === 'DEPLOYING' || s === 'WAITING' || s === 'INIT' || s === 'PENDING'
}

export function sortPipelinesByRecentExecution(items: YunxiaoPipelineDTO[]): YunxiaoPipelineDTO[] {
  return [...items].sort((a, b) => {
    const aActive = isActivePipelineStatus(a.latestRun?.status) ? 1 : 0
    const bActive = isActivePipelineStatus(b.latestRun?.status) ? 1 : 0
    if (aActive !== bActive) return bActive - aActive

    const aTime = a.latestRun?.startTime ?? 0
    const bTime = b.latestRun?.startTime ?? 0
    if (aTime !== bTime) return bTime - aTime

    const aCreate = a.createTime ?? 0
    const bCreate = b.createTime ?? 0
    if (aCreate !== bCreate) return bCreate - aCreate

    return b.id.localeCompare(a.id, undefined, { numeric: true })
  })
}

function clonePipeline(p: YunxiaoPipelineDTO): YunxiaoPipelineDTO {
  return {
    ...p,
    latestRun: p.latestRun ? { ...p.latestRun } : null
  }
}

export async function enrichPipelinesMeta(
  ctx: RecentPipelineContext,
  items: YunxiaoPipelineDTO[],
  deps: Pick<RecentPipelineDeps, 'lookupGroupNames' | 'resolveAccountNames'>
): Promise<void> {
  if (!items.length) return

  // 1. 补齐缺失的中文流水线分组名（仅查当前已可见的正整数 groupId）
  if (deps.lookupGroupNames) {
    const missingGroupIds = Array.from(
      new Set(
        items
          .filter((p) => p.groupId !== null && p.groupId > 0 && !p.groupName)
          .map((p) => p.groupId as number)
      )
    )
    if (missingGroupIds.length > 0) {
      const names = await deps
        .lookupGroupNames(ctx.apiBaseUrl, ctx.orgId, missingGroupIds)
        .catch(() => new Map<number, string>())
      for (const p of items) {
        if (p.groupId !== null && p.groupId > 0 && !p.groupName) {
          const found = names.get(p.groupId)?.trim()
          if (found) p.groupName = found
        }
      }
    }
  }

  // 2. 批量补齐最近运行触发人姓名（复用 10 分钟企业成员缓存 + 本地绑定表，不额外逐条调用成员接口）
  if (deps.resolveAccountNames) {
    const accountIds = items
      .map((p) => p.latestRun?.creatorAccountId)
      .filter((id): id is string => Boolean(id))
    if (accountIds.length > 0) {
      const nameMap = await deps.resolveAccountNames(accountIds).catch(() => new Map<string, string>())
      for (const p of items) {
        const accountId = p.latestRun?.creatorAccountId
        if (p.latestRun && accountId) {
          p.latestRun.creatorName = nameMap.get(accountId) || p.latestRun.creatorName || null
        }
      }
    }
  }
}

export function buildPipelineListFingerprint(items: YunxiaoPipelineDTO[]): string {
  const summary = items.map((p) => [
    p.id,
    p.name,
    p.groupId,
    p.groupName ?? null,
    p.latestRun?.pipelineRunId ?? null,
    p.latestRun?.status ?? null,
    p.latestRun?.startTime ?? null,
    p.latestRun?.endTime ?? null
  ])
  return computeYunxiaoFingerprint(summary)
}

interface RecentCachedPayload {
  items: YunxiaoPipelineDTO[]
  windowDays: YunxiaoRecentWindowDays
  actualWindowDays: YunxiaoRecentWindowDays
  fallbackApplied: boolean
  truncated: boolean
}

export function matchesMine(ctx: RecentPipelineContext, p: YunxiaoPipelineDTO): boolean {
  const run = p.latestRun
  if (!run) return false
  if (ctx.yunxiaoUserId && run.creatorAccountId) {
    return run.creatorAccountId === ctx.yunxiaoUserId
  }
  if (ctx.yunxiaoName && run.creatorName) {
    return run.creatorName === ctx.yunxiaoName
  }
  return false
}

export async function listRecentYunxiaoPipelines(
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
  deps: RecentPipelineDeps = {}
): Promise<YunxiaoRecentPipelinesResponseDTO> {
  const cache = deps.cache ?? yunxiaoSwrCache
  const now = deps.now ?? (() => Date.now())
  const windowDays = params.windowDays ?? 1
  const page = Math.max(1, Math.floor(params.page ?? 1))
  const perPage = Math.min(30, Math.max(1, Math.floor(params.perPage ?? 20)))
  const pipelineName = params.pipelineName?.trim() || undefined
  const statusList = params.statusList?.trim() || undefined
  const scope = buildYunxiaoScopeKey(ctx.apiBaseUrl, ctx.orgId, ctx.token)

  // mineOnly 与分页都在缓存外层执行，翻页与切换「全部/仅看我触发」零上游请求
  const subKey = JSON.stringify({
    windowDays,
    pipelineName: pipelineName ?? '',
    statusList: statusList ?? ''
  })

  const { value, cache: cacheMeta } = await cache.getOrFetch<RecentCachedPayload>({
    scope,
    domain: 'flow:recent',
    subKey,
    forceRefresh: Boolean(params.refresh),
    fingerprintFn: (payload) =>
      computeYunxiaoFingerprint({
        actualWindowDays: payload.actualWindowDays,
        fallbackApplied: payload.fallbackApplied,
        truncated: payload.truncated,
        list: buildPipelineListFingerprint(payload.items)
      }),
    fetcher: async () => {
      const nowTs = now()
      const executeEndTime = nowTs + CLOCK_SKEW_BUFFER_MS
      let actualWindowDays: YunxiaoRecentWindowDays = windowDays
      let fallbackApplied = false

      // 阿里云效 ListPipelines 必须同时传 executeStartTime 与 executeEndTime 才会生效；
      // 当用户明确筛选 RUNNING 时放宽起始边界，避免等待人工确认超 24h 的流水线被漏掉。
      const statusIncludesRunning = Boolean(statusList && /(RUNNING|WAITING)/i.test(statusList))
      const initialExecuteStartTime =
        statusIncludesRunning && windowDays < 7 ? nowTs - 7 * DAY_MS : nowTs - windowDays * DAY_MS

      let visible = await readVisiblePipelines(
        ctx.apiBaseUrl,
        ctx.token,
        ctx.orgId,
        {
          executeStartTime: initialExecuteStartTime,
          executeEndTime,
          pipelineName,
          statusList
        },
        undefined,
        { maxPages: 3 }
      )

      // 近 7 天无执行记录且未加额外过滤条件时，自动放宽至近 30 天
      if (windowDays === 7 && visible.items.length === 0 && !pipelineName && !statusList) {
        visible = await readVisiblePipelines(
          ctx.apiBaseUrl,
          ctx.token,
          ctx.orgId,
          {
            executeStartTime: nowTs - 30 * DAY_MS,
            executeEndTime
          },
          undefined,
          { maxPages: 3 }
        )
        if (visible.items.length > 0) {
          actualWindowDays = 30
          fallbackApplied = true
        }
      }

      const truncated = visible.items.length > MAX_RECENT_SCAN
      const candidates = visible.items.slice(0, MAX_RECENT_SCAN).map(clonePipeline)

      await runWithConcurrency(candidates, RECENT_RUN_CONCURRENCY, async (pipeline) => {
        try {
          const runRes = await listYunxiaoPipelineRuns(ctx.apiBaseUrl, ctx.token, ctx.orgId, pipeline.id, {
            page: 1,
            perPage: 1
          })
          pipeline.latestRun = runRes.items[0] || null
        } catch (err) {
          if (err instanceof YunxiaoApiError && (err.code === 'YUNXIAO_AUTH_FAILED' || err.code === 'YUNXIAO_FORBIDDEN')) {
            throw err
          }
          pipeline.latestRun = null
        }
      })

      // 二次时间边界兜底：运行中/等待中始终保留；已结束记录须落在所选时间窗口内
      const cutoffMs = nowTs - actualWindowDays * DAY_MS
      const executed = candidates.filter((p) => {
        const run = p.latestRun
        if (!run) return false
        if (isActivePipelineStatus(run.status)) return true
        const refTs = run.startTime ?? run.endTime ?? 0
        return refTs >= cutoffMs
      })
      await enrichPipelinesMeta(ctx, executed, deps)
      const sorted = sortPipelinesByRecentExecution(executed)

      return {
        items: sorted,
        windowDays,
        actualWindowDays,
        fallbackApplied,
        truncated
      }
    }
  })

  const filteredItems = params.mineOnly
    ? value.items.filter((p) => matchesMine(ctx, p))
    : value.items

  const total = filteredItems.length
  const totalPages = Math.max(1, Math.ceil(total / perPage))
  const safePage = Math.min(page, totalPages)
  const startIdx = (safePage - 1) * perPage
  const pageItems = filteredItems.slice(startIdx, startIdx + perPage)

  const runningCount = filteredItems.filter((p) => isActivePipelineStatus(p.latestRun?.status)).length
  const fingerprint = computeYunxiaoFingerprint({
    total,
    page: safePage,
    perPage,
    mineOnly: Boolean(params.mineOnly),
    list: buildPipelineListFingerprint(pageItems)
  })

  return {
    items: pageItems,
    total,
    page: safePage,
    perPage,
    windowDays: value.windowDays,
    actualWindowDays: value.actualWindowDays,
    fallbackApplied: value.fallbackApplied,
    truncated: value.truncated,
    runningCount,
    cache: {
      ...cacheMeta,
      fingerprint
    }
  }
}

interface ByIdsCachedPayload {
  items: YunxiaoPipelineDTO[]
  missingIds: string[]
}

export async function listYunxiaoPipelinesByIds(
  ctx: RecentPipelineContext,
  params: {
    ids: string[]
    pipelineName?: string
    statusList?: string
    page?: number
    perPage?: number
    refresh?: boolean
  },
  deps: RecentPipelineDeps = {}
): Promise<YunxiaoPipelinesByIdsResponseDTO> {
  const cache = deps.cache ?? yunxiaoSwrCache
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
      cache: {
        hit: true,
        stale: false,
        syncedAt: now(),
        fingerprint: 'empty'
      }
    }
  }

  const pipelineName = params.pipelineName?.trim() || undefined
  const statusList = params.statusList?.trim() || undefined
  const scope = buildYunxiaoScopeKey(ctx.apiBaseUrl, ctx.orgId, ctx.token)
  const subKey = JSON.stringify({
    ids: normalizedIds,
    pipelineName: pipelineName ?? '',
    statusList: statusList ?? ''
  })

  const { value, cache: cacheMeta } = await cache.getOrFetch<ByIdsCachedPayload>({
    scope,
    domain: 'flow:by-ids',
    subKey,
    forceRefresh: Boolean(params.refresh),
    fingerprintFn: (payload) =>
      computeYunxiaoFingerprint({
        missingIds: payload.missingIds,
        list: buildPipelineListFingerprint(payload.items)
      }),
    fetcher: async () => {
      // 复用当前账号的可见流水线快照，严格保障 PAT 权限边界
      const { value: visible } = await cache.getOrFetch({
        scope,
        domain: 'flow:visible-pipelines',
        subKey: 'all',
        forceRefresh: Boolean(params.refresh),
        fetcher: () => readVisiblePipelines(ctx.apiBaseUrl, ctx.token, ctx.orgId, {})
      })

      const visibleMap = new Map(visible.items.map((p) => [p.id, p]))
      const matched: YunxiaoPipelineDTO[] = []
      const missingIds: string[] = []

      for (const id of normalizedIds) {
        const found = visibleMap.get(id)
        if (found) {
          matched.push(clonePipeline(found))
        } else {
          missingIds.push(id)
        }
      }

      const nameKw = pipelineName?.toLowerCase()
      const nameFiltered = nameKw
        ? matched.filter((p) => p.name.toLowerCase().includes(nameKw) || p.id.includes(nameKw))
        : matched

      await runWithConcurrency(nameFiltered, RECENT_RUN_CONCURRENCY, async (pipeline) => {
        try {
          const runRes = await listYunxiaoPipelineRuns(ctx.apiBaseUrl, ctx.token, ctx.orgId, pipeline.id, {
            page: 1,
            perPage: 1
          })
          pipeline.latestRun = runRes.items[0] || null
        } catch (err) {
          if (err instanceof YunxiaoApiError && (err.code === 'YUNXIAO_AUTH_FAILED' || err.code === 'YUNXIAO_FORBIDDEN')) {
            throw err
          }
          pipeline.latestRun = null
        }
      })

      let finalItems = nameFiltered
      if (statusList) {
        const allowed = new Set(
          statusList
            .split(',')
            .map((s) => s.trim().toUpperCase())
            .filter(Boolean)
        )
        if (allowed.size > 0) {
          finalItems = finalItems.filter((p) => {
            const st = (p.latestRun?.status || '').toUpperCase()
            if (allowed.has(st)) return true
            if (allowed.has('RUNNING') && isActivePipelineStatus(st)) return true
            if (allowed.has('FAIL') && (st === 'FAILED' || st === 'ERROR')) return true
            if (allowed.has('SUCCESS') && st === 'FINISH') return true
            return false
          })
        }
      }

      await enrichPipelinesMeta(ctx, finalItems, deps)
      return { items: finalItems, missingIds }
    }
  })

  const total = value.items.length
  const totalPages = Math.max(1, Math.ceil(total / perPage))
  const safePage = Math.min(page, totalPages)
  const startIdx = (safePage - 1) * perPage
  const pageItems = value.items.slice(startIdx, startIdx + perPage)
  const fingerprint = computeYunxiaoFingerprint({
    total,
    page: safePage,
    perPage,
    missingIds: value.missingIds,
    list: buildPipelineListFingerprint(pageItems)
  })

  return {
    items: pageItems,
    total,
    page: safePage,
    perPage,
    missingIds: value.missingIds,
    cache: {
      ...cacheMeta,
      fingerprint
    }
  }
}

/**
 * 运行中流水线的增量状态刷新（6 秒自动轮询专用）：
 * 仅拉取指定 1~20 条流水线的最新一条运行记录，避免轮询重扫整份列表触发云效限流，
 * 并同步就地修补服务端缓存中的对应行。
 */
export async function fetchLatestRunsForPipelines(
  ctx: RecentPipelineContext,
  ids: string[],
  deps: RecentPipelineDeps = {}
): Promise<YunxiaoLatestRunsResponseDTO> {
  const cache = deps.cache ?? yunxiaoSwrCache
  const now = deps.now ?? (() => Date.now())
  const normalizedIds = Array.from(
    new Set(ids.map((id) => id.trim()).filter((id) => id.length > 0))
  ).slice(0, MAX_LATEST_RUN_IDS)

  const items: Record<string, YunxiaoPipelineRunSummaryDTO | null> = {}
  if (normalizedIds.length === 0) {
    return { items, syncedAt: now() }
  }

  await runWithConcurrency(normalizedIds, 5, async (pipelineId) => {
    try {
      const runRes = await listYunxiaoPipelineRuns(ctx.apiBaseUrl, ctx.token, ctx.orgId, pipelineId, {
        page: 1,
        perPage: 1
      })
      items[pipelineId] = runRes.items[0] || null
    } catch (err) {
      if (err instanceof YunxiaoApiError && err.code === 'YUNXIAO_AUTH_FAILED') {
        throw err
      }
      items[pipelineId] = null
    }
  })

  if (deps.resolveAccountNames) {
    const accountIds = Object.values(items)
      .map((r) => r?.creatorAccountId)
      .filter((id): id is string => Boolean(id))
    if (accountIds.length > 0) {
      const nameMap = await deps.resolveAccountNames(accountIds).catch(() => new Map<string, string>())
      for (const run of Object.values(items)) {
        if (run?.creatorAccountId) {
          run.creatorName = nameMap.get(run.creatorAccountId) || run.creatorName || null
        }
      }
    }
  }

  // 就地同步缓存中的最新运行状态
  const scope = buildYunxiaoScopeKey(ctx.apiBaseUrl, ctx.orgId, ctx.token)
  cache.patchDomainEntries<{ items?: YunxiaoPipelineDTO[] }>(
    scope,
    FLOW_RUN_DOMAINS,
    (payload) => {
      if (!Array.isArray(payload.items)) return { updated: false, value: payload }
      let changed = false
      const nextItems = payload.items.map((p) => {
        if (!(p.id in items)) return p
        const nextRun = items[p.id]
        if (!nextRun) return p
        const prev = p.latestRun
        if (
          prev &&
          prev.pipelineRunId === nextRun.pipelineRunId &&
          prev.status === nextRun.status &&
          prev.endTime === nextRun.endTime &&
          prev.creatorName === nextRun.creatorName
        ) {
          return p
        }
        changed = true
        return { ...p, latestRun: { ...nextRun } }
      })
      if (!changed) return { updated: false, value: payload }
      return {
        updated: true,
        value: { ...payload, items: nextItems }
      }
    }
  )

  return {
    items,
    syncedAt: now()
  }
}

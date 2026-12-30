import { computed, onUnmounted, reactive, ref, watch, type Ref } from 'vue'
import { ElMessage } from 'element-plus'
import type {
  YunxiaoCacheMetaDTO,
  YunxiaoPipelineDTO,
  YunxiaoPipelineGroupDTO,
  YunxiaoRecentWindowDays
} from '@proj-manager/shared'
import { yunxiaoApi } from '@/api'
import { isRequestCanceled } from '@/api/client'
import type { DeployScopeKey } from '@/components/yunxiao/PipelineGroupRail.vue'
import { useYunxiaoVisibilitySync } from '@/composables/useYunxiaoVisibilitySync'
import {
  readPinnedPipelineIds,
  togglePinnedPipelineId,
  writePinnedPipelineIds
} from '@/utils/pipeline-pins'
import {
  buildFrontendYunxiaoScope,
  clearYunxiaoSwrCache,
  readSwrSnapshot,
  writeSwrSnapshot
} from '@/utils/yunxiao-swr-cache'

const FRONTEND_GROUPS_MAX_AGE_MS = 30 * 60_000
const FRONTEND_LIST_MAX_AGE_MS = 15 * 60_000

interface CachedPipelineListPayload {
  items: YunxiaoPipelineDTO[]
  total: number
  actualWindowDays?: YunxiaoRecentWindowDays
  fallbackApplied?: boolean
  truncated?: boolean
  runningCount?: number
  missingIds?: string[]
}

export function isPipelineStatusActive(status: string | null | undefined): boolean {
  const s = (status || '').toUpperCase()
  return s === 'RUNNING' || s === 'DEPLOYING' || s === 'WAITING' || s === 'INIT' || s === 'PENDING'
}

export function useDeployPipelines(options: {
  bound: Ref<boolean>
  userId: Ref<number | null | undefined>
  orgId: Ref<string | null | undefined>
  autoPollEnabled: Ref<boolean>
}) {
  const { bound, userId, orgId, autoPollEnabled } = options

  const swrScope = computed(() => buildFrontendYunxiaoScope(userId.value, orgId.value))

  // Left rail state
  const pipelineGroups = ref<YunxiaoPipelineGroupDTO[]>([])
  const loadingGroups = ref(false)
  const groupsError = ref('')
  const selectedScope = ref<DeployScopeKey>('recent')
  const recentCount = ref<number | null>(null)
  const recentRunningCount = ref<number>(0)
  const allPipelinesCount = ref<number | null>(null)

  // Pinned pipelines (localStorage per user + org)
  const pinnedPipelineIds = ref<string[]>(readPinnedPipelineIds(userId.value, orgId.value))
  const pinnedIdSet = computed(() => new Set(pinnedPipelineIds.value))
  const pinnedMissingIds = ref<string[]>([])

  watch([userId, orgId], ([uid, oid]) => {
    pinnedPipelineIds.value = readPinnedPipelineIds(uid, oid)
  })

  // Recent view controls
  const recentWindowDays = ref<YunxiaoRecentWindowDays>(1)
  const recentMineOnly = ref(true)
  const recentActualWindowDays = ref<YunxiaoRecentWindowDays>(1)
  const recentFallbackApplied = ref(false)
  const recentTruncated = ref(false)

  // Shared list filters
  const filters = reactive({
    pipelineName: '',
    status: 'ALL' as 'ALL' | 'RUNNING' | 'SUCCESS' | 'FAIL',
    page: 1,
    perPage: 20
  })

  const pipelines = ref<YunxiaoPipelineDTO[]>([])
  const total = ref(0)
  const loading = ref(false)
  const loadError = ref('')

  // SWR sync status bar state
  const backgroundSyncing = ref(false)
  const syncedAt = ref<number | null>(null)
  const fromCache = ref(false)
  const updatedNotice = ref('')
  let updatedNoticeTimer: number | null = null
  let currentFingerprint = ''
  let currentCacheKey = ''

  let pendingListRequest: symbol | undefined
  let pendingGroupRequest: symbol | undefined
  let runningPollTimer: number | null = null
  let runningPollBusy = false
  let searchTimer: number | null = null

  const pipelineGroupMap = computed(() => {
    const map = new Map<number, string>()
    for (const g of pipelineGroups.value) {
      map.set(g.id, g.name)
    }
    return map
  })

  const selectedScopeLabel = computed(() => {
    if (selectedScope.value === 'recent') return '最近执行'
    if (selectedScope.value === 'pinned') return '常用置顶'
    if (selectedScope.value === 'all') return '全部流水线'
    if (selectedScope.value === 0) return '未分组'
    return pipelineGroupMap.value.get(selectedScope.value) || `分组 #${selectedScope.value}`
  })

  const hasRunningPipeline = computed(() =>
    pipelines.value.some((p) => isPipelineStatusActive(p.latestRun?.status))
  )

  const displayRunningCount = computed(() => {
    const inTable = pipelines.value.filter((p) => isPipelineStatusActive(p.latestRun?.status)).length
    return Math.max(inTable, recentRunningCount.value)
  })

  function flashUpdatedNotice(text = '检测到云效更新，已自动刷新') {
    updatedNotice.value = text
    if (updatedNoticeTimer) window.clearTimeout(updatedNoticeTimer)
    updatedNoticeTimer = window.setTimeout(() => {
      updatedNotice.value = ''
    }, 4200)
  }

  function resolvePipelineGroupName(p: YunxiaoPipelineDTO): string | null {
    if (p.groupName) return p.groupName
    if (p.groupId === 0) return '未分组'
    if (p.groupId !== null && p.groupId !== undefined) {
      return pipelineGroupMap.value.get(p.groupId) || `分组 #${p.groupId}`
    }
    if (typeof selectedScope.value === 'number') {
      return selectedScopeLabel.value
    }
    return null
  }

  function isPinned(pipelineId: string): boolean {
    return pinnedIdSet.value.has(pipelineId)
  }

  function togglePin(pipeline: YunxiaoPipelineDTO) {
    const { nextIds, pinned } = togglePinnedPipelineId(pinnedPipelineIds.value, pipeline.id)
    pinnedPipelineIds.value = nextIds
    writePinnedPipelineIds(userId.value, orgId.value, nextIds)
    clearYunxiaoSwrCache(`${swrScope.value}:flow:pinned:`)

    if (pinned) {
      ElMessage.success(`已将「${pipeline.name}」加入常用置顶`)
    } else {
      ElMessage.info(`已取消置顶「${pipeline.name}」`)
      if (selectedScope.value === 'pinned') {
        pipelines.value = pipelines.value.filter((p) => p.id !== pipeline.id)
        total.value = Math.max(0, total.value - 1)
        if (pipelines.value.length === 0 && filters.page > 1) {
          filters.page = Math.max(1, filters.page - 1)
          void loadPipelines()
        } else if (total.value > pipelines.value.length) {
          void loadPipelines({ background: true })
        }
      }
    }
  }

  function buildListCacheKey(): string {
    const kw = filters.pipelineName.trim()
    if (selectedScope.value === 'recent') {
      return `flow:recent:${recentWindowDays.value}:${recentMineOnly.value ? 1 : 0}:${filters.status}:${kw}:${filters.page}:${filters.perPage}`
    }
    if (selectedScope.value === 'pinned') {
      return `flow:pinned:${pinnedPipelineIds.value.join(',')}:${filters.status}:${kw}:${filters.page}:${filters.perPage}`
    }
    return `flow:list:${selectedScope.value}:${filters.status}:${kw}:${filters.page}:${filters.perPage}`
  }

  function applyListPayload(
    payload: CachedPipelineListPayload,
    meta: { cacheKey: string; syncedAt: number; fromCache: boolean; fingerprint: string },
    compareAgainstPrev: boolean
  ) {
    const prevFp = currentCacheKey === meta.cacheKey ? currentFingerprint : ''
    pipelines.value = payload.items
    total.value = payload.total
    currentCacheKey = meta.cacheKey
    currentFingerprint = meta.fingerprint
    syncedAt.value = meta.syncedAt
    fromCache.value = meta.fromCache

    if (selectedScope.value === 'recent') {
      recentActualWindowDays.value = payload.actualWindowDays ?? recentWindowDays.value
      recentFallbackApplied.value = Boolean(payload.fallbackApplied)
      recentTruncated.value = Boolean(payload.truncated)
      if (!filters.pipelineName.trim() && filters.status === 'ALL') {
        recentCount.value = payload.total
        recentRunningCount.value =
          payload.runningCount ??
          payload.items.filter((p) => isPipelineStatusActive(p.latestRun?.status)).length
      }
    } else if (selectedScope.value === 'pinned') {
      pinnedMissingIds.value = payload.missingIds ?? []
    } else if (
      selectedScope.value === 'all' &&
      !filters.pipelineName.trim() &&
      filters.status === 'ALL'
    ) {
      allPipelinesCount.value = payload.total
    }

    if (compareAgainstPrev && prevFp && meta.fingerprint && prevFp !== meta.fingerprint) {
      flashUpdatedNotice()
    }
  }

  async function loadPipelineGroups(opts: { forceRefresh?: boolean; background?: boolean } = {}) {
    if (!bound.value) return
    const forceRefresh = Boolean(opts.forceRefresh)
    const scopeKey = swrScope.value
    const cacheKey = 'flow:groups'

    let hydrated = false
    if (!forceRefresh && !opts.background) {
      const snap = readSwrSnapshot<YunxiaoPipelineGroupDTO[]>(scopeKey, cacheKey, FRONTEND_GROUPS_MAX_AGE_MS)
      if (snap) {
        pipelineGroups.value = snap.data
        hydrated = true
      }
    }

    const request = Symbol()
    pendingGroupRequest = request
    if (!hydrated && !opts.background) {
      loadingGroups.value = true
    }
    groupsError.value = ''

    try {
      const res = await yunxiaoApi.listPipelineGroups({
        refresh: forceRefresh,
        silentError: hydrated || Boolean(opts.background)
      })
      if (pendingGroupRequest !== request) return
      pipelineGroups.value = res.items
      const meta: YunxiaoCacheMetaDTO | undefined = res.cache
      writeSwrSnapshot(scopeKey, cacheKey, {
        data: res.items,
        syncedAt: meta?.syncedAt ?? Date.now(),
        fingerprint: meta?.fingerprint ?? String(res.items.length)
      })

      if (!forceRefresh && meta?.stale) {
        void loadPipelineGroups({ forceRefresh: true, background: true })
      }
    } catch (err: unknown) {
      if (isRequestCanceled(err) || pendingGroupRequest !== request) return
      if (!hydrated && !opts.background) {
        pipelineGroups.value = []
        const axiosErr = err as { response?: { data?: { message?: string } } }
        groupsError.value = axiosErr.response?.data?.message || '获取可见流水线分组失败，请重试'
      }
    } finally {
      if (pendingGroupRequest === request) {
        pendingGroupRequest = undefined
        loadingGroups.value = false
      }
    }
  }

  async function loadPipelines(opts: { forceRefresh?: boolean; background?: boolean } = {}) {
    if (!bound.value) return
    const forceRefresh = Boolean(opts.forceRefresh)
    const background = Boolean(opts.background)

    if (selectedScope.value === 'pinned' && pinnedPipelineIds.value.length === 0) {
      pendingListRequest = undefined
      pipelines.value = []
      total.value = 0
      pinnedMissingIds.value = []
      loading.value = false
      backgroundSyncing.value = false
      loadError.value = ''
      return
    }

    const scopeKey = swrScope.value
    const cacheKey = buildListCacheKey()

    let hydrated = false
    if (!forceRefresh && !background) {
      const snap = readSwrSnapshot<CachedPipelineListPayload>(
        scopeKey,
        cacheKey,
        FRONTEND_LIST_MAX_AGE_MS
      )
      if (snap) {
        hydrated = true
        applyListPayload(
          snap.data,
          { cacheKey, syncedAt: snap.syncedAt, fromCache: true, fingerprint: snap.fingerprint },
          false
        )
      }
    }

    const request = Symbol()
    pendingListRequest = request
    const silentUi = hydrated || background
    if (silentUi) {
      backgroundSyncing.value = true
    } else {
      loading.value = true
    }
    if (!background) loadError.value = ''

    try {
      let payload: CachedPipelineListPayload
      let cacheMeta: YunxiaoCacheMetaDTO | undefined

      if (selectedScope.value === 'recent') {
        const res = await yunxiaoApi.listRecentPipelines(
          {
            windowDays: recentWindowDays.value,
            pipelineName: filters.pipelineName.trim() || undefined,
            statusList: filters.status === 'ALL' ? undefined : filters.status,
            mineOnly: recentMineOnly.value,
            page: filters.page,
            perPage: filters.perPage,
            refresh: forceRefresh
          },
          { silentError: silentUi }
        )
        if (pendingListRequest !== request) return
        if (res.page !== filters.page) filters.page = res.page
        cacheMeta = res.cache
        payload = {
          items: res.items,
          total: res.total,
          actualWindowDays: res.actualWindowDays,
          fallbackApplied: res.fallbackApplied,
          truncated: res.truncated,
          runningCount: res.runningCount
        }
      } else if (selectedScope.value === 'pinned') {
        const res = await yunxiaoApi.listPipelinesByIds(
          {
            ids: pinnedPipelineIds.value,
            pipelineName: filters.pipelineName.trim() || undefined,
            statusList: filters.status === 'ALL' ? undefined : filters.status,
            page: filters.page,
            perPage: filters.perPage,
            refresh: forceRefresh
          },
          { silentError: silentUi }
        )
        if (pendingListRequest !== request) return
        if (res.page !== filters.page) filters.page = res.page
        cacheMeta = res.cache
        payload = {
          items: res.items,
          total: res.total,
          missingIds: res.missingIds
        }
      } else {
        const res = await yunxiaoApi.listPipelines(
          {
            groupId: selectedScope.value,
            pipelineName: filters.pipelineName.trim() || undefined,
            statusList: filters.status === 'ALL' ? undefined : filters.status,
            page: filters.page,
            perPage: filters.perPage,
            refresh: forceRefresh
          },
          { silentError: silentUi }
        )
        cacheMeta = res.cache
        payload = {
          items: res.items,
          total: res.total
        }
      }

      if (pendingListRequest !== request) return

      const nextSyncedAt = cacheMeta?.syncedAt ?? Date.now()
      const nextFingerprint = cacheMeta?.fingerprint ?? ''
      const compareDiff = hydrated || background

      applyListPayload(
        payload,
        {
          cacheKey,
          syncedAt: nextSyncedAt,
          fromCache: Boolean(cacheMeta?.hit),
          fingerprint: nextFingerprint
        },
        compareDiff
      )

      writeSwrSnapshot(scopeKey, cacheKey, {
        data: payload,
        syncedAt: nextSyncedAt,
        fingerprint: nextFingerprint
      })

      // 服务端命中陈旧缓存并已异步回源时，前端静默跟进一次取回最新值并无感热更
      if (!forceRefresh && cacheMeta?.stale) {
        void loadPipelines({ forceRefresh: true, background: true })
      }
    } catch (err: unknown) {
      if (isRequestCanceled(err)) return
      if (pendingListRequest === request && !silentUi) {
        pipelines.value = []
        total.value = 0
        const axiosErr = err as { response?: { data?: { message?: string } } }
        loadError.value = axiosErr.response?.data?.message || '加载流水线列表失败，请检查云效 PAT 权限'
      }
    } finally {
      if (pendingListRequest === request) {
        pendingListRequest = undefined
        loading.value = false
        backgroundSyncing.value = false
      }
    }
  }

  /**
   * 仅刷新当前列表中处于 RUNNING / WAITING 状态的 1~20 条流水线最新状态，
   * 不重扫整份列表，显著降低云效 API 调用频率并防止限流。
   */
  async function pollRunningPipelines() {
    if (!bound.value || runningPollBusy || pendingListRequest) return
    const runningIds = pipelines.value
      .filter((p) => isPipelineStatusActive(p.latestRun?.status))
      .map((p) => p.id)
    if (runningIds.length === 0) return

    runningPollBusy = true
    try {
      const res = await yunxiaoApi.fetchLatestPipelineRuns(runningIds, { silentError: true })
      let anyChanged = false
      const nextItems = pipelines.value.map((p) => {
        if (!(p.id in res.items)) return p
        const nextRun = res.items[p.id]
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
        anyChanged = true
        return { ...p, latestRun: nextRun }
      })

      if (anyChanged) {
        pipelines.value = nextItems
        syncedAt.value = res.syncedAt
        fromCache.value = false
        if (selectedScope.value === 'recent' && !filters.pipelineName.trim() && filters.status === 'ALL') {
          recentRunningCount.value = nextItems.filter((p) => isPipelineStatusActive(p.latestRun?.status)).length
        }
        const cacheKey = buildListCacheKey()
        writeSwrSnapshot(swrScope.value, cacheKey, {
          data: {
            items: nextItems,
            total: total.value,
            actualWindowDays: recentActualWindowDays.value,
            fallbackApplied: recentFallbackApplied.value,
            truncated: recentTruncated.value,
            runningCount: recentRunningCount.value,
            missingIds: pinnedMissingIds.value
          },
          syncedAt: res.syncedAt,
          fingerprint: `${currentFingerprint}:poll:${res.syncedAt}`
        })
      }
    } catch {
      // ignore silent poll errors
    } finally {
      runningPollBusy = false
    }
  }

  function invalidateFlowFrontendCache() {
    clearYunxiaoSwrCache(`${swrScope.value}:flow:`)
  }

  async function refreshAll(forceRefresh = false) {
    if (forceRefresh) {
      invalidateFlowFrontendCache()
    }
    await Promise.all([
      loadPipelineGroups({ forceRefresh }),
      loadPipelines({ forceRefresh })
    ])
  }

  function selectScope(scope: DeployScopeKey) {
    selectedScope.value = scope
    filters.page = 1
    currentFingerprint = ''
    void loadPipelines()
  }

  function searchInAllPipelines() {
    selectedScope.value = 'all'
    filters.page = 1
    currentFingerprint = ''
    void loadPipelines()
  }

  function handleSearchInput() {
    if (searchTimer) window.clearTimeout(searchTimer)
    searchTimer = window.setTimeout(() => {
      filters.page = 1
      currentFingerprint = ''
      void loadPipelines()
    }, 300)
  }

  function handleFilterChange() {
    filters.page = 1
    currentFingerprint = ''
    void loadPipelines()
  }

  function handlePageChange(page: number) {
    filters.page = page
    currentFingerprint = ''
    void loadPipelines()
  }

  function handleSizeChange(perPage: number) {
    filters.perPage = perPage
    filters.page = 1
    currentFingerprint = ''
    void loadPipelines()
  }

  function cleanupMissingPinnedIds() {
    if (pinnedMissingIds.value.length === 0) return
    const missingSet = new Set(pinnedMissingIds.value)
    const next = pinnedPipelineIds.value.filter((id) => !missingSet.has(id))
    pinnedPipelineIds.value = next
    pinnedMissingIds.value = []
    writePinnedPipelineIds(userId.value, orgId.value, next)
    clearYunxiaoSwrCache(`${swrScope.value}:flow:pinned:`)
    ElMessage.success('已清理失效的置顶流水线')
  }

  function syncRunningPoller() {
    if (runningPollTimer) {
      window.clearInterval(runningPollTimer)
      runningPollTimer = null
    }
    if (autoPollEnabled.value && bound.value && hasRunningPipeline.value) {
      runningPollTimer = window.setInterval(() => {
        void pollRunningPipelines()
      }, 6000)
    }
  }

  watch([autoPollEnabled, bound, hasRunningPipeline], syncRunningPoller)

  // 从云效网页切回本标签页时静默读取服务端 Redis 最新快照（后端定时增量同步已自动热更，不穿透强刷云效）
  useYunxiaoVisibilitySync({
    isEnabled: () => bound.value && !loading.value && !backgroundSyncing.value,
    getLastSyncedAt: () => syncedAt.value,
    onCheckUpdates: async () => {
      await Promise.all([
        loadPipelineGroups({ forceRefresh: false, background: true }),
        loadPipelines({ forceRefresh: false, background: true })
      ])
    },
    minIntervalMs: 20_000
  })

  onUnmounted(() => {
    if (runningPollTimer) window.clearInterval(runningPollTimer)
    if (searchTimer) window.clearTimeout(searchTimer)
    if (updatedNoticeTimer) window.clearTimeout(updatedNoticeTimer)
  })

  return {
    pipelineGroups,
    loadingGroups,
    groupsError,
    selectedScope,
    selectedScopeLabel,
    pipelineGroupMap,
    recentCount,
    displayRunningCount,
    allPipelinesCount,
    pinnedPipelineIds,
    pinnedMissingIds,
    recentWindowDays,
    recentMineOnly,
    recentActualWindowDays,
    recentFallbackApplied,
    recentTruncated,
    filters,
    pipelines,
    total,
    loading,
    loadError,
    hasRunningPipeline,
    backgroundSyncing,
    syncedAt,
    fromCache,
    updatedNotice,
    resolvePipelineGroupName,
    isPinned,
    togglePin,
    cleanupMissingPinnedIds,
    invalidateFlowFrontendCache,
    loadPipelineGroups,
    loadPipelines,
    refreshAll,
    selectScope,
    searchInAllPipelines,
    handleSearchInput,
    handleFilterChange,
    handlePageChange,
    handleSizeChange
  }
}

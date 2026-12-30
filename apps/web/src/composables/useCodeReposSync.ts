import { computed, onUnmounted, ref, type Ref } from 'vue'
import type { YunxiaoCacheMetaDTO, YunxiaoCodeGroupDTO, YunxiaoRepoDTO } from '@proj-manager/shared'
import { yunxiaoApi } from '@/api'
import { isRequestCanceled } from '@/api/client'
import { useYunxiaoVisibilitySync } from '@/composables/useYunxiaoVisibilitySync'
import {
  buildFrontendYunxiaoScope,
  clearYunxiaoSwrCache,
  readSwrSnapshot,
  writeSwrSnapshot
} from '@/utils/yunxiao-swr-cache'

const CODEUP_GROUPS_MAX_AGE_MS = 60 * 60_000
const CODEUP_REPOS_MAX_AGE_MS = 30 * 60_000

export interface CodeReposQueryParams {
  groupId?: string
  groupPath?: string
  includeSubgroups: boolean
  search?: string
  archived?: boolean
  orderBy: string
  sort: string
  page: number
  perPage: number
}

interface CachedReposPayload {
  items: YunxiaoRepoDTO[]
  total: number
}

/**
 * 代码管理页面的 SWR 缓存与云效外部变更检测组合式函数：
 * 1. 页面挂载 / 切组时先用前端快照 0ms 呈现，消除每次打开的转圈等待；
 * 2. 服务端返回 stale 标记或用户从云效网页切回时，静默后台回源并比对 fingerprint 无感热更；
 * 3. 新建代码组/代码库或点「刷新」时立即失效缓存并强制直连云效。
 */
export function useCodeReposSync(options: {
  bound: Ref<boolean>
  userId: Ref<number | null | undefined>
  orgId: Ref<string | null | undefined>
  onGroupsLoaded: (items: YunxiaoCodeGroupDTO[]) => void
  onReposLoaded: (payload: CachedReposPayload) => void
  getReposParams: () => CodeReposQueryParams
}) {
  const { bound, userId, orgId, onGroupsLoaded, onReposLoaded, getReposParams } = options

  const swrScope = computed(() => buildFrontendYunxiaoScope(userId.value, orgId.value))
  const loadingGroups = ref(false)
  const loadingRepos = ref(false)
  const loadError = ref('')
  const backgroundSyncing = ref(false)
  const syncedAt = ref<number | null>(null)
  const fromCache = ref(false)
  const updatedNotice = ref('')

  let updatedNoticeTimer: number | null = null
  let groupsSeq = 0
  let reposSeq = 0
  let lastGroupsFingerprint = ''
  let lastReposFingerprint = ''
  let lastReposCacheKey = ''

  function flashUpdatedNotice(text = '检测到云效更新，已自动刷新') {
    updatedNotice.value = text
    if (updatedNoticeTimer) window.clearTimeout(updatedNoticeTimer)
    updatedNoticeTimer = window.setTimeout(() => {
      updatedNotice.value = ''
    }, 4200)
  }

  function invalidateCodeupFrontendCache() {
    clearYunxiaoSwrCache(`${swrScope.value}:codeup:`)
    lastGroupsFingerprint = ''
    lastReposFingerprint = ''
    lastReposCacheKey = ''
  }

  async function loadCodeGroups(opts: { forceRefresh?: boolean; background?: boolean } = {}) {
    if (!bound.value) return
    const forceRefresh = Boolean(opts.forceRefresh)
    const background = Boolean(opts.background)
    const scopeKey = swrScope.value
    const cacheKey = 'codeup:groups'

    let hydrated = false
    if (!forceRefresh && !background) {
      const snap = readSwrSnapshot<YunxiaoCodeGroupDTO[]>(scopeKey, cacheKey, CODEUP_GROUPS_MAX_AGE_MS)
      if (snap) {
        hydrated = true
        lastGroupsFingerprint = snap.fingerprint
        onGroupsLoaded(snap.data)
      }
    }

    const seq = ++groupsSeq
    const silentUi = hydrated || background
    if (!silentUi) {
      loadingGroups.value = true
    } else {
      backgroundSyncing.value = true
    }

    try {
      const res = await yunxiaoApi.listCodeGroups({
        refresh: forceRefresh,
        silentError: silentUi
      })
      if (seq !== groupsSeq) return
      const meta: YunxiaoCacheMetaDTO | undefined = res.cache
      const nextFp = meta?.fingerprint ?? String(res.items.length)
      const changed = Boolean(lastGroupsFingerprint && nextFp && lastGroupsFingerprint !== nextFp)
      lastGroupsFingerprint = nextFp
      onGroupsLoaded(res.items)

      writeSwrSnapshot(scopeKey, cacheKey, {
        data: res.items,
        syncedAt: meta?.syncedAt ?? Date.now(),
        fingerprint: nextFp
      })

      if (silentUi && changed) {
        flashUpdatedNotice()
      }

      if (!forceRefresh && meta?.stale) {
        void loadCodeGroups({ forceRefresh: true, background: true })
      }
    } catch (err: unknown) {
      if (isRequestCanceled(err) || seq !== groupsSeq) return
      if (!silentUi) {
        onGroupsLoaded([])
      }
    } finally {
      if (seq === groupsSeq) {
        loadingGroups.value = false
        if (!loadingRepos.value) backgroundSyncing.value = false
      }
    }
  }

  async function loadRepos(opts: { forceRefresh?: boolean; background?: boolean } = {}) {
    if (!bound.value) return
    const forceRefresh = Boolean(opts.forceRefresh)
    const background = Boolean(opts.background)
    const params = getReposParams()
    const scopeKey = swrScope.value
    const cacheKey = `codeup:repos:${JSON.stringify(params)}`

    let hydrated = false
    if (!forceRefresh && !background) {
      const snap = readSwrSnapshot<CachedReposPayload>(scopeKey, cacheKey, CODEUP_REPOS_MAX_AGE_MS)
      if (snap) {
        hydrated = true
        lastReposCacheKey = cacheKey
        lastReposFingerprint = snap.fingerprint
        syncedAt.value = snap.syncedAt
        fromCache.value = true
        onReposLoaded(snap.data)
      }
    }

    const seq = ++reposSeq
    const silentUi = hydrated || background
    if (silentUi) {
      backgroundSyncing.value = true
    } else {
      loadingRepos.value = true
    }
    if (!background) loadError.value = ''

    try {
      const res = await yunxiaoApi.listRepos(
        { ...params, refresh: forceRefresh },
        { silentError: silentUi }
      )
      if (seq !== reposSeq) return
      const meta: YunxiaoCacheMetaDTO | undefined = res.cache
      const nextSyncedAt = meta?.syncedAt ?? Date.now()
      const nextFp = meta?.fingerprint ?? ''
      const changed = Boolean(
        lastReposCacheKey === cacheKey &&
          lastReposFingerprint &&
          nextFp &&
          lastReposFingerprint !== nextFp
      )

      lastReposCacheKey = cacheKey
      lastReposFingerprint = nextFp
      syncedAt.value = nextSyncedAt
      fromCache.value = Boolean(meta?.hit)
      onReposLoaded({ items: res.items, total: res.total })

      writeSwrSnapshot(scopeKey, cacheKey, {
        data: { items: res.items, total: res.total },
        syncedAt: nextSyncedAt,
        fingerprint: nextFp
      })

      if (silentUi && changed) {
        flashUpdatedNotice()
      }

      if (!forceRefresh && meta?.stale) {
        void loadRepos({ forceRefresh: true, background: true })
      }
    } catch (err: unknown) {
      if (isRequestCanceled(err) || seq !== reposSeq) return
      if (!silentUi) {
        const axiosErr = err as { response?: { data?: { message?: string } } }
        loadError.value = axiosErr.response?.data?.message || '加载代码库列表失败，请检查云效 PAT 权限'
      }
    } finally {
      if (seq === reposSeq) {
        loadingRepos.value = false
        backgroundSyncing.value = false
      }
    }
  }

  async function refreshAll(forceRefresh = false) {
    if (forceRefresh) {
      invalidateCodeupFrontendCache()
    }
    await Promise.all([
      loadCodeGroups({ forceRefresh }),
      loadRepos({ forceRefresh })
    ])
  }

  // 切回代码管理标签页时静默读取服务端 Redis 最新快照（由后端定时轻量探针热更新，避免穿透强刷云效）
  useYunxiaoVisibilitySync({
    isEnabled: () => bound.value && !loadingRepos.value && !loadingGroups.value && !backgroundSyncing.value,
    getLastSyncedAt: () => syncedAt.value,
    onCheckUpdates: async () => {
      await Promise.all([
        loadCodeGroups({ forceRefresh: false, background: true }),
        loadRepos({ forceRefresh: false, background: true })
      ])
    },
    minIntervalMs: 20_000
  })

  onUnmounted(() => {
    if (updatedNoticeTimer) window.clearTimeout(updatedNoticeTimer)
  })

  return {
    loadingGroups,
    loadingRepos,
    loadError,
    backgroundSyncing,
    syncedAt,
    fromCache,
    updatedNotice,
    invalidateCodeupFrontendCache,
    loadCodeGroups,
    loadRepos,
    refreshAll
  }
}

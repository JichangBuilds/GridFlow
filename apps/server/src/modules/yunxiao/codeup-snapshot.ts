import type {
  YunxiaoBranchDTO,
  YunxiaoCacheMetaDTO,
  YunxiaoCodeGroupDTO,
  YunxiaoRepoDTO
} from '@proj-manager/shared'
import { env } from '../../config/env.js'
import {
  listYunxiaoBranches,
  listYunxiaoCodeGroups,
  listYunxiaoRepos,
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

const MAX_SNAPSHOT_PAGES = 5
const SNAPSHOT_PER_PAGE = 100
const MAX_SNAPSHOT_REPOS = MAX_SNAPSHOT_PAGES * SNAPSHOT_PER_PAGE
const QUERY_FALLBACK_TTL_MS = 15 * 60_000
const BRANCHES_CACHE_TTL_MS = 2 * 60_000

export type CodeupRepoBucket = 'active' | 'archived' | 'all'

export interface CodeupSnapshotContext {
  apiBaseUrl: string
  orgId: string
  token: string
}

export interface CodeupSnapshotDeps {
  store?: YunxiaoCacheBackend
  cacheTtlMs?: number
  now?: () => number
}

interface CodeupGroupsSnapshot {
  items: YunxiaoCodeGroupDTO[]
  source: 'api' | 'derived'
  syncedAt: number
  fingerprint: string
  version: number
}

interface CodeupReposBucketSnapshot {
  items: YunxiaoRepoDTO[]
  total: number
  complete: boolean
  syncedAt: number
  checkedAt: number
  fingerprint: string
  topFingerprint: string
  version: number
}

export interface CodeupReposQueryParams {
  groupId?: string
  groupPath?: string
  includeSubgroups?: boolean
  search?: string
  archived?: boolean
  orderBy?: string
  sort?: string
  page?: number
  perPage?: number
  refresh?: boolean
}

const inFlightTasks = new Map<string, Promise<unknown>>()

function singleflight<T>(key: string, fn: () => Promise<T>): Promise<T> {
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

function codeupKey(scope: string, suffix: string): string {
  return `u:${scope}:codeup:${suffix}`
}

function resolveBucket(archived?: boolean): CodeupRepoBucket {
  if (archived === false) return 'active'
  if (archived === true) return 'archived'
  return 'all'
}

function bucketToArchivedParam(bucket: CodeupRepoBucket): boolean | undefined {
  if (bucket === 'active') return false
  if (bucket === 'archived') return true
  return undefined
}

function isAuthRevokedError(err: unknown): boolean {
  return (
    err instanceof YunxiaoApiError &&
    (err.code === 'YUNXIAO_AUTH_FAILED' || err.code === 'YUNXIAO_FORBIDDEN')
  )
}

async function handleRevocationIfNeeded(
  err: unknown,
  scope: string,
  store: YunxiaoCacheBackend
): Promise<never> {
  if (isAuthRevokedError(err)) {
    await invalidateYunxiaoScopeStore(scope, undefined, store).catch(() => {})
  }
  throw err
}

function computeTopReposFingerprint(total: number, items: YunxiaoRepoDTO[]): string {
  const top = items.slice(0, 20).map((r) => [
    r.id,
    r.name,
    r.pathWithNamespace,
    r.archived,
    r.defaultBranch ?? null,
    r.lastActivityAt ?? null,
    r.updatedAt ?? null
  ])
  return computeYunxiaoFingerprint({ total, top })
}

function computeReposListFingerprint(items: YunxiaoRepoDTO[], total: number): string {
  return computeYunxiaoFingerprint({
    total,
    items: items.map((r) => [
      r.id,
      r.name,
      r.pathWithNamespace,
      r.archived,
      r.defaultBranch ?? null,
      r.lastActivityAt ?? null,
      r.updatedAt ?? null
    ])
  })
}

function compareTimestamp(a: string | null | undefined, b: string | null | undefined): number {
  const ta = a ? Date.parse(a) : 0
  const tb = b ? Date.parse(b) : 0
  const safeA = Number.isFinite(ta) ? ta : 0
  const safeB = Number.isFinite(tb) ? tb : 0
  return safeA - safeB
}

function sortReposLocally(items: YunxiaoRepoDTO[], orderBy?: string, sort?: string): YunxiaoRepoDTO[] {
  const dir = (sort || 'desc').toLowerCase() === 'asc' ? 1 : -1
  const field = orderBy || 'last_activity_at'
  return [...items].sort((a, b) => {
    let cmp = 0
    if (field === 'name') {
      cmp = a.name.localeCompare(b.name, 'zh-CN')
    } else if (field === 'path') {
      cmp = a.pathWithNamespace.localeCompare(b.pathWithNamespace, 'zh-CN')
    } else if (field === 'created_at') {
      cmp = compareTimestamp(a.createdAt, b.createdAt)
    } else if (field === 'updated_at') {
      cmp = compareTimestamp(a.updatedAt, b.updatedAt)
    } else {
      cmp = compareTimestamp(a.lastActivityAt ?? a.updatedAt, b.lastActivityAt ?? b.updatedAt)
    }
    if (cmp !== 0) return cmp * dir
    return a.id.localeCompare(b.id, undefined, { numeric: true })
  })
}

function filterReposLocally(
  items: YunxiaoRepoDTO[],
  params: CodeupReposQueryParams,
  groups?: YunxiaoCodeGroupDTO[]
): YunxiaoRepoDTO[] {
  const trimmedGroupId = params.groupId?.trim() || ''
  let targetGroupPath = params.groupPath?.trim().replace(/^\/+|\/+$/g, '') || ''
  const includeSubgroups = params.includeSubgroups !== false

  // 若仅传了数字 groupId 未传 groupPath，尝试从已缓存的代码组树中还原相对路径以支持包含子组过滤
  if (!targetGroupPath && trimmedGroupId && /^\d+$/.test(trimmedGroupId) && groups?.length) {
    const matchedGroup = groups.find((g) => g.id === trimmedGroupId)
    if (matchedGroup?.pathWithNamespace) {
      const segs = matchedGroup.pathWithNamespace.split('/').filter(Boolean)
      targetGroupPath = segs.length > 1 ? segs.slice(1).join('/') : segs.join('/')
    }
  }

  let out = items
  if (trimmedGroupId === '__root__') {
    out = out.filter((r) => !r.groupPath)
  } else if (targetGroupPath) {
    out = out.filter((r) => {
      if (r.groupPath === targetGroupPath) return true
      if (includeSubgroups && r.groupPath.startsWith(`${targetGroupPath}/`)) return true
      if (trimmedGroupId && /^\d+$/.test(trimmedGroupId) && r.namespaceId === trimmedGroupId) {
        return true
      }
      return false
    })
  } else if (trimmedGroupId && /^\d+$/.test(trimmedGroupId)) {
    out = out.filter((r) => r.namespaceId === trimmedGroupId)
  }

  if (params.archived !== undefined) {
    out = out.filter((r) => r.archived === params.archived)
  }

  const kw = params.search?.trim().toLowerCase()
  if (kw) {
    out = out.filter(
      (r) =>
        r.name.toLowerCase().includes(kw) ||
        r.path.toLowerCase().includes(kw) ||
        r.pathWithNamespace.toLowerCase().includes(kw) ||
        (r.description ? r.description.toLowerCase().includes(kw) : false)
    )
  }

  return sortReposLocally(out, params.orderBy, params.sort)
}

async function fetchCodeupBucketSnapshot(
  ctx: CodeupSnapshotContext,
  scope: string,
  bucket: CodeupRepoBucket,
  deps: CodeupSnapshotDeps
): Promise<CodeupReposBucketSnapshot> {
  const store = deps.store ?? yunxiaoStore
  const ttlMs = deps.cacheTtlMs ?? env.YUNXIAO_CACHE_TTL_MS
  const now = deps.now ?? (() => Date.now())
  const startVer = await getYunxiaoScopeVersion(scope, store)

  const flightKey = `codeup:bucket:${scope}:${bucket}:${startVer}`
  return singleflight(flightKey, async () => {
    try {
      const archivedParam = bucketToArchivedParam(bucket)
      const all: YunxiaoRepoDTO[] = []
      const seen = new Set<string>()
      let reportedTotal = 0
      let complete = true

      for (let page = 1; page <= MAX_SNAPSHOT_PAGES; page++) {
        const res = await listYunxiaoRepos(ctx.apiBaseUrl, ctx.token, ctx.orgId, {
          archived: archivedParam,
          orderBy: 'last_activity_at',
          sort: 'desc',
          page,
          perPage: SNAPSHOT_PER_PAGE
        })
        reportedTotal = Math.max(reportedTotal, res.total)
        for (const repo of res.items) {
          if (!repo.id || seen.has(repo.id)) continue
          seen.add(repo.id)
          all.push(repo)
        }
        if (res.items.length < SNAPSHOT_PER_PAGE || all.length >= res.total) {
          break
        }
        if (page === MAX_SNAPSHOT_PAGES && (res.total > all.length || res.items.length >= SNAPSHOT_PER_PAGE)) {
          complete = false
        }
      }

      const total = complete ? all.length : Math.max(reportedTotal, all.length)
      const syncedAt = now()
      const snapshot: CodeupReposBucketSnapshot = {
        items: all,
        total,
        complete: complete && total <= MAX_SNAPSHOT_REPOS,
        syncedAt,
        checkedAt: syncedAt,
        fingerprint: computeReposListFingerprint(all, total),
        topFingerprint: computeTopReposFingerprint(total, all),
        version: startVer
      }

      if ((await getYunxiaoScopeVersion(scope, store)) === startVer) {
        await store.setJson(codeupKey(scope, `repos:${bucket}`), snapshot, ttlMs)
      }
      return snapshot
    } catch (err) {
      return handleRevocationIfNeeded(err, scope, store)
    }
  })
}

/**
 * 1. 获取可见代码组树（Redis 24h 快照）。
 */
export async function getCodeupGroupsCached(
  ctx: CodeupSnapshotContext,
  options: { forceRefresh?: boolean } = {},
  deps: CodeupSnapshotDeps = {}
): Promise<{ items: YunxiaoCodeGroupDTO[]; source: 'api' | 'derived'; cache: YunxiaoCacheMetaDTO }> {
  const store = deps.store ?? yunxiaoStore
  const ttlMs = deps.cacheTtlMs ?? env.YUNXIAO_CACHE_TTL_MS
  const now = deps.now ?? (() => Date.now())
  const scope = buildYunxiaoScopeKey(ctx.apiBaseUrl, ctx.orgId, ctx.token)
  const key = codeupKey(scope, 'groups')

  if (!options.forceRefresh) {
    const cached = await store.getJson<CodeupGroupsSnapshot>(key)
    if (cached) {
      return {
        items: cached.items,
        source: cached.source,
        cache: {
          hit: true,
          stale: false,
          syncedAt: cached.syncedAt,
          fingerprint: cached.fingerprint
        }
      }
    }
  }

  const startVer = await getYunxiaoScopeVersion(scope, store)
  const flightKey = `codeup:groups:${scope}:${startVer}`
  const fresh = await singleflight(flightKey, async () => {
    try {
      const res = await listYunxiaoCodeGroups(ctx.apiBaseUrl, ctx.token, ctx.orgId)
      const syncedAt = now()
      const snapshot: CodeupGroupsSnapshot = {
        items: res.items,
        source: res.source,
        syncedAt,
        fingerprint: computeYunxiaoFingerprint(res),
        version: startVer
      }
      if ((await getYunxiaoScopeVersion(scope, store)) === startVer) {
        await store.setJson(key, snapshot, ttlMs)
      }
      return snapshot
    } catch (err) {
      return handleRevocationIfNeeded(err, scope, store)
    }
  })

  return {
    items: fresh.items,
    source: fresh.source,
    cache: {
      hit: false,
      stale: false,
      syncedAt: fresh.syncedAt,
      fingerprint: fresh.fingerprint
    }
  }
}

/**
 * 2. 获取代码库列表：
 *    - 组织代码库 ≤ 500 个时，整桶存入 Redis，切换代码组/搜索/排序/翻页全部本地毫秒级返回；
 *    - 超过 500 个时自动回退为按查询条件缓存（15 分钟 TTL）。
 */
export async function listCodeupReposCached(
  ctx: CodeupSnapshotContext,
  params: CodeupReposQueryParams = {},
  deps: CodeupSnapshotDeps = {}
): Promise<{
  items: YunxiaoRepoDTO[]
  total: number
  page: number
  perPage: number
  cache: YunxiaoCacheMetaDTO
}> {
  const store = deps.store ?? yunxiaoStore
  const now = deps.now ?? (() => Date.now())
  const scope = buildYunxiaoScopeKey(ctx.apiBaseUrl, ctx.orgId, ctx.token)
  const page = Math.max(1, Math.floor(params.page ?? 1))
  const perPage = Math.min(100, Math.max(1, Math.floor(params.perPage ?? 20)))
  const bucket = resolveBucket(params.archived)
  const forceRefresh = Boolean(params.refresh)

  let bucketSnap = forceRefresh
    ? null
    : await store.getJson<CodeupReposBucketSnapshot>(codeupKey(scope, `repos:${bucket}`))
  let hit = Boolean(bucketSnap)

  if (!bucketSnap) {
    bucketSnap = await fetchCodeupBucketSnapshot(ctx, scope, bucket, deps)
    hit = false
  }

  if (bucketSnap.complete) {
    const groupsSnap = await store.getJson<CodeupGroupsSnapshot>(codeupKey(scope, 'groups'))
    const filtered = filterReposLocally(bucketSnap.items, params, groupsSnap?.items)
    const total = filtered.length
    const totalPages = Math.max(1, Math.ceil(total / perPage))
    const safePage = Math.min(page, totalPages)
    const pageItems = filtered.slice((safePage - 1) * perPage, safePage * perPage)
    return {
      items: pageItems,
      total,
      page: safePage,
      perPage,
      cache: {
        hit,
        stale: false,
        syncedAt: bucketSnap.syncedAt,
        fingerprint: computeReposListFingerprint(pageItems, total)
      }
    }
  }

  // 超大规模组织（> 500 仓库）回退：按查询条件单独缓存
  const queryKey = codeupKey(
    scope,
    `repos-q:${computeYunxiaoFingerprint({
      groupId: params.groupId ?? '',
      groupPath: params.groupPath ?? '',
      includeSubgroups: params.includeSubgroups !== false,
      search: params.search ?? '',
      archived: params.archived ?? null,
      orderBy: params.orderBy ?? 'last_activity_at',
      sort: params.sort ?? 'desc',
      page,
      perPage
    })}`
  )

  if (!forceRefresh) {
    const qCached = await store.getJson<{
      items: YunxiaoRepoDTO[]
      total: number
      page: number
      perPage: number
      syncedAt: number
      fingerprint: string
    }>(queryKey)
    if (qCached) {
      return {
        items: qCached.items,
        total: qCached.total,
        page: qCached.page,
        perPage: qCached.perPage,
        cache: {
          hit: true,
          stale: false,
          syncedAt: qCached.syncedAt,
          fingerprint: qCached.fingerprint
        }
      }
    }
  }

  try {
    const res = await listYunxiaoRepos(ctx.apiBaseUrl, ctx.token, ctx.orgId, {
      ...params,
      page,
      perPage
    })
    const syncedAt = now()
    const fingerprint = computeReposListFingerprint(res.items, res.total)
    await store
      .setJson(queryKey, { ...res, syncedAt, fingerprint }, QUERY_FALLBACK_TTL_MS)
      .catch(() => {})
    return {
      ...res,
      cache: {
        hit: false,
        stale: false,
        syncedAt,
        fingerprint
      }
    }
  } catch (err) {
    return handleRevocationIfNeeded(err, scope, store)
  }
}

/**
 * 3. 分支列表短期缓存（2 分钟）：显著加速服务部署「触发部署弹窗」分支下拉加载。
 */
export async function listCodeupBranchesCached(
  ctx: CodeupSnapshotContext,
  repoId: string,
  params: { search?: string; page?: number; perPage?: number; refresh?: boolean } = {},
  deps: CodeupSnapshotDeps = {}
): Promise<YunxiaoBranchDTO[]> {
  const store = deps.store ?? yunxiaoStore
  const scope = buildYunxiaoScopeKey(ctx.apiBaseUrl, ctx.orgId, ctx.token)
  const key = codeupKey(
    scope,
    `branches:${computeYunxiaoFingerprint({
      repoId,
      search: params.search ?? '',
      page: params.page ?? 1,
      perPage: params.perPage ?? 50
    })}`
  )

  if (!params.refresh) {
    const cached = await store.getJson<YunxiaoBranchDTO[]>(key)
    if (cached) return cached
  }

  try {
    const items = await listYunxiaoBranches(ctx.apiBaseUrl, ctx.token, ctx.orgId, repoId, {
      search: params.search,
      page: params.page,
      perPage: params.perPage
    })
    await store.setJson(key, items, BRANCHES_CACHE_TTL_MS).catch(() => {})
    return items
  } catch (err) {
    return handleRevocationIfNeeded(err, scope, store)
  }
}

/**
 * 新建代码组/代码库后的精准失效：递增版本号并清理当前用户的 codeup 快照。
 */
export async function invalidateCodeupAfterCreate(
  ctx: CodeupSnapshotContext,
  deps: CodeupSnapshotDeps = {}
): Promise<void> {
  const store = deps.store ?? yunxiaoStore
  const scope = buildYunxiaoScopeKey(ctx.apiBaseUrl, ctx.orgId, ctx.token)
  await invalidateYunxiaoScopeStore(scope, 'codeup', store)
}

/**
 * 后台慢频代码库轻量探针（默认每 5 分钟）：
 * 先仅发 1 次 Top 20 最近活跃仓库请求比对指纹；
 * 无变更直接结束；有变更则直接后台拉新并原子覆盖 Redis（不删缓存制造冷穿透）。
 */
export async function syncUserCodeupIncremental(
  ctx: CodeupSnapshotContext,
  deps: CodeupSnapshotDeps = {}
): Promise<{ skipped: boolean; changed: boolean }> {
  const store = deps.store ?? yunxiaoStore
  const ttlMs = deps.cacheTtlMs ?? env.YUNXIAO_CACHE_TTL_MS
  const now = deps.now ?? (() => Date.now())
  const scope = buildYunxiaoScopeKey(ctx.apiBaseUrl, ctx.orgId, ctx.token)

  const [groupsSnap, activeSnap, allSnap] = await Promise.all([
    store.getJson<CodeupGroupsSnapshot>(codeupKey(scope, 'groups')),
    store.getJson<CodeupReposBucketSnapshot>(codeupKey(scope, 'repos:active')),
    store.getJson<CodeupReposBucketSnapshot>(codeupKey(scope, 'repos:all'))
  ])

  if (!groupsSnap && !activeSnap && !allSnap) {
    return { skipped: true, changed: false }
  }

  const probeBucket: CodeupRepoBucket = activeSnap ? 'active' : 'all'
  const baseline = activeSnap ?? allSnap
  const startVer = await getYunxiaoScopeVersion(scope, store)

  try {
    // 轻量 1 次探针请求：拉取按最近活跃排序的第 1 页前 20 条
    const probe = await listYunxiaoRepos(ctx.apiBaseUrl, ctx.token, ctx.orgId, {
      archived: bucketToArchivedParam(probeBucket),
      orderBy: 'last_activity_at',
      sort: 'desc',
      page: 1,
      perPage: 20
    })
    const probeFp = computeTopReposFingerprint(probe.total, probe.items)

    if (baseline && baseline.topFingerprint === probeFp) {
      if ((await getYunxiaoScopeVersion(scope, store)) === startVer) {
        const updated: CodeupReposBucketSnapshot = { ...baseline, checkedAt: now() }
        await store.setJson(codeupKey(scope, `repos:${probeBucket}`), updated, ttlMs)
      }
      return { skipped: false, changed: false }
    }

    // 检测到代码库变动：原子热更新已缓存的桶与代码组（不删除旧值让用户撞空）
    const tasks: Promise<unknown>[] = []
    if (activeSnap) tasks.push(fetchCodeupBucketSnapshot(ctx, scope, 'active', deps))
    if (allSnap) tasks.push(fetchCodeupBucketSnapshot(ctx, scope, 'all', deps))
    if (groupsSnap) {
      tasks.push(
        (async () => {
          const res = await listYunxiaoCodeGroups(ctx.apiBaseUrl, ctx.token, ctx.orgId)
          if ((await getYunxiaoScopeVersion(scope, store)) === startVer) {
            const syncedAt = now()
            await store.setJson(
              codeupKey(scope, 'groups'),
              {
                items: res.items,
                source: res.source,
                syncedAt,
                fingerprint: computeYunxiaoFingerprint(res),
                version: startVer
              } satisfies CodeupGroupsSnapshot,
              ttlMs
            )
          }
        })()
      )
    }

    await Promise.all(tasks)
    // 超大组织回退查询缓存需要清理，确保新代码库可见
    if ((activeSnap && !activeSnap.complete) || (allSnap && !allSnap.complete)) {
      await store.delByPrefix(codeupKey(scope, 'repos-q:'))
    }

    return { skipped: false, changed: true }
  } catch (err) {
    return handleRevocationIfNeeded(err, scope, store)
  }
}

export async function bumpCodeupVersion(
  ctx: CodeupSnapshotContext,
  store: YunxiaoCacheBackend = yunxiaoStore
): Promise<number> {
  const scope = buildYunxiaoScopeKey(ctx.apiBaseUrl, ctx.orgId, ctx.token)
  return bumpYunxiaoScopeVersion(scope, store)
}

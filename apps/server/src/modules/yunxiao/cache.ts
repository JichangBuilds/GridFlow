import { createHash } from 'node:crypto'
import type { YunxiaoCacheMetaDTO } from '@proj-manager/shared'
import { YunxiaoApiError } from './client.js'

export type YunxiaoCacheDomain =
  | 'codeup:groups'
  | 'codeup:repos'
  | 'flow:groups'
  | 'flow:visible-pipelines'
  | 'flow:pipelines'
  | 'flow:recent'
  | 'flow:by-ids'

export interface YunxiaoCachePolicy {
  /** 新鲜期（毫秒）：此时间内直接命中，不回源云效 */
  freshTtlMs: number
  /** 陈旧容忍期（毫秒）：超出 fresh 但未超 stale 时秒返旧值，并异步单飞回源检测改动 */
  staleTtlMs: number
}

export const YUNXIAO_CACHE_POLICIES: Record<YunxiaoCacheDomain, YunxiaoCachePolicy> = {
  'codeup:groups': { freshTtlMs: 5 * 60_000, staleTtlMs: 30 * 60_000 },
  'codeup:repos': { freshTtlMs: 90_000, staleTtlMs: 10 * 60_000 },
  'flow:groups': { freshTtlMs: 3 * 60_000, staleTtlMs: 15 * 60_000 },
  'flow:visible-pipelines': { freshTtlMs: 45_000, staleTtlMs: 5 * 60_000 },
  'flow:pipelines': { freshTtlMs: 30_000, staleTtlMs: 3 * 60_000 },
  'flow:recent': { freshTtlMs: 25_000, staleTtlMs: 3 * 60_000 },
  'flow:by-ids': { freshTtlMs: 25_000, staleTtlMs: 3 * 60_000 }
}

interface CacheEntry<T = unknown> {
  scope: string
  domain: YunxiaoCacheDomain
  value: T
  syncedAt: number
  fingerprint: string
  version: number
}

interface InFlightEntry<T = unknown> {
  scope: string
  domain: YunxiaoCacheDomain
  version: number
  promise: Promise<{ value: T; syncedAt: number; fingerprint: string }>
}

export interface SwrFetchOptions<T> {
  scope: string
  domain: YunxiaoCacheDomain
  subKey: string
  forceRefresh?: boolean
  policy?: YunxiaoCachePolicy
  fetcher: () => Promise<T>
  fingerprintFn?: (value: T) => string
}

export interface SwrFetchResult<T> {
  value: T
  cache: YunxiaoCacheMetaDTO
}

export function buildYunxiaoScopeKey(apiBaseUrl: string, orgId: string, token: string): string {
  const normalizedBase = (apiBaseUrl || 'https://openapi-rdc.aliyuncs.com').trim().replace(/\/+$/, '')
  return createHash('sha256')
    .update(JSON.stringify([normalizedBase, orgId.trim(), token.trim()]))
    .digest('hex')
    .slice(0, 32)
}

export function computeYunxiaoFingerprint(value: unknown): string {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex').slice(0, 16)
}

function isAuthRevokedError(err: unknown): boolean {
  return (
    err instanceof YunxiaoApiError &&
    (err.code === 'YUNXIAO_AUTH_FAILED' || err.code === 'YUNXIAO_FORBIDDEN')
  )
}

/**
 * 按凭据严格隔离的云效 SWR（Stale-While-Revalidate）内存缓存。
 *
 * 安全与一致性原则：
 * 1. Key 强绑定 sha256(apiBaseUrl, orgId, token)，绝不跨用户或跨组织共享可见范围；
 * 2. 写操作（触发部署、终止、新建流水线/代码组/代码库、换绑）递增版本号并清理缓存，
 *    同时阻止旧版本号的在途请求回写脏数据；
 * 3. 上游鉴权失效（401/403）时立即驱逐整个凭据域的缓存，避免已撤销权限继续看到旧数据；
 * 4. 命中 stale 时立即返回旧数据并单飞触发后台回源，前端可基于 stale/fingerprint 无感热更新。
 */
export class YunxiaoSwrCache {
  private readonly maxEntries: number
  private readonly now: () => number
  private readonly entries = new Map<string, CacheEntry>()
  private readonly inFlight = new Map<string, InFlightEntry>()
  private readonly scopeVersions = new Map<string, number>()
  private readonly domainVersions = new Map<string, number>()
  private versionSeq = 0

  constructor(options: { maxEntries?: number; now?: () => number } = {}) {
    this.maxEntries = options.maxEntries ?? 600
    this.now = options.now ?? (() => Date.now())
  }

  private fullKey(scope: string, domain: YunxiaoCacheDomain, subKey: string): string {
    return `${scope}|${domain}|${subKey}`
  }

  private domainVersionKey(scope: string, domain: YunxiaoCacheDomain): string {
    return `${scope}|${domain}`
  }

  private currentVersion(scope: string, domain: YunxiaoCacheDomain): number {
    return Math.max(
      this.scopeVersions.get(scope) ?? 0,
      this.domainVersions.get(this.domainVersionKey(scope, domain)) ?? 0
    )
  }

  private touchEntry(key: string, entry: CacheEntry) {
    this.entries.delete(key)
    this.entries.set(key, entry)
    while (this.entries.size > this.maxEntries) {
      const oldestKey = this.entries.keys().next().value
      if (!oldestKey) break
      this.entries.delete(oldestKey)
    }
  }

  private startRefresh<T>(
    key: string,
    scope: string,
    domain: YunxiaoCacheDomain,
    fetcher: () => Promise<T>,
    fingerprintFn: (value: T) => string
  ): Promise<{ value: T; syncedAt: number; fingerprint: string }> {
    const startedVersion = this.currentVersion(scope, domain)
    const existing = this.inFlight.get(key) as InFlightEntry<T> | undefined
    if (existing && existing.version === startedVersion) {
      return existing.promise
    }

    let inFlightEntry!: InFlightEntry<T>
    const promise = (async () => {
      try {
        const value = await fetcher()
        const syncedAt = this.now()
        const fingerprint = fingerprintFn(value)
        if (this.currentVersion(scope, domain) === startedVersion) {
          this.touchEntry(key, {
            scope,
            domain,
            value,
            syncedAt,
            fingerprint,
            version: startedVersion
          })
        }
        return { value, syncedAt, fingerprint }
      } catch (err) {
        if (isAuthRevokedError(err)) {
          this.invalidateScope(scope)
        }
        throw err
      } finally {
        if (this.inFlight.get(key) === inFlightEntry) {
          this.inFlight.delete(key)
        }
      }
    })()

    inFlightEntry = { scope, domain, version: startedVersion, promise }
    this.inFlight.set(key, inFlightEntry)
    return promise
  }

  async getOrFetch<T>(options: SwrFetchOptions<T>): Promise<SwrFetchResult<T>> {
    const {
      scope,
      domain,
      subKey,
      forceRefresh = false,
      policy = YUNXIAO_CACHE_POLICIES[domain],
      fetcher,
      fingerprintFn = computeYunxiaoFingerprint
    } = options
    const key = this.fullKey(scope, domain, subKey)
    const nowTs = this.now()

    if (!forceRefresh) {
      const existing = this.entries.get(key) as CacheEntry<T> | undefined
      if (existing && existing.version === this.currentVersion(scope, domain)) {
        const age = Math.max(0, nowTs - existing.syncedAt)
        if (age <= policy.freshTtlMs) {
          this.touchEntry(key, existing)
          return {
            value: existing.value,
            cache: {
              hit: true,
              stale: false,
              syncedAt: existing.syncedAt,
              fingerprint: existing.fingerprint
            }
          }
        }
        if (age <= policy.staleTtlMs) {
          this.touchEntry(key, existing)
          // 后台单飞回源刷新，失败静默吞掉（401/403 会在 startRefresh 内驱逐整个 scope）
          void this.startRefresh(key, scope, domain, fetcher, fingerprintFn).catch(() => {})
          return {
            value: existing.value,
            cache: {
              hit: true,
              stale: true,
              syncedAt: existing.syncedAt,
              fingerprint: existing.fingerprint
            }
          }
        }
        // 已超出 staleTtlMs，淘汰旧记录
        this.entries.delete(key)
      }
    }

    const fresh = await this.startRefresh(key, scope, domain, fetcher, fingerprintFn)
    return {
      value: fresh.value,
      cache: {
        hit: false,
        stale: false,
        syncedAt: fresh.syncedAt,
        fingerprint: fresh.fingerprint
      }
    }
  }

  /**
   * 仅更新指定域下的缓存条目（例如增量轮询刷新运行中流水线状态后，就地同步缓存避免下次命中旧状态）。
   */
  patchDomainEntries<T>(
    scope: string,
    domains: readonly YunxiaoCacheDomain[],
    patcher: (value: T) => { updated: boolean; value: T; fingerprint?: string }
  ): number {
    const domainSet = new Set(domains)
    const nowTs = this.now()
    let count = 0
    for (const [key, entry] of this.entries) {
      if (entry.scope !== scope || !domainSet.has(entry.domain)) continue
      if (entry.version !== this.currentVersion(scope, entry.domain)) continue
      const res = patcher(entry.value as T)
      if (!res.updated) continue
      entry.value = res.value
      entry.syncedAt = nowTs
      entry.fingerprint = res.fingerprint ?? computeYunxiaoFingerprint(res.value)
      count++
    }
    return count
  }

  invalidateScope(scope: string, domains?: readonly YunxiaoCacheDomain[]): void {
    const nextVer = ++this.versionSeq
    if (!domains || domains.length === 0) {
      this.scopeVersions.set(scope, nextVer)
      for (const [key, entry] of this.entries) {
        if (entry.scope === scope) this.entries.delete(key)
      }
      for (const [key, flight] of this.inFlight) {
        if (flight.scope === scope) this.inFlight.delete(key)
      }
      return
    }

    const domainSet = new Set(domains)
    for (const d of domainSet) {
      this.domainVersions.set(this.domainVersionKey(scope, d), nextVer)
    }
    for (const [key, entry] of this.entries) {
      if (entry.scope === scope && domainSet.has(entry.domain)) {
        this.entries.delete(key)
      }
    }
    for (const [key, flight] of this.inFlight) {
      if (flight.scope === scope && domainSet.has(flight.domain)) {
        this.inFlight.delete(key)
      }
    }
  }

  clearAll(): void {
    this.versionSeq++
    this.entries.clear()
    this.inFlight.clear()
    this.scopeVersions.clear()
    this.domainVersions.clear()
  }

  get size(): number {
    return this.entries.size
  }
}

export const yunxiaoSwrCache = new YunxiaoSwrCache()

export const FLOW_RUN_DOMAINS: readonly YunxiaoCacheDomain[] = [
  'flow:recent',
  'flow:pipelines',
  'flow:by-ids'
]

export const FLOW_ALL_DOMAINS: readonly YunxiaoCacheDomain[] = [
  'flow:groups',
  'flow:visible-pipelines',
  'flow:pipelines',
  'flow:recent',
  'flow:by-ids'
]

export const CODEUP_ALL_DOMAINS: readonly YunxiaoCacheDomain[] = [
  'codeup:groups',
  'codeup:repos'
]

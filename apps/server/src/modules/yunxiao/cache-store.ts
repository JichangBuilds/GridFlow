import { randomUUID } from 'node:crypto'
import type { Redis } from 'ioredis'
import { env } from '../../config/env.js'
import { getRedisClient } from '../../lib/redis.js'

const RELEASE_LOCK_LUA = `
if redis.call("get", KEYS[1]) == ARGV[1] then
  return redis.call("del", KEYS[1])
else
  return 0
end
`

export interface YunxiaoCacheBackend {
  getJson<T>(key: string): Promise<T | null>
  setJson<T>(key: string, value: T, ttlMs: number): Promise<void>
  del(...keys: string[]): Promise<void>
  delByPrefix(prefix: string): Promise<number>
  hgetJson<T>(key: string, field: string): Promise<T | null>
  hmgetJson<T>(key: string, fields: string[]): Promise<Record<string, T | null>>
  hgetallJson<T>(key: string): Promise<Record<string, T>>
  hsetJson<T>(key: string, entries: Record<string, T>, ttlMs: number): Promise<void>
  hdel(key: string, ...fields: string[]): Promise<void>
  incr(key: string, ttlMs?: number): Promise<number>
  getNumber(key: string): Promise<number | null>
  zadd(key: string, score: number, member: string, ttlMs?: number): Promise<void>
  zrangeByScore(key: string, min: number, max: number): Promise<string[]>
  zrem(key: string, ...members: string[]): Promise<void>
  zremRangeByScore(key: string, min: number, max: number): Promise<void>
  acquireLock(key: string, ttlMs: number): Promise<(() => Promise<void>) | null>
}

interface MemoryRecord {
  kind: 'string' | 'hash' | 'zset' | 'lock'
  value: unknown
  expiresAt: number | null
}

/**
 * 进程内缓存后端：供单元测试与 Redis 未连接/抖动时的自动降级兜底使用。
 */
export class MemoryYunxiaoStore implements YunxiaoCacheBackend {
  private readonly now: () => number
  private readonly maxKeys: number
  private readonly records = new Map<string, MemoryRecord>()

  constructor(options: { now?: () => number; maxKeys?: number } = {}) {
    this.now = options.now ?? (() => Date.now())
    this.maxKeys = options.maxKeys ?? 1500
  }

  private readRecord(key: string, expectedKind?: MemoryRecord['kind']): MemoryRecord | null {
    const rec = this.records.get(key)
    if (!rec) return null
    if (rec.expiresAt !== null && rec.expiresAt <= this.now()) {
      this.records.delete(key)
      return null
    }
    if (expectedKind && rec.kind !== expectedKind) return null
    return rec
  }

  private writeRecord(key: string, record: MemoryRecord): void {
    this.records.delete(key)
    this.records.set(key, record)
    while (this.records.size > this.maxKeys) {
      const oldest = this.records.keys().next().value
      if (!oldest) break
      this.records.delete(oldest)
    }
  }

  private calcExpiry(ttlMs?: number): number | null {
    if (ttlMs === undefined || ttlMs <= 0) return null
    return this.now() + ttlMs
  }

  async getJson<T>(key: string): Promise<T | null> {
    const rec = this.readRecord(key, 'string')
    if (!rec) return null
    try {
      return JSON.parse(String(rec.value)) as T
    } catch {
      this.records.delete(key)
      return null
    }
  }

  async setJson<T>(key: string, value: T, ttlMs: number): Promise<void> {
    this.writeRecord(key, {
      kind: 'string',
      value: JSON.stringify(value),
      expiresAt: this.calcExpiry(ttlMs)
    })
  }

  async del(...keys: string[]): Promise<void> {
    for (const k of keys) {
      this.records.delete(k)
    }
  }

  async delByPrefix(prefix: string): Promise<number> {
    let deleted = 0
    for (const key of Array.from(this.records.keys())) {
      if (key.startsWith(prefix)) {
        this.records.delete(key)
        deleted++
      }
    }
    return deleted
  }

  async hgetJson<T>(key: string, field: string): Promise<T | null> {
    const rec = this.readRecord(key, 'hash')
    if (!rec) return null
    const map = rec.value as Map<string, string>
    const raw = map.get(field)
    if (raw === undefined) return null
    try {
      return JSON.parse(raw) as T
    } catch {
      return null
    }
  }

  async hmgetJson<T>(key: string, fields: string[]): Promise<Record<string, T | null>> {
    const out: Record<string, T | null> = {}
    const rec = this.readRecord(key, 'hash')
    const map = rec ? (rec.value as Map<string, string>) : null
    for (const field of fields) {
      const raw = map?.get(field)
      if (raw === undefined) {
        out[field] = null
      } else {
        try {
          out[field] = JSON.parse(raw) as T
        } catch {
          out[field] = null
        }
      }
    }
    return out
  }

  async hgetallJson<T>(key: string): Promise<Record<string, T>> {
    const out: Record<string, T> = {}
    const rec = this.readRecord(key, 'hash')
    if (!rec) return out
    const map = rec.value as Map<string, string>
    for (const [field, raw] of map.entries()) {
      try {
        out[field] = JSON.parse(raw) as T
      } catch {
        // skip corrupted entry
      }
    }
    return out
  }

  async hsetJson<T>(key: string, entries: Record<string, T>, ttlMs: number): Promise<void> {
    const pairs = Object.entries(entries)
    if (pairs.length === 0) return
    const existing = this.readRecord(key, 'hash')
    const map = existing ? (existing.value as Map<string, string>) : new Map<string, string>()
    for (const [field, val] of pairs) {
      map.set(field, JSON.stringify(val))
    }
    this.writeRecord(key, {
      kind: 'hash',
      value: map,
      expiresAt: this.calcExpiry(ttlMs)
    })
  }

  async hdel(key: string, ...fields: string[]): Promise<void> {
    if (fields.length === 0) return
    const rec = this.readRecord(key, 'hash')
    if (!rec) return
    const map = rec.value as Map<string, string>
    for (const f of fields) {
      map.delete(f)
    }
    if (map.size === 0) {
      this.records.delete(key)
    }
  }

  async incr(key: string, ttlMs?: number): Promise<number> {
    const rec = this.readRecord(key, 'string')
    const prev = rec ? Number(rec.value) : 0
    const next = (Number.isFinite(prev) ? prev : 0) + 1
    this.writeRecord(key, {
      kind: 'string',
      value: String(next),
      expiresAt: ttlMs !== undefined ? this.calcExpiry(ttlMs) : (rec?.expiresAt ?? null)
    })
    return next
  }

  async getNumber(key: string): Promise<number | null> {
    const rec = this.readRecord(key, 'string')
    if (!rec) return null
    const n = Number(rec.value)
    return Number.isFinite(n) ? n : null
  }

  async zadd(key: string, score: number, member: string, ttlMs?: number): Promise<void> {
    const existing = this.readRecord(key, 'zset')
    const map = existing ? (existing.value as Map<string, number>) : new Map<string, number>()
    map.set(member, score)
    this.writeRecord(key, {
      kind: 'zset',
      value: map,
      expiresAt: ttlMs !== undefined ? this.calcExpiry(ttlMs) : (existing?.expiresAt ?? null)
    })
  }

  async zrangeByScore(key: string, min: number, max: number): Promise<string[]> {
    const rec = this.readRecord(key, 'zset')
    if (!rec) return []
    const map = rec.value as Map<string, number>
    return Array.from(map.entries())
      .filter(([, score]) => score >= min && score <= max)
      .sort((a, b) => a[1] - b[1])
      .map(([member]) => member)
  }

  async zrem(key: string, ...members: string[]): Promise<void> {
    if (members.length === 0) return
    const rec = this.readRecord(key, 'zset')
    if (!rec) return
    const map = rec.value as Map<string, number>
    for (const m of members) {
      map.delete(m)
    }
    if (map.size === 0) {
      this.records.delete(key)
    }
  }

  async zremRangeByScore(key: string, min: number, max: number): Promise<void> {
    const rec = this.readRecord(key, 'zset')
    if (!rec) return
    const map = rec.value as Map<string, number>
    for (const [member, score] of Array.from(map.entries())) {
      if (score >= min && score <= max) {
        map.delete(member)
      }
    }
    if (map.size === 0) {
      this.records.delete(key)
    }
  }

  async acquireLock(key: string, ttlMs: number): Promise<(() => Promise<void>) | null> {
    const existing = this.readRecord(key, 'lock')
    if (existing) return null
    const token = randomUUID()
    this.writeRecord(key, {
      kind: 'lock',
      value: token,
      expiresAt: this.calcExpiry(Math.max(1000, ttlMs))
    })
    return async () => {
      const current = this.records.get(key)
      if (current && current.kind === 'lock' && current.value === token) {
        this.records.delete(key)
      }
    }
  }

  clear(): void {
    this.records.clear()
  }
}

/**
 * 基于 ioredis 的持久化缓存后端（默认写入 Redis 15 号库，带命名空间前缀，绝不使用阻塞式 KEYS 命令）。
 */
export class RedisYunxiaoStore implements YunxiaoCacheBackend {
  private readonly getClient: () => Redis
  private readonly prefix: string

  constructor(getClient: () => Redis, prefix = `${env.REDIS_KEY_PREFIX}yx:`) {
    this.getClient = getClient
    this.prefix = prefix
  }

  private k(key: string): string {
    return `${this.prefix}${key}`
  }

  async getJson<T>(key: string): Promise<T | null> {
    const raw = await this.getClient().get(this.k(key))
    if (!raw) return null
    try {
      return JSON.parse(raw) as T
    } catch {
      return null
    }
  }

  async setJson<T>(key: string, value: T, ttlMs: number): Promise<void> {
    const full = this.k(key)
    const serialized = JSON.stringify(value)
    if (ttlMs > 0) {
      await this.getClient().set(full, serialized, 'PX', Math.max(1000, Math.floor(ttlMs)))
    } else {
      await this.getClient().set(full, serialized)
    }
  }

  async del(...keys: string[]): Promise<void> {
    if (keys.length === 0) return
    await this.getClient().del(...keys.map((key) => this.k(key)))
  }

  async delByPrefix(prefix: string): Promise<number> {
    const redis = this.getClient()
    const pattern = `${this.k(prefix)}*`
    let cursor = '0'
    let deleted = 0
    do {
      const [nextCursor, found] = await redis.scan(cursor, 'MATCH', pattern, 'COUNT', 200)
      cursor = nextCursor
      if (found.length > 0) {
        deleted += await redis.del(...found)
      }
    } while (cursor !== '0')
    return deleted
  }

  async hgetJson<T>(key: string, field: string): Promise<T | null> {
    const raw = await this.getClient().hget(this.k(key), field)
    if (!raw) return null
    try {
      return JSON.parse(raw) as T
    } catch {
      return null
    }
  }

  async hmgetJson<T>(key: string, fields: string[]): Promise<Record<string, T | null>> {
    const out: Record<string, T | null> = {}
    if (fields.length === 0) return out
    const raws = await this.getClient().hmget(this.k(key), ...fields)
    fields.forEach((field, idx) => {
      const raw = raws[idx]
      if (!raw) {
        out[field] = null
        return
      }
      try {
        out[field] = JSON.parse(raw) as T
      } catch {
        out[field] = null
      }
    })
    return out
  }

  async hgetallJson<T>(key: string): Promise<Record<string, T>> {
    const rawMap = await this.getClient().hgetall(this.k(key))
    const out: Record<string, T> = {}
    for (const [field, raw] of Object.entries(rawMap)) {
      try {
        out[field] = JSON.parse(raw) as T
      } catch {
        // skip malformed entry
      }
    }
    return out
  }

  async hsetJson<T>(key: string, entries: Record<string, T>, ttlMs: number): Promise<void> {
    const flat: string[] = []
    for (const [field, val] of Object.entries(entries)) {
      flat.push(field, JSON.stringify(val))
    }
    if (flat.length === 0) return
    const full = this.k(key)
    const pipe = this.getClient().pipeline()
    pipe.hset(full, ...flat)
    if (ttlMs > 0) {
      pipe.pexpire(full, Math.max(1000, Math.floor(ttlMs)))
    }
    await pipe.exec()
  }

  async hdel(key: string, ...fields: string[]): Promise<void> {
    if (fields.length === 0) return
    await this.getClient().hdel(this.k(key), ...fields)
  }

  async incr(key: string, ttlMs?: number): Promise<number> {
    const full = this.k(key)
    const next = await this.getClient().incr(full)
    if (ttlMs && ttlMs > 0) {
      await this.getClient().pexpire(full, Math.max(1000, Math.floor(ttlMs)))
    }
    return next
  }

  async getNumber(key: string): Promise<number | null> {
    const raw = await this.getClient().get(this.k(key))
    if (raw === null) return null
    const n = Number(raw)
    return Number.isFinite(n) ? n : null
  }

  async zadd(key: string, score: number, member: string, ttlMs?: number): Promise<void> {
    const full = this.k(key)
    const pipe = this.getClient().pipeline()
    pipe.zadd(full, score, member)
    if (ttlMs && ttlMs > 0) {
      pipe.pexpire(full, Math.max(1000, Math.floor(ttlMs)))
    }
    await pipe.exec()
  }

  async zrangeByScore(key: string, min: number, max: number): Promise<string[]> {
    const minArg = Number.isFinite(min) ? min : '-inf'
    const maxArg = Number.isFinite(max) ? max : '+inf'
    return this.getClient().zrangebyscore(this.k(key), minArg, maxArg)
  }

  async zrem(key: string, ...members: string[]): Promise<void> {
    if (members.length === 0) return
    await this.getClient().zrem(this.k(key), ...members)
  }

  async zremRangeByScore(key: string, min: number, max: number): Promise<void> {
    const minArg = Number.isFinite(min) ? min : '-inf'
    const maxArg = Number.isFinite(max) ? max : '+inf'
    await this.getClient().zremrangebyscore(this.k(key), minArg, maxArg)
  }

  async acquireLock(key: string, ttlMs: number): Promise<(() => Promise<void>) | null> {
    const full = this.k(key)
    const token = randomUUID()
    const ok = await this.getClient().set(
      full,
      token,
      'PX',
      Math.max(1000, Math.floor(ttlMs)),
      'NX'
    )
    if (ok !== 'OK') return null
    return async () => {
      try {
        await this.getClient().eval(RELEASE_LOCK_LUA, 1, full, token)
      } catch {
        // 锁已过期或 Redis 断开时忽略释放错误
      }
    }
  }
}

/**
 * 弹性缓存外观：Redis 就绪时优先读写 Redis；未配置或网络抖动时自动降级到内存缓存，不抛 5xx。
 */
export class ResilientYunxiaoStore implements YunxiaoCacheBackend {
  private readonly fallback: MemoryYunxiaoStore
  private readonly redisStore: RedisYunxiaoStore
  private lastWarnAt = 0

  constructor(fallback = new MemoryYunxiaoStore()) {
    this.fallback = fallback
    this.redisStore = new RedisYunxiaoStore(() => {
      const client = getRedisClient()
      if (!client) throw new Error('Redis client not ready')
      return client
    })
  }

  private async run<T>(op: (backend: YunxiaoCacheBackend) => Promise<T>): Promise<T> {
    if (getRedisClient()) {
      try {
        return await op(this.redisStore)
      } catch (err) {
        const now = Date.now()
        if (now - this.lastWarnAt >= 60_000) {
          this.lastWarnAt = now
          const msg = err instanceof Error ? err.message : String(err)
          console.warn(`[YunxiaoCache] Redis 操作失败，本次降级为内存存储: ${msg}`)
        }
      }
    }
    return op(this.fallback)
  }

  getJson<T>(key: string) {
    return this.run((b) => b.getJson<T>(key))
  }
  setJson<T>(key: string, value: T, ttlMs: number) {
    return this.run((b) => b.setJson(key, value, ttlMs))
  }
  async del(...keys: string[]) {
    await this.fallback.del(...keys)
    return this.run((b) => b.del(...keys))
  }
  async delByPrefix(prefix: string) {
    await this.fallback.delByPrefix(prefix)
    return this.run((b) => b.delByPrefix(prefix))
  }
  hgetJson<T>(key: string, field: string) {
    return this.run((b) => b.hgetJson<T>(key, field))
  }
  hmgetJson<T>(key: string, fields: string[]) {
    return this.run((b) => b.hmgetJson<T>(key, fields))
  }
  hgetallJson<T>(key: string) {
    return this.run((b) => b.hgetallJson<T>(key))
  }
  hsetJson<T>(key: string, entries: Record<string, T>, ttlMs: number) {
    return this.run((b) => b.hsetJson(key, entries, ttlMs))
  }
  hdel(key: string, ...fields: string[]) {
    return this.run((b) => b.hdel(key, ...fields))
  }
  incr(key: string, ttlMs?: number) {
    return this.run((b) => b.incr(key, ttlMs))
  }
  getNumber(key: string) {
    return this.run((b) => b.getNumber(key))
  }
  zadd(key: string, score: number, member: string, ttlMs?: number) {
    return this.run((b) => b.zadd(key, score, member, ttlMs))
  }
  zrangeByScore(key: string, min: number, max: number) {
    return this.run((b) => b.zrangeByScore(key, min, max))
  }
  zrem(key: string, ...members: string[]) {
    return this.run((b) => b.zrem(key, ...members))
  }
  zremRangeByScore(key: string, min: number, max: number) {
    return this.run((b) => b.zremRangeByScore(key, min, max))
  }
  acquireLock(key: string, ttlMs: number) {
    return this.run((b) => b.acquireLock(key, ttlMs))
  }

  clearFallback(): void {
    this.fallback.clear()
  }
}

export const yunxiaoStore = new ResilientYunxiaoStore()

const VERSION_TTL_MS = 48 * 60 * 60 * 1000

export function scopeVersionKey(scope: string): string {
  return `u:${scope}:ver`
}

export async function getYunxiaoScopeVersion(
  scope: string,
  store: YunxiaoCacheBackend = yunxiaoStore
): Promise<number> {
  return (await store.getNumber(scopeVersionKey(scope))) ?? 0
}

export async function bumpYunxiaoScopeVersion(
  scope: string,
  store: YunxiaoCacheBackend = yunxiaoStore
): Promise<number> {
  return store.incr(scopeVersionKey(scope), VERSION_TTL_MS)
}

export async function invalidateYunxiaoScopeStore(
  scope: string,
  domainPrefix?: 'flow' | 'codeup',
  store: YunxiaoCacheBackend = yunxiaoStore
): Promise<void> {
  await bumpYunxiaoScopeVersion(scope, store)
  if (domainPrefix) {
    await store.delByPrefix(`u:${scope}:${domainPrefix}:`)
  } else {
    await store.delByPrefix(`u:${scope}:flow:`)
    await store.delByPrefix(`u:${scope}:codeup:`)
  }
}

export const ACTIVE_YUNXIAO_USERS_KEY = 'active-users'

/**
 * 记录活跃访问云效服务部署/代码管理的用户心跳，供后台增量同步定向刷新。
 * 绝不阻塞业务接口，写入异常静默忽略。
 */
export function touchActiveYunxiaoUser(
  userId: number,
  store: YunxiaoCacheBackend = yunxiaoStore,
  now: () => number = () => Date.now()
): void {
  if (!Number.isInteger(userId) || userId <= 0) return
  const ttlMs = Math.max(env.YUNXIAO_SYNC_ACTIVE_WINDOW_MS * 2, 60 * 60_000)
  void store.zadd(ACTIVE_YUNXIAO_USERS_KEY, now(), String(userId), ttlMs).catch(() => {})
}

export async function removeActiveYunxiaoUser(
  userId: number,
  store: YunxiaoCacheBackend = yunxiaoStore
): Promise<void> {
  if (!Number.isInteger(userId) || userId <= 0) return
  await store.zrem(ACTIVE_YUNXIAO_USERS_KEY, String(userId)).catch(() => {})
}

export async function clearAllYunxiaoStore(
  store: YunxiaoCacheBackend = yunxiaoStore
): Promise<void> {
  await store.delByPrefix('u:')
  await store.delByPrefix('org:')
  await store.del(ACTIVE_YUNXIAO_USERS_KEY)
}

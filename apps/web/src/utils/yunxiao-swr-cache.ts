import dayjs from 'dayjs'

export interface FrontendSwrSnapshot<T> {
  data: T
  syncedAt: number
  fingerprint: string
  savedAt: number
}

const STORAGE_PREFIX = 'pm_yx_swr_v1:'
const MAX_MEMORY_ENTRIES = 120
const memoryStore = new Map<string, FrontendSwrSnapshot<unknown>>()

export function buildFrontendYunxiaoScope(
  userId: number | string | null | undefined,
  orgId: string | null | undefined
): string {
  return `${userId ?? 'anon'}:${(orgId || 'default').trim()}`
}

function makeFullKey(scope: string, key: string): string {
  return `${STORAGE_PREFIX}${scope}:${key}`
}

function getSessionStorage(storage?: Pick<Storage, 'getItem' | 'setItem' | 'removeItem' | 'key' | 'length'> | null) {
  if (storage !== undefined) return storage
  if (typeof window === 'undefined') return null
  try {
    return window.sessionStorage
  } catch {
    return null
  }
}

export function readSwrSnapshot<T>(
  scope: string,
  key: string,
  maxAgeMs: number,
  options: {
    now?: number
    storage?: Pick<Storage, 'getItem' | 'setItem' | 'removeItem' | 'key' | 'length'> | null
  } = {}
): FrontendSwrSnapshot<T> | null {
  const now = options.now ?? Date.now()
  const fullKey = makeFullKey(scope, key)

  const memHit = memoryStore.get(fullKey) as FrontendSwrSnapshot<T> | undefined
  if (memHit) {
    if (now - memHit.savedAt <= maxAgeMs) {
      return memHit
    }
    memoryStore.delete(fullKey)
  }

  const store = getSessionStorage(options.storage)
  if (!store) return null
  try {
    const raw = store.getItem(fullKey)
    if (!raw) return null
    const parsed = JSON.parse(raw) as FrontendSwrSnapshot<T>
    if (!parsed || typeof parsed.savedAt !== 'number' || typeof parsed.syncedAt !== 'number') {
      store.removeItem(fullKey)
      return null
    }
    if (now - parsed.savedAt > maxAgeMs) {
      store.removeItem(fullKey)
      return null
    }
    touchMemory(fullKey, parsed)
    return parsed
  } catch {
    return null
  }
}

function touchMemory(fullKey: string, snapshot: FrontendSwrSnapshot<unknown>) {
  memoryStore.delete(fullKey)
  memoryStore.set(fullKey, snapshot)
  while (memoryStore.size > MAX_MEMORY_ENTRIES) {
    const oldest = memoryStore.keys().next().value
    if (!oldest) break
    memoryStore.delete(oldest)
  }
}

export function writeSwrSnapshot<T>(
  scope: string,
  key: string,
  payload: { data: T; syncedAt: number; fingerprint: string },
  options: {
    now?: number
    storage?: Pick<Storage, 'getItem' | 'setItem' | 'removeItem' | 'key' | 'length'> | null
  } = {}
): void {
  const fullKey = makeFullKey(scope, key)
  const snapshot: FrontendSwrSnapshot<T> = {
    data: payload.data,
    syncedAt: payload.syncedAt,
    fingerprint: payload.fingerprint,
    savedAt: options.now ?? Date.now()
  }
  touchMemory(fullKey, snapshot)

  const store = getSessionStorage(options.storage)
  if (!store) return
  const serialized = JSON.stringify(snapshot)
  try {
    store.setItem(fullKey, serialized)
  } catch {
    // 遇到 sessionStorage 空间上限时清理旧的云效缓存后再重试一次
    try {
      clearYunxiaoSwrCache(undefined, { storage: store, memory: false })
      store.setItem(fullKey, serialized)
    } catch {
      // 仅保留内存缓存，不阻断页面功能
    }
  }
}

export function clearYunxiaoSwrCache(
  keyPrefix?: string,
  options: {
    storage?: Pick<Storage, 'getItem' | 'setItem' | 'removeItem' | 'key' | 'length'> | null
    memory?: boolean
  } = {}
): void {
  const fullPrefix = keyPrefix ? `${STORAGE_PREFIX}${keyPrefix}` : STORAGE_PREFIX

  if (options.memory !== false) {
    for (const key of Array.from(memoryStore.keys())) {
      if (key.startsWith(fullPrefix)) {
        memoryStore.delete(key)
      }
    }
  }

  const store = getSessionStorage(options.storage)
  if (!store) return
  try {
    const toRemove: string[] = []
    for (let i = 0; i < store.length; i++) {
      const k = store.key(i)
      if (k && k.startsWith(fullPrefix)) {
        toRemove.push(k)
      }
    }
    for (const k of toRemove) {
      store.removeItem(k)
    }
  } catch {
    // ignore storage errors
  }
}

export function formatRelativeYunxiaoTime(
  ts: number | null | undefined,
  nowMs: number = Date.now()
): string {
  if (!ts) return '-'
  const diffSec = Math.max(0, Math.floor((nowMs - ts) / 1000))
  if (diffSec < 15) return '刚刚'
  if (diffSec < 60) return `${diffSec} 秒前`
  const diffMin = Math.floor(diffSec / 60)
  if (diffMin < 60) return `${diffMin} 分钟前`

  const target = dayjs(ts)
  const now = dayjs(nowMs)
  if (target.isSame(now, 'day')) {
    const diffHours = Math.floor(diffMin / 60)
    return diffHours >= 1 ? `${diffHours} 小时前` : target.format('HH:mm')
  }
  if (target.isSame(now.subtract(1, 'day'), 'day')) {
    return `昨天 ${target.format('HH:mm')}`
  }
  if (target.isSame(now, 'year')) {
    return target.format('MM-DD HH:mm')
  }
  return target.format('YYYY-MM-DD HH:mm')
}

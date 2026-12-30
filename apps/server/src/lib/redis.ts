import { Redis, type RedisOptions } from 'ioredis'
import { env } from '../config/env.js'

export interface RedisHealthStatus {
  enabled: boolean
  connected: boolean
  mode: 'redis' | 'memory'
  db: number
  endpoint: string | null
}

interface LoggerLike {
  info?: (...args: unknown[]) => void
  warn?: (...args: unknown[]) => void
}

let client: Redis | null = null
let initPromise: Promise<boolean> | null = null
let lastErrorLogAt = 0

function maskRedisUrl(rawUrl: string): string {
  try {
    const parsed = new URL(rawUrl)
    if (parsed.password) parsed.password = '***'
    if (parsed.username) parsed.username = '***'
    return parsed.toString()
  } catch {
    return 'redis://***'
  }
}

function getSafeEndpointLabel(): string | null {
  if (!env.REDIS_ENABLED) return null
  if (env.REDIS_URL) return maskRedisUrl(env.REDIS_URL)
  if (!env.REDIS_HOST) return null
  return `${env.REDIS_HOST}:${env.REDIS_PORT}/${env.REDIS_DB}`
}

function buildRedisOptions(): { url?: string; options: RedisOptions } {
  const baseOptions: RedisOptions = {
    lazyConnect: true,
    connectTimeout: 2500,
    commandTimeout: 3000,
    maxRetriesPerRequest: 1,
    enableOfflineQueue: false,
    enableReadyCheck: true,
    retryStrategy(times) {
      // 指数退避，最高 15 秒重试一次，持续自动恢复连接且不拖慢进程
      return Math.min(500 * Math.pow(2, Math.min(times, 5)), 15_000)
    }
  }

  if (env.REDIS_URL) {
    let hasExplicitDb = false
    try {
      const parsed = new URL(env.REDIS_URL)
      hasExplicitDb = /^\/\d+$/.test(parsed.pathname)
    } catch {
      // 交给 ioredis 解析
    }
    return {
      url: env.REDIS_URL,
      options: {
        ...baseOptions,
        ...(hasExplicitDb ? {} : { db: env.REDIS_DB })
      }
    }
  }

  return {
    options: {
      ...baseOptions,
      host: env.REDIS_HOST,
      port: env.REDIS_PORT,
      db: env.REDIS_DB,
      ...(env.REDIS_PASSWORD ? { password: env.REDIS_PASSWORD } : {})
    }
  }
}

/**
 * 异步初始化全局 Redis 连接。
 * - 若未启用或连接失败，绝不阻塞/中断服务启动，缓存层自动降级为进程内存存储；
 * - 后续 Redis 恢复后 ioredis 自动重连，缓存层立即无缝切回 Redis。
 */
export async function initRedisClient(logger: LoggerLike = console): Promise<boolean> {
  if (!env.REDIS_ENABLED) {
    return false
  }
  if (client && client.status === 'ready') {
    return true
  }
  if (initPromise) {
    return initPromise
  }

  initPromise = (async () => {
    const endpoint = getSafeEndpointLabel()
    if (!client) {
      const { url, options } = buildRedisOptions()
      const instance = url ? new Redis(url, options) : new Redis(options)

      instance.on('ready', () => {
        logger.info?.(`[Redis] 已连接并就绪 (${endpoint})`)
      })
      instance.on('error', (err) => {
        const now = Date.now()
        if (now - lastErrorLogAt >= 60_000) {
          lastErrorLogAt = now
          const msg = err instanceof Error ? err.message : String(err)
          logger.warn?.(`[Redis] 连接或命令异常，当前自动降级为内存缓存 (${endpoint}): ${msg}`)
        }
      })

      client = instance
    }

    try {
      if (client.status === 'wait') {
        await client.connect()
      }
      if (client.status === 'ready') {
        await client.ping()
        return true
      }
      return false
    } catch (err) {
      const now = Date.now()
      if (now - lastErrorLogAt >= 60_000) {
        lastErrorLogAt = now
        const msg = err instanceof Error ? err.message : String(err)
        logger.warn?.(`[Redis] 启动探测不可达，已降级为内存缓存 (${endpoint}): ${msg}`)
      }
      return false
    }
  })().finally(() => {
    initPromise = null
  })

  return initPromise
}

export function isRedisReady(): boolean {
  return Boolean(client && client.status === 'ready')
}

export function getRedisClient(): Redis | null {
  return isRedisReady() ? client : null
}

export function getRedisStatus(): RedisHealthStatus {
  const connected = isRedisReady()
  return {
    enabled: env.REDIS_ENABLED,
    connected,
    mode: connected ? 'redis' : 'memory',
    db: env.REDIS_DB,
    endpoint: getSafeEndpointLabel()
  }
}

export async function closeRedisClient(): Promise<void> {
  const current = client
  client = null
  initPromise = null
  if (!current) return
  try {
    await current.quit()
  } catch {
    current.disconnect()
  }
}

import crypto from 'node:crypto'

export const PUBLIC_PASSCODE_MAX_FAILURES = 20
export const PUBLIC_PASSCODE_WINDOW_MS = 10 * 60 * 1000

export function safeEqualPasscode(expected: string, actual: string): boolean {
  const a = crypto.createHash('sha256').update(expected, 'utf8').digest()
  const b = crypto.createHash('sha256').update(actual, 'utf8').digest()
  return crypto.timingSafeEqual(a, b)
}

export function extractPasscodeHeader(request: { headers: Record<string, unknown> }): string {
  const raw = request.headers['x-share-passcode']
  return typeof raw === 'string' ? raw.trim() : ''
}

export class SlidingWindowRateLimiter {
  private readonly buckets = new Map<string, number[]>()
  private readonly now: () => number

  constructor(options?: { now?: () => number }) {
    this.now = options?.now ?? (() => Date.now())
  }

  private prune(key: string, windowMs: number): number[] {
    const cutoff = this.now() - windowMs
    const existing = (this.buckets.get(key) ?? []).filter((t) => t > cutoff)
    if (existing.length === 0) {
      this.buckets.delete(key)
    } else {
      this.buckets.set(key, existing)
    }
    if (this.buckets.size > 500) {
      for (const [k, list] of this.buckets.entries()) {
        const alive = list.filter((t) => t > cutoff)
        if (alive.length === 0) this.buckets.delete(k)
        else this.buckets.set(k, alive)
      }
    }
    return existing
  }

  isBlocked(key: string, maxRequests: number, windowMs: number): boolean {
    return this.prune(key, windowMs).length >= maxRequests
  }

  record(key: string, windowMs: number): number {
    const list = this.prune(key, windowMs)
    list.push(this.now())
    this.buckets.set(key, list)
    return list.length
  }

  checkAndConsume(key: string, maxRequests: number, windowMs: number): boolean {
    const existing = this.prune(key, windowMs)
    if (existing.length >= maxRequests) {
      return false
    }
    existing.push(this.now())
    this.buckets.set(key, existing)
    return true
  }

  reset(): void {
    this.buckets.clear()
  }
}

export const defaultPublicRateLimiter = new SlidingWindowRateLimiter()

export function checkPublicRateLimit(key: string, maxRequests: number, windowMs: number): boolean {
  return defaultPublicRateLimiter.checkAndConsume(key, maxRequests, windowMs)
}

export type PasscodeCheckOutcome = 'ok' | 'missing' | 'invalid' | 'rate_limited'

/**
 * 统一校验公网反馈分享访问码并共享防暴破失败计数桶：
 * - 所有接受访问码的公网入口（GET 详情头、POST /verify、/submit、/upload-image、/upload-file）
 *   共享同一 `passcode-fail:${ip}:${token}` 桶，防止绕过 /verify 直接在请求头枚举访问码；
 * - 合法已解锁用户反复刷新或上传不会消耗失败配额；
 * - GET 首次打开不带请求头时（countMissingAsFailure=false）仅返回 missing 以展示输码页，不计失败。
 */
export function verifyPublicSharePasscode(options: {
  expectedPasscode: string | null | undefined
  providedPasscode: string
  ip: string
  token: string
  countMissingAsFailure: boolean
  limiter?: SlidingWindowRateLimiter
  maxFailures?: number
  windowMs?: number
}): PasscodeCheckOutcome {
  const {
    expectedPasscode,
    providedPasscode,
    ip,
    token,
    countMissingAsFailure,
    limiter = defaultPublicRateLimiter,
    maxFailures = PUBLIC_PASSCODE_MAX_FAILURES,
    windowMs = PUBLIC_PASSCODE_WINDOW_MS
  } = options

  if (!expectedPasscode) {
    return 'ok'
  }

  const failKey = `passcode-fail:${ip}:${token}`
  if (!providedPasscode && !countMissingAsFailure) {
    return 'missing'
  }

  if (limiter.isBlocked(failKey, maxFailures, windowMs)) {
    return 'rate_limited'
  }

  if (!providedPasscode || !safeEqualPasscode(expectedPasscode, providedPasscode)) {
    limiter.record(failKey, windowMs)
    return 'invalid'
  }

  return 'ok'
}

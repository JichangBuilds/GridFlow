import crypto from 'node:crypto'
import { env } from '../../config/env.js'

export const DEMO_UNLOCK_COOKIE = 'gridflow_demo_unlock'
export const DEMO_UNLOCK_TTL_SEC = 7 * 24 * 60 * 60 // 7 天

function getSigningKey(): Buffer {
  return crypto
    .createHash('sha256')
    .update(`${env.JWT_SECRET}:demo-portal-unlock-v1`, 'utf8')
    .digest()
}

/**
 * 使用 scrypt + 16 字节随机盐计算访问口令哈希（格式：scrypt$<saltHex>$<hashHex>）。
 */
export function hashDemoAccessCode(plain: string): string {
  const salt = crypto.randomBytes(16).toString('hex')
  const derived = crypto.scryptSync(plain, salt, 64).toString('hex')
  return `scrypt$${salt}$${derived}`
}

/** 常量时间校验访问口令哈希 */
export function verifyDemoAccessCode(plain: string, stored: string): boolean {
  if (!plain || !stored) return false
  const parts = stored.split('$')
  if (parts.length !== 3 || parts[0] !== 'scrypt') return false
  const [, salt, hashHex] = parts
  try {
    const derived = crypto.scryptSync(plain, salt, 64)
    const expected = Buffer.from(hashHex, 'hex')
    if (derived.length !== expected.length) return false
    return crypto.timingSafeEqual(derived, expected)
  } catch {
    return false
  }
}

export interface DemoUnlockSessionPayload {
  scope: 'unlock'
  iat: number
  exp: number
}

/** 签发 HMAC-SHA256 内部解锁会话 Token */
export function signDemoUnlockToken(ttlSeconds = DEMO_UNLOCK_TTL_SEC): string {
  const now = Math.floor(Date.now() / 1000)
  const payload: DemoUnlockSessionPayload = {
    scope: 'unlock',
    iat: now,
    exp: now + ttlSeconds
  }
  const body = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url')
  const sig = crypto.createHmac('sha256', getSigningKey()).update(body, 'utf8').digest('base64url')
  return `${body}.${sig}`
}

/** 验签并解码内部解锁会话 Token */
export function verifyDemoUnlockToken(token: string | undefined): DemoUnlockSessionPayload | null {
  if (!token) return null
  const parts = token.split('.')
  if (parts.length !== 2) return null
  const [body, sig] = parts
  const expectedSig = crypto
    .createHmac('sha256', getSigningKey())
    .update(body, 'utf8')
    .digest('base64url')

  const sigBuf = Buffer.from(sig)
  const expBuf = Buffer.from(expectedSig)
  if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) {
    return null
  }

  try {
    const payload = JSON.parse(
      Buffer.from(body, 'base64url').toString('utf8')
    ) as DemoUnlockSessionPayload
    const now = Math.floor(Date.now() / 1000)
    if (payload.scope !== 'unlock' || payload.exp <= now) {
      return null
    }
    return payload
  } catch {
    return null
  }
}

/** 轻量解析 Cookie 请求头，免引入额外插件依赖 */
export function parseCookieHeader(header: string | undefined): Record<string, string> {
  const result: Record<string, string> = {}
  if (!header) return result
  for (const part of header.split(';')) {
    const idx = part.indexOf('=')
    if (idx <= 0) continue
    const key = part.slice(0, idx).trim()
    const rawVal = part.slice(idx + 1).trim()
    if (!key) continue
    try {
      result[key] = decodeURIComponent(rawVal)
    } catch {
      result[key] = rawVal
    }
  }
  return result
}

export function serializeDemoCookie(
  name: string,
  value: string,
  options: { maxAge: number; secure: boolean }
): string {
  const parts = [
    `${name}=${encodeURIComponent(value)}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    `Max-Age=${Math.max(0, Math.floor(options.maxAge))}`
  ]
  if (options.secure) {
    parts.push('Secure')
  }
  return parts.join('; ')
}

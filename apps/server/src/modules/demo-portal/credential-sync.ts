import crypto from 'node:crypto'

export interface RemoteDemoCredential {
  tenantId: number | null
  tenantName: string
  username: string
  nickname: string
  password: string
  passwordVersion: number | null
  lastResetTime: string
  nextResetTime: string
}

export interface RemoteCredentialResolveResult {
  credential: RemoteDemoCredential
  syncedAt: string
  latencyMs: number
  fromCache: boolean
}

export type RemoteCredentialFetcher = (params: {
  apiUrl: string
  authCode: string
  timeoutMs?: number
}) => Promise<{ credential: RemoteDemoCredential; latencyMs: number }>

interface CacheEntry {
  cacheKey: string
  credential: RemoteDemoCredential
  syncedAt: string
  expiresAtMs: number
}

const DEFAULT_TIMEOUT_MS = 8_000
const credentialCache = new Map<string, CacheEntry>()

function buildCacheKey(productCode: string, apiUrl: string, authCode: string): string {
  const codeDigest = crypto.createHash('sha256').update(authCode, 'utf8').digest('hex').slice(0, 16)
  return `${productCode}|${apiUrl}|${codeDigest}`
}

/** 将北京时间格式（YYYY-MM-DD HH:mm:ss）解析为时间戳，失败返回 null */
function parseBeijingDateTimeMs(value: string): number | null {
  const trimmed = value.trim()
  if (!trimmed) return null
  const normalized = trimmed.includes('T') ? trimmed : `${trimmed.replace(' ', 'T')}+08:00`
  const ms = Date.parse(normalized)
  return Number.isFinite(ms) ? ms : null
}

/** 掩码化演示密码，用于管理台联调验证展示 */
export function maskDemoSecret(secret: string): string {
  if (!secret) return ''
  if (secret.length <= 4) return '••••'
  return `${secret.slice(0, 2)}••••••${secret.slice(-2)}`
}

/** 清理单个产品线或全量动态凭据缓存 */
export function invalidateRemoteCredentialCache(productCode?: string): void {
  if (!productCode) {
    credentialCache.clear()
    return
  }
  const prefix = `${productCode}|`
  for (const key of credentialCache.keys()) {
    if (key.startsWith(prefix)) {
      credentialCache.delete(key)
    }
  }
}

/** 通过 POST + X-Auth-Code 向目标演示系统拉取最新周期账号密码 */
export async function fetchRemoteDemoCredential(params: {
  apiUrl: string
  authCode: string
  timeoutMs?: number
}): Promise<{ credential: RemoteDemoCredential; latencyMs: number }> {
  const apiUrl = params.apiUrl.trim()
  const authCode = params.authCode.trim()
  if (!/^https?:\/\/\S+/i.test(apiUrl)) {
    throw new Error('凭据接口地址需以 http:// 或 https:// 开头')
  }
  if (!authCode) {
    throw new Error('尚未配置有效的外部查询授权码')
  }

  const startedAt = Date.now()
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), params.timeoutMs ?? DEFAULT_TIMEOUT_MS)

  let response: Response
  try {
    response = await fetch(apiUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
        'X-Auth-Code': authCode
      },
      body: '{}',
      signal: controller.signal
    })
  } catch (err) {
    const isAbort = err instanceof Error && err.name === 'AbortError'
    throw new Error(isAbort ? '请求演示凭据接口超时，请检查网络连通性' : '无法连接演示凭据接口，请检查地址与服务状态')
  } finally {
    clearTimeout(timer)
  }

  const latencyMs = Math.max(1, Date.now() - startedAt)
  let rawJson: unknown
  try {
    rawJson = await response.json()
  } catch {
    throw new Error(`凭据接口返回非 JSON 响应 (HTTP ${response.status})`)
  }

  const envelope = (rawJson && typeof rawJson === 'object' ? rawJson : {}) as Record<string, unknown>

  // 兼容通用 CommonResult 包装格式：{ code: 0, msg: '', data: { ... } }
  if (typeof envelope.code === 'number') {
    if (envelope.code !== 0) {
      const msg =
        (typeof envelope.msg === 'string' && envelope.msg.trim()) ||
        (typeof envelope.message === 'string' && envelope.message.trim()) ||
        `凭据接口返回错误码 ${envelope.code}`
      throw new Error(msg)
    }
  } else if (!response.ok) {
    const msg =
      (typeof envelope.message === 'string' && envelope.message.trim()) ||
      (typeof envelope.msg === 'string' && envelope.msg.trim()) ||
      `凭据接口请求失败 (HTTP ${response.status})`
    throw new Error(msg)
  }

  const data =
    envelope.data && typeof envelope.data === 'object'
      ? (envelope.data as Record<string, unknown>)
      : envelope

  const username = typeof data.username === 'string' ? data.username.trim() : ''
  const password = typeof data.password === 'string' ? data.password : ''
  if (!username || !password) {
    throw new Error('凭据接口响应缺少有效的账号或密码字段')
  }

  const rawTenantId = data.tenantId
  const parsedTenantId =
    typeof rawTenantId === 'number' && Number.isFinite(rawTenantId)
      ? rawTenantId
      : typeof rawTenantId === 'string' && /^\d+$/.test(rawTenantId)
        ? Number(rawTenantId)
        : null

  const rawVersion = data.passwordVersion
  const parsedVersion =
    typeof rawVersion === 'number' && Number.isFinite(rawVersion)
      ? rawVersion
      : typeof rawVersion === 'string' && /^\d+$/.test(rawVersion)
        ? Number(rawVersion)
        : null

  return {
    credential: {
      tenantId: parsedTenantId,
      tenantName: typeof data.tenantName === 'string' ? data.tenantName.trim() : '',
      username,
      nickname: typeof data.nickname === 'string' ? data.nickname.trim() : '',
      password,
      passwordVersion: parsedVersion,
      lastResetTime: typeof data.lastResetTime === 'string' ? data.lastResetTime.trim() : '',
      nextResetTime: typeof data.nextResetTime === 'string' ? data.nextResetTime.trim() : ''
    },
    latencyMs
  }
}

/** 带短缓存与重置点自动穿透的动态凭据解析器 */
export async function resolveRemoteDemoCredential(params: {
  productCode: string
  apiUrl: string
  authCode: string
  cacheTtlSec: number
  forceRefresh?: boolean
  fetcher?: RemoteCredentialFetcher
}): Promise<RemoteCredentialResolveResult> {
  const ttlSec = Math.max(0, Math.min(300, Math.floor(params.cacheTtlSec || 0)))
  const cacheKey = buildCacheKey(params.productCode, params.apiUrl.trim(), params.authCode.trim())
  const now = Date.now()

  if (!params.forceRefresh && ttlSec > 0) {
    const cached = credentialCache.get(cacheKey)
    if (cached && cached.expiresAtMs > now) {
      const nextResetMs = parseBeijingDateTimeMs(cached.credential.nextResetTime)
      const pastResetWindow = nextResetMs !== null && nextResetMs <= now
      if (!pastResetWindow) {
        return {
          credential: cached.credential,
          syncedAt: cached.syncedAt,
          latencyMs: 0,
          fromCache: true
        }
      }
    }
  }

  const fetcher = params.fetcher ?? fetchRemoteDemoCredential
  const fetched = await fetcher({
    apiUrl: params.apiUrl,
    authCode: params.authCode
  })
  const syncedAt = new Date().toISOString()

  if (ttlSec > 0) {
    if (credentialCache.size >= 200 && !credentialCache.has(cacheKey)) {
      const oldestKey = credentialCache.keys().next().value
      if (oldestKey !== undefined) credentialCache.delete(oldestKey)
    }
    credentialCache.set(cacheKey, {
      cacheKey,
      credential: fetched.credential,
      syncedAt,
      expiresAtMs: Date.now() + ttlSec * 1000
    })
  }

  return {
    credential: fetched.credential,
    syncedAt,
    latencyMs: fetched.latencyMs,
    fromCache: false
  }
}

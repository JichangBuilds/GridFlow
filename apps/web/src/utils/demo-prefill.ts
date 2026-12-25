export const DEMO_PREFILL_HASH_PREFIX = '#demo-prefill='

const SKIP_PREFILL_PATH_SEGMENTS = ['/device-monitor-screen', '/big-screen']

export interface DemoPrefillCredentials {
  tenantName?: string
  username?: string
  password?: string
}

function bytesToBase64Url(bytes: Uint8Array): string {
  let binary = ''
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i])
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

/** 将租户名、账号、密码和时间戳以 UTF-8 安全的方式编码为 Base64URL（仅放 URL Hash，不发往服务端） */
export function encodeDemoPrefillPayload(
  creds: DemoPrefillCredentials,
  nowMs = Date.now()
): string {
  const payload = {
    t: (creds.tenantName || '').trim(),
    u: (creds.username || '').trim(),
    p: creds.password || '',
    ts: nowMs
  }
  const json = JSON.stringify(payload)
  const bytes = new TextEncoder().encode(json)
  return bytesToBase64Url(bytes)
}

function collectAllowedOrigins(baseUrls: Array<string | undefined>): Set<string> {
  const origins = new Set<string>()
  for (const raw of baseUrls) {
    if (!raw) continue
    try {
      const parsed = new URL(raw)
      if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
        origins.add(parsed.origin)
      }
    } catch {
      // 忽略非法 URL
    }
  }
  return origins
}

/**
 * 仅对已解锁且同源的演示入口构造带 #demo-prefill= 的跳转地址：
 * - 异域第三方链接（如外部智慧物联平台）绝不附带任何凭据；
 * - 免登录大屏页面及本身带有 hash 路由的地址直接透传原地址；
 * - 凭据仅放 URL Hash，按 HTTP 规范不会发送到服务端日志。
 */
export function buildDemoPrefillUrl(
  targetUrl: string,
  creds: DemoPrefillCredentials,
  baseUrls: Array<string | undefined>,
  nowMs = Date.now()
): string {
  const username = (creds.username || '').trim()
  const password = creds.password || ''
  if (!targetUrl || !username || !password) {
    return targetUrl
  }

  let parsed: URL
  try {
    parsed = new URL(targetUrl)
  } catch {
    return targetUrl
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return targetUrl
  }

  // 已有自身 hash（例如第三方 Vue Hash 路由）不覆写
  if (parsed.hash && parsed.hash !== '#') {
    return targetUrl
  }

  const allowedOrigins = collectAllowedOrigins(baseUrls)
  if (!allowedOrigins.has(parsed.origin)) {
    return targetUrl
  }

  // 免登录大屏路径无需携带登录凭据
  const lowerPath = parsed.pathname.toLowerCase()
  if (SKIP_PREFILL_PATH_SEGMENTS.some((seg) => lowerPath.includes(seg))) {
    return targetUrl
  }

  const encoded = encodeDemoPrefillPayload(
    { tenantName: creds.tenantName, username, password },
    nowMs
  )
  parsed.hash = `demo-prefill=${encoded}`
  return parsed.toString()
}

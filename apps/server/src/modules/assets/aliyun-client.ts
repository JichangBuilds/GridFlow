import crypto from 'node:crypto'
import type { AliyunApiTestResultDTO } from '@proj-manager/shared'

export interface AliyunCredentials {
  accessKeyId: string
  accessKeySecret: string
}

export class AliyunApiError extends Error {
  statusCode: number
  code: string
  requestId?: string

  constructor(statusCode: number, message: string, code = 'ALIYUN_API_ERROR', requestId?: string) {
    super(message)
    this.name = 'AliyunApiError'
    this.statusCode = statusCode
    this.code = code
    this.requestId = requestId
  }
}

export interface AlidnsDomainItem {
  domainId: string | null
  domainName: string
  punycode: string | null
  recordCount: number
  versionCode: string | null
  versionName: string | null
  dnsServers: string[]
  remark: string | null
}

export interface RegisteredDomainItem {
  domainName: string
  instanceId: string | null
  registerAt: string | null
  expireAt: string | null
  domainStatus: string | null
  remark: string | null
}

export interface AlidnsRecordItem {
  recordId: string
  domainName: string
  rr: string
  type: string
  value: string
  ttl: number
  line: string
  priority: number | null
  status: 'ENABLE' | 'DISABLE'
  locked: boolean
  weight: number | null
  remark: string | null
  updateTimestamp: number | null
}

export const ALIYUN_MIN_RAM_POLICY_JSON = JSON.stringify(
  {
    Version: '1',
    Statement: [
      {
        Effect: 'Allow',
        Action: [
          'alidns:DescribeDomains',
          'alidns:DescribeDomainInfo',
          'alidns:DescribeDomainRecords',
          'alidns:DescribeDomainRecordInfo',
          'alidns:AddDomainRecord',
          'alidns:UpdateDomainRecord',
          'alidns:UpdateDomainRecordRemark',
          'alidns:SetDomainRecordStatus',
          'alidns:DeleteDomainRecord'
        ],
        Resource: '*'
      },
      {
        Effect: 'Allow',
        Action: ['domain:QueryDomainList', 'domain:QueryDomainByInstanceId'],
        Resource: '*'
      }
    ]
  },
  null,
  2
)

const EMPTY_BODY_SHA256 = crypto.createHash('sha256').update('').digest('hex')

function percentEncode(value: string): string {
  return encodeURIComponent(value).replace(/[!'()*]/g, (c) => '%' + c.charCodeAt(0).toString(16).toUpperCase())
}

function sha256Hex(content: string): string {
  return crypto.createHash('sha256').update(content, 'utf8').digest('hex')
}

function hmacSha256Hex(key: string, data: string): string {
  return crypto.createHmac('sha256', key).update(data, 'utf8').digest('hex')
}

function formatAcsDate(date = new Date()): string {
  return date.toISOString().replace(/\.\d{3}Z$/, 'Z')
}

function asString(v: unknown): string | null {
  if (typeof v === 'string') {
    const t = v.trim()
    return t.length > 0 ? t : null
  }
  if (typeof v === 'number' && Number.isFinite(v)) return String(v)
  return null
}

function asNumber(v: unknown): number | null {
  if (typeof v === 'number' && Number.isFinite(v)) return v
  if (typeof v === 'string' && v.trim() !== '' && Number.isFinite(Number(v))) return Number(v)
  return null
}

function asRecord(v: unknown): Record<string, unknown> {
  return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {}
}

function normalizeDateOnly(raw: unknown): string | null {
  if (typeof raw === 'number' && Number.isFinite(raw) && raw > 0) {
    const d = new Date(raw)
    if (!Number.isNaN(d.getTime())) {
      // Convert to Asia/Shanghai date (UTC+8) since Aliyun domain dates follow Beijing time
      const sh = new Date(d.getTime() + 8 * 3600 * 1000)
      return sh.toISOString().slice(0, 10)
    }
  }
  const s = asString(raw)
  if (!s) return null
  const m = s.match(/^(\d{4}-\d{2}-\d{2})/)
  return m ? m[1] : null
}

function translateDomainStatus(code: string | null): string | null {
  if (!code) return null
  const map: Record<string, string> = {
    '1': '急需续费',
    '2': '急需赎回',
    '3': '正常'
  }
  return map[code] ?? code
}

function mapAliyunError(
  httpStatus: number,
  code: string,
  message: string,
  requestId?: string
): AliyunApiError {
  const c = code || 'ALIYUN_API_ERROR'
  const suffix = message ? `（${message}）` : ''

  if (c === 'InvalidAccessKeyId.NotFound' || c === 'InvalidAccessKeyId') {
    return new AliyunApiError(422, `阿里云 AccessKey ID 不存在或已禁用${suffix}`, c, requestId)
  }
  if (c === 'SignatureDoesNotMatch' || c === 'InvalidSignature') {
    return new AliyunApiError(422, `阿里云 AccessKey Secret 校验失败，请核对密钥${suffix}`, c, requestId)
  }
  if (c.includes('Forbidden') || c.includes('NoPermission') || c === 'Unauthorized') {
    return new AliyunApiError(422, `当前 RAM 子账号缺少接口权限，请在阿里云 RAM 控制台补齐对应策略${suffix}`, c, requestId)
  }
  if (c === 'DomainRecordDuplicate' || c === 'RecordExist') {
    return new AliyunApiError(409, `该解析记录已存在（主机记录、类型、线路与记录值重复）`, c, requestId)
  }
  if (c === 'DomainRecordConflict' || c === 'Conflict') {
    return new AliyunApiError(409, `解析记录存在冲突（例如同主机记录下 CNAME 与 A/TXT/MX 互斥）${suffix}`, c, requestId)
  }
  if (c.includes('TTL') || c === 'QuotaExceeded.TTL') {
    return new AliyunApiError(400, `TTL 超出当前云解析版本允许范围（免费版通常最小 600 秒）${suffix}`, c, requestId)
  }
  if (c === 'InvalidRR' || c === 'InvalidValue' || c === 'InvalidType' || c === 'InvalidLine') {
    return new AliyunApiError(400, `解析参数格式不符合阿里云规范${suffix}`, c, requestId)
  }
  if (c === 'InvalidDomainName.NoExist' || c === 'DomainNotExist') {
    return new AliyunApiError(404, `该域名在当前阿里云主体账号的云解析中不存在`, c, requestId)
  }
  if (c === 'DomainRecordLocked') {
    return new AliyunApiError(409, `该解析记录已被阿里云锁定，无法修改或删除`, c, requestId)
  }
  if (c === 'Throttling' || c === 'Throttling.User' || httpStatus === 429) {
    return new AliyunApiError(429, `阿里云 OpenAPI 调用过于频繁，请稍后重试`, c, requestId)
  }
  // Never return HTTP 401 to our frontend (axios interceptor treats 401 as JWT expiration)
  const status = httpStatus === 401 || httpStatus === 403 ? 422 : httpStatus >= 400 && httpStatus < 500 ? 400 : 502
  return new AliyunApiError(status, `阿里云接口调用失败：${message || c}`, c, requestId)
}

interface AliyunRpcOptions {
  host: string
  version: string
  action: string
  method?: 'GET' | 'POST'
  query?: Record<string, string | number | boolean | undefined | null>
  timeoutMs?: number
}

/**
 * 阿里云 OpenAPI V3 签名请求（ACS3-HMAC-SHA256），每次调用显式传入主体凭据，零全局状态。
 */
export async function callAliyunOpenApi<T = Record<string, unknown>>(
  cred: AliyunCredentials,
  options: AliyunRpcOptions
): Promise<T> {
  const accessKeyId = cred.accessKeyId.trim()
  const accessKeySecret = cred.accessKeySecret.trim()
  if (!accessKeyId || !accessKeySecret) {
    throw new AliyunApiError(422, '当前阿里云主体未配置有效的 AccessKey', 'MISSING_CREDENTIALS')
  }

  const method = options.method ?? 'POST'
  const host = options.host
  const canonicalUri = '/'

  const entries: Array<[string, string]> = []
  for (const [key, val] of Object.entries(options.query ?? {})) {
    if (val === undefined || val === null) continue
    entries.push([percentEncode(key), percentEncode(String(val))])
  }
  entries.sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : a[1] < b[1] ? -1 : a[1] > b[1] ? 1 : 0))
  const canonicalQueryString = entries.map(([k, v]) => `${k}=${v}`).join('&')

  const acsDate = formatAcsDate()
  const nonce = crypto.randomUUID().replace(/-/g, '')
  const signedHeaderMap: Record<string, string> = {
    host,
    'x-acs-action': options.action,
    'x-acs-content-sha256': EMPTY_BODY_SHA256,
    'x-acs-date': acsDate,
    'x-acs-signature-nonce': nonce,
    'x-acs-version': options.version
  }

  const headerKeys = Object.keys(signedHeaderMap).sort()
  const canonicalHeaders = headerKeys.map((k) => `${k}:${signedHeaderMap[k].trim()}\n`).join('')
  const signedHeaders = headerKeys.join(';')

  const canonicalRequest = [
    method,
    canonicalUri,
    canonicalQueryString,
    canonicalHeaders,
    signedHeaders,
    EMPTY_BODY_SHA256
  ].join('\n')

  const stringToSign = `ACS3-HMAC-SHA256\n${sha256Hex(canonicalRequest)}`
  const signature = hmacSha256Hex(accessKeySecret, stringToSign)
  const authorization = `ACS3-HMAC-SHA256 Credential=${accessKeyId},SignedHeaders=${signedHeaders},Signature=${signature}`

  const url = `https://${host}${canonicalUri}${canonicalQueryString ? `?${canonicalQueryString}` : ''}`

  let response: Response
  try {
    response = await fetch(url, {
      method,
      headers: {
        ...signedHeaderMap,
        Accept: 'application/json',
        Authorization: authorization
      },
      signal: AbortSignal.timeout(options.timeoutMs ?? 15000)
    })
  } catch (err) {
    const isTimeout = err instanceof Error && (err.name === 'TimeoutError' || err.name === 'AbortError')
    throw new AliyunApiError(
      502,
      isTimeout ? `连接阿里云 ${host} 超时，请稍后重试` : `无法连接到阿里云 ${host}，请检查服务器外网连通性`,
      'ALIYUN_NETWORK_ERROR'
    )
  }

  const rawText = await response.text()
  let parsed: Record<string, unknown> = {}
  if (rawText) {
    try {
      parsed = asRecord(JSON.parse(rawText))
    } catch {
      parsed = { Message: rawText.slice(0, 200) }
    }
  }

  const errorCode = asString(parsed.Code)
  if (!response.ok || errorCode) {
    throw mapAliyunError(
      response.status,
      errorCode || `HTTP_${response.status}`,
      asString(parsed.Message) || asString(parsed.Recommend) || '',
      asString(parsed.RequestId) ?? undefined
    )
  }

  return parsed as T
}

const ALIDNS_HOST = 'alidns.aliyuncs.com'
const ALIDNS_VERSION = '2015-01-09'
const DOMAIN_HOST = 'domain.aliyuncs.com'
const DOMAIN_VERSION = '2018-01-29'

export async function listAlidnsDomains(cred: AliyunCredentials): Promise<AlidnsDomainItem[]> {
  const items: AlidnsDomainItem[] = []
  const pageSize = 100
  for (let pageNumber = 1; pageNumber <= 50; pageNumber++) {
    const data = await callAliyunOpenApi<Record<string, unknown>>(cred, {
      host: ALIDNS_HOST,
      version: ALIDNS_VERSION,
      action: 'DescribeDomains',
      method: 'GET',
      query: { PageNumber: pageNumber, PageSize: pageSize }
    })
    const domainsObj = asRecord(data.Domains)
    const rows = Array.isArray(domainsObj.Domain) ? domainsObj.Domain.map(asRecord) : []
    for (const row of rows) {
      const domainName = asString(row.DomainName)?.toLowerCase()
      if (!domainName) continue
      const dnsServersObj = asRecord(row.DnsServers)
      const dnsServers = Array.isArray(dnsServersObj.DnsServer)
        ? dnsServersObj.DnsServer.map((v) => asString(v)?.toLowerCase()).filter((v): v is string => Boolean(v))
        : []
      items.push({
        domainId: asString(row.DomainId),
        domainName,
        punycode: asString(row.PunyCode)?.toLowerCase() ?? null,
        recordCount: asNumber(row.RecordCount) ?? 0,
        versionCode: asString(row.VersionName) || asString(row.VersionCode),
        versionName: asString(row.VersionName),
        dnsServers,
        remark: asString(row.Remark)
      })
    }
    const total = asNumber(data.TotalCount) ?? items.length
    if (rows.length < pageSize || items.length >= total) break
  }
  return items
}

export async function listRegisteredDomains(cred: AliyunCredentials): Promise<RegisteredDomainItem[]> {
  const items: RegisteredDomainItem[] = []
  const pageSize = 100
  for (let pageNum = 1; pageNum <= 50; pageNum++) {
    const data = await callAliyunOpenApi<Record<string, unknown>>(cred, {
      host: DOMAIN_HOST,
      version: DOMAIN_VERSION,
      action: 'QueryDomainList',
      method: 'GET',
      query: { PageNum: pageNum, PageSize: pageSize }
    })
    const dataObj = asRecord(data.Data)
    const rows = Array.isArray(dataObj.Domain) ? dataObj.Domain.map(asRecord) : []
    for (const row of rows) {
      const domainName = asString(row.DomainName)?.toLowerCase()
      if (!domainName) continue
      items.push({
        domainName,
        instanceId: asString(row.InstanceId),
        registerAt: normalizeDateOnly(row.RegistrationDateLong ?? row.RegistrationDate),
        expireAt: normalizeDateOnly(row.ExpirationDateLong ?? row.ExpirationDate),
        domainStatus: translateDomainStatus(asString(row.DomainStatus)),
        remark: asString(row.Remark)
      })
    }
    const totalPage = asNumber(data.TotalPageNum)
    const total = asNumber(data.TotalItemNum) ?? items.length
    if (rows.length < pageSize || (totalPage !== null && pageNum >= totalPage) || items.length >= total) break
  }
  return items
}

function normalizeRecord(row: Record<string, unknown>): AlidnsRecordItem {
  const rawStatus = (asString(row.Status) || 'ENABLE').toUpperCase()
  return {
    recordId: asString(row.RecordId) || '',
    domainName: (asString(row.DomainName) || '').toLowerCase(),
    rr: asString(row.RR) || '@',
    type: (asString(row.Type) || 'A').toUpperCase(),
    value: asString(row.Value) || '',
    ttl: asNumber(row.TTL) ?? 600,
    line: asString(row.Line) || 'default',
    priority: asNumber(row.Priority),
    status: rawStatus === 'DISABLE' ? 'DISABLE' : 'ENABLE',
    locked: Boolean(row.Locked),
    weight: asNumber(row.Weight),
    remark: asString(row.Remark),
    updateTimestamp: asNumber(row.UpdateTimestamp)
  }
}

export async function listAlidnsRecords(
  cred: AliyunCredentials,
  params: {
    domainName: string
    keyword?: string
    type?: string
    status?: 'ENABLE' | 'DISABLE'
    page?: number
    pageSize?: number
  }
): Promise<{ total: number; page: number; pageSize: number; items: AlidnsRecordItem[] }> {
  const page = params.page ?? 1
  const pageSize = Math.min(Math.max(params.pageSize ?? 100, 1), 500)
  const data = await callAliyunOpenApi<Record<string, unknown>>(cred, {
    host: ALIDNS_HOST,
    version: ALIDNS_VERSION,
    action: 'DescribeDomainRecords',
    method: 'GET',
    query: {
      DomainName: params.domainName,
      PageNumber: page,
      PageSize: pageSize,
      KeyWord: params.keyword || undefined,
      Type: params.type || undefined,
      Status: params.status === 'ENABLE' ? 'Enable' : params.status === 'DISABLE' ? 'Disable' : undefined
    }
  })
  const recordsObj = asRecord(data.DomainRecords)
  const rows = Array.isArray(recordsObj.Record) ? recordsObj.Record.map(asRecord) : []
  const items = rows.map(normalizeRecord).filter((r) => Boolean(r.recordId))
  return {
    total: asNumber(data.TotalCount) ?? items.length,
    page,
    pageSize,
    items
  }
}

export async function getAlidnsRecordInfo(
  cred: AliyunCredentials,
  recordId: string
): Promise<AlidnsRecordItem> {
  const data = await callAliyunOpenApi<Record<string, unknown>>(cred, {
    host: ALIDNS_HOST,
    version: ALIDNS_VERSION,
    action: 'DescribeDomainRecordInfo',
    method: 'GET',
    query: { RecordId: recordId }
  })
  return normalizeRecord(data)
}

export async function addAlidnsRecord(
  cred: AliyunCredentials,
  input: {
    domainName: string
    rr: string
    type: string
    value: string
    ttl: number
    line: string
    priority?: number | null
    remark?: string | null
  }
): Promise<{ recordId: string; remarkWarning?: string }> {
  const data = await callAliyunOpenApi<Record<string, unknown>>(cred, {
    host: ALIDNS_HOST,
    version: ALIDNS_VERSION,
    action: 'AddDomainRecord',
    method: 'POST',
    query: {
      DomainName: input.domainName,
      RR: input.rr,
      Type: input.type,
      Value: input.value,
      TTL: input.ttl,
      Line: input.line || 'default',
      Priority: input.type === 'MX' ? (input.priority ?? 10) : undefined
    }
  })
  const recordId = asString(data.RecordId)
  if (!recordId) {
    throw new AliyunApiError(502, '阿里云未返回新增解析记录的 RecordId', 'MISSING_RECORD_ID')
  }
  let remarkWarning: string | undefined
  if (input.remark && input.remark.trim()) {
    try {
      await updateAlidnsRecordRemark(cred, recordId, input.remark.trim())
    } catch (err) {
      remarkWarning = err instanceof Error ? err.message : '备注写入失败'
    }
  }
  return { recordId, remarkWarning }
}

export async function updateAlidnsRecord(
  cred: AliyunCredentials,
  input: {
    recordId: string
    rr: string
    type: string
    value: string
    ttl: number
    line: string
    priority?: number | null
    remark?: string | null
    skipCoreUpdate?: boolean
  }
): Promise<{ remarkWarning?: string }> {
  if (!input.skipCoreUpdate) {
    await callAliyunOpenApi(cred, {
      host: ALIDNS_HOST,
      version: ALIDNS_VERSION,
      action: 'UpdateDomainRecord',
      method: 'POST',
      query: {
        RecordId: input.recordId,
        RR: input.rr,
        Type: input.type,
        Value: input.value,
        TTL: input.ttl,
        Line: input.line || 'default',
        Priority: input.type === 'MX' ? (input.priority ?? 10) : undefined
      }
    })
  }
  let remarkWarning: string | undefined
  if (input.remark !== undefined) {
    try {
      await updateAlidnsRecordRemark(cred, input.recordId, (input.remark ?? '').trim())
    } catch (err) {
      remarkWarning = err instanceof Error ? err.message : '备注更新失败'
    }
  }
  return { remarkWarning }
}

export async function updateAlidnsRecordRemark(
  cred: AliyunCredentials,
  recordId: string,
  remark: string
): Promise<void> {
  await callAliyunOpenApi(cred, {
    host: ALIDNS_HOST,
    version: ALIDNS_VERSION,
    action: 'UpdateDomainRecordRemark',
    method: 'POST',
    query: {
      RecordId: recordId,
      Remark: remark
    }
  })
}

export async function setAlidnsRecordStatus(
  cred: AliyunCredentials,
  recordId: string,
  status: 'ENABLE' | 'DISABLE'
): Promise<void> {
  await callAliyunOpenApi(cred, {
    host: ALIDNS_HOST,
    version: ALIDNS_VERSION,
    action: 'SetDomainRecordStatus',
    method: 'POST',
    query: {
      RecordId: recordId,
      Status: status === 'ENABLE' ? 'Enable' : 'Disable'
    }
  })
}

export async function deleteAlidnsRecord(cred: AliyunCredentials, recordId: string): Promise<void> {
  await callAliyunOpenApi(cred, {
    host: ALIDNS_HOST,
    version: ALIDNS_VERSION,
    action: 'DeleteDomainRecord',
    method: 'POST',
    query: { RecordId: recordId }
  })
}

export async function testAliyunCredentials(cred: AliyunCredentials): Promise<AliyunApiTestResultDTO> {
  const [alidnsRes, domainRes] = await Promise.allSettled([
    callAliyunOpenApi<Record<string, unknown>>(cred, {
      host: ALIDNS_HOST,
      version: ALIDNS_VERSION,
      action: 'DescribeDomains',
      method: 'GET',
      query: { PageNumber: 1, PageSize: 1 }
    }),
    callAliyunOpenApi<Record<string, unknown>>(cred, {
      host: DOMAIN_HOST,
      version: DOMAIN_VERSION,
      action: 'QueryDomainList',
      method: 'GET',
      query: { PageNum: 1, PageSize: 1 }
    })
  ])

  const alidns: AliyunApiTestResultDTO['alidns'] =
    alidnsRes.status === 'fulfilled'
      ? {
          ok: true,
          count: asNumber(alidnsRes.value.TotalCount) ?? 0,
          message: `云解析 Alidns 连通正常（可管理 ${asNumber(alidnsRes.value.TotalCount) ?? 0} 个域名）`
        }
      : {
          ok: false,
          message:
            alidnsRes.reason instanceof Error ? alidnsRes.reason.message : '云解析 Alidns 连通测试失败'
        }

  const domain: AliyunApiTestResultDTO['domain'] =
    domainRes.status === 'fulfilled'
      ? {
          ok: true,
          count: asNumber(domainRes.value.TotalItemNum) ?? 0,
          message: `域名注册列表连通正常（名下注册 ${asNumber(domainRes.value.TotalItemNum) ?? 0} 个域名，可同步到期日）`
        }
      : {
          ok: false,
          message:
            domainRes.reason instanceof Error
              ? `${domainRes.reason.message}（不影响云解析操作，但无法自动同步域名到期时间）`
              : '域名注册列表测试失败（不影响云解析）'
        }

  return {
    ok: alidns.ok || domain.ok,
    alidns,
    domain
  }
}

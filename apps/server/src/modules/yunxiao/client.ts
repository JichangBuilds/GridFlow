import { createHash } from 'node:crypto'
import type {
  YunxiaoBranchDTO,
  YunxiaoChangeRequestDTO,
  YunxiaoCodeGroupDTO,
  YunxiaoCommitDTO,
  YunxiaoCreateCodeGroupPayload,
  YunxiaoCreatePipelinePayload,
  YunxiaoCreatePipelineResultDTO,
  YunxiaoCreateRepoPayload,
  YunxiaoHostGroupDTO,
  YunxiaoOrganizationDTO,
  YunxiaoPipelineDetailDTO,
  YunxiaoPipelineDTO,
  YunxiaoPipelineGlobalParamDTO,
  YunxiaoPipelineGroupDTO,
  YunxiaoPipelineJobDTO,
  YunxiaoPipelineJobLogDTO,
  YunxiaoPipelineJobStepDTO,
  YunxiaoPipelineRunDetailDTO,
  YunxiaoPipelineRunSummaryDTO,
  YunxiaoPipelineSourceDTO,
  YunxiaoPipelineStageDTO,
  YunxiaoRepoDTO,
  YunxiaoServiceConnectionDTO,
  YunxiaoUserProfileDTO,
  YunxiaoVMDeployMachineDTO,
  YunxiaoVMDeploySummaryDTO
} from '@proj-manager/shared'

export class YunxiaoApiError extends Error {
  statusCode: number
  code: string
  upstreamStatus?: number

  constructor(statusCode: number, message: string, code = 'YUNXIAO_API_ERROR', upstreamStatus?: number) {
    super(message)
    this.name = 'YunxiaoApiError'
    this.statusCode = statusCode
    this.code = code
    this.upstreamStatus = upstreamStatus
  }
}

interface RequestOptions {
  method?: 'GET' | 'POST' | 'PUT' | 'DELETE'
  query?: Record<string, string | number | boolean | undefined | null>
  body?: unknown
  timeoutMs?: number
  rejectRedirects?: boolean
}

interface RawResponse<T> {
  data: T
  headers: Headers
}

function normalizeBaseUrl(apiBaseUrl: string): string {
  const trimmed = (apiBaseUrl || 'https://openapi-rdc.aliyuncs.com').trim()
  return trimmed.replace(/\/+$/, '')
}

function isCentralDomain(apiBaseUrl: string): boolean {
  const normalized = normalizeBaseUrl(apiBaseUrl)
  return normalized.includes('openapi-rdc.aliyuncs.com')
}

function buildOrgPrefix(apiBaseUrl: string, product: 'codeup' | 'flow', orgId: string): string {
  if (orgId && isCentralDomain(apiBaseUrl)) {
    return `/oapi/v1/${product}/organizations/${encodeURIComponent(orgId)}`
  }
  return `/oapi/v1/${product}`
}

async function yunxiaoRequest<T>(
  apiBaseUrl: string,
  token: string,
  pathname: string,
  options: RequestOptions = {}
): Promise<RawResponse<T>> {
  const base = normalizeBaseUrl(apiBaseUrl)
  const url = new URL(`${base}${pathname}`)

  if (options.query) {
    for (const [key, val] of Object.entries(options.query)) {
      if (val !== undefined && val !== null && val !== '') {
        url.searchParams.set(key, String(val))
      }
    }
  }

  let response: Response
  try {
    response = await fetch(url.toString(), {
      method: options.method || 'GET',
      redirect: options.rejectRedirects ? 'error' : 'follow',
      headers: {
        'Content-Type': 'application/json',
        'x-yunxiao-token': token.trim()
      },
      body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
      signal: AbortSignal.timeout(options.timeoutMs ?? 15000)
    })
  } catch (err) {
    const isTimeout = err instanceof Error && (err.name === 'TimeoutError' || err.name === 'AbortError')
    throw new YunxiaoApiError(
      502,
      isTimeout ? '连接阿里云效 OpenAPI 超时，请稍后重试' : '无法连接到阿里云效 OpenAPI，请检查网络或接入点域名',
      'YUNXIAO_NETWORK_ERROR'
    )
  }

  const rawText = await response.text()
  let parsed: unknown = null
  if (rawText) {
    try {
      parsed = JSON.parse(rawText)
    } catch {
      parsed = rawText
    }
  }

  if (!response.ok) {
    const errObj = (parsed && typeof parsed === 'object' ? parsed : {}) as Record<string, unknown>
    const upstreamMsg =
      asString(errObj.errorMessage) ||
      asString(errObj.message) ||
      asString(errObj.error_description) ||
      asString(errObj.error) ||
      (typeof parsed === 'string' && parsed.trim().slice(0, 200)) ||
      ''

    // IMPORTANT: Never return HTTP 401 to our frontend, otherwise the axios interceptor logs the user out of ProjManager!
    if (response.status === 401) {
      throw new YunxiaoApiError(
        422,
        `云效令牌鉴权失败，请检查 PAT 是否有效或已过期${upstreamMsg ? `（${upstreamMsg}）` : ''}`,
        'YUNXIAO_AUTH_FAILED',
        response.status
      )
    }
    if (response.status === 403) {
      throw new YunxiaoApiError(
        422,
        `云效令牌缺少当前接口权限，请在云效个人设置中为 PAT 勾选对应只读/读写权限${upstreamMsg ? `（${upstreamMsg}）` : ''}`,
        'YUNXIAO_FORBIDDEN',
        response.status
      )
    }
    if (response.status === 404) {
      throw new YunxiaoApiError(
        404,
        `云效资源不存在或组织 ID 无效${upstreamMsg ? `（${upstreamMsg}）` : ''}`,
        'YUNXIAO_NOT_FOUND',
        response.status
      )
    }
    if (response.status === 400 || response.status === 409 || response.status === 422) {
      throw new YunxiaoApiError(
        422,
        upstreamMsg || `云效请求参数校验失败（HTTP ${response.status}）`,
        'YUNXIAO_INVALID_PARAMS',
        response.status
      )
    }
    if (response.status === 429) {
      throw new YunxiaoApiError(429, '云效 OpenAPI 调用过于频繁，请稍后再试', 'YUNXIAO_RATE_LIMITED', response.status)
    }

    throw new YunxiaoApiError(
      502,
      `云效接口返回异常（HTTP ${response.status}）${upstreamMsg ? `：${upstreamMsg}` : ''}`,
      'YUNXIAO_UPSTREAM_ERROR',
      response.status
    )
  }

  if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
    const obj = parsed as Record<string, unknown>
    if (obj.success === false) {
      const msg = asString(obj.errorMessage) || asString(obj.message) || '云效接口执行失败'
      throw new YunxiaoApiError(422, msg, 'YUNXIAO_BUSINESS_ERROR')
    }
  }

  return { data: parsed as T, headers: response.headers }
}

function asString(val: unknown): string | null {
  if (typeof val === 'string') {
    const t = val.trim()
    return t.length > 0 ? t : null
  }
  if (typeof val === 'number' && Number.isFinite(val)) return String(val)
  return null
}

function asRawNonEmptyString(val: unknown): string | null {
  if (typeof val === 'string' && val.trim().length > 0) {
    return val
  }
  return null
}

function asNumber(val: unknown): number | null {
  if (typeof val === 'number' && Number.isFinite(val)) return val
  if (typeof val === 'string' && val.trim() !== '' && Number.isFinite(Number(val))) {
    return Number(val)
  }
  return null
}

function asRecord(val: unknown): Record<string, unknown> {
  return val && typeof val === 'object' && !Array.isArray(val) ? (val as Record<string, unknown>) : {}
}

function extractArray(data: unknown, candidateKeys: string[]): Record<string, unknown>[] {
  if (Array.isArray(data)) {
    return data.map(asRecord)
  }
  const obj = asRecord(data)
  for (const key of candidateKeys) {
    if (Array.isArray(obj[key])) {
      return (obj[key] as unknown[]).map(asRecord)
    }
  }
  return []
}

function extractTotal(data: unknown, headers: Headers, fallbackLength: number): number {
  const headerTotal =
    asNumber(headers.get('x-total')) ??
    asNumber(headers.get('x-total-count')) ??
    asNumber(headers.get('x-page-total'))
  if (headerTotal !== null) return headerTotal

  const obj = asRecord(data)
  const bodyTotal = asNumber(obj.totalCount) ?? asNumber(obj.total) ?? asNumber(obj.count)
  if (bodyTotal !== null) return bodyTotal

  return fallbackLength
}

function parsePipelineSources(rawSources: unknown): YunxiaoPipelineSourceDTO[] {
  if (!Array.isArray(rawSources)) return []
  return rawSources.map((s) => {
    const item = asRecord(s)
    const data = asRecord(item.data)
    return {
      sign: asString(item.sign) || '',
      name: asString(item.name) || asString(data.label) || '代码源',
      type: asString(item.type) || 'Codeup',
      repo: asString(data.repo) || asString(item.repo),
      branch: asString(data.branch) || asString(item.branch),
      isBranchMode: Boolean(data.isBranchMode),
      label: asString(data.label)
    }
  })
}

function parseGlobalParams(rawParams: unknown): YunxiaoPipelineGlobalParamDTO[] {
  if (!Array.isArray(rawParams)) return []
  return rawParams
    .map((p): YunxiaoPipelineGlobalParamDTO | null => {
      const item = asRecord(p)
      const key = asString(item.key) || asString(item.name)
      if (!key) return null
      return {
        key,
        value: typeof item.value === 'string' ? item.value : String(item.value ?? ''),
        encrypted: Boolean(item.encrypted)
      }
    })
    .filter((v): v is YunxiaoPipelineGlobalParamDTO => v !== null)
}

export async function getYunxiaoCurrentUser(
  apiBaseUrl: string,
  token: string
): Promise<YunxiaoUserProfileDTO> {
  const { data } = await yunxiaoRequest<Record<string, unknown>>(
    apiBaseUrl,
    token,
    '/oapi/v1/platform/user'
  )
  const obj = asRecord(asRecord(data).result && typeof asRecord(data).result === 'object' ? asRecord(data).result : data)
  return {
    id: asString(obj.id) || asString(obj.userId) || '',
    username: asString(obj.username) || asString(obj.account) || asString(obj.name) || '',
    name: asString(obj.name) || asString(obj.nickName) || asString(obj.username) || '',
    email: asString(obj.email),
    lastOrganization: asString(obj.lastOrganization)
  }
}

export async function listYunxiaoOrganizations(
  apiBaseUrl: string,
  token: string
): Promise<YunxiaoOrganizationDTO[]> {
  const { data } = await yunxiaoRequest<unknown>(apiBaseUrl, token, '/oapi/v1/platform/organizations')
  const rows = extractArray(data, ['organizations', 'result', 'data', 'items'])
  return rows
    .map((row) => ({
      organizationId: asString(row.organizationId) || asString(row.id) || '',
      organizationName:
        asString(row.organizationName) || asString(row.name) || asString(row.organizationAlias) || '未命名组织',
      organizationRole: asString(row.organizationRole),
      accessLevel: asNumber(row.accessLevel)
    }))
    .filter((o) => Boolean(o.organizationId))
}

function parseRepoGroupMeta(
  orgId: string,
  pathWithNamespace: string,
  nameWithNamespace: string
): { groupPath: string; groupName: string } {
  const pathSegs = pathWithNamespace
    .split('/')
    .map((s) => s.trim())
    .filter(Boolean)
  const nameSegs = nameWithNamespace
    .split('/')
    .map((s) => s.trim())
    .filter(Boolean)

  // Drop leading org segment (if present) and trailing repo segment
  const midPathSegs = pathSegs.length >= 3 ? pathSegs.slice(1, -1) : []
  const midNameSegs = nameSegs.length >= 3 ? nameSegs.slice(1, -1) : midPathSegs

  const groupPath = midPathSegs.join('/')
  const groupName = midNameSegs.join(' / ') || (groupPath ? groupPath : '组织根目录')

  // Guard if pathWithNamespace didn't include orgId prefix (rare Region setups)
  if (!groupPath && pathSegs.length === 2 && pathSegs[0] !== orgId && nameSegs.length === 2) {
    // Only treat as root when first segment looks like orgId (24 hex chars) or matches orgId
    const looksLikeOrg = pathSegs[0] === orgId || /^[a-f0-9]{24}$/i.test(pathSegs[0])
    if (!looksLikeOrg) {
      return { groupPath: pathSegs[0], groupName: nameSegs[0] }
    }
  }

  return { groupPath, groupName }
}

function normalizeVisibility(r: Record<string, unknown>): string {
  const direct = asString(r.visibility)
  if (direct) return direct
  const level = asNumber(r.visibilityLevel)
  if (level === 0) return 'private'
  if (level === 10) return 'internal'
  if (level === 20) return 'public'
  if (r.privateFlag === true) return 'private'
  return 'private'
}

function normalizeRepoRow(r: Record<string, unknown>, orgId: string): YunxiaoRepoDTO {
  const pathWithNamespace = asString(r.pathWithNamespace) || asString(r.path) || ''
  const nameWithNamespace = asString(r.nameWithNamespace) || pathWithNamespace
  const webUrl =
    asString(r.webUrl) ||
    (pathWithNamespace ? `https://codeup.aliyun.com/${pathWithNamespace}` : 'https://codeup.aliyun.com/')
  const rawHttp =
    asString(r.httpUrlToRepo) || asString(r.http_url_to_repo) || asString(r.httpUrl)
  const httpUrl = rawHttp
    ? rawHttp.endsWith('.git')
      ? rawHttp
      : `${rawHttp.replace(/\/$/, '')}.git`
    : webUrl.startsWith('http')
      ? `${webUrl.replace(/\/$/, '')}.git`
      : null
  const nsObj = asRecord(r.namespace)
  const namespaceId = asString(r.namespaceId) || asString(nsObj.id)
  const { groupPath, groupName } = parseRepoGroupMeta(orgId, pathWithNamespace, nameWithNamespace)

  return {
    id: asString(r.id) || '',
    name: asString(r.name) || pathWithNamespace.split('/').pop() || '未命名仓库',
    path: asString(r.path) || '',
    pathWithNamespace,
    nameWithNamespace,
    namespaceId,
    groupPath,
    groupName,
    description: asString(r.description),
    visibility: normalizeVisibility(r),
    archived: Boolean(r.archived),
    webUrl,
    httpUrlToRepo: httpUrl,
    sshUrlToRepo: asString(r.sshUrlToRepo) || asString(r.ssh_url_to_repo) || asString(r.sshUrl),
    defaultBranch: asString(r.defaultBranch) || asString(r.default_branch),
    starCount: asNumber(r.starCount) ?? 0,
    lastActivityAt: asString(r.lastActivityAt) || asString(r.updatedAt),
    createdAt: asString(r.createdAt),
    updatedAt: asString(r.updatedAt)
  }
}

function normalizeCodeGroupRow(
  row: Record<string, unknown>,
  orgId: string
): YunxiaoCodeGroupDTO | null {
  const id = asString(row.id) || asString(row.namespaceId) || ''
  if (!id) return null

  const resourceType = (asString(row.type) || asString(row.resourceType) || '').toLowerCase()
  if (resourceType === 'user') return null

  const pathWithNamespace =
    asString(row.pathWithNamespace) || asString(row.fullPath) || asString(row.path) || ''
  const path = asString(row.path) || pathWithNamespace.split('/').pop() || ''
  const name = asString(row.name) || path || `代码组 #${id}`

  // Skip org root namespace entry itself
  const segs = pathWithNamespace
    .split('/')
    .map((s) => s.trim())
    .filter(Boolean)
  const isOrgRoot =
    pathWithNamespace === orgId ||
    path === orgId ||
    (segs.length === 1 && (segs[0] === orgId || /^[a-f0-9]{24}$/i.test(segs[0])))
  if (isOrgRoot) return null

  const relSegs =
    segs.length > 1 && (segs[0] === orgId || /^[a-f0-9]{24}$/i.test(segs[0]))
      ? segs.slice(1)
      : segs
  const nameWithNs = asString(row.nameWithNamespace) || asString(row.fullName) || ''
  const nameSegs = nameWithNs
    .split('/')
    .map((s) => s.trim())
    .filter(Boolean)
  const relNameSegs =
    nameSegs.length > relSegs.length
      ? nameSegs.slice(nameSegs.length - relSegs.length)
      : nameSegs.length === relSegs.length && nameSegs.length > 0
        ? nameSegs
        : relSegs
  const displayPath = relNameSegs.join(' / ') || name
  const depth = Math.max(0, relSegs.length - 1)
  const webUrl =
    asString(row.webUrl) ||
    (pathWithNamespace ? `https://codeup.aliyun.com/${pathWithNamespace}` : null)

  return {
    id,
    name,
    path,
    pathWithNamespace,
    displayPath,
    parentId: asString(row.parentId),
    depth,
    visibility: normalizeVisibility(row),
    description: asString(row.description),
    webUrl,
    repoCount: asNumber(row.projectCount) ?? asNumber(row.repoCount) ?? undefined
  }
}

async function fetchCodeupNamespacesPage(
  apiBaseUrl: string,
  token: string,
  prefix: string,
  parentId?: string
): Promise<Record<string, unknown>[]> {
  const rawAll: Record<string, unknown>[] = []
  const perPage = 100
  const maxPages = parentId ? 2 : 5
  for (let page = 1; page <= maxPages; page++) {
    const { data, headers } = await yunxiaoRequest<unknown>(apiBaseUrl, token, `${prefix}/namespaces`, {
      query: { page, perPage, parentId },
      timeoutMs: parentId ? 4000 : 12000
    })
    const rows = extractArray(data, ['namespaces', 'groups', 'result', 'items', 'data'])
    rawAll.push(...rows)
    const totalPages = asNumber(headers.get('x-total-pages'))
    const nextPage = asNumber(headers.get('x-next-page'))
    if (rows.length < perPage || (totalPages !== null && page >= totalPages) || nextPage === 0) {
      break
    }
  }
  return rawAll
}

function getRelativeGroupPath(pathWithNamespace: string, orgId: string): string {
  const segs = pathWithNamespace
    .split('/')
    .map((s) => s.trim())
    .filter(Boolean)
  if (segs.length > 1 && (segs[0] === orgId || /^[a-f0-9]{24}$/i.test(segs[0]))) {
    return segs.slice(1).join('/')
  }
  return segs.join('/')
}

async function fetchAccessibleReposForCounts(
  apiBaseUrl: string,
  token: string,
  orgId: string
): Promise<YunxiaoRepoDTO[]> {
  const prefix = buildOrgPrefix(apiBaseUrl, 'codeup', orgId)
  const all: YunxiaoRepoDTO[] = []
  const perPage = 100
  for (let page = 1; page <= 3; page++) {
    const { data, headers } = await yunxiaoRequest<unknown>(apiBaseUrl, token, `${prefix}/repositories`, {
      query: { page, perPage, archived: false },
      timeoutMs: 5000
    })
    const rows = extractArray(data, ['repositories', 'result', 'items', 'data'])
    all.push(...rows.map((r) => normalizeRepoRow(r, orgId)))
    const totalPages = asNumber(headers.get('x-total-pages'))
    const nextPage = asNumber(headers.get('x-next-page'))
    if (rows.length < perPage || (totalPages !== null && page >= totalPages) || nextPage === 0) {
      break
    }
  }
  return all
}

export async function listYunxiaoCodeGroups(
  apiBaseUrl: string,
  token: string,
  orgId: string
): Promise<{ items: YunxiaoCodeGroupDTO[]; source: 'api' | 'derived' }> {
  const prefix = buildOrgPrefix(apiBaseUrl, 'codeup', orgId)

  try {
    const rawAll = await fetchCodeupNamespacesPage(apiBaseUrl, token, prefix)
    const mapped: YunxiaoCodeGroupDTO[] = []
    const seenIds = new Set<string>()

    const ingestRows = (rows: Record<string, unknown>[], fallbackParentId?: string) => {
      const added: YunxiaoCodeGroupDTO[] = []
      for (const row of rows) {
        const normalized = normalizeCodeGroupRow(row, orgId)
        if (!normalized || seenIds.has(normalized.id)) continue
        if (!normalized.parentId && fallbackParentId) {
          normalized.parentId = fallbackParentId
        }
        seenIds.add(normalized.id)
        mapped.push(normalized)
        added.push(normalized)
      }
      return added
    }

    ingestRows(rawAll)

    // Codeup ListNamespaces without parentId may only return top-level groups in some editions.
    // If no nested group was returned, probe child namespaces bounded to depth 3 / max 30 requests.
    const alreadyNested = mapped.some((g) => g.depth > 0 || (g.parentId && seenIds.has(g.parentId)))
    if (mapped.length > 0 && !alreadyNested) {
      let frontier = mapped.filter((g) => /^\d+$/.test(g.id)).map((g) => g.id)
      let probed = 0
      const MAX_PROBES = 30
      for (let level = 0; level < 2 && frontier.length > 0 && probed < MAX_PROBES; level++) {
        const batch = frontier.slice(0, MAX_PROBES - probed)
        probed += batch.length
        const nextFrontier: string[] = []
        await runWithConcurrency(batch, 5, async (pid) => {
          try {
            const childRows = await fetchCodeupNamespacesPage(apiBaseUrl, token, prefix, pid)
            const added = ingestRows(childRows, pid)
            for (const ch of added) {
              if (/^\d+$/.test(ch.id)) nextFrontier.push(ch.id)
            }
          } catch {
            // Ignore permission/404 errors on individual child namespace probes
          }
        })
        frontier = nextFrontier
      }
    }

    if (mapped.length > 0) {
      // Best-effort backfill of direct repo counts if ListNamespaces omitted projectCount/repoCount
      const needsCounts = mapped.some((g) => g.repoCount === undefined)
      if (needsCounts) {
        try {
          const accessibleRepos = await fetchAccessibleReposForCounts(apiBaseUrl, token, orgId)
          const countById = new Map<string, number>()
          const countByRelPath = new Map<string, number>()
          for (const repo of accessibleRepos) {
            if (repo.namespaceId) {
              countById.set(repo.namespaceId, (countById.get(repo.namespaceId) ?? 0) + 1)
            }
            if (repo.groupPath) {
              countByRelPath.set(repo.groupPath, (countByRelPath.get(repo.groupPath) ?? 0) + 1)
            }
          }
          for (const g of mapped) {
            if (g.repoCount === undefined) {
              const relPath = getRelativeGroupPath(g.pathWithNamespace, orgId)
              g.repoCount = countById.get(g.id) ?? countByRelPath.get(relPath) ?? 0
            }
          }
        } catch {
          // Repo count enrichment is strictly best-effort
        }
      }

      mapped.sort((a, b) => a.pathWithNamespace.localeCompare(b.pathWithNamespace, 'zh-CN'))
      return { items: mapped, source: 'api' }
    }
  } catch {
    // Gracefully fall back to deriving code groups from accessible repositories
  }

  // Fallback: derive groups (including intermediate parent groups) from accessible repositories
  const repoRes = await listYunxiaoRepos(apiBaseUrl, token, orgId, { page: 1, perPage: 100 })
  const derivedMap = new Map<string, YunxiaoCodeGroupDTO>()
  for (const repo of repoRes.items) {
    if (!repo.groupPath) continue
    const pathSegs = repo.groupPath.split('/').filter(Boolean)
    const nameSegs = repo.groupName.split(' / ').filter(Boolean)

    for (let i = 0; i < pathSegs.length; i++) {
      const subPath = pathSegs.slice(0, i + 1).join('/')
      const isLeaf = i === pathSegs.length - 1
      const existing = derivedMap.get(subPath)
      if (existing) {
        if (isLeaf) {
          existing.repoCount = (existing.repoCount || 0) + 1
          if (existing.derived && repo.namespaceId) {
            existing.id = repo.namespaceId
            existing.derived = false
          }
        }
        continue
      }

      const parentPath = i > 0 ? pathSegs.slice(0, i).join('/') : null
      const parentEntry = parentPath ? derivedMap.get(parentPath) : null
      const segName = nameSegs[i] || pathSegs[i]
      const segDisplayPath = (nameSegs.length >= i + 1 ? nameSegs.slice(0, i + 1) : pathSegs.slice(0, i + 1)).join(' / ')

      derivedMap.set(subPath, {
        id: isLeaf && repo.namespaceId ? repo.namespaceId : `path:${subPath}`,
        name: segName,
        path: pathSegs[i],
        pathWithNamespace: `${orgId}/${subPath}`,
        displayPath: segDisplayPath,
        parentId: parentEntry ? parentEntry.id : null,
        depth: i,
        visibility: repo.visibility,
        description: null,
        webUrl: `https://codeup.aliyun.com/${orgId}/${subPath}`,
        repoCount: isLeaf ? 1 : 0,
        derived: !(isLeaf && repo.namespaceId)
      })
    }
  }

  const derivedItems = Array.from(derivedMap.values()).sort((a, b) =>
    a.displayPath.localeCompare(b.displayPath, 'zh-CN')
  )
  return { items: derivedItems, source: 'derived' }
}

export async function createYunxiaoCodeGroup(
  apiBaseUrl: string,
  token: string,
  orgId: string,
  payload: YunxiaoCreateCodeGroupPayload
): Promise<YunxiaoCodeGroupDTO> {
  const prefix = buildOrgPrefix(apiBaseUrl, 'codeup', orgId)
  const body: Record<string, unknown> = {
    name: payload.name.trim(),
    path: payload.path.trim(),
    visibility: payload.visibility || 'private'
  }
  if (payload.description?.trim()) {
    body.description = payload.description.trim()
  }
  const trimmedParent = payload.parentId?.trim()
  if (trimmedParent && /^\d+$/.test(trimmedParent)) {
    body.parentId = Number(trimmedParent)
  }

  const { data } = await yunxiaoRequest<unknown>(apiBaseUrl, token, `${prefix}/groups`, {
    method: 'POST',
    body
  })

  const root = asRecord(data)
  const raw =
    root.group && typeof root.group === 'object'
      ? asRecord(root.group)
      : root.result && typeof root.result === 'object'
        ? asRecord(root.result)
        : root

  const normalized = normalizeCodeGroupRow(raw, orgId)
  if (normalized) {
    if (normalized.repoCount === undefined) normalized.repoCount = 0
    return normalized
  }

  const fallbackId = asString(raw.id) || asString(raw.namespaceId) || `tmp:${payload.path.trim()}`
  const fallbackPath = `${orgId}/${payload.path.trim()}`
  return {
    id: fallbackId,
    name: payload.name.trim(),
    path: payload.path.trim(),
    pathWithNamespace: fallbackPath,
    displayPath: payload.name.trim(),
    parentId: trimmedParent || null,
    depth: trimmedParent ? 1 : 0,
    visibility: payload.visibility || 'private',
    description: payload.description?.trim() || null,
    webUrl: `https://codeup.aliyun.com/${fallbackPath}`,
    repoCount: 0
  }
}

export async function createYunxiaoRepo(
  apiBaseUrl: string,
  token: string,
  orgId: string,
  payload: YunxiaoCreateRepoPayload
): Promise<YunxiaoRepoDTO> {
  const prefix = buildOrgPrefix(apiBaseUrl, 'codeup', orgId)
  const body: Record<string, unknown> = {
    name: payload.name.trim(),
    path: payload.path.trim(),
    visibility: payload.visibility || 'private'
  }
  const trimmedNs = payload.namespaceId?.trim()
  if (trimmedNs && /^\d+$/.test(trimmedNs)) {
    body.namespaceId = Number(trimmedNs)
  }
  if (payload.description?.trim()) {
    body.description = payload.description.trim()
  }
  if (payload.readmeType) {
    body.readMeType = payload.readmeType
  }
  if (payload.gitignoreType?.trim()) {
    body.gitignoreType = payload.gitignoreType.trim()
  }
  if (payload.importUrl?.trim()) {
    body.importUrl = payload.importUrl.trim()
    if (payload.importAccount?.trim()) {
      body.importAccount = payload.importAccount.trim()
    }
    if (payload.importToken?.trim()) {
      body.importToken = payload.importToken.trim()
    }
  }

  const { data } = await yunxiaoRequest<unknown>(apiBaseUrl, token, `${prefix}/repositories`, {
    method: 'POST',
    query: payload.createParentPath ? { createParentPath: true } : undefined,
    body,
    timeoutMs: payload.importUrl?.trim() ? 30000 : 15000
  })

  const root = asRecord(data)
  const raw =
    root.repository && typeof root.repository === 'object'
      ? asRecord(root.repository)
      : root.result && typeof root.result === 'object'
        ? asRecord(root.result)
        : root

  return normalizeRepoRow(
    {
      name: payload.name.trim(),
      path: payload.path.trim(),
      visibility: payload.visibility || 'private',
      description: payload.description?.trim() || null,
      ...raw
    },
    orgId
  )
}

export async function listYunxiaoRepos(
  apiBaseUrl: string,
  token: string,
  orgId: string,
  params: {
    groupId?: string
    groupPath?: string
    includeSubgroups?: boolean
    search?: string
    archived?: boolean
    orderBy?: string
    sort?: string
    page?: number
    perPage?: number
  } = {}
): Promise<{ items: YunxiaoRepoDTO[]; total: number; page: number; perPage: number }> {
  const page = params.page ?? 1
  const perPage = params.perPage ?? 20
  const prefix = buildOrgPrefix(apiBaseUrl, 'codeup', orgId)

  const trimmedGroupId = params.groupId?.trim() || ''
  const trimmedGroupPath = params.groupPath?.trim() || ''
  const useGroupEndpoint = Boolean(trimmedGroupId && /^\d+$/.test(trimmedGroupId))

  if (useGroupEndpoint) {
    try {
      const { data, headers } = await yunxiaoRequest<unknown>(
        apiBaseUrl,
        token,
        `${prefix}/groups/${encodeURIComponent(trimmedGroupId)}/repositories`,
        {
          query: {
            page,
            perPage,
            search: params.search,
            includeSubgroups: params.includeSubgroups ?? true
          }
        }
      )
      const rows = extractArray(data, ['repositories', 'result', 'items', 'data'])
      let items = rows.map((r) => normalizeRepoRow(r, orgId))
      if (params.archived !== undefined) {
        items = items.filter((repo) => repo.archived === params.archived)
      }
      return {
        items,
        total: extractTotal(data, headers, items.length),
        page,
        perPage
      }
    } catch (err) {
      // Fall back to org-level repositories + path/namespace filtering if PAT lacks group-repo endpoint scope
      if (!(err instanceof YunxiaoApiError && (err.statusCode === 404 || err.statusCode === 422))) {
        throw err
      }
    }
  }

  const filterLocally = Boolean(trimmedGroupPath || trimmedGroupId === '__root__' || useGroupEndpoint)
  const fetchPage = filterLocally ? 1 : page
  const fetchPerPage = filterLocally ? 100 : perPage

  const { data, headers } = await yunxiaoRequest<unknown>(apiBaseUrl, token, `${prefix}/repositories`, {
    query: {
      page: fetchPage,
      perPage: fetchPerPage,
      orderBy: params.orderBy || 'last_activity_at',
      sort: params.sort || 'desc',
      search: params.search,
      archived: params.archived
    }
  })

  const rows = extractArray(data, ['repositories', 'result', 'items', 'data'])
  let items: YunxiaoRepoDTO[] = rows.map((r) => normalizeRepoRow(r, orgId))

  if (trimmedGroupId === '__root__') {
    items = items.filter((r) => !r.groupPath)
  } else if (trimmedGroupPath) {
    const cleanTarget = trimmedGroupPath.replace(/^\/+|\/+$/g, '')
    items = items.filter(
      (r) =>
        r.groupPath === cleanTarget ||
        (params.includeSubgroups !== false && r.groupPath.startsWith(`${cleanTarget}/`))
    )
  } else if (useGroupEndpoint) {
    items = items.filter((r) => r.namespaceId === trimmedGroupId)
  }

  if (filterLocally) {
    const total = items.length
    const start = (page - 1) * perPage
    return {
      items: items.slice(start, start + perPage),
      total,
      page,
      perPage
    }
  }

  return {
    items,
    total: extractTotal(data, headers, items.length),
    page,
    perPage
  }
}

export async function listYunxiaoBranches(
  apiBaseUrl: string,
  token: string,
  orgId: string,
  repoId: string,
  params: { search?: string; page?: number; perPage?: number } = {}
): Promise<YunxiaoBranchDTO[]> {
  const prefix = buildOrgPrefix(apiBaseUrl, 'codeup', orgId)
  const { data } = await yunxiaoRequest<unknown>(
    apiBaseUrl,
    token,
    `${prefix}/repositories/${encodeURIComponent(repoId)}/branches`,
    {
      query: {
        search: params.search,
        page: params.page ?? 1,
        perPage: params.perPage ?? 50
      }
    }
  )

  const rows = extractArray(data, ['branches', 'result', 'items', 'data'])
  return rows.map((b) => {
    const commitObj = b.commit ? asRecord(b.commit) : null
    return {
      name: asString(b.name) || '',
      defaultBranch: Boolean(b.defaultBranch ?? b.default),
      protected: Boolean(b.protected),
      webUrl: asString(b.webUrl),
      commit: commitObj
        ? {
            id: asString(commitObj.id) || '',
            shortId: asString(commitObj.shortId) || (asString(commitObj.id) || '').slice(0, 8),
            title: asString(commitObj.title) || asString(commitObj.message)?.split('\n')[0] || '',
            message: asString(commitObj.message) || '',
            authorName: asString(commitObj.authorName) || asString(commitObj.committerName) || '',
            authorEmail: asString(commitObj.authorEmail),
            authoredDate: asString(commitObj.authoredDate),
            committedDate: asString(commitObj.committedDate)
          }
        : null
    }
  })
}

export async function listYunxiaoCommits(
  apiBaseUrl: string,
  token: string,
  orgId: string,
  repoId: string,
  params: { refName?: string; page?: number; perPage?: number } = {}
): Promise<YunxiaoCommitDTO[]> {
  const prefix = buildOrgPrefix(apiBaseUrl, 'codeup', orgId)
  const { data } = await yunxiaoRequest<unknown>(
    apiBaseUrl,
    token,
    `${prefix}/repositories/${encodeURIComponent(repoId)}/commits`,
    {
      query: {
        refName: params.refName,
        page: params.page ?? 1,
        perPage: params.perPage ?? 30
      }
    }
  )

  const rows = extractArray(data, ['commits', 'result', 'items', 'data'])
  return rows.map((c) => {
    const statsObj = c.stats ? asRecord(c.stats) : null
    return {
      id: asString(c.id) || '',
      shortId: asString(c.shortId) || (asString(c.id) || '').slice(0, 8),
      title: asString(c.title) || asString(c.message)?.split('\n')[0] || '',
      message: asString(c.message) || '',
      authorName: asString(c.authorName) || asString(c.committerName) || '',
      authorEmail: asString(c.authorEmail),
      authoredDate: asString(c.authoredDate),
      committedDate: asString(c.committedDate),
      webUrl: asString(c.webUrl),
      stats: statsObj
        ? {
            additions: asNumber(statsObj.additions) ?? 0,
            deletions: asNumber(statsObj.deletions) ?? 0,
            total: asNumber(statsObj.total) ?? 0
          }
        : null
    }
  })
}

export async function listYunxiaoChangeRequests(
  apiBaseUrl: string,
  token: string,
  orgId: string,
  repoId: string,
  params: { state?: string; page?: number; perPage?: number } = {}
): Promise<YunxiaoChangeRequestDTO[]> {
  const prefix = buildOrgPrefix(apiBaseUrl, 'codeup', orgId)
  const query = {
    projectIds: repoId,
    state: params.state && params.state !== 'all' ? params.state : undefined,
    page: params.page ?? 1,
    perPage: params.perPage ?? 20
  }

  let data: unknown
  try {
    const res = await yunxiaoRequest<unknown>(apiBaseUrl, token, `${prefix}/changeRequests`, { query })
    data = res.data
  } catch (err) {
    if (err instanceof YunxiaoApiError && err.statusCode === 404) {
      const res = await yunxiaoRequest<unknown>(
        apiBaseUrl,
        token,
        `${prefix}/repositories/${encodeURIComponent(repoId)}/changeRequests`,
        {
          query: {
            state: query.state,
            page: query.page,
            perPage: query.perPage
          }
        }
      )
      data = res.data
    } else {
      throw err
    }
  }

  const rows = extractArray(data, ['changeRequests', 'result', 'items', 'data'])
  return rows.map((mr) => {
    const author = asRecord(mr.author)
    return {
      localId: asNumber(mr.localId),
      mrBizId: asString(mr.mrBizId) || asString(mr.bizId) || asString(mr.id) || '',
      title: asString(mr.title) || '未命名合并请求',
      description: asString(mr.description),
      state: (asString(mr.state) || asString(mr.status) || 'opened').toLowerCase(),
      sourceBranch: asString(mr.sourceBranch) || '',
      targetBranch: asString(mr.targetBranch) || '',
      authorName: asString(author.name) || asString(mr.authorName),
      ahead: asNumber(mr.ahead),
      behind: asNumber(mr.behind),
      webUrl: asString(mr.webUrl) || asString(mr.detailUrl),
      createdAt: asString(mr.createdAt),
      updatedAt: asString(mr.updatedAt)
    }
  })
}

export async function runWithConcurrency<T, R>(
  items: T[],
  limit: number,
  worker: (item: T) => Promise<R>
): Promise<R[]> {
  const results = new Array<R>(items.length)
  let nextIndex = 0
  const runners = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (nextIndex < items.length) {
      const idx = nextIndex++
      results[idx] = await worker(items[idx])
    }
  })
  await Promise.all(runners)
  return results
}

export type PipelineFilters = {
  pipelineName?: string
  statusList?: string
  executeStartTime?: number
  executeEndTime?: number
}
type PipelineGroupInfo = Pick<YunxiaoPipelineDTO, 'groupId' | 'groupName'>

// 只复用同一绑定的分组元数据，绝不缓存可见范围、流水线配置或运行记录。
// 侧栏、表格和轮询会同时请求详情，合并这些查询，限制短期缓存大小。
const pipelineGroupInfo = new Map<string, { until: number; value: Promise<PipelineGroupInfo> }>()

async function fillPipelineGroups(
  apiBaseUrl: string,
  token: string,
  orgId: string,
  items: YunxiaoPipelineDTO[]
) {
  const prefix = buildOrgPrefix(apiBaseUrl, 'flow', orgId)
  const scope = createHash('sha256').update(JSON.stringify([apiBaseUrl, orgId, token])).digest('hex')
  await runWithConcurrency(items, 5, async (item) => {
    if (item.groupId !== null) return
    const key = scope + ':' + item.id
    let entry = pipelineGroupInfo.get(key)
    if (!entry || entry.until <= Date.now()) {
      if (pipelineGroupInfo.size >= 2000) {
        const oldest = pipelineGroupInfo.keys().next().value
        if (oldest) pipelineGroupInfo.delete(oldest)
      }
      const value = fetchYunxiaoPipeline(apiBaseUrl, token, prefix, item.id, 3000)
        .then(detail => ({
          groupId: detail.groupId === null ? 0 : asNumber(detail.groupId),
          groupName: asString(detail.groupName)
        }))
      entry = { until: Date.now() + 60_000, value }
      pipelineGroupInfo.set(key, entry)
    }
    try {
      Object.assign(item, await entry.value)
    } catch (err) {
      if (pipelineGroupInfo.get(key) === entry) pipelineGroupInfo.delete(key)
      // 无法读取详情时不猜测组别，更不能把它当成未分组。
      if (!(err instanceof YunxiaoApiError)) throw err
    }
  })
}

async function readFlowPages(
  apiBaseUrl: string,
  token: string,
  endpoint: string,
  keys: string[],
  filters: PipelineFilters = {},
  singlePage?: { page: number; perPage: number },
  options: Pick<RequestOptions, 'timeoutMs' | 'rejectRedirects'> & { maxPages?: number } = {}
) {
  const perPage = singlePage?.perPage ?? 30
  const maxPages = options.maxPages ?? 100
  const rows: Record<string, unknown>[] = []
  let total = 0
  for (let page = singlePage?.page ?? 1; ; page++) {
    const { data, headers } = await yunxiaoRequest<unknown>(apiBaseUrl, token, endpoint, {
      timeoutMs: options.timeoutMs,
      rejectRedirects: options.rejectRedirects,
      query: { ...filters, page, perPage }
    })
    const batch = extractArray(data, keys)
    rows.push(...batch)
    total = extractTotal(data, headers, -1)
    const pages = asNumber(headers.get('x-total-pages'))
    if (singlePage || !batch.length || (pages !== null && page >= pages) ||
        (total >= 0 && rows.length >= total) || headers.get('x-next-page') === '0' ||
        (pages === null && total < 0 && batch.length < perPage)) break
    if (page >= maxPages) {
      if (options.maxPages !== undefined) break
      throw new YunxiaoApiError(502, '云效分页数量超出限制，请缩小查询范围')
    }
  }
  return { rows, total: total < 0 ? rows.length : total }
}

export async function readVisiblePipelines(
  apiBaseUrl: string,
  token: string,
  orgId: string,
  filters: PipelineFilters,
  singlePage?: { page: number; perPage: number },
  options: { maxPages?: number; skipGroupFill?: boolean } = {}
) {
  const prefix = buildOrgPrefix(apiBaseUrl, 'flow', orgId)
  const { rows, total } = await readFlowPages(
    apiBaseUrl,
    token,
    prefix + '/pipelines',
    ['pipelines', 'result', 'items', 'data'],
    filters,
    singlePage,
    options
  )
  const seen = new Set<string>()
  const items: YunxiaoPipelineDTO[] = []
  for (const p of rows) {
    const id = asString(p.id) || asString(p.pipelineId)
    if (!id || seen.has(id)) continue
    seen.add(id)
    items.push({
      id,
      name: asString(p.name) || asString(p.pipelineName) || `流水线 #${id}`,
      creatorAccountId: asString(p.creatorAccountId) || asString(p.createAccountId),
      createTime: asNumber(p.createTime) ?? asNumber(p.gmtCreate),
      groupId: asNumber(p.groupId),
      groupName: asString(p.groupName),
      webUrl: `https://flow.aliyun.com/pipelines/${encodeURIComponent(id)}/current`,
      latestRun: null
    })
  }
  if (!options.skipGroupFill) {
    await fillPipelineGroups(apiBaseUrl, token, orgId, items)
  }
  return { items, total }
}

// 仅使用本组可见的流水线名称生成辅助标签，分组依据始终是云效 groupId。
function pipelineGroupLabel(id: number, items: YunxiaoPipelineDTO[]) {
  const words = items.map(p => p.name.toLowerCase().split(/[-_./\s]+/).filter(Boolean))
  const common = words[0].filter(word =>
    !/^(frontend|backend|prod|pre|test|dev|staging)$/.test(word) &&
    words.every(parts => parts.includes(word))
  )
  return `${common.join('-') || '分组'} #${id}`
}

export async function readYunxiaoGroupDirectory(apiBaseUrl: string, token: string, orgId: string) {
  const prefix = buildOrgPrefix(apiBaseUrl, 'flow', orgId)
  const { rows } = await readFlowPages(
    apiBaseUrl, token, prefix + '/pipelineGroups',
    ['pipelineGroups', 'groups', 'result', 'items', 'data'],
    {}, undefined, { timeoutMs: 3500, rejectRedirects: true }
  )
  const directory = new Map<number, { name: string | null; createTime: number | null }>()
  for (const row of rows) {
    const id = asNumber(row.id) ?? asNumber(row.groupId)
    if (id === null || id <= 0) continue
    directory.set(id, {
      name: asString(row.name) || asString(row.groupName),
      createTime: asNumber(row.createTime) ?? asNumber(row.gmtCreate)
    })
  }
  return directory
}

export async function listYunxiaoPipelineGroups(
  apiBaseUrl: string,
  token: string,
  orgId: string,
  lookupNames?: (ids: number[]) => Promise<ReadonlyMap<number, string>>
): Promise<{ items: YunxiaoPipelineGroupDTO[]; total: number }> {
  // 分组接口只补充名称，既不决定可见性，也不要求拥有组级权限。
  const [visible, directory] = await Promise.all([
    readVisiblePipelines(apiBaseUrl, token, orgId, {}),
    readYunxiaoGroupDirectory(apiBaseUrl, token, orgId).catch(err => {
      if (!(err instanceof YunxiaoApiError)) throw err
      return null
    })
  ])
  const groups = new Map<number, YunxiaoPipelineDTO[]>()
  for (const p of visible.items) {
    if (p.groupId === null || p.groupId <= 0) continue
    const members = groups.get(p.groupId) ?? []
    members.push(p)
    groups.set(p.groupId, members)
  }
  const items = Array.from(groups, ([id, members]) => {
    const row = directory?.get(id)
    const name = row?.name || members.find(p => p.groupName)?.groupName
    return {
      id,
      name: name || pipelineGroupLabel(id, members),
      derived: !name,
      pipelineCount: members.length,
      createTime: row?.createTime ?? null
    }
  })
  // 只替换当前账号已有的临时标签，补充目录不能新增分组或改变可见数量。
  const missing = items.filter(group => group.derived)
  if (lookupNames && missing.length) {
    const names = await lookupNames(missing.map(group => group.id))
    for (const group of missing) {
      const name = names.get(group.id)?.trim()
      if (name) {
        group.name = name
        group.derived = false
      }
    }
  }
  return { items, total: items.length }
}

export async function listYunxiaoPipelines(
  apiBaseUrl: string,
  token: string,
  orgId: string,
  params: PipelineFilters & {
    groupId?: number | null
    page?: number
    perPage?: number
    includeLatestRun?: boolean
  } = {}
): Promise<{ items: YunxiaoPipelineDTO[]; total: number; page: number; perPage: number }> {
  const page = params.page ?? 1
  const perPage = params.perPage ?? 20
  const byGroup = params.groupId != null
  // 个人授权不代表具有分组授权。先按个人权限和搜索条件取全，再按组过滤并分页。
  const visible = await readVisiblePipelines(apiBaseUrl, token, orgId,
    { pipelineName: params.pipelineName, statusList: params.statusList },
    byGroup ? undefined : { page, perPage })
  const matches = byGroup ? visible.items.filter(p => p.groupId === params.groupId) : visible.items
  const items = byGroup ? matches.slice((page - 1) * perPage, page * perPage) : matches
  if (params.includeLatestRun !== false) {
    await runWithConcurrency(items, 5, async (pipeline) => {
      try {
        const runRes = await listYunxiaoPipelineRuns(apiBaseUrl, token, orgId, pipeline.id, {
          page: 1,
          perPage: 1
        })
        pipeline.latestRun = runRes.items[0] || null
      } catch {
        pipeline.latestRun = null
      }
    })
  }
  return { items, total: byGroup ? matches.length : visible.total, page, perPage }
}

async function fetchYunxiaoPipeline(
  apiBaseUrl: string,
  token: string,
  prefix: string,
  pipelineId: string,
  timeoutMs?: number
): Promise<Record<string, unknown>> {
  const { data } = await yunxiaoRequest<unknown>(
    apiBaseUrl,
    token,
    `${prefix}/pipelines/${encodeURIComponent(pipelineId)}`,
    { timeoutMs }
  )
  const root = asRecord(data)
  return root.pipeline ? asRecord(root.pipeline) : root
}

export async function getYunxiaoPipeline(
  apiBaseUrl: string,
  token: string,
  orgId: string,
  pipelineId: string
): Promise<YunxiaoPipelineDetailDTO> {
  const prefix = buildOrgPrefix(apiBaseUrl, 'flow', orgId)
  const p = await fetchYunxiaoPipeline(apiBaseUrl, token, prefix, pipelineId)
  const config = asRecord(p.pipelineConfig)

  const id = asString(p.id) || asString(p.pipelineId) || pipelineId
  const sources = parsePipelineSources(config.sources ?? p.sources)
  const globalParams = parseGlobalParams(config.globalParams ?? p.globalParams)
  const content =
    asRawNonEmptyString(p.content) ??
    asRawNonEmptyString(config.content) ??
    asRawNonEmptyString(config.yaml) ??
    asRawNonEmptyString(config.flow)
  const isLegacyFlowSchema = Boolean(content && /(?:^|\n)\s*schema\s*:\s*tb(?:\s|$)/i.test(content))

  return {
    id,
    name: asString(p.name) || asString(p.pipelineName) || `流水线 #${id}`,
    creatorAccountId: asString(p.creatorAccountId),
    createTime: asNumber(p.createTime),
    updateTime: asNumber(p.updateTime),
    groupId: p.groupId === null || p.groupId === undefined ? null : asNumber(p.groupId),
    groupName: asString(p.groupName),
    pipelineType: asString(p.type),
    content,
    isLegacyFlowSchema,
    webUrl: `https://flow.aliyun.com/pipelines/${encodeURIComponent(id)}/current`,
    sources,
    globalParams
  }
}

export async function joinYunxiaoPipelineGroup(
  apiBaseUrl: string,
  token: string,
  orgId: string,
  pipelineId: string,
  groupId: number
): Promise<boolean> {
  const prefix = buildOrgPrefix(apiBaseUrl, 'flow', orgId)
  await yunxiaoRequest<unknown>(apiBaseUrl, token, `${prefix}/pipelineGroups/join`, {
    method: 'POST',
    query: {
      pipelineIds: pipelineId,
      groupId
    }
  })
  return true
}

export async function createYunxiaoPipeline(
  apiBaseUrl: string,
  token: string,
  orgId: string,
  payload: YunxiaoCreatePipelinePayload
): Promise<YunxiaoCreatePipelineResultDTO> {
  const prefix = buildOrgPrefix(apiBaseUrl, 'flow', orgId)
  const name = payload.name.trim()
  const { data } = await yunxiaoRequest<unknown>(apiBaseUrl, token, `${prefix}/pipelines`, {
    method: 'POST',
    body: {
      name,
      content: payload.content
    }
  })

  let pipelineId = ''
  if (typeof data === 'number' || typeof data === 'string') {
    pipelineId = String(data).trim()
  } else {
    const obj = asRecord(data)
    pipelineId =
      asString(obj.pipelineId) ||
      asString(obj.id) ||
      asString(obj.result) ||
      ''
  }

  if (!pipelineId) {
    throw new YunxiaoApiError(502, '云效已响应创建请求但未返回新流水线 ID', 'YUNXIAO_UPSTREAM_ERROR')
  }

  const targetGroupId = payload.groupId != null && payload.groupId > 0 ? payload.groupId : null
  let groupJoined = false
  let groupWarning: string | null = null

  if (targetGroupId !== null) {
    try {
      await joinYunxiaoPipelineGroup(apiBaseUrl, token, orgId, pipelineId, targetGroupId)
      groupJoined = true
    } catch (err) {
      if (err instanceof YunxiaoApiError) {
        groupWarning = err.message
      } else {
        throw err
      }
    }
  }

  // Clear cached group info for this pipeline if present
  const scope = createHash('sha256').update(JSON.stringify([apiBaseUrl, orgId, token])).digest('hex')
  pipelineGroupInfo.delete(`${scope}:${pipelineId}`)

  return {
    pipelineId,
    name,
    groupId: targetGroupId,
    groupJoined,
    groupWarning,
    webUrl: `https://flow.aliyun.com/pipelines/${encodeURIComponent(pipelineId)}/current`
  }
}

export async function listYunxiaoServiceConnections(
  apiBaseUrl: string,
  token: string,
  orgId: string,
  serviceConnectionType = 'Codeup'
): Promise<YunxiaoServiceConnectionDTO[]> {
  const prefix = buildOrgPrefix(apiBaseUrl, 'flow', orgId)
  const resolvedType = serviceConnectionType.trim() || 'Codeup'
  const { data } = await yunxiaoRequest<unknown>(
    apiBaseUrl,
    token,
    `${prefix}/serviceConnections`,
    {
      query: {
        serviceConnectionType: resolvedType
      },
      timeoutMs: 8000
    }
  )

  const rows = extractArray(data, ['serviceConnections', 'result', 'items', 'data'])
  return rows
    .map((row): YunxiaoServiceConnectionDTO | null => {
      const id = asString(row.id)
      const uuid = asString(row.uuid)
      const yamlRef = uuid || id || ''
      if (!yamlRef) return null
      return {
        id: id || yamlRef,
        uuid,
        yamlRef,
        name: asString(row.name) || `服务连接 #${id || yamlRef}`,
        type: asString(row.type) || resolvedType,
        ownerAccountId: asString(row.ownerAccountId),
        createTime: asNumber(row.createTime)
      }
    })
    .filter((item): item is YunxiaoServiceConnectionDTO => item !== null)
}

export async function listYunxiaoHostGroups(
  apiBaseUrl: string,
  token: string,
  orgId: string,
  params: { name?: string; page?: number; perPage?: number } = {}
): Promise<YunxiaoHostGroupDTO[]> {
  const prefix = buildOrgPrefix(apiBaseUrl, 'flow', orgId)
  const { data } = await yunxiaoRequest<unknown>(apiBaseUrl, token, `${prefix}/hostGroups`, {
    query: {
      name: params.name?.trim() || undefined,
      page: params.page ?? 1,
      perPage: params.perPage ?? 100
    },
    timeoutMs: 8000
  })

  const rows = extractArray(data, ['hostGroups', 'result', 'items', 'data'])
  return rows
    .map((row): YunxiaoHostGroupDTO | null => {
      const id = asString(row.id)
      const uuid = asString(row.uuid)
      const yamlRef = uuid || id || ''
      if (!yamlRef) return null
      return {
        id: id || yamlRef,
        uuid,
        yamlRef,
        name: asString(row.name) || `主机组 #${id || yamlRef}`,
        type: asString(row.type),
        hostNum: asNumber(row.hostNum) ?? 0,
        description: asString(row.description)
      }
    })
    .filter((item): item is YunxiaoHostGroupDTO => item !== null)
}

export async function getYunxiaoPipelineMemberNames(
  apiBaseUrl: string,
  token: string,
  orgId: string,
  pipelineId: string
): Promise<Map<string, string>> {
  const prefix = buildOrgPrefix(apiBaseUrl, 'flow', orgId)
  const { data } = await yunxiaoRequest<unknown>(
    apiBaseUrl, token,
    `${prefix}/resourceMembers/resourceTypes/pipeline/resourceIds/${encodeURIComponent(pipelineId)}`,
    { timeoutMs: 3000 }
  )
  const payload = asRecord(data).result ?? asRecord(data).data ?? data
  const members = asRecord(payload).userId != null
    ? [asRecord(payload)]
    : extractArray(payload, ['members', 'items'])
  const names = new Map<string, string>()
  for (const member of members) {
    const id = asString(member.userId)
    const name = asString(member.username)
    if (id && name && name !== id) names.set(id, name)
  }
  return names
}

/**
 * 拉取企业全部成员的「云效账号 ID → 姓名」映射。
 * 流水线运行记录只返回 creatorAccountId（creator 字段恒为 null），
 * 组织成员接口的 userId 与之对应，name 为成员真实姓名。
 */
export async function listYunxiaoOrganizationMemberNames(
  apiBaseUrl: string,
  token: string,
  orgId: string
): Promise<Map<string, string>> {
  const names = new Map<string, string>()
  const perPage = 100
  const maxPages = 20
  for (let page = 1; page <= maxPages; page++) {
    const { data, headers } = await yunxiaoRequest<unknown>(
      apiBaseUrl,
      token,
      `/oapi/v1/platform/organizations/${encodeURIComponent(orgId)}/members`,
      { query: { page, perPage }, timeoutMs: 5000 }
    )
    const rows = extractArray(data, ['members', 'items', 'result', 'data'])
    for (const member of rows) {
      const id = asString(member.userId)
      const name = asString(member.name)
      if (id && name && name !== id) names.set(id, name)
    }
    const totalPages = Number(headers.get('x-total-pages'))
    const done = Number.isFinite(totalPages) && totalPages > 0 ? page >= totalPages : rows.length < perPage
    if (done) break
  }
  return names
}

export async function listYunxiaoPipelineRuns(
  apiBaseUrl: string,
  token: string,
  orgId: string,
  pipelineId: string,
  params: { page?: number; perPage?: number; status?: string; triggerMode?: number } = {}
): Promise<{ items: YunxiaoPipelineRunSummaryDTO[]; total: number; page: number; perPage: number }> {
  const page = params.page ?? 1
  const perPage = params.perPage ?? 15
  const prefix = buildOrgPrefix(apiBaseUrl, 'flow', orgId)
  const { data, headers } = await yunxiaoRequest<unknown>(
    apiBaseUrl,
    token,
    `${prefix}/pipelines/${encodeURIComponent(pipelineId)}/runs`,
    {
      query: {
        page,
        perPage,
        status: params.status,
        triggerMode: params.triggerMode
      }
    }
  )

  const rows = extractArray(data, ['pipelineRuns', 'runs', 'result', 'items', 'data'])
  const items: YunxiaoPipelineRunSummaryDTO[] = rows.map((r) => ({
    pipelineId: asString(r.pipelineId) || pipelineId,
    pipelineRunId: asString(r.pipelineRunId) || asString(r.id) || '',
    status: (asString(r.status) || 'UNKNOWN').toUpperCase(),
    triggerMode: asNumber(r.triggerMode),
    startTime: asNumber(r.startTime) ?? asNumber(r.createTime),
    endTime: asNumber(r.endTime),
    creatorAccountId: asString(r.creatorAccountId),
    creatorName: null
  }))

  return {
    items,
    total: extractTotal(data, headers, items.length),
    page,
    perPage
  }
}

export async function getYunxiaoPipelineRun(
  apiBaseUrl: string,
  token: string,
  orgId: string,
  pipelineId: string,
  runId: string
): Promise<YunxiaoPipelineRunDetailDTO> {
  const prefix = buildOrgPrefix(apiBaseUrl, 'flow', orgId)
  const { data } = await yunxiaoRequest<unknown>(
    apiBaseUrl,
    token,
    `${prefix}/pipelines/${encodeURIComponent(pipelineId)}/runs/${encodeURIComponent(runId)}`
  )
  const root = asRecord(data)
  const run = root.pipelineRun ? asRecord(root.pipelineRun) : root

  const rawStages = Array.isArray(run.stages) ? run.stages : []
  const stages: YunxiaoPipelineStageDTO[] = rawStages.map((s, idx) => {
    const stageObj = asRecord(s)
    const info = asRecord(stageObj.stageInfo)
    const rawJobs = Array.isArray(info.jobs)
      ? info.jobs
      : Array.isArray(stageObj.jobs)
        ? stageObj.jobs
        : []

    const jobs: YunxiaoPipelineJobDTO[] = rawJobs.map((j) => {
      const jobObj = asRecord(j)
      const rawActions = Array.isArray(jobObj.actions) ? jobObj.actions : []
      return {
        id: asString(jobObj.id) || '',
        jobSign: asString(jobObj.jobSign),
        name: asString(jobObj.name) || '任务',
        status: (asString(jobObj.status) || 'INIT').toUpperCase(),
        startTime: asNumber(jobObj.startTime),
        endTime: asNumber(jobObj.endTime),
        deployOrderId: extractDeployOrderIdFromActions(rawActions),
        actions: rawActions.map((a) => {
          const act = asRecord(a)
          return {
            name: asString(act.name) || '',
            title: asString(act.title) || asString(act.name) || '',
            type: asString(act.type) || '',
            displayType: asString(act.displayType),
            disable: Boolean(act.disable)
          }
        })
      }
    })

    return {
      index: asString(stageObj.index) || `stage-${idx}`,
      name: asString(stageObj.name) || asString(info.name) || `阶段 ${idx + 1}`,
      status: (asString(info.status) || asString(stageObj.status) || 'INIT').toUpperCase(),
      startTime: asNumber(info.startTime) ?? asNumber(stageObj.startTime),
      endTime: asNumber(info.endTime) ?? asNumber(stageObj.endTime),
      jobs
    }
  })

  const resolvedRunId = asString(run.pipelineRunId) || runId
  return {
    pipelineId: asString(run.pipelineId) || pipelineId,
    pipelineRunId: resolvedRunId,
    status: (asString(run.status) || 'UNKNOWN').toUpperCase(),
    triggerMode: asNumber(run.triggerMode),
    creatorAccountId: asString(run.creatorAccountId),
    creatorName: null,
    createTime: asNumber(run.createTime) ?? asNumber(run.startTime),
    updateTime: asNumber(run.updateTime) ?? asNumber(run.endTime),
    webUrl: `https://flow.aliyun.com/pipelines/${encodeURIComponent(pipelineId)}/builds/${encodeURIComponent(resolvedRunId)}`,
    sources: parsePipelineSources(run.sources),
    stages
  }
}

export async function createYunxiaoPipelineRun(
  apiBaseUrl: string,
  token: string,
  orgId: string,
  pipelineId: string,
  payload: {
    runningBranchs?: Record<string, string>
    runningTags?: Record<string, string>
    branchModeBranchs?: string[]
    envs?: Record<string, string>
    comment?: string
  } = {}
): Promise<{ pipelineRunId: string }> {
  const prefix = buildOrgPrefix(apiBaseUrl, 'flow', orgId)
  const paramsObj: Record<string, unknown> = {}
  if (payload.runningBranchs && Object.keys(payload.runningBranchs).length > 0) {
    paramsObj.runningBranchs = payload.runningBranchs
  }
  if (payload.runningTags && Object.keys(payload.runningTags).length > 0) {
    paramsObj.runningTags = payload.runningTags
  }
  if (payload.branchModeBranchs && payload.branchModeBranchs.length > 0) {
    paramsObj.branchModeBranchs = payload.branchModeBranchs
  }
  if (payload.envs && Object.keys(payload.envs).length > 0) {
    paramsObj.envs = payload.envs
  }
  if (payload.comment && payload.comment.trim()) {
    paramsObj.comment = payload.comment.trim()
  }

  const body = Object.keys(paramsObj).length > 0 ? { params: JSON.stringify(paramsObj) } : {}
  const { data } = await yunxiaoRequest<unknown>(
    apiBaseUrl,
    token,
    `${prefix}/pipelines/${encodeURIComponent(pipelineId)}/runs`,
    {
      method: 'POST',
      body
    }
  )

  if (typeof data === 'number' || typeof data === 'string') {
    return { pipelineRunId: String(data) }
  }
  const obj = asRecord(data)
  return {
    pipelineRunId:
      asString(obj.pipelineRunId) ||
      asString(obj.id) ||
      asString(obj.result) ||
      ''
  }
}

export async function stopYunxiaoPipelineRun(
  apiBaseUrl: string,
  token: string,
  orgId: string,
  pipelineId: string,
  runId: string
): Promise<boolean> {
  const prefix = buildOrgPrefix(apiBaseUrl, 'flow', orgId)
  await yunxiaoRequest<unknown>(
    apiBaseUrl,
    token,
    `${prefix}/pipelines/${encodeURIComponent(pipelineId)}/runs/${encodeURIComponent(runId)}`,
    {
      method: 'PUT'
    }
  )
  return true
}

function stripAnsi(text: string): string {
  return text.replace(/\u001b\[[0-9;]*[a-zA-Z]/g, '').replace(/\r\n/g, '\n')
}

function extractDeployOrderIdFromActions(rawActions: unknown[]): number | null {
  for (const raw of rawActions) {
    const act = asRecord(raw)
    const paramsObj = asRecord(act.params)
    const fromParams = asNumber(paramsObj.deployOrderId)
    if (fromParams !== null) return fromParams

    if (typeof act.data === 'string' && act.data.trim().startsWith('{')) {
      try {
        const parsedData = asRecord(JSON.parse(act.data))
        const fromData = asNumber(parsedData.deployOrderId)
        if (fromData !== null) return fromData
      } catch {
        // ignore non-JSON data
      }
    } else if (act.data && typeof act.data === 'object') {
      const fromData = asNumber(asRecord(act.data).deployOrderId)
      if (fromData !== null) return fromData
    }
  }
  return null
}

function parseJobStepsResponse(rawData: unknown): YunxiaoPipelineJobStepDTO[] {
  const containers: Record<string, unknown>[] = Array.isArray(rawData)
    ? rawData.map(asRecord)
    : (() => {
        const root = asRecord(rawData)
        if (Array.isArray(root.buildProcessNodes) || Array.isArray(root.steps)) {
          return [root]
        }
        return extractArray(rawData, ['result', 'items', 'data'])
      })()

  const steps: YunxiaoPipelineJobStepDTO[] = []
  const seen = new Set<string>()

  for (const entry of containers) {
    const entryBuildId = asNumber(entry.buildId)
    const nestedNodes = Array.isArray(entry.buildProcessNodes)
      ? entry.buildProcessNodes
      : Array.isArray(entry.steps)
        ? entry.steps
        : null

    if (nestedNodes && nestedNodes.length > 0) {
      nestedNodes.forEach((rawNode, idx) => {
        const node = asRecord(rawNode)
        const stepIndex = asNumber(node.stepIndex) ?? asNumber(node.nodeIndex) ?? asNumber(node.index) ?? idx
        const buildId = asNumber(node.buildId) ?? entryBuildId
        const dedupKey = `${buildId ?? ''}:${stepIndex}`
        if (seen.has(dedupKey)) return
        seen.add(dedupKey)
        steps.push({
          stepIndex,
          name:
            asString(node.stepName) ||
            asString(node.nodeName) ||
            asString(node.name) ||
            `步骤 ${stepIndex + 1}`,
          status: asString(node.status),
          buildId
        })
      })
    } else {
      const stepIndex = asNumber(entry.stepIndex) ?? asNumber(entry.nodeIndex) ?? asNumber(entry.index)
      const explicitName = asString(entry.stepName) || asString(entry.nodeName) || asString(entry.name)
      if (stepIndex !== null || explicitName || entryBuildId !== null) {
        const resolvedIndex = stepIndex ?? steps.length
        const dedupKey = `${entryBuildId ?? ''}:${resolvedIndex}`
        if (seen.has(dedupKey)) continue
        seen.add(dedupKey)
        steps.push({
          stepIndex: resolvedIndex,
          name: explicitName || asString(entry.actionName) || `步骤 ${resolvedIndex + 1}`,
          status: asString(entry.status),
          buildId: entryBuildId
        })
      }
    }
  }

  return steps
}

function pickDefaultStep(steps: YunxiaoPipelineJobStepDTO[]): YunxiaoPipelineJobStepDTO | undefined {
  if (steps.length === 0) return undefined
  const failed = steps.find((s) => {
    const st = (s.status || '').toUpperCase()
    return st === 'FAIL' || st === 'FAILED' || st === 'ERROR'
  })
  if (failed) return failed
  const running = steps.find((s) => (s.status || '').toUpperCase() === 'RUNNING')
  if (running) return running
  return steps[0]
}

function pickDefaultMachine(machines: YunxiaoVMDeployMachineDTO[]): YunxiaoVMDeployMachineDTO | undefined {
  if (machines.length === 0) return undefined
  const failed = machines.find((m) => {
    const st = m.status.toUpperCase()
    return st === 'FAIL' || st === 'FAILED' || st === 'ERROR'
  })
  if (failed) return failed
  const running = machines.find((m) => {
    const st = m.status.toUpperCase()
    return st === 'RUNNING' || st === 'DEPLOYING'
  })
  if (running) return running
  return machines[0]
}

async function getYunxiaoVMDeployLog(
  apiBaseUrl: string,
  token: string,
  orgId: string,
  pipelineId: string,
  deployOrderId: number,
  preferredMachineSn?: string
): Promise<YunxiaoPipelineJobLogDTO> {
  const prefix = buildOrgPrefix(apiBaseUrl, 'flow', orgId)
  let orderRaw: Record<string, unknown>

  try {
    const orderRes = await yunxiaoRequest<unknown>(
      apiBaseUrl,
      token,
      `${prefix}/pipelines/${encodeURIComponent(pipelineId)}/deploy/${encodeURIComponent(String(deployOrderId))}`
    )
    const root = asRecord(orderRes.data)
    orderRaw = root.deployOrder ? asRecord(root.deployOrder) : root
  } catch (err) {
    if (
      err instanceof YunxiaoApiError &&
      (err.statusCode === 404 ||
        err.statusCode === 422 ||
        err.upstreamStatus === 400 ||
        err.upstreamStatus === 404)
    ) {
      return {
        logType: 'vm_deploy',
        steps: [],
        activeStepIndex: 0,
        logs: '',
        more: false,
        last: null,
        vmDeploy: null,
        hint: `暂无法获取主机部署单 #${deployOrderId} 详情（${err.message}），请确认云效 PAT 已勾选「主机部署只读」权限，或点击右上角「云效完整日志」查看。`
      }
    }
    throw err
  }

  const machineInfo = asRecord(orderRaw.deployMachineInfo)
  const rawMachines = Array.isArray(machineInfo.deployMachines) ? machineInfo.deployMachines : []
  const machines: YunxiaoVMDeployMachineDTO[] = rawMachines
    .map((m): YunxiaoVMDeployMachineDTO | null => {
      const obj = asRecord(m)
      const machineSn = asString(obj.machineSn)
      if (!machineSn) return null
      return {
        machineSn,
        hostName: asString(obj.hostName),
        ip: asString(obj.ip),
        status: (asString(obj.status) || 'UNKNOWN').toUpperCase(),
        clientStatus: asString(obj.clientStatus),
        batchNum: asNumber(obj.batchNum),
        osArch: asString(obj.machineOsArch),
        createTime: asNumber(obj.createTime),
        updateTime: asNumber(obj.updateTime)
      }
    })
    .filter((m): m is YunxiaoVMDeployMachineDTO => m !== null)

  const orderStatus = (asString(orderRaw.status) || 'UNKNOWN').toUpperCase()
  const currentBatch = asNumber(orderRaw.currentBatch)
  const totalBatch = asNumber(orderRaw.totalBatch)

  const chosenMachine =
    (preferredMachineSn ? machines.find((m) => m.machineSn === preferredMachineSn) : undefined) ||
    pickDefaultMachine(machines)

  const vmDeployBase: YunxiaoVMDeploySummaryDTO = {
    deployOrderId,
    status: orderStatus,
    currentBatch,
    totalBatch,
    machines,
    activeMachineSn: chosenMachine?.machineSn ?? null,
    deployLogPath: null
  }

  if (!chosenMachine) {
    return {
      logType: 'vm_deploy',
      steps: [],
      activeStepIndex: 0,
      logs: '',
      more: false,
      last: null,
      vmDeploy: vmDeployBase,
      hint: '当前主机部署单尚未分配或无可查看的目标主机记录，请稍后刷新或前往云效查看。'
    }
  }

  try {
    const logRes = await yunxiaoRequest<unknown>(
      apiBaseUrl,
      token,
      `${prefix}/pipelines/${encodeURIComponent(pipelineId)}/deploy/${encodeURIComponent(String(deployOrderId))}/machine/${encodeURIComponent(chosenMachine.machineSn)}/log`
    )
    const root = asRecord(logRes.data)
    const logObj = root.deployMachineLog ? asRecord(root.deployMachineLog) : root
    const rawLogs =
      typeof logRes.data === 'string'
        ? logRes.data
        : typeof logObj.deployLog === 'string'
          ? logObj.deployLog
          : typeof logObj.logs === 'string'
            ? logObj.logs
            : ''
    const deployLogPath = asString(logObj.deployLogPath)

    return {
      logType: 'vm_deploy',
      steps: [],
      activeStepIndex: 0,
      logs: stripAnsi(rawLogs),
      more: false,
      last: null,
      vmDeploy: {
        ...vmDeployBase,
        deployLogPath
      },
      hint: rawLogs ? null : '该目标主机当前暂无部署日志输出（可能正在初始化或等待执行），请稍后刷新。'
    }
  } catch (err) {
    if (
      err instanceof YunxiaoApiError &&
      (err.statusCode === 404 ||
        err.statusCode === 422 ||
        err.upstreamStatus === 400 ||
        err.upstreamStatus === 404)
    ) {
      return {
        logType: 'vm_deploy',
        steps: [],
        activeStepIndex: 0,
        logs: '',
        more: false,
        last: null,
        vmDeploy: vmDeployBase,
        hint: `暂无法获取主机 ${chosenMachine.hostName || chosenMachine.ip || chosenMachine.machineSn} 的部署日志（${err.message}），请稍后刷新或点击右上角「云效完整日志」查看。`
      }
    }
    throw err
  }
}

export async function getYunxiaoPipelineJobLog(
  apiBaseUrl: string,
  token: string,
  orgId: string,
  pipelineId: string,
  runId: string,
  jobId: string,
  params: {
    stepIndex?: number
    buildId?: number
    offset?: number
    limit?: number
    deployOrderId?: number
    machineSn?: string
  } = {}
): Promise<YunxiaoPipelineJobLogDTO> {
  if (params.deployOrderId !== undefined && Number.isFinite(params.deployOrderId)) {
    return getYunxiaoVMDeployLog(apiBaseUrl, token, orgId, pipelineId, params.deployOrderId, params.machineSn)
  }

  const prefix = buildOrgPrefix(apiBaseUrl, 'flow', orgId)
  let steps: YunxiaoPipelineJobStepDTO[] = []

  try {
    const stepRes = await yunxiaoRequest<unknown>(
      apiBaseUrl,
      token,
      `${prefix}/pipelines/${encodeURIComponent(pipelineId)}/pipelineRuns/${encodeURIComponent(runId)}/jobs/${encodeURIComponent(jobId)}/steps`
    )
    steps = parseJobStepsResponse(stepRes.data)
  } catch {
    steps = []
  }

  const chosenStep =
    params.stepIndex !== undefined
      ? steps.find(
          (s) => s.stepIndex === params.stepIndex && (params.buildId === undefined || s.buildId === params.buildId)
        ) ||
        steps.find((s) => s.stepIndex === params.stepIndex) || {
          stepIndex: params.stepIndex,
          name: `步骤 ${params.stepIndex + 1}`,
          status: null,
          buildId: params.buildId ?? null
        }
      : pickDefaultStep(steps) || { stepIndex: 0, name: '执行日志', status: null, buildId: params.buildId ?? null }

  const activeStepIndex = chosenStep.stepIndex
  const buildId = params.buildId ?? chosenStep.buildId ?? undefined

  if (buildId === undefined) {
    // Fallback: inspect pipeline run detail to check whether this job is a VM deploy job
    try {
      const runDetail = await getYunxiaoPipelineRun(apiBaseUrl, token, orgId, pipelineId, runId)
      const matchedJob = runDetail.stages.flatMap((s) => s.jobs).find((j) => j.id === String(jobId))
      if (matchedJob?.deployOrderId) {
        return getYunxiaoVMDeployLog(
          apiBaseUrl,
          token,
          orgId,
          pipelineId,
          matchedJob.deployOrderId,
          params.machineSn
        )
      }
    } catch {
      // ignore fallback error and return graceful hint below
    }

    return {
      logType: 'unavailable',
      steps,
      activeStepIndex,
      logs: '',
      more: false,
      last: null,
      vmDeploy: null,
      hint: '当前任务尚未生成可读取的步骤日志（可能仍在等待前置阶段完成，或任务类型暂不支持步骤日志接口），请稍后刷新或点击右上角「云效完整日志」查看。'
    }
  }

  try {
    const logRes = await yunxiaoRequest<unknown>(
      apiBaseUrl,
      token,
      `${prefix}/pipelines/${encodeURIComponent(pipelineId)}/pipelineRuns/${encodeURIComponent(runId)}/jobs/${encodeURIComponent(jobId)}/step/log`,
      {
        query: {
          stepIndex: activeStepIndex,
          buildId,
          offset: params.offset ?? 0,
          limit: params.limit ?? 500
        }
      }
    )
    const obj = asRecord(logRes.data)
    const rawLogs =
      typeof logRes.data === 'string'
        ? logRes.data
        : typeof obj.logs === 'string'
          ? obj.logs
          : typeof obj.content === 'string'
            ? obj.content
            : ''
    return {
      logType: 'step',
      steps,
      activeStepIndex,
      logs: stripAnsi(rawLogs),
      more: Boolean(obj.more),
      last: asNumber(obj.last),
      vmDeploy: null,
      hint: null
    }
  } catch (err) {
    // Graceful message for job/step types without step log API or invalid buildId
    if (
      err instanceof YunxiaoApiError &&
      (err.statusCode === 404 ||
        err.statusCode === 422 ||
        err.upstreamStatus === 400 ||
        err.upstreamStatus === 404 ||
        err.upstreamStatus === 422)
    ) {
      return {
        logType: 'unavailable',
        steps,
        activeStepIndex,
        logs: '',
        more: false,
        last: null,
        vmDeploy: null,
        hint: `当前任务暂不支持直接拉取步骤日志（${err.message}），请点击右上角「云效完整日志」查看。`
      }
    }
    throw err
  }
}

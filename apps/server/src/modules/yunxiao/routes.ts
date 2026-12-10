import type { FastifyInstance, FastifyReply } from 'fastify'
import { z } from 'zod'
import type { YunxiaoEnterpriseConfigDTO } from '@proj-manager/shared'
import { env } from '../../config/env.js'
import { decryptSecret, encryptSecret, maskToken } from '../../lib/crypto.js'
import { formatYunxiaoBinding } from '../../lib/formatters.js'
import { prisma } from '../../lib/prisma.js'
import {
  createYunxiaoPipelineRun,
  getYunxiaoCurrentUser,
  getYunxiaoPipeline,
  getYunxiaoPipelineJobLog,
  getYunxiaoPipelineMemberNames,
  getYunxiaoPipelineRun,
  listYunxiaoBranches,
  listYunxiaoChangeRequests,
  listYunxiaoCodeGroups,
  listYunxiaoCommits,
  listYunxiaoOrganizationMemberNames,
  listYunxiaoOrganizations,
  listYunxiaoPipelineGroups,
  listYunxiaoPipelineRuns,
  listYunxiaoPipelines,
  listYunxiaoRepos,
  stopYunxiaoPipelineRun,
  YunxiaoApiError
} from './client.js'

const SETTING_KEYS = {
  API_BASE_URL: 'yunxiao_api_base_url',
  DEFAULT_ORG_ID: 'yunxiao_default_org_id',
  DEFAULT_ORG_NAME: 'yunxiao_default_org_name'
} as const

const updateConfigSchema = z.object({
  apiBaseUrl: z
    .string()
    .trim()
    .url('请输入合法的 https:// OpenAPI 接入点域名')
    .refine((u) => u.startsWith('https://') || u.startsWith('http://'), '域名需以 http:// 或 https:// 开头'),
  defaultOrgId: z.string().trim().min(4, '请输入云效组织 ID').max(64),
  defaultOrgName: z.string().trim().max(128).optional().default('')
})

const verifyBindingSchema = z.object({
  token: z.string().trim().min(8, '请输入完整的云效个人访问令牌（PAT）').max(512)
})

const saveBindingSchema = z.object({
  token: z.string().trim().min(8, '请输入完整的云效个人访问令牌（PAT）').max(512).optional(),
  orgId: z.string().trim().min(4, '请输入或选择云效组织 ID').max(64),
  orgName: z.string().trim().max(128).optional().nullable()
})

const triggerPipelineSchema = z.object({
  runningBranchs: z.record(z.string(), z.string()).optional(),
  runningTags: z.record(z.string(), z.string()).optional(),
  branchModeBranchs: z.array(z.string()).optional(),
  envs: z.record(z.string(), z.string()).optional(),
  comment: z.string().max(300).optional()
})

export async function getEnterpriseConfig(): Promise<YunxiaoEnterpriseConfigDTO> {
  const rows = await prisma.systemSetting.findMany({
    where: {
      key: {
        in: [SETTING_KEYS.API_BASE_URL, SETTING_KEYS.DEFAULT_ORG_ID, SETTING_KEYS.DEFAULT_ORG_NAME]
      }
    }
  })
  const map = new Map(rows.map((r) => [r.key, r.value]))
  return {
    apiBaseUrl: map.get(SETTING_KEYS.API_BASE_URL) || env.YUNXIAO_API_BASE_URL,
    defaultOrgId: map.get(SETTING_KEYS.DEFAULT_ORG_ID) || env.YUNXIAO_DEFAULT_ORG_ID,
    defaultOrgName: map.get(SETTING_KEYS.DEFAULT_ORG_NAME) || env.YUNXIAO_DEFAULT_ORG_NAME
  }
}

async function resolveUserContext(userId: number) {
  const [config, binding] = await Promise.all([
    getEnterpriseConfig(),
    prisma.userYunxiaoBinding.findUnique({ where: { userId } })
  ])
  if (!binding) {
    throw new YunxiaoApiError(
      422,
      '您尚未绑定云效账号，请先配置云效个人访问令牌（PAT）',
      'YUNXIAO_NOT_BOUND'
    )
  }
  let token: string
  try {
    token = decryptSecret(binding.tokenEncrypted)
  } catch {
    throw new YunxiaoApiError(
      422,
      '本地存储的云效令牌解密失败（可能系统密钥已变更），请重新绑定 PAT',
      'YUNXIAO_AUTH_FAILED'
    )
  }
  return {
    apiBaseUrl: config.apiBaseUrl,
    orgId: binding.orgId || config.defaultOrgId,
    token,
    binding
  }
}

type YunxiaoUserContext = Awaited<ReturnType<typeof resolveUserContext>>

/**
 * 企业成员姓名缓存：成员变动不频繁，10 分钟内复用；遇到未知账号且缓存超过 1 分钟则提前刷新。
 * 拉取失败（如 PAT 无成员读取权限）也缓存 1 分钟，避免每个请求都重复调用失败接口。
 */
const MEMBER_NAME_TTL_MS = 10 * 60 * 1000
const MEMBER_NAME_MIN_REFRESH_MS = 60 * 1000
const memberNameCache = new Map<string, { fetchedAt: number; names: Map<string, string>; failed: boolean }>()

async function getOrgMemberNames(ctx: YunxiaoUserContext, requiredIds: string[]) {
  const cacheKey = `${ctx.apiBaseUrl}|${ctx.orgId}`
  const cached = memberNameCache.get(cacheKey)
  if (cached) {
    const age = Date.now() - cached.fetchedAt
    const hasUnknown = requiredIds.some((id) => !cached.names.has(id))
    const fresh = cached.failed
      ? age < MEMBER_NAME_MIN_REFRESH_MS
      : age < MEMBER_NAME_TTL_MS && (!hasUnknown || age < MEMBER_NAME_MIN_REFRESH_MS)
    if (fresh) return cached.names
  }
  try {
    const names = await listYunxiaoOrganizationMemberNames(ctx.apiBaseUrl, ctx.token, ctx.orgId)
    memberNameCache.set(cacheKey, { fetchedAt: Date.now(), names, failed: false })
    return names
  } catch (err) {
    if (!(err instanceof YunxiaoApiError)) throw err
    const fallback = cached?.names ?? new Map<string, string>()
    memberNameCache.set(cacheKey, { fetchedAt: Date.now(), names: fallback, failed: true })
    return fallback
  }
}

/**
 * 把流水线运行记录中的 creatorAccountId 解析为成员姓名。
 * 优先企业成员列表（真实姓名）；查不到时依次回退到流水线成员、本系统的云效绑定。
 * 名称解析失败不影响运行记录本身的返回。
 */
async function resolveYunxiaoAccountNames(
  ctx: YunxiaoUserContext,
  pipelineId: string,
  accountIds: Array<string | null | undefined>
): Promise<Map<string, string>> {
  const ids = [...new Set(accountIds.filter((id): id is string => Boolean(id)))]
  const result = new Map<string, string>()
  if (!ids.length) return result

  const orgNames = await getOrgMemberNames(ctx, ids)
  for (const id of ids) {
    const name = orgNames.get(id)
    if (name) result.set(id, name)
  }

  let missing = ids.filter((id) => !result.has(id))
  if (missing.length) {
    const pipelineNames = await getYunxiaoPipelineMemberNames(ctx.apiBaseUrl, ctx.token, ctx.orgId, pipelineId)
      .catch((err: unknown) => {
        if (!(err instanceof YunxiaoApiError)) throw err
        return new Map<string, string>()
      })
    for (const id of missing) {
      const name = pipelineNames.get(id)
      if (name) result.set(id, name)
    }
    missing = missing.filter((id) => !result.has(id))
  }

  if (missing.length) {
    const bindings = await prisma.userYunxiaoBinding.findMany({
      where: { yunxiaoUserId: { in: missing } },
      select: { yunxiaoUserId: true, yunxiaoName: true, yunxiaoUsername: true, user: { select: { realName: true } } },
      orderBy: { lastVerifiedAt: 'desc' }
    })
    for (const binding of bindings) {
      const id = binding.yunxiaoUserId
      const name = binding.user?.realName || binding.yunxiaoName || binding.yunxiaoUsername
      if (id && name && name !== id && !result.has(id)) result.set(id, name)
    }
  }

  return result
}

function handleYunxiaoError(err: unknown, reply: FastifyReply) {
  if (err instanceof YunxiaoApiError) {
    return reply.code(err.statusCode).send({ code: err.code, message: err.message })
  }
  throw err
}

async function verifyAndUpsertBinding(
  targetUserId: number,
  input: { token?: string; orgId: string; orgName?: string | null }
) {
  const config = await getEnterpriseConfig()
  const existing = await prisma.userYunxiaoBinding.findUnique({ where: { userId: targetUserId } })

  let plainToken: string
  if (input.token) {
    plainToken = input.token.trim()
  } else if (existing) {
    plainToken = decryptSecret(existing.tokenEncrypted)
  } else {
    throw new YunxiaoApiError(400, '首次绑定必须填写云效个人访问令牌（PAT）', 'YUNXIAO_TOKEN_REQUIRED')
  }

  const [profile, orgs] = await Promise.all([
    getYunxiaoCurrentUser(config.apiBaseUrl, plainToken),
    listYunxiaoOrganizations(config.apiBaseUrl, plainToken).catch(() => [])
  ])

  const matchedOrg = orgs.find((o) => o.organizationId === input.orgId)
  const resolvedOrgName = input.orgName?.trim() || matchedOrg?.organizationName || existing?.orgName || null

  const saved = await prisma.userYunxiaoBinding.upsert({
    where: { userId: targetUserId },
    create: {
      userId: targetUserId,
      orgId: input.orgId,
      orgName: resolvedOrgName,
      yunxiaoUserId: profile.id || null,
      yunxiaoUsername: profile.username || null,
      yunxiaoName: profile.name || null,
      yunxiaoEmail: profile.email || null,
      tokenEncrypted: encryptSecret(plainToken),
      tokenMask: maskToken(plainToken),
      lastVerifiedAt: new Date()
    },
    update: {
      orgId: input.orgId,
      orgName: resolvedOrgName,
      yunxiaoUserId: profile.id || null,
      yunxiaoUsername: profile.username || null,
      yunxiaoName: profile.name || null,
      yunxiaoEmail: profile.email || null,
      tokenEncrypted: encryptSecret(plainToken),
      tokenMask: maskToken(plainToken),
      lastVerifiedAt: new Date()
    }
  })

  return {
    binding: formatYunxiaoBinding(saved),
    profile,
    organizations: orgs
  }
}

export async function yunxiaoRoutes(app: FastifyInstance) {
  // Enterprise config + current user's binding
  app.get('/api/yunxiao/config', { preHandler: [app.authenticate] }, async (request) => {
    const [config, binding] = await Promise.all([
      getEnterpriseConfig(),
      prisma.userYunxiaoBinding.findUnique({ where: { userId: request.user.id } })
    ])
    return {
      config,
      binding: formatYunxiaoBinding(binding)
    }
  })

  app.put('/api/yunxiao/config', { preHandler: [app.requireAdmin] }, async (request, reply) => {
    const parsed = updateConfigSchema.safeParse(request.body)
    if (!parsed.success) {
      return reply.code(400).send({ message: parsed.error.issues[0]?.message || '参数有误' })
    }

    const { apiBaseUrl, defaultOrgId, defaultOrgName } = parsed.data
    const normalizedBase = apiBaseUrl.replace(/\/+$/, '')

    await prisma.$transaction([
      prisma.systemSetting.upsert({
        where: { key: SETTING_KEYS.API_BASE_URL },
        create: { key: SETTING_KEYS.API_BASE_URL, value: normalizedBase },
        update: { value: normalizedBase }
      }),
      prisma.systemSetting.upsert({
        where: { key: SETTING_KEYS.DEFAULT_ORG_ID },
        create: { key: SETTING_KEYS.DEFAULT_ORG_ID, value: defaultOrgId },
        update: { value: defaultOrgId }
      }),
      prisma.systemSetting.upsert({
        where: { key: SETTING_KEYS.DEFAULT_ORG_NAME },
        create: { key: SETTING_KEYS.DEFAULT_ORG_NAME, value: defaultOrgName },
        update: { value: defaultOrgName }
      })
    ])

    return {
      config: {
        apiBaseUrl: normalizedBase,
        defaultOrgId,
        defaultOrgName
      }
    }
  })

  // Verify PAT before saving
  app.post('/api/yunxiao/binding/verify', { preHandler: [app.authenticate] }, async (request, reply) => {
    const parsed = verifyBindingSchema.safeParse(request.body)
    if (!parsed.success) {
      return reply.code(400).send({ message: parsed.error.issues[0]?.message || '参数有误' })
    }
    try {
      const config = await getEnterpriseConfig()
      const [profile, organizations] = await Promise.all([
        getYunxiaoCurrentUser(config.apiBaseUrl, parsed.data.token),
        listYunxiaoOrganizations(config.apiBaseUrl, parsed.data.token).catch(() => [])
      ])
      return { profile, organizations }
    } catch (err) {
      return handleYunxiaoError(err, reply)
    }
  })

  // Re-verify existing stored PAT for current user
  app.post('/api/yunxiao/binding/reverify', { preHandler: [app.authenticate] }, async (request, reply) => {
    try {
      const ctx = await resolveUserContext(request.user.id)
      const res = await verifyAndUpsertBinding(request.user.id, {
        orgId: ctx.orgId,
        orgName: ctx.binding.orgName
      })
      return res
    } catch (err) {
      return handleYunxiaoError(err, reply)
    }
  })

  // Bind / update current user's Yunxiao PAT
  app.put('/api/yunxiao/binding', { preHandler: [app.authenticate] }, async (request, reply) => {
    const parsed = saveBindingSchema.safeParse(request.body)
    if (!parsed.success) {
      return reply.code(400).send({ message: parsed.error.issues[0]?.message || '参数有误' })
    }
    try {
      const res = await verifyAndUpsertBinding(request.user.id, parsed.data)
      return res
    } catch (err) {
      return handleYunxiaoError(err, reply)
    }
  })

  // Unbind current user
  app.delete('/api/yunxiao/binding', { preHandler: [app.authenticate] }, async (request) => {
    await prisma.userYunxiaoBinding.deleteMany({ where: { userId: request.user.id } })
    return { message: '已解除云效账号绑定' }
  })

  // Admin: bind/update a specific team member's Yunxiao PAT
  app.put('/api/yunxiao/users/:userId/binding', { preHandler: [app.requireAdmin] }, async (request, reply) => {
    const targetUserId = Number((request.params as { userId: string }).userId)
    if (!Number.isInteger(targetUserId)) {
      return reply.code(400).send({ message: '无效的用户 ID' })
    }
    const targetUser = await prisma.user.findUnique({ where: { id: targetUserId } })
    if (!targetUser) {
      return reply.code(404).send({ message: '目标成员不存在' })
    }
    const parsed = saveBindingSchema.safeParse(request.body)
    if (!parsed.success) {
      return reply.code(400).send({ message: parsed.error.issues[0]?.message || '参数有误' })
    }
    try {
      const res = await verifyAndUpsertBinding(targetUserId, parsed.data)
      return res
    } catch (err) {
      return handleYunxiaoError(err, reply)
    }
  })

  // Admin: unbind a specific team member
  app.delete('/api/yunxiao/users/:userId/binding', { preHandler: [app.requireAdmin] }, async (request, reply) => {
    const targetUserId = Number((request.params as { userId: string }).userId)
    if (!Number.isInteger(targetUserId)) {
      return reply.code(400).send({ message: '无效的用户 ID' })
    }
    await prisma.userYunxiaoBinding.deleteMany({ where: { userId: targetUserId } })
    return { message: '已解除该成员的云效账号绑定' }
  })

  // ================= Codeup Proxy APIs =================

  app.get('/api/yunxiao/codeup/groups', { preHandler: [app.authenticate] }, async (request, reply) => {
    try {
      const ctx = await resolveUserContext(request.user.id)
      const data = await listYunxiaoCodeGroups(ctx.apiBaseUrl, ctx.token, ctx.orgId)
      return data
    } catch (err) {
      return handleYunxiaoError(err, reply)
    }
  })

  app.get('/api/yunxiao/codeup/repositories', { preHandler: [app.authenticate] }, async (request, reply) => {
    const q = request.query as {
      groupId?: string
      groupPath?: string
      includeSubgroups?: string
      search?: string
      archived?: string
      orderBy?: string
      sort?: string
      page?: string
      perPage?: string
    }
    try {
      const ctx = await resolveUserContext(request.user.id)
      const archived = q.archived === 'true' ? true : q.archived === 'false' ? false : undefined
      const includeSubgroups = q.includeSubgroups === 'false' ? false : true
      const page = Math.max(1, Number(q.page) || 1)
      const perPage = Math.min(100, Math.max(1, Number(q.perPage) || 20))
      const data = await listYunxiaoRepos(ctx.apiBaseUrl, ctx.token, ctx.orgId, {
        groupId: q.groupId?.trim() || undefined,
        groupPath: q.groupPath?.trim() || undefined,
        includeSubgroups,
        search: q.search?.trim() || undefined,
        archived,
        orderBy: q.orderBy || 'last_activity_at',
        sort: q.sort || 'desc',
        page,
        perPage
      })
      return data
    } catch (err) {
      return handleYunxiaoError(err, reply)
    }
  })

  app.get(
    '/api/yunxiao/codeup/repositories/:repoId/branches',
    { preHandler: [app.authenticate] },
    async (request, reply) => {
      const { repoId } = request.params as { repoId: string }
      const q = request.query as { search?: string; page?: string; perPage?: string }
      try {
        const ctx = await resolveUserContext(request.user.id)
        const items = await listYunxiaoBranches(ctx.apiBaseUrl, ctx.token, ctx.orgId, repoId, {
          search: q.search?.trim() || undefined,
          page: Math.max(1, Number(q.page) || 1),
          perPage: Math.min(100, Math.max(1, Number(q.perPage) || 50))
        })
        return { items }
      } catch (err) {
        return handleYunxiaoError(err, reply)
      }
    }
  )

  app.get(
    '/api/yunxiao/codeup/repositories/:repoId/commits',
    { preHandler: [app.authenticate] },
    async (request, reply) => {
      const { repoId } = request.params as { repoId: string }
      const q = request.query as { refName?: string; page?: string; perPage?: string }
      try {
        const ctx = await resolveUserContext(request.user.id)
        const items = await listYunxiaoCommits(ctx.apiBaseUrl, ctx.token, ctx.orgId, repoId, {
          refName: q.refName?.trim() || undefined,
          page: Math.max(1, Number(q.page) || 1),
          perPage: Math.min(100, Math.max(1, Number(q.perPage) || 30))
        })
        return { items }
      } catch (err) {
        return handleYunxiaoError(err, reply)
      }
    }
  )

  app.get(
    '/api/yunxiao/codeup/repositories/:repoId/change-requests',
    { preHandler: [app.authenticate] },
    async (request, reply) => {
      const { repoId } = request.params as { repoId: string }
      const q = request.query as { state?: string; page?: string; perPage?: string }
      try {
        const ctx = await resolveUserContext(request.user.id)
        const items = await listYunxiaoChangeRequests(ctx.apiBaseUrl, ctx.token, ctx.orgId, repoId, {
          state: q.state?.trim() || undefined,
          page: Math.max(1, Number(q.page) || 1),
          perPage: Math.min(50, Math.max(1, Number(q.perPage) || 20))
        })
        return { items }
      } catch (err) {
        return handleYunxiaoError(err, reply)
      }
    }
  )

  // ================= Flow Proxy APIs =================

  app.get('/api/yunxiao/flow/pipeline-groups', { preHandler: [app.authenticate] }, async (request, reply) => {
    try {
      const ctx = await resolveUserContext(request.user.id)
      const data = await listYunxiaoPipelineGroups(ctx.apiBaseUrl, ctx.token, ctx.orgId)
      return data
    } catch (err) {
      return handleYunxiaoError(err, reply)
    }
  })

  app.get('/api/yunxiao/flow/pipelines', { preHandler: [app.authenticate] }, async (request, reply) => {
    const q = request.query as {
      groupId?: string
      pipelineName?: string
      statusList?: string
      page?: string
      perPage?: string
    }
    try {
      const ctx = await resolveUserContext(request.user.id)
      const page = Math.max(1, Number(q.page) || 1)
      const perPage = Math.min(30, Math.max(1, Number(q.perPage) || 20))
      const parsedGroupId =
        q.groupId !== undefined && q.groupId !== '' && q.groupId !== 'all'
          ? Number(q.groupId)
          : undefined
      const groupId =
        parsedGroupId !== undefined && Number.isInteger(parsedGroupId) ? parsedGroupId : undefined

      const data = await listYunxiaoPipelines(ctx.apiBaseUrl, ctx.token, ctx.orgId, {
        groupId,
        pipelineName: q.pipelineName?.trim() || undefined,
        statusList: q.statusList?.trim() || undefined,
        page,
        perPage,
        includeLatestRun: true
      })
      return data
    } catch (err) {
      return handleYunxiaoError(err, reply)
    }
  })

  app.get(
    '/api/yunxiao/flow/pipelines/:pipelineId',
    { preHandler: [app.authenticate] },
    async (request, reply) => {
      const { pipelineId } = request.params as { pipelineId: string }
      try {
        const ctx = await resolveUserContext(request.user.id)
        const pipeline = await getYunxiaoPipeline(ctx.apiBaseUrl, ctx.token, ctx.orgId, pipelineId)
        return { pipeline }
      } catch (err) {
        return handleYunxiaoError(err, reply)
      }
    }
  )

  app.get(
    '/api/yunxiao/flow/pipelines/:pipelineId/runs',
    { preHandler: [app.authenticate] },
    async (request, reply) => {
      const { pipelineId } = request.params as { pipelineId: string }
      const q = request.query as { page?: string; perPage?: string; status?: string; triggerMode?: string }
      try {
        const ctx = await resolveUserContext(request.user.id)
        const data = await listYunxiaoPipelineRuns(ctx.apiBaseUrl, ctx.token, ctx.orgId, pipelineId, {
          page: Math.max(1, Number(q.page) || 1),
          perPage: Math.min(30, Math.max(1, Number(q.perPage) || 15)),
          status: q.status?.trim() || undefined,
          triggerMode: q.triggerMode ? Number(q.triggerMode) : undefined
        })
        if (!data.items.length) return data

        const names = await resolveYunxiaoAccountNames(
          ctx,
          pipelineId,
          data.items.map((r) => r.creatorAccountId)
        )
        for (const run of data.items) {
          run.creatorName = run.creatorAccountId ? names.get(run.creatorAccountId) || null : null
        }
        return data
      } catch (err) {
        return handleYunxiaoError(err, reply)
      }
    }
  )

  app.get(
    '/api/yunxiao/flow/pipelines/:pipelineId/runs/:runId',
    { preHandler: [app.authenticate] },
    async (request, reply) => {
      const { pipelineId, runId } = request.params as { pipelineId: string; runId: string }
      try {
        const ctx = await resolveUserContext(request.user.id)
        const run = await getYunxiaoPipelineRun(ctx.apiBaseUrl, ctx.token, ctx.orgId, pipelineId, runId)
        if (run.creatorAccountId) {
          const names = await resolveYunxiaoAccountNames(ctx, pipelineId, [run.creatorAccountId])
          run.creatorName = names.get(run.creatorAccountId) || null
        }
        return { run }
      } catch (err) {
        return handleYunxiaoError(err, reply)
      }
    }
  )

  app.post(
    '/api/yunxiao/flow/pipelines/:pipelineId/runs',
    { preHandler: [app.authenticate] },
    async (request, reply) => {
      const { pipelineId } = request.params as { pipelineId: string }
      const parsed = triggerPipelineSchema.safeParse(request.body || {})
      if (!parsed.success) {
        return reply.code(400).send({ message: parsed.error.issues[0]?.message || '运行参数有误' })
      }
      try {
        const ctx = await resolveUserContext(request.user.id)
        const result = await createYunxiaoPipelineRun(
          ctx.apiBaseUrl,
          ctx.token,
          ctx.orgId,
          pipelineId,
          parsed.data
        )
        return reply.code(201).send(result)
      } catch (err) {
        return handleYunxiaoError(err, reply)
      }
    }
  )

  app.post(
    '/api/yunxiao/flow/pipelines/:pipelineId/runs/:runId/stop',
    { preHandler: [app.authenticate] },
    async (request, reply) => {
      const { pipelineId, runId } = request.params as { pipelineId: string; runId: string }
      try {
        const ctx = await resolveUserContext(request.user.id)
        await stopYunxiaoPipelineRun(ctx.apiBaseUrl, ctx.token, ctx.orgId, pipelineId, runId)
        return { message: '已发送终止流水线指令' }
      } catch (err) {
        return handleYunxiaoError(err, reply)
      }
    }
  )

  app.get(
    '/api/yunxiao/flow/pipelines/:pipelineId/runs/:runId/jobs/:jobId/log',
    { preHandler: [app.authenticate] },
    async (request, reply) => {
      const { pipelineId, runId, jobId } = request.params as {
        pipelineId: string
        runId: string
        jobId: string
      }
      const q = request.query as {
        stepIndex?: string
        buildId?: string
        offset?: string
        limit?: string
        deployOrderId?: string
        machineSn?: string
      }
      const parseOptionalNum = (val?: string): number | undefined => {
        if (val === undefined || val === '') return undefined
        const num = Number(val)
        return Number.isFinite(num) ? num : undefined
      }
      try {
        const ctx = await resolveUserContext(request.user.id)
        const log = await getYunxiaoPipelineJobLog(
          ctx.apiBaseUrl,
          ctx.token,
          ctx.orgId,
          pipelineId,
          runId,
          jobId,
          {
            stepIndex: parseOptionalNum(q.stepIndex),
            buildId: parseOptionalNum(q.buildId),
            offset: parseOptionalNum(q.offset),
            limit: parseOptionalNum(q.limit),
            deployOrderId: parseOptionalNum(q.deployOrderId),
            machineSn: q.machineSn?.trim() || undefined
          }
        )
        return log
      } catch (err) {
        return handleYunxiaoError(err, reply)
      }
    }
  )
}

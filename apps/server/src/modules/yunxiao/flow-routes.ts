import type { FastifyInstance, FastifyReply } from 'fastify'
import { z } from 'zod'
import {
  createYunxiaoPipeline,
  createYunxiaoPipelineRun,
  getYunxiaoPipelineJobLog,
  getYunxiaoPipelineRun,
  listYunxiaoHostGroups,
  listYunxiaoPipelineRuns,
  listYunxiaoServiceConnections,
  stopYunxiaoPipelineRun
} from './client.js'
import {
  buildYunxiaoScopeKey,
  FLOW_ALL_DOMAINS,
  FLOW_RUN_DOMAINS,
  yunxiaoSwrCache
} from './cache.js'
import { touchActiveYunxiaoUser } from './cache-store.js'
import { lookupVisibleGroupNames } from './group-names.js'
import {
  getFlowPipelineDetailCached,
  getFlowPipelineGroupsCached,
  invalidateFlowCatalogAfterCreate,
  listFlowPipelinesByIdsCached,
  listFlowPipelinesCached,
  listRecentFlowPipelinesCached,
  patchFlowAfterRunMutation,
  pollLatestFlowRunsAndPersist
} from './flow-snapshot.js'
import {
  normalizeRecentWindowDays,
  type RecentPipelineContext
} from './recent-pipelines.js'

const triggerPipelineSchema = z.object({
  runningBranchs: z.record(z.string(), z.string()).optional(),
  runningTags: z.record(z.string(), z.string()).optional(),
  branchModeBranchs: z.array(z.string()).optional(),
  envs: z.record(z.string(), z.string()).optional(),
  comment: z.string().max(300).optional()
})

const createPipelineSchema = z.object({
  name: z.string().trim().min(1, '请输入流水线名称').max(60, '流水线名称不能超过 60 个字符'),
  content: z
    .string()
    .refine((val) => val.trim().length > 0, '请输入流水线 YAML 配置内容')
    .refine((val) => val.length <= 200_000, '流水线 YAML 内容过长'),
  groupId: z.number().int().min(0).optional().nullable()
})

export interface YunxiaoFlowRouteContext extends RecentPipelineContext {
  binding: {
    yunxiaoUserId: string | null
    yunxiaoName: string | null
    yunxiaoUsername: string | null
  }
}

export interface YunxiaoFlowRouteDeps {
  resolveUserContext: (userId: number) => Promise<YunxiaoFlowRouteContext>
  resolveYunxiaoAccountNames: (
    ctx: YunxiaoFlowRouteContext,
    pipelineId: string,
    accountIds: Array<string | null | undefined>
  ) => Promise<Map<string, string>>
  resolveOrgAccountNamesFast: (
    ctx: YunxiaoFlowRouteContext,
    accountIds: Array<string | null | undefined>
  ) => Promise<Map<string, string>>
  handleYunxiaoError: (err: unknown, reply: FastifyReply) => FastifyReply
  parseForceRefresh: (raw?: string) => boolean
}

function parseIdsQuery(raw?: string): string[] {
  if (!raw) return []
  return Array.from(
    new Set(
      raw
        .split(',')
        .map((s) => s.trim())
        .filter((s) => s.length > 0 && /^[a-zA-Z0-9_-]{1,64}$/.test(s))
    )
  )
}

export function registerYunxiaoFlowRoutes(app: FastifyInstance, deps: YunxiaoFlowRouteDeps) {
  const {
    resolveUserContext,
    resolveYunxiaoAccountNames,
    resolveOrgAccountNamesFast,
    handleYunxiaoError,
    parseForceRefresh
  } = deps

  app.get(
    '/api/yunxiao/flow/pipeline-groups',
    { preHandler: [app.requirePermission('devops:deploy:view')] },
    async (request, reply) => {
      const q = request.query as { refresh?: string }
      try {
        const ctx = await resolveUserContext(request.user.id)
        touchActiveYunxiaoUser(request.user.id)
        return await getFlowPipelineGroupsCached(
          {
            apiBaseUrl: ctx.apiBaseUrl,
            orgId: ctx.orgId,
            token: ctx.token,
            yunxiaoUserId: ctx.binding.yunxiaoUserId,
            yunxiaoName: ctx.binding.yunxiaoName
          },
          { forceRefresh: parseForceRefresh(q.refresh) },
          {
            lookupGroupNames: lookupVisibleGroupNames,
            resolveAccountNames: (ids) => resolveOrgAccountNamesFast(ctx, ids)
          }
        )
      } catch (err) {
        return handleYunxiaoError(err, reply)
      }
    }
  )

  app.get(
    '/api/yunxiao/flow/pipelines/recent',
    { preHandler: [app.requirePermission('devops:deploy:view')] },
    async (request, reply) => {
      const q = request.query as {
        windowDays?: string
        pipelineName?: string
        statusList?: string
        mineOnly?: string
        page?: string
        perPage?: string
        refresh?: string
      }
      try {
        const ctx = await resolveUserContext(request.user.id)
        touchActiveYunxiaoUser(request.user.id)
        const data = await listRecentFlowPipelinesCached(
          {
            apiBaseUrl: ctx.apiBaseUrl,
            orgId: ctx.orgId,
            token: ctx.token,
            yunxiaoUserId: ctx.binding.yunxiaoUserId,
            yunxiaoName: ctx.binding.yunxiaoName
          },
          {
            windowDays: normalizeRecentWindowDays(q.windowDays),
            pipelineName: q.pipelineName?.trim() || undefined,
            statusList: q.statusList?.trim() || undefined,
            mineOnly: q.mineOnly === '0' || q.mineOnly === 'false' ? false : true,
            page: Math.max(1, Number(q.page) || 1),
            perPage: Math.min(30, Math.max(1, Number(q.perPage) || 20)),
            refresh: parseForceRefresh(q.refresh)
          },
          {
            lookupGroupNames: lookupVisibleGroupNames,
            resolveAccountNames: (ids) => resolveOrgAccountNamesFast(ctx, ids)
          }
        )
        return data
      } catch (err) {
        return handleYunxiaoError(err, reply)
      }
    }
  )

  app.get(
    '/api/yunxiao/flow/pipelines/by-ids',
    { preHandler: [app.requirePermission('devops:deploy:view')] },
    async (request, reply) => {
      const q = request.query as {
        ids?: string
        pipelineName?: string
        statusList?: string
        page?: string
        perPage?: string
        refresh?: string
      }
      try {
        const ctx = await resolveUserContext(request.user.id)
        touchActiveYunxiaoUser(request.user.id)
        const ids = parseIdsQuery(q.ids)
        const data = await listFlowPipelinesByIdsCached(
          {
            apiBaseUrl: ctx.apiBaseUrl,
            orgId: ctx.orgId,
            token: ctx.token,
            yunxiaoUserId: ctx.binding.yunxiaoUserId,
            yunxiaoName: ctx.binding.yunxiaoName
          },
          {
            ids,
            pipelineName: q.pipelineName?.trim() || undefined,
            statusList: q.statusList?.trim() || undefined,
            page: Math.max(1, Number(q.page) || 1),
            perPage: Math.min(30, Math.max(1, Number(q.perPage) || 20)),
            refresh: parseForceRefresh(q.refresh)
          },
          {
            lookupGroupNames: lookupVisibleGroupNames,
            resolveAccountNames: (accountIds) => resolveOrgAccountNamesFast(ctx, accountIds)
          }
        )
        return data
      } catch (err) {
        return handleYunxiaoError(err, reply)
      }
    }
  )

  app.get(
    '/api/yunxiao/flow/pipelines/latest-runs',
    { preHandler: [app.requirePermission('devops:deploy:view')] },
    async (request, reply) => {
      const q = request.query as { ids?: string }
      try {
        const ctx = await resolveUserContext(request.user.id)
        touchActiveYunxiaoUser(request.user.id)
        const ids = parseIdsQuery(q.ids)
        const data = await pollLatestFlowRunsAndPersist(
          {
            apiBaseUrl: ctx.apiBaseUrl,
            orgId: ctx.orgId,
            token: ctx.token
          },
          ids,
          {
            resolveAccountNames: (accountIds) => resolveOrgAccountNamesFast(ctx, accountIds)
          }
        )
        return data
      } catch (err) {
        return handleYunxiaoError(err, reply)
      }
    }
  )

  app.get(
    '/api/yunxiao/flow/pipelines',
    { preHandler: [app.requirePermission('devops:deploy:view')] },
    async (request, reply) => {
      const q = request.query as {
        groupId?: string
        pipelineName?: string
        statusList?: string
        page?: string
        perPage?: string
        refresh?: string
      }
      try {
        const ctx = await resolveUserContext(request.user.id)
        touchActiveYunxiaoUser(request.user.id)
        const page = Math.max(1, Number(q.page) || 1)
        const perPage = Math.min(30, Math.max(1, Number(q.perPage) || 20))
        const parsedGroupId =
          q.groupId !== undefined && q.groupId !== '' && q.groupId !== 'all'
            ? Number(q.groupId)
            : undefined
        const groupId =
          parsedGroupId !== undefined && Number.isInteger(parsedGroupId) ? parsedGroupId : undefined
        const pipelineName = q.pipelineName?.trim() || undefined
        const statusList = q.statusList?.trim() || undefined

        return await listFlowPipelinesCached(
          {
            apiBaseUrl: ctx.apiBaseUrl,
            orgId: ctx.orgId,
            token: ctx.token,
            yunxiaoUserId: ctx.binding.yunxiaoUserId,
            yunxiaoName: ctx.binding.yunxiaoName
          },
          {
            groupId,
            pipelineName,
            statusList,
            page,
            perPage,
            refresh: parseForceRefresh(q.refresh)
          },
          {
            lookupGroupNames: lookupVisibleGroupNames,
            resolveAccountNames: (accountIds) => resolveOrgAccountNamesFast(ctx, accountIds)
          }
        )
      } catch (err) {
        return handleYunxiaoError(err, reply)
      }
    }
  )

  app.get(
    '/api/yunxiao/flow/service-connections',
    { preHandler: [app.requirePermission('devops:deploy:view')] },
    async (request, reply) => {
      const q = request.query as { type?: string }
      try {
        const ctx = await resolveUserContext(request.user.id)
        const items = await listYunxiaoServiceConnections(
          ctx.apiBaseUrl,
          ctx.token,
          ctx.orgId,
          q.type?.trim() || 'Codeup'
        )
        return { items }
      } catch (err) {
        return handleYunxiaoError(err, reply)
      }
    }
  )

  app.get(
    '/api/yunxiao/flow/host-groups',
    { preHandler: [app.requirePermission('devops:deploy:view')] },
    async (request, reply) => {
      const q = request.query as { name?: string }
      try {
        const ctx = await resolveUserContext(request.user.id)
        const items = await listYunxiaoHostGroups(ctx.apiBaseUrl, ctx.token, ctx.orgId, {
          name: q.name?.trim() || undefined
        })
        return { items }
      } catch (err) {
        return handleYunxiaoError(err, reply)
      }
    }
  )

  app.post(
    '/api/yunxiao/flow/pipelines',
    { preHandler: [app.requirePermission('devops:deploy:manage')] },
    async (request, reply) => {
      const parsed = createPipelineSchema.safeParse(request.body || {})
      if (!parsed.success) {
        return reply.code(400).send({ message: parsed.error.issues[0]?.message || '流水线参数有误' })
      }
      try {
        const ctx = await resolveUserContext(request.user.id)
        const result = await createYunxiaoPipeline(ctx.apiBaseUrl, ctx.token, ctx.orgId, parsed.data)
        const scope = buildYunxiaoScopeKey(ctx.apiBaseUrl, ctx.orgId, ctx.token)
        yunxiaoSwrCache.invalidateScope(scope, FLOW_ALL_DOMAINS)
        await invalidateFlowCatalogAfterCreate(ctx, result.pipelineId)
        return reply.code(201).send(result)
      } catch (err) {
        return handleYunxiaoError(err, reply)
      }
    }
  )

  app.get(
    '/api/yunxiao/flow/pipelines/:pipelineId',
    { preHandler: [app.requirePermission('devops:deploy:view')] },
    async (request, reply) => {
      const { pipelineId } = request.params as { pipelineId: string }
      const q = request.query as { refresh?: string }
      try {
        const ctx = await resolveUserContext(request.user.id)
        const pipeline = await getFlowPipelineDetailCached(ctx, pipelineId, {
          forceRefresh: parseForceRefresh(q.refresh)
        })
        return { pipeline }
      } catch (err) {
        return handleYunxiaoError(err, reply)
      }
    }
  )

  app.get(
    '/api/yunxiao/flow/pipelines/:pipelineId/runs',
    { preHandler: [app.requirePermission('devops:deploy:view')] },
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
    { preHandler: [app.requirePermission('devops:deploy:view')] },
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
    { preHandler: [app.requirePermission('devops:deploy:trigger')] },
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
        const scope = buildYunxiaoScopeKey(ctx.apiBaseUrl, ctx.orgId, ctx.token)
        yunxiaoSwrCache.invalidateScope(scope, FLOW_RUN_DOMAINS)
        await patchFlowAfterRunMutation(
          {
            apiBaseUrl: ctx.apiBaseUrl,
            orgId: ctx.orgId,
            token: ctx.token,
            yunxiaoUserId: ctx.binding.yunxiaoUserId,
            yunxiaoName: ctx.binding.yunxiaoName
          },
          pipelineId,
          { pipelineRunId: result.pipelineRunId, status: 'RUNNING' },
          { resolveAccountNames: (ids) => resolveOrgAccountNamesFast(ctx, ids) }
        )
        return reply.code(201).send(result)
      } catch (err) {
        return handleYunxiaoError(err, reply)
      }
    }
  )

  app.post(
    '/api/yunxiao/flow/pipelines/:pipelineId/runs/:runId/stop',
    { preHandler: [app.requirePermission('devops:deploy:trigger')] },
    async (request, reply) => {
      const { pipelineId, runId } = request.params as { pipelineId: string; runId: string }
      try {
        const ctx = await resolveUserContext(request.user.id)
        await stopYunxiaoPipelineRun(ctx.apiBaseUrl, ctx.token, ctx.orgId, pipelineId, runId)
        const scope = buildYunxiaoScopeKey(ctx.apiBaseUrl, ctx.orgId, ctx.token)
        yunxiaoSwrCache.invalidateScope(scope, FLOW_RUN_DOMAINS)
        await patchFlowAfterRunMutation(
          {
            apiBaseUrl: ctx.apiBaseUrl,
            orgId: ctx.orgId,
            token: ctx.token,
            yunxiaoUserId: ctx.binding.yunxiaoUserId,
            yunxiaoName: ctx.binding.yunxiaoName
          },
          pipelineId,
          undefined,
          { resolveAccountNames: (ids) => resolveOrgAccountNamesFast(ctx, ids) }
        )
        return { message: '已发送终止流水线指令' }
      } catch (err) {
        return handleYunxiaoError(err, reply)
      }
    }
  )

  app.get(
    '/api/yunxiao/flow/pipelines/:pipelineId/runs/:runId/jobs/:jobId/log',
    { preHandler: [app.requirePermission('devops:deploy:view')] },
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

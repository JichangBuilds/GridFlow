import type { FastifyInstance } from 'fastify'
import dayjs from 'dayjs'
import { z } from 'zod'
import {
  computeMemberRankingsAndRules,
  DEFAULT_SELF_WEIGHT,
  isValidDateOnly,
  normalizeSelfWeight,
  PERFORMANCE_ACCESS_PERMISSIONS,
  PERFORMANCE_SCORE_MAX,
  PERFORMANCE_SCORE_MIN,
  roundPerformanceScore,
  validatePerformanceCycleForFinalize
} from '@proj-manager/shared'
import { prisma as defaultPrisma } from '../../lib/prisma.js'
import { HttpError } from '../../lib/errors.js'
import { lockPerformanceCycle } from './locks.js'
import {
  fillReferenceScores,
  formatMonthTitle,
  getPerformanceCycleDetail,
  getPerformanceCyclePatch,
  getPerformanceTrends,
  getSelfPerformance,
  getSelfPerformancePatch,
  listPerformanceCycles,
  previewCycleSetup,
  recomputeCycleStats,
  syncCycleSnapshot
} from './service.js'
import { buildMemberEvidenceFromDetail, buildPerformanceExcelBuffer } from './exporter.js'

const monthRule = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, '月份格式应为 YYYY-MM')

const optionalDateRule = z
  .string()
  .trim()
  .refine((v) => isValidDateOnly(v), '自评截止日期格式应为 YYYY-MM-DD')
  .nullable()
  .optional()

const scoreFieldRule = z
  .number()
  .min(PERFORMANCE_SCORE_MIN, `分数不能低于 ${PERFORMANCE_SCORE_MIN} 分`)
  .max(PERFORMANCE_SCORE_MAX, `10 分制满分不能超过 ${PERFORMANCE_SCORE_MAX} 分`)
  .nullable()
  .optional()

const createCycleSchema = z.object({
  month: monthRule,
  title: z.string().trim().min(1, '请输入考核名称').max(100).optional(),
  sprintIds: z.array(z.number().int().positive()).min(1, '请至少选择 1 个双周迭代'),
  memberUserIds: z.array(z.number().int().positive()).min(1, '请至少选择 1 位参评研发成员'),
  selfReviewEnabled: z.boolean().default(true),
  selfReviewDeadline: optionalDateRule,
  selfWeight: z.number().min(0, '自评权重不能小于 0').max(1, '自评权重不能大于 1').optional(),
  allowSelfView: z.boolean().default(true),
  remark: z.string().trim().max(2000).nullable().optional()
})

const updateCycleSchema = z.object({
  title: z.string().trim().min(1, '考核名称不能为空').max(100).optional(),
  sprintIds: z.array(z.number().int().positive()).min(1, '请至少选择 1 个双周迭代').optional(),
  memberUserIds: z.array(z.number().int().positive()).min(1, '请至少选择 1 位参评研发成员').optional(),
  selfReviewEnabled: z.boolean().optional(),
  selfReviewDeadline: optionalDateRule,
  selfWeight: z.number().min(0).max(1).optional(),
  allowSelfView: z.boolean().optional(),
  remark: z.string().trim().max(2000).nullable().optional()
})

const updateTaskScoreSchema = z.object({
  managerScore: scoreFieldRule,
  /** 向后兼容旧字段名：等同 managerScore */
  score: scoreFieldRule,
  comment: z.string().trim().max(1000).nullable().optional(),
  isExcluded: z.boolean().optional(),
  excludeReason: z.string().trim().max(255).nullable().optional()
})

const batchUpdateTaskScoresSchema = z.object({
  ids: z
    .array(z.number().int().positive())
    .min(1, '请先勾选要批量修改的任务细项')
    .max(500, '单次最多批量修改 500 条任务细项'),
  data: z.object({
    managerScore: scoreFieldRule,
    score: scoreFieldRule,
    comment: z.string().trim().max(1000).nullable().optional()
  })
})

const batchAdoptSelfSchema = z.object({
  ids: z
    .array(z.number().int().positive())
    .min(1, '请先勾选要采纳自评分的任务细项')
    .max(500, '单次最多批量采纳 500 条任务细项')
})

const selfUpdateTaskSchema = z.object({
  selfScore: scoreFieldRule,
  selfComment: z.string().trim().max(1000).nullable().optional()
})

const selfBatchUpdateSchema = z.object({
  ids: z
    .array(z.number().int().positive())
    .min(1, '请先勾选要批量自评的任务细项')
    .max(500, '单次最多批量自评 500 条任务细项'),
  data: z.object({
    selfScore: scoreFieldRule,
    selfComment: z.string().trim().max(1000).nullable().optional()
  })
})

const selfSummarySchema = z.object({
  selfSummary: z.string().trim().max(2000).nullable()
})

const selfReviewActionSchema = z.object({
  action: z.enum(['return', 'skip', 'reopen_self'])
})

const fillReferenceSchema = z.object({
  memberReviewId: z.number().int().positive().optional()
})

const updateMemberReviewSchema = z.object({
  finalGrade: z.enum(['A', 'B', 'C']).optional(),
  behaviorComment: z.string().trim().max(2000).nullable().optional()
})

const reopenCycleSchema = z.object({
  reason: z.string().trim().min(2, '请填写解封重评原因（至少 2 个字符）').max(500)
})

function parseId(raw: string, label: string): number {
  const id = Number(raw)
  if (!Number.isInteger(id) || id <= 0) {
    throw new HttpError(400, 'INVALID_ID', `无效的${label} ID`)
  }
  return id
}

export async function performanceRoutes(app: FastifyInstance, prisma = defaultPrisma) {
  const requireSelfAccess = {
    preHandler: [app.requireAnyPermission(PERFORMANCE_ACCESS_PERMISSIONS, '绩效考核')]
  }

  // =====================================================================
  // 一、员工个人视角与自评接口（严格锁定当前登录用户，严禁泄露他人及草稿管理分）
  // =====================================================================

  app.get('/api/performance/my', requireSelfAccess, async (request) => {
    return getSelfPerformance(prisma, request.user.id)
  })

  // 员工填写单条任务细项的自评分与自评说明
  app.patch('/api/performance/my/task-scores/:id', requireSelfAccess, async (request, reply) => {
    const id = parseId((request.params as { id: string }).id, '任务自评')
    const parsed = selfUpdateTaskSchema.safeParse(request.body)
    if (!parsed.success) {
      return reply.code(400).send({ message: parsed.error.issues[0]?.message || '参数有误' })
    }

    const cycleId = await prisma.$transaction(async (tx) => {
      const preRead = await tx.performanceTaskScore.findUnique({
        where: { id },
        select: { id: true, cycleId: true }
      })
      if (!preRead) throw new HttpError(404, 'TASK_SCORE_NOT_FOUND', '任务记录不存在')

      const lockedCycle = await lockPerformanceCycle(tx, preRead.cycleId)
      if (!lockedCycle) throw new HttpError(404, 'CYCLE_NOT_FOUND', '考核周期不存在')

      const existing = await tx.performanceTaskScore.findUnique({
        where: { id },
        include: {
          memberReview: { select: { id: true, selfReviewStatus: true } }
        }
      })
      if (!existing) throw new HttpError(404, 'TASK_SCORE_NOT_FOUND', '任务记录不存在')
      if (existing.userId !== request.user.id) {
        throw new HttpError(403, 'FORBIDDEN_SELF_REVIEW', '仅可维护本人的任务自评')
      }
      if (lockedCycle.status === 'FINALIZED') {
        throw new HttpError(409, 'CYCLE_FINALIZED', '该月绩效考核已定稿归档，不可修改自评')
      }
      if (!lockedCycle.selfReviewEnabled) {
        throw new HttpError(409, 'SELF_REVIEW_DISABLED', '该月考核未开启员工自评环节')
      }
      if (existing.memberReview.selfReviewStatus !== 'PENDING') {
        throw new HttpError(
          409,
          'SELF_REVIEW_LOCKED',
          existing.memberReview.selfReviewStatus === 'SUBMITTED'
            ? '您的自评已提交并锁定，如需修改请联系管理员退回重填'
            : '管理员已跳过本周期自评，无需填写'
        )
      }
      if (existing.isExcluded) {
        throw new HttpError(400, 'TASK_EXCLUDED', '该任务已被管理员排除不计入考核，无需自评')
      }

      const scoreMax = lockedCycle.scoreMax || PERFORMANCE_SCORE_MAX
      if (
        parsed.data.selfScore !== undefined &&
        parsed.data.selfScore !== null &&
        parsed.data.selfScore > scoreMax
      ) {
        throw new HttpError(400, 'SCORE_OUT_OF_RANGE', `自评分不能超过满分 ${scoreMax} 分`)
      }

      const normalizedSelfScore =
        parsed.data.selfScore === undefined
          ? undefined
          : parsed.data.selfScore === null
            ? null
            : roundPerformanceScore(parsed.data.selfScore, 1)

      await tx.performanceTaskScore.update({
        where: { id },
        data: {
          ...(normalizedSelfScore !== undefined
            ? {
                selfScore: normalizedSelfScore,
                selfScoredAt: normalizedSelfScore !== null ? new Date() : null
              }
            : {}),
          ...(parsed.data.selfComment !== undefined
            ? { selfComment: parsed.data.selfComment || null }
            : {})
        }
      })
      if (normalizedSelfScore !== undefined) {
        await recomputeCycleStats(tx, existing.cycleId, {
          memberReviewIds: [existing.memberReview.id]
        })
      }
      return existing.cycleId
    })

    const patch = await getSelfPerformancePatch(prisma, cycleId, request.user.id, [id])
    return { patch }
  })

  // 员工批量填写任务细项自评分与/或自评说明（支持拖移连选）
  app.post(
    '/api/performance/my/cycles/:id/task-scores/batch-update',
    requireSelfAccess,
    async (request, reply) => {
      const cycleId = parseId((request.params as { id: string }).id, '考核周期')
      const parsed = selfBatchUpdateSchema.safeParse(request.body)
      if (!parsed.success) {
        return reply.code(400).send({ message: parsed.error.issues[0]?.message || '参数有误' })
      }

      const { ids, data } = parsed.data
      const hasScore = data.selfScore !== undefined
      const hasComment = data.selfComment !== undefined
      if (!hasScore && !hasComment) {
        return reply.code(400).send({ message: '请至少指定要批量修改的自评分或自评说明' })
      }

      const uniqueIds = [...new Set(ids)]
      const normalizedScore = !hasScore
        ? undefined
        : data.selfScore === null
          ? null
          : roundPerformanceScore(data.selfScore!, 1)
      const normalizedComment = !hasComment
        ? undefined
        : data.selfComment === null || data.selfComment === ''
          ? null
          : data.selfComment

      const updatedCount = await prisma.$transaction(async (tx) => {
        const lockedCycle = await lockPerformanceCycle(tx, cycleId)
        if (!lockedCycle) throw new HttpError(404, 'CYCLE_NOT_FOUND', '考核周期不存在')

        const memberReview = await tx.performanceMemberReview.findUnique({
          where: { cycleId_userId: { cycleId, userId: request.user.id } }
        })
        if (!memberReview) throw new HttpError(404, 'MEMBER_REVIEW_NOT_FOUND', '您未参与该月绩效考核')
        if (lockedCycle.status === 'FINALIZED') {
          throw new HttpError(409, 'CYCLE_FINALIZED', '该月绩效考核已定稿归档，不可修改自评')
        }
        if (!lockedCycle.selfReviewEnabled) {
          throw new HttpError(409, 'SELF_REVIEW_DISABLED', '该月考核未开启员工自评环节')
        }
        if (memberReview.selfReviewStatus !== 'PENDING') {
          throw new HttpError(409, 'SELF_REVIEW_LOCKED', '您的自评已锁定，不可批量修改')
        }

        const scoreMax = lockedCycle.scoreMax || PERFORMANCE_SCORE_MAX
        if (hasScore && data.selfScore !== null && data.selfScore! > scoreMax) {
          throw new HttpError(400, 'SCORE_OUT_OF_RANGE', `自评分不能超过满分 ${scoreMax} 分`)
        }

        const res = await tx.performanceTaskScore.updateMany({
          where: {
            id: { in: uniqueIds },
            cycleId,
            userId: request.user.id,
            isExcluded: false
          },
          data: {
            ...(normalizedScore !== undefined
              ? {
                  selfScore: normalizedScore,
                  selfScoredAt: normalizedScore !== null ? new Date() : null
                }
              : {}),
            ...(normalizedComment !== undefined ? { selfComment: normalizedComment } : {})
          }
        })
        if (res.count === 0) {
          throw new HttpError(400, 'NO_UPDATABLE_TASKS', '所选任务均已排除或不属于您本人')
        }
        if (normalizedScore !== undefined) {
          await recomputeCycleStats(tx, cycleId, { memberReviewIds: [memberReview.id] })
        }
        return res.count
      })

      const patch = await getSelfPerformancePatch(prisma, cycleId, request.user.id, uniqueIds)
      return { patch, updatedCount }
    }
  )

  // 员工保存月度工作自评总结
  app.patch('/api/performance/my/cycles/:id/summary', requireSelfAccess, async (request, reply) => {
    const cycleId = parseId((request.params as { id: string }).id, '考核周期')
    const parsed = selfSummarySchema.safeParse(request.body)
    if (!parsed.success) {
      return reply.code(400).send({ message: parsed.error.issues[0]?.message || '参数有误' })
    }

    await prisma.$transaction(async (tx) => {
      const lockedCycle = await lockPerformanceCycle(tx, cycleId)
      if (!lockedCycle) throw new HttpError(404, 'CYCLE_NOT_FOUND', '考核周期不存在')

      const memberReview = await tx.performanceMemberReview.findUnique({
        where: { cycleId_userId: { cycleId, userId: request.user.id } }
      })
      if (!memberReview) throw new HttpError(404, 'MEMBER_REVIEW_NOT_FOUND', '您未参与该月绩效考核')
      if (lockedCycle.status === 'FINALIZED') {
        throw new HttpError(409, 'CYCLE_FINALIZED', '该月绩效考核已定稿归档，不可修改自评总结')
      }
      if (!lockedCycle.selfReviewEnabled || memberReview.selfReviewStatus !== 'PENDING') {
        throw new HttpError(409, 'SELF_REVIEW_LOCKED', '当前不可修改自评总结')
      }

      await tx.performanceMemberReview.update({
        where: { id: memberReview.id },
        data: { selfSummary: parsed.data.selfSummary || null }
      })
    })

    const patch = await getSelfPerformancePatch(prisma, cycleId, request.user.id, [])
    return { patch }
  })

  // 员工正式提交自评（校验全部计分任务已填自评分后锁定）
  app.post('/api/performance/my/cycles/:id/submit', requireSelfAccess, async (request) => {
    const cycleId = parseId((request.params as { id: string }).id, '考核周期')

    await prisma.$transaction(async (tx) => {
      const lockedCycle = await lockPerformanceCycle(tx, cycleId)
      if (!lockedCycle) throw new HttpError(404, 'CYCLE_NOT_FOUND', '考核周期不存在')

      const memberReview = await tx.performanceMemberReview.findUnique({
        where: { cycleId_userId: { cycleId, userId: request.user.id } },
        include: {
          taskScores: { where: { isExcluded: false }, select: { id: true, selfScore: true } }
        }
      })
      if (!memberReview) throw new HttpError(404, 'MEMBER_REVIEW_NOT_FOUND', '您未参与该月绩效考核')
      if (lockedCycle.status === 'FINALIZED') {
        throw new HttpError(409, 'CYCLE_FINALIZED', '该月绩效考核已定稿归档')
      }
      if (!lockedCycle.selfReviewEnabled) {
        throw new HttpError(409, 'SELF_REVIEW_DISABLED', '该月考核未开启员工自评')
      }
      if (memberReview.selfReviewStatus === 'SUBMITTED') {
        throw new HttpError(409, 'ALREADY_SUBMITTED', '您已提交本月自评，请等待管理复评')
      }
      if (memberReview.selfReviewStatus === 'SKIPPED') {
        throw new HttpError(409, 'SELF_REVIEW_SKIPPED', '管理员已跳过您的自评环节')
      }

      const unscored = memberReview.taskScores.filter((t) => t.selfScore === null).length
      if (unscored > 0) {
        throw new HttpError(
          400,
          'SELF_REVIEW_INCOMPLETE',
          `您还有 ${unscored} 条任务细项未填写自评分，全部打完后再提交`
        )
      }

      await tx.performanceMemberReview.update({
        where: { id: memberReview.id },
        data: {
          selfReviewStatus: 'SUBMITTED',
          selfSubmittedAt: new Date()
        }
      })
      await recomputeCycleStats(tx, cycleId, { memberReviewIds: [memberReview.id] })
    })

    const data = await getSelfPerformance(prisma, request.user.id)
    return { ...data, message: '本月绩效自评已提交，等待管理员二次复评' }
  })

  // =====================================================================
  // 二、管理层考核配置、二次复评、定级与归档接口
  // =====================================================================

  app.get(
    '/api/performance/preview',
    { preHandler: [app.requirePermission('performance:manage')] },
    async (request, reply) => {
      const q = request.query as { month?: string; sprintIds?: string; cycleId?: string }
      const defaultMonth = dayjs().subtract(1, 'month').format('YYYY-MM')
      const month = q.month?.trim() || defaultMonth
      if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) {
        return reply.code(400).send({ message: '月份格式应为 YYYY-MM' })
      }
      const sprintIds =
        q.sprintIds !== undefined
          ? q.sprintIds
              .split(',')
              .map((v) => Number(v.trim()))
              .filter((n) => Number.isInteger(n) && n > 0)
          : undefined
      const cycleId =
        q.cycleId && Number.isInteger(Number(q.cycleId)) ? Number(q.cycleId) : undefined

      return previewCycleSetup(prisma, month, sprintIds, cycleId)
    }
  )

  app.get(
    '/api/performance/cycles',
    { preHandler: [app.requirePermission('performance:view_all')] },
    async () => {
      const items = await listPerformanceCycles(prisma)
      return { items }
    }
  )

  app.get(
    '/api/performance/trends',
    { preHandler: [app.requirePermission('performance:view_all')] },
    async () => {
      return getPerformanceTrends(prisma)
    }
  )

  app.post(
    '/api/performance/cycles',
    { preHandler: [app.requirePermission('performance:manage')] },
    async (request, reply) => {
      const parsed = createCycleSchema.safeParse(request.body)
      if (!parsed.success) {
        return reply.code(400).send({ message: parsed.error.issues[0]?.message || '参数有误' })
      }

      const {
        month,
        sprintIds,
        memberUserIds,
        selfReviewEnabled,
        selfReviewDeadline,
        selfWeight,
        allowSelfView,
        remark
      } = parsed.data
      const title = parsed.data.title?.trim() || formatMonthTitle(month)

      const existing = await prisma.performanceCycle.findUnique({ where: { month } })
      if (existing) {
        return reply.code(409).send({ message: `${month} 的绩效考核周期已存在，请直接打开维护` })
      }

      const resolvedSelfWeight = normalizeSelfWeight(selfWeight ?? DEFAULT_SELF_WEIGHT)

      const cycleId = await prisma.$transaction(async (tx) => {
        const created = await tx.performanceCycle.create({
          data: {
            month,
            title,
            status: 'DRAFT',
            scoreMax: PERFORMANCE_SCORE_MAX,
            selfReviewEnabled,
            selfReviewDeadline: selfReviewDeadline ? new Date(`${selfReviewDeadline}T00:00:00.000Z`) : null,
            selfWeight: resolvedSelfWeight,
            allowSelfView,
            remark: remark ?? null,
            createdById: request.user.id
          }
        })
        await syncCycleSnapshot(tx, created.id, { sprintIds, memberUserIds })
        return created.id
      })

      const detail = await getPerformanceCycleDetail(prisma, cycleId)
      return reply.code(201).send({ cycle: detail })
    }
  )

  app.get(
    '/api/performance/cycles/:id',
    { preHandler: [app.requirePermission('performance:view_all')] },
    async (request) => {
      const id = parseId((request.params as { id: string }).id, '考核周期')
      const cycle = await getPerformanceCycleDetail(prisma, id)
      return { cycle }
    }
  )

  app.patch(
    '/api/performance/cycles/:id',
    { preHandler: [app.requirePermission('performance:manage')] },
    async (request, reply) => {
      const id = parseId((request.params as { id: string }).id, '考核周期')
      const parsed = updateCycleSchema.safeParse(request.body)
      if (!parsed.success) {
        return reply.code(400).send({ message: parsed.error.issues[0]?.message || '参数有误' })
      }

      const changingDraftOnly =
        parsed.data.sprintIds !== undefined ||
        parsed.data.memberUserIds !== undefined ||
        parsed.data.title !== undefined ||
        parsed.data.selfReviewEnabled !== undefined ||
        parsed.data.selfReviewDeadline !== undefined ||
        parsed.data.selfWeight !== undefined

      const changingScope =
        parsed.data.sprintIds !== undefined || parsed.data.memberUserIds !== undefined
      const changingScoringRule =
        parsed.data.selfReviewEnabled !== undefined || parsed.data.selfWeight !== undefined

      await prisma.$transaction(async (tx) => {
        const lockedCycle = await lockPerformanceCycle(tx, id)
        if (!lockedCycle) throw new HttpError(404, 'CYCLE_NOT_FOUND', '考核周期不存在')

        if (lockedCycle.status === 'FINALIZED' && changingDraftOnly) {
          throw new HttpError(
            409,
            'CYCLE_FINALIZED',
            '已定稿归档的考核周期不可修改迭代范围、参评名单或自评权重，请先解封'
          )
        }

        await tx.performanceCycle.update({
          where: { id },
          data: {
            ...(parsed.data.title !== undefined ? { title: parsed.data.title } : {}),
            ...(parsed.data.selfReviewEnabled !== undefined
              ? { selfReviewEnabled: parsed.data.selfReviewEnabled }
              : {}),
            ...(parsed.data.selfReviewDeadline !== undefined
              ? {
                  selfReviewDeadline: parsed.data.selfReviewDeadline
                    ? new Date(`${parsed.data.selfReviewDeadline}T00:00:00.000Z`)
                    : null
                }
              : {}),
            ...(parsed.data.selfWeight !== undefined
              ? { selfWeight: normalizeSelfWeight(parsed.data.selfWeight) }
              : {}),
            ...(parsed.data.allowSelfView !== undefined
              ? { allowSelfView: parsed.data.allowSelfView }
              : {}),
            ...(parsed.data.remark !== undefined ? { remark: parsed.data.remark } : {})
          }
        })

        // 切换开关自评时同步未提交成员的自评状态
        if (
          parsed.data.selfReviewEnabled !== undefined &&
          parsed.data.selfReviewEnabled !== lockedCycle.selfReviewEnabled
        ) {
          if (parsed.data.selfReviewEnabled) {
            await tx.performanceMemberReview.updateMany({
              where: { cycleId: id, selfReviewStatus: 'SKIPPED' },
              data: { selfReviewStatus: 'PENDING' }
            })
          } else {
            await tx.performanceMemberReview.updateMany({
              where: { cycleId: id, selfReviewStatus: 'PENDING' },
              data: { selfReviewStatus: 'SKIPPED' }
            })
          }
        }

        if (changingScope) {
          await syncCycleSnapshot(tx, id, {
            sprintIds: parsed.data.sprintIds,
            memberUserIds: parsed.data.memberUserIds
          })
        } else if (changingScoringRule) {
          await recomputeCycleStats(tx, id)
        }
      })

      const cycle = await getPerformanceCycleDetail(prisma, id)
      return { cycle }
    }
  )

  app.post(
    '/api/performance/cycles/:id/sync',
    { preHandler: [app.requirePermission('performance:manage')] },
    async (request) => {
      const id = parseId((request.params as { id: string }).id, '考核周期')
      const summary = await prisma.$transaction((tx) => syncCycleSnapshot(tx, id))
      const cycle = await getPerformanceCycleDetail(prisma, id)
      return { cycle, syncSummary: summary }
    }
  )

  app.post(
    '/api/performance/cycles/:id/fill-reference',
    { preHandler: [app.requirePermission('performance:manage')] },
    async (request, reply) => {
      const id = parseId((request.params as { id: string }).id, '考核周期')
      const parsed = fillReferenceSchema.safeParse(request.body || {})
      if (!parsed.success) {
        return reply.code(400).send({ message: parsed.error.issues[0]?.message || '参数有误' })
      }
      const { filledCount, updatedTaskIds } = await prisma.$transaction((tx) =>
        fillReferenceScores(tx, id, request.user.id, parsed.data.memberReviewId)
      )
      const patch = await getPerformanceCyclePatch(prisma, id, updatedTaskIds)
      return { patch, filledCount }
    }
  )

  // 管理端更新单条任务的复评分（managerScore）、评语或排除状态
  app.patch(
    '/api/performance/task-scores/:id',
    { preHandler: [app.requirePermission('performance:manage')] },
    async (request, reply) => {
      const id = parseId((request.params as { id: string }).id, '任务打分')
      const parsed = updateTaskScoreSchema.safeParse(request.body)
      if (!parsed.success) {
        return reply.code(400).send({ message: parsed.error.issues[0]?.message || '参数有误' })
      }

      const rawManagerScore =
        parsed.data.managerScore !== undefined ? parsed.data.managerScore : parsed.data.score

      const normalizedManagerScore =
        rawManagerScore === undefined
          ? undefined
          : rawManagerScore === null
            ? null
            : roundPerformanceScore(rawManagerScore, 1)

      const needsRecompute =
        normalizedManagerScore !== undefined || parsed.data.isExcluded !== undefined

      const cycleId = await prisma.$transaction(async (tx) => {
        const preRead = await tx.performanceTaskScore.findUnique({
          where: { id },
          select: { id: true, cycleId: true }
        })
        if (!preRead) throw new HttpError(404, 'TASK_SCORE_NOT_FOUND', '任务打分记录不存在')

        const lockedCycle = await lockPerformanceCycle(tx, preRead.cycleId)
        if (!lockedCycle) throw new HttpError(404, 'CYCLE_NOT_FOUND', '考核周期不存在')
        if (lockedCycle.status === 'FINALIZED') {
          throw new HttpError(409, 'CYCLE_FINALIZED', '该月绩效考核已定稿归档，不可修改任务得分')
        }

        const existing = await tx.performanceTaskScore.findUnique({ where: { id } })
        if (!existing) throw new HttpError(404, 'TASK_SCORE_NOT_FOUND', '任务打分记录不存在')

        const nextExcluded = parsed.data.isExcluded ?? existing.isExcluded
        const nextExcludeReason =
          parsed.data.excludeReason !== undefined
            ? parsed.data.excludeReason
            : existing.excludeReason

        if (nextExcluded && (!nextExcludeReason || nextExcludeReason.trim().length === 0)) {
          throw new HttpError(400, 'EXCLUDE_REASON_REQUIRED', '排除不计入考核时请填写排除原因')
        }

        const scoreMax = lockedCycle.scoreMax || PERFORMANCE_SCORE_MAX
        if (rawManagerScore !== undefined && rawManagerScore !== null && rawManagerScore > scoreMax) {
          throw new HttpError(400, 'SCORE_OUT_OF_RANGE', `得分不能超过满分 ${scoreMax} 分`)
        }

        await tx.performanceTaskScore.update({
          where: { id },
          data: {
            ...(normalizedManagerScore !== undefined
              ? {
                  managerScore: normalizedManagerScore,
                  scoredById: normalizedManagerScore !== null ? request.user.id : null,
                  scoredAt: normalizedManagerScore !== null ? new Date() : null
                }
              : {}),
            ...(parsed.data.comment !== undefined ? { comment: parsed.data.comment } : {}),
            ...(parsed.data.isExcluded !== undefined
              ? {
                  isExcluded: parsed.data.isExcluded,
                  excludeReason: parsed.data.isExcluded ? nextExcludeReason?.trim() || null : null
                }
              : parsed.data.excludeReason !== undefined
                ? { excludeReason: nextExcludeReason?.trim() || null }
                : {})
          }
        })
        if (needsRecompute) {
          await recomputeCycleStats(tx, existing.cycleId, {
            memberReviewIds: [existing.memberReviewId]
          })
        }
        return existing.cycleId
      })

      const patch = await getPerformanceCyclePatch(prisma, cycleId, [id])
      return { patch }
    }
  )

  // 管理端批量修改任务细项的复评分与/或评语
  app.post(
    '/api/performance/cycles/:id/task-scores/batch-update',
    { preHandler: [app.requirePermission('performance:manage')] },
    async (request, reply) => {
      const cycleId = parseId((request.params as { id: string }).id, '考核周期')
      const parsed = batchUpdateTaskScoresSchema.safeParse(request.body)
      if (!parsed.success) {
        return reply.code(400).send({ message: parsed.error.issues[0]?.message || '参数有误' })
      }

      const { ids, data } = parsed.data
      const rawManagerScore = data.managerScore !== undefined ? data.managerScore : data.score
      const hasScore = rawManagerScore !== undefined
      const hasComment = data.comment !== undefined
      if (!hasScore && !hasComment) {
        return reply.code(400).send({ message: '请至少指定要批量修改的分数或评语' })
      }

      const uniqueIds = [...new Set(ids)]
      const normalizedScore = !hasScore
        ? undefined
        : rawManagerScore === null
          ? null
          : roundPerformanceScore(rawManagerScore!, 1)
      const normalizedComment = !hasComment
        ? undefined
        : data.comment === null || data.comment === ''
          ? null
          : data.comment

      const { updatedCount, updatedTaskIds } = await prisma.$transaction(async (tx) => {
        const lockedCycle = await lockPerformanceCycle(tx, cycleId)
        if (!lockedCycle) throw new HttpError(404, 'CYCLE_NOT_FOUND', '考核周期不存在')
        if (lockedCycle.status === 'FINALIZED') {
          throw new HttpError(409, 'CYCLE_FINALIZED', '该月绩效考核已定稿归档，不可批量修改任务得分或评语')
        }
        const scoreMax = lockedCycle.scoreMax || PERFORMANCE_SCORE_MAX
        if (hasScore && rawManagerScore !== null && rawManagerScore! > scoreMax) {
          throw new HttpError(400, 'SCORE_OUT_OF_RANGE', `得分不能超过满分 ${scoreMax} 分`)
        }

        const targets = await tx.performanceTaskScore.findMany({
          where: {
            id: { in: uniqueIds },
            cycleId,
            isExcluded: false
          },
          select: { id: true, memberReviewId: true }
        })
        if (targets.length === 0) {
          throw new HttpError(400, 'NO_UPDATABLE_TASKS', '所选任务均已排除或不属于当前考核周期')
        }
        const targetIds = targets.map((t) => t.id)
        const affectedMemberIds = [...new Set(targets.map((t) => t.memberReviewId))]
        const res = await tx.performanceTaskScore.updateMany({
          where: { id: { in: targetIds } },
          data: {
            ...(normalizedScore !== undefined
              ? {
                  managerScore: normalizedScore,
                  scoredById: normalizedScore !== null ? request.user.id : null,
                  scoredAt: normalizedScore !== null ? new Date() : null
                }
              : {}),
            ...(normalizedComment !== undefined ? { comment: normalizedComment } : {})
          }
        })
        if (normalizedScore !== undefined) {
          await recomputeCycleStats(tx, cycleId, { memberReviewIds: affectedMemberIds })
        }
        return { updatedCount: res.count, updatedTaskIds: targetIds }
      })

      const patch = await getPerformanceCyclePatch(prisma, cycleId, updatedTaskIds)
      return { patch, updatedCount }
    }
  )

  // 管理端批量采纳员工自评分作为管理复评分
  app.post(
    '/api/performance/cycles/:id/task-scores/batch-adopt-self',
    { preHandler: [app.requirePermission('performance:manage')] },
    async (request, reply) => {
      const cycleId = parseId((request.params as { id: string }).id, '考核周期')
      const parsed = batchAdoptSelfSchema.safeParse(request.body)
      if (!parsed.success) {
        return reply.code(400).send({ message: parsed.error.issues[0]?.message || '参数有误' })
      }

      const uniqueIds = [...new Set(parsed.data.ids)]
      const { adoptedCount, skippedNoSelfCount, adoptedIds } = await prisma.$transaction(
        async (tx) => {
          const lockedCycle = await lockPerformanceCycle(tx, cycleId)
          if (!lockedCycle) throw new HttpError(404, 'CYCLE_NOT_FOUND', '考核周期不存在')
          if (lockedCycle.status === 'FINALIZED') {
            throw new HttpError(409, 'CYCLE_FINALIZED', '该月绩效考核已定稿归档，不可批量采纳自评分')
          }

          const rows = await tx.performanceTaskScore.findMany({
            where: { id: { in: uniqueIds }, cycleId, isExcluded: false },
            select: { id: true, memberReviewId: true, selfScore: true }
          })
          const adoptable = rows.filter((r) => r.selfScore !== null)
          if (adoptable.length === 0) {
            throw new HttpError(400, 'NO_SELF_SCORES', '所选任务尚未填写员工自评分，无法采纳')
          }
          const now = new Date()
          const idsByScore = new Map<number, number[]>()
          const affectedMemberIds = new Set<number>()
          for (const r of adoptable) {
            affectedMemberIds.add(r.memberReviewId)
            const scoreVal = Number(r.selfScore)
            const list = idsByScore.get(scoreVal)
            if (list) list.push(r.id)
            else idsByScore.set(scoreVal, [r.id])
          }
          await Promise.all(
            Array.from(idsByScore.entries()).map(([scoreVal, ids]) =>
              tx.performanceTaskScore.updateMany({
                where: { id: { in: ids } },
                data: {
                  managerScore: scoreVal,
                  scoredById: request.user.id,
                  scoredAt: now
                }
              })
            )
          )
          await recomputeCycleStats(tx, cycleId, { memberReviewIds: [...affectedMemberIds] })
          return {
            adoptedCount: adoptable.length,
            skippedNoSelfCount: rows.length - adoptable.length,
            adoptedIds: adoptable.map((r) => r.id)
          }
        }
      )

      const patch = await getPerformanceCyclePatch(prisma, cycleId, adoptedIds)
      return { patch, adoptedCount, skippedNoSelfCount }
    }
  )

  // 管理端调整成员自评状态：退回重填 / 跳过自评（仅按管理分计）/ 恢复自评
  app.post(
    '/api/performance/member-reviews/:id/self-review-action',
    { preHandler: [app.requirePermission('performance:manage')] },
    async (request, reply) => {
      const id = parseId((request.params as { id: string }).id, '成员考核')
      const parsed = selfReviewActionSchema.safeParse(request.body)
      if (!parsed.success) {
        return reply.code(400).send({ message: parsed.error.issues[0]?.message || '参数有误' })
      }

      const action = parsed.data.action
      const { cycleId, userName, changedTaskIds } = await prisma.$transaction(async (tx) => {
        const preRead = await tx.performanceMemberReview.findUnique({
          where: { id },
          select: { id: true, cycleId: true }
        })
        if (!preRead) throw new HttpError(404, 'MEMBER_REVIEW_NOT_FOUND', '成员考核记录不存在')

        const lockedCycle = await lockPerformanceCycle(tx, preRead.cycleId)
        if (!lockedCycle) throw new HttpError(404, 'CYCLE_NOT_FOUND', '考核周期不存在')
        if (lockedCycle.status === 'FINALIZED') {
          throw new HttpError(409, 'CYCLE_FINALIZED', '已定稿归档的考核周期不可变更自评状态')
        }
        if (!lockedCycle.selfReviewEnabled && action !== 'skip') {
          throw new HttpError(409, 'SELF_REVIEW_DISABLED', '当前考核周期未开启员工自评')
        }

        const existing = await tx.performanceMemberReview.findUnique({ where: { id } })
        if (!existing) throw new HttpError(404, 'MEMBER_REVIEW_NOT_FOUND', '成员考核记录不存在')

        if (action === 'return') {
          await tx.performanceMemberReview.update({
            where: { id },
            data: { selfReviewStatus: 'PENDING', selfSubmittedAt: null }
          })
        } else if (action === 'skip') {
          await tx.performanceMemberReview.update({
            where: { id },
            data: { selfReviewStatus: 'SKIPPED' }
          })
        } else {
          await tx.performanceMemberReview.update({
            where: { id },
            data: { selfReviewStatus: 'PENDING', selfSubmittedAt: null }
          })
        }
        const taskIds = await recomputeCycleStats(tx, existing.cycleId, { memberReviewIds: [id] })
        return {
          cycleId: existing.cycleId,
          userName: existing.userRealNameSnapshot,
          changedTaskIds: taskIds
        }
      })

      const patch = await getPerformanceCyclePatch(prisma, cycleId, changedTaskIds)
      const msgMap = {
        return: `已退回 ${userName} 的自评，员工可重新修改提交`,
        skip: `已跳过 ${userName} 的自评，本月按 100% 管理复评分计算`,
        reopen_self: `已恢复 ${userName} 的自评环节`
      }
      return { patch, message: msgMap[action] }
    }
  )

  app.patch(
    '/api/performance/member-reviews/:id',
    { preHandler: [app.requirePermission('performance:manage')] },
    async (request, reply) => {
      const id = parseId((request.params as { id: string }).id, '成员考核')
      const parsed = updateMemberReviewSchema.safeParse(request.body)
      if (!parsed.success) {
        return reply.code(400).send({ message: parsed.error.issues[0]?.message || '参数有误' })
      }

      const cycleId = await prisma.$transaction(async (tx) => {
        const preRead = await tx.performanceMemberReview.findUnique({
          where: { id },
          select: { id: true, cycleId: true }
        })
        if (!preRead) throw new HttpError(404, 'MEMBER_REVIEW_NOT_FOUND', '成员考核记录不存在')

        const lockedCycle = await lockPerformanceCycle(tx, preRead.cycleId)
        if (!lockedCycle) throw new HttpError(404, 'CYCLE_NOT_FOUND', '考核周期不存在')
        if (lockedCycle.status === 'FINALIZED') {
          throw new HttpError(409, 'CYCLE_FINALIZED', '该月绩效考核已定稿归档，不可修改定级或评语')
        }

        const existing = await tx.performanceMemberReview.findUnique({
          where: { id },
          include: {
            cycle: {
              include: {
                memberReviews: {
                  select: {
                    id: true,
                    userId: true,
                    userRealNameSnapshot: true,
                    taskCount: true,
                    scoredTaskCount: true,
                    avgScore: true,
                    finalGrade: true
                  }
                }
              }
            }
          }
        })
        if (!existing) throw new HttpError(404, 'MEMBER_REVIEW_NOT_FOUND', '成员考核记录不存在')

        if (parsed.data.finalGrade !== undefined) {
          const rules = computeMemberRankingsAndRules(
            existing.cycle.memberReviews.map((m) => ({
              id: m.id,
              userId: m.userId,
              userName: m.userRealNameSnapshot,
              taskCount: m.taskCount,
              scoredTaskCount: m.scoredTaskCount,
              avgScore: m.avgScore !== null ? Number(m.avgScore) : null,
              finalGrade: m.finalGrade
            }))
          )
          const rule = rules.get(id)
          if (rule && !rule.allowedGrades.includes(parsed.data.finalGrade)) {
            throw new HttpError(
              400,
              'INVALID_GRADE',
              `当前成员不符合评定 ${parsed.data.finalGrade} 档规则（${rule.ruleHint}，仅允许：${rule.allowedGrades.join('/')}）`
            )
          }
        }

        await tx.performanceMemberReview.update({
          where: { id },
          data: {
            ...(parsed.data.finalGrade !== undefined
              ? {
                  finalGrade: parsed.data.finalGrade,
                  gradedById: request.user.id,
                  gradedAt: new Date()
                }
              : {}),
            ...(parsed.data.behaviorComment !== undefined
              ? { behaviorComment: parsed.data.behaviorComment }
              : {})
          }
        })
        return existing.cycleId
      })

      const patch = await getPerformanceCyclePatch(prisma, cycleId, [])
      return { patch }
    }
  )

  app.post(
    '/api/performance/cycles/:id/finalize',
    { preHandler: [app.requirePermission('performance:manage')] },
    async (request, reply) => {
      const id = parseId((request.params as { id: string }).id, '考核周期')

      const detail = await prisma.$transaction(async (tx) => {
        const lockedCycle = await lockPerformanceCycle(tx, id)
        if (!lockedCycle) throw new HttpError(404, 'CYCLE_NOT_FOUND', '考核周期不存在')
        if (lockedCycle.status === 'FINALIZED') {
          throw new HttpError(409, 'ALREADY_FINALIZED', '该考核周期已定稿归档')
        }

        await recomputeCycleStats(tx, id)
        const freshReviews = await tx.performanceMemberReview.findMany({
          where: { cycleId: id },
          include: { user: { select: { realName: true } } }
        })

        const validation = validatePerformanceCycleForFinalize(
          freshReviews.map((m) => ({
            id: m.id,
            userId: m.userId,
            userName: m.user?.realName || m.userRealNameSnapshot,
            taskCount: m.taskCount,
            scoredTaskCount: m.scoredTaskCount,
            avgScore: m.avgScore !== null ? Number(m.avgScore) : null,
            finalGrade: m.finalGrade,
            selfReviewStatus: m.selfReviewStatus
          })),
          { selfReviewEnabled: lockedCycle.selfReviewEnabled }
        )

        if (!validation.canFinalize) {
          throw new HttpError(
            400,
            'FINALIZE_VALIDATION_FAILED',
            validation.errors[0] || '尚不满足定稿条件'
          )
        }

        await tx.performanceCycle.update({
          where: { id },
          data: {
            status: 'FINALIZED',
            finalizedById: request.user.id,
            finalizedAt: new Date()
          }
        })

        return getPerformanceCycleDetail(tx, id)
      })

      return reply.send({ cycle: detail, message: '月度绩效考核已定稿归档' })
    }
  )

  app.post(
    '/api/performance/cycles/:id/reopen',
    { preHandler: [app.requirePermission('performance:manage')] },
    async (request, reply) => {
      const id = parseId((request.params as { id: string }).id, '考核周期')
      const parsed = reopenCycleSchema.safeParse(request.body)
      if (!parsed.success) {
        return reply.code(400).send({ message: parsed.error.issues[0]?.message || '请填写解封原因' })
      }

      await prisma.$transaction(async (tx) => {
        const lockedCycle = await lockPerformanceCycle(tx, id)
        if (!lockedCycle) throw new HttpError(404, 'CYCLE_NOT_FOUND', '考核周期不存在')
        if (lockedCycle.status !== 'FINALIZED') {
          throw new HttpError(409, 'NOT_FINALIZED', '当前考核周期处于打分中，无需解封')
        }

        const existing = await tx.performanceCycle.findUnique({
          where: { id },
          select: { remark: true }
        })
        const auditLine = `[${dayjs().format('YYYY-MM-DD HH:mm')} ${request.user.realName} 解封重评] ${parsed.data.reason}`
        const nextRemark = existing?.remark ? `${existing.remark}\n${auditLine}` : auditLine

        await tx.performanceCycle.update({
          where: { id },
          data: {
            status: 'DRAFT',
            remark: nextRemark
          }
        })
      })

      const cycle = await getPerformanceCycleDetail(prisma, id)
      return { cycle, message: '已解封恢复为打分中' }
    }
  )

  app.delete(
    '/api/performance/cycles/:id',
    { preHandler: [app.requirePermission('performance:manage')] },
    async (request) => {
      const id = parseId((request.params as { id: string }).id, '考核周期')
      const existing = await prisma.performanceCycle.findUnique({ where: { id } })
      if (!existing) throw new HttpError(404, 'CYCLE_NOT_FOUND', '考核周期不存在')
      if (existing.status === 'FINALIZED') {
        throw new HttpError(409, 'CYCLE_FINALIZED', '已定稿归档的绩效记录禁止直接删除，请先解封')
      }
      await prisma.performanceCycle.delete({ where: { id } })
      return { message: `已删除 ${existing.month} 绩效考核草稿` }
    }
  )

  app.get(
    '/api/performance/cycles/:id/export',
    { preHandler: [app.requirePermission('performance:export')] },
    async (request, reply) => {
      const id = parseId((request.params as { id: string }).id, '考核周期')
      const detail = await getPerformanceCycleDetail(prisma, id)
      const buffer = await buildPerformanceExcelBuffer(detail)
      const fileName = encodeURIComponent(`${detail.month}-研发绩效考核汇总.xlsx`)

      return reply
        .header('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
        .header('Content-Disposition', `attachment; filename*=UTF-8''${fileName}`)
        .send(buffer)
    }
  )

  app.get(
    '/api/performance/cycles/:id/members/:memberReviewId/markdown',
    { preHandler: [app.requirePermission('performance:view_all')] },
    async (request) => {
      const id = parseId((request.params as { id: string }).id, '考核周期')
      const memberReviewId = parseId(
        (request.params as { memberReviewId: string }).memberReviewId,
        '成员考核'
      )
      const detail = await getPerformanceCycleDetail(prisma, id)
      const member = detail.members.find((m) => m.id === memberReviewId)
      if (!member) throw new HttpError(404, 'MEMBER_REVIEW_NOT_FOUND', '未找到对应成员考核记录')
      const markdown = buildMemberEvidenceFromDetail(detail, member, true)
      return { markdown, userName: member.userName, month: detail.month }
    }
  )
}

import assert from 'node:assert/strict'
import { test } from 'node:test'
import Fastify from 'fastify'
import {
  computeMemberAvgScore,
  computeMemberRankingsAndRules,
  computeWeightedTaskScore,
  normalizeSelfWeight,
  suggestReferenceScoreForTask,
  validatePerformanceCycleForFinalize
} from '@proj-manager/shared'
import {
  collectCycleTaskSnapshots,
  countUnassignedWorkItems,
  getPerformanceCyclePatch,
  getSelfPerformancePatch,
  previewCycleSetup,
  recommendSprintIdsForMonth
} from '../src/modules/performance/service.ts'
import {
  buildMemberEvidenceFromDetail,
  buildPerformanceExcelBuffer
} from '../src/modules/performance/exporter.ts'
import { performanceRoutes } from '../src/modules/performance/routes.ts'
import { registerAuthPlugin } from '../src/plugins/auth.ts'
import { registerErrorHandler } from '../src/lib/errors.ts'
import { markUserLoggedInToday } from '../src/lib/login-session.ts'
import { resolveOperationMeta } from '../src/modules/system/operation-catalog.ts'

test('40%自评+60%管理加权公式：正常加权、跳过自评回退、关闭自评回退与半成品留空', () => {
  assert.equal(normalizeSelfWeight(undefined), 0.4)
  assert.equal(normalizeSelfWeight(1.5), 1)
  assert.equal(normalizeSelfWeight(-0.2), 0)

  // 默认 40% 自评 + 60% 管理复评：9.0 * 0.4 + 8.0 * 0.6 = 3.6 + 4.8 = 8.4
  assert.equal(
    computeWeightedTaskScore({
      selfReviewEnabled: true,
      selfReviewStatus: 'SUBMITTED',
      selfWeight: 0.4,
      selfScore: 9.0,
      managerScore: 8.0
    }),
    8.4
  )

  // 精度舍入：9.5 * 0.4 + 8.5 * 0.6 = 3.8 + 5.1 = 8.9
  assert.equal(
    computeWeightedTaskScore({
      selfReviewEnabled: true,
      selfReviewStatus: 'PENDING',
      selfWeight: 0.4,
      selfScore: 9.5,
      managerScore: 8.5
    }),
    8.9
  )

  // 任一方未打分且未跳过时，最终分暂为 null
  assert.equal(
    computeWeightedTaskScore({
      selfReviewEnabled: true,
      selfReviewStatus: 'PENDING',
      selfWeight: 0.4,
      selfScore: 9.0,
      managerScore: null
    }),
    null
  )
  assert.equal(
    computeWeightedTaskScore({
      selfReviewEnabled: true,
      selfReviewStatus: 'PENDING',
      selfWeight: 0.4,
      selfScore: null,
      managerScore: 8.0
    }),
    null
  )

  // 跳过自评（SKIPPED）回退为 100% 管理复评分
  assert.equal(
    computeWeightedTaskScore({
      selfReviewEnabled: true,
      selfReviewStatus: 'SKIPPED',
      selfWeight: 0.4,
      selfScore: 10,
      managerScore: 7.5
    }),
    7.5
  )

  // 周期未开启自评回退为 100% 管理复评分
  assert.equal(
    computeWeightedTaskScore({
      selfReviewEnabled: false,
      selfReviewStatus: 'PENDING',
      selfWeight: 0.4,
      selfScore: 10,
      managerScore: 8.5
    }),
    8.5
  )
})

test('computeMemberAvgScore：部分打分按已评任务数求均值，不把未评任务按0分拉低', () => {
  assert.equal(computeMemberAvgScore(0, 0), null)
  // 10 个任务里仅评了 2 个 9.0 分任务：已评均分应为 9.0，而不是 18 / 10 = 1.8
  assert.equal(computeMemberAvgScore(18, 2), 9)
  // 全部 5 个任务均评完，总分 43.2 -> 8.64
  assert.equal(computeMemberAvgScore(43.2, 5), 8.64)
})

test('10分制排名与A/B/C定级规则：最高分可评A/B、中间名次固定B、唯一最低分强制锁定C，且开启自评时校验提交状态', () => {
  const members = [
    { id: 1, userId: 101, userName: '张三', taskCount: 5, scoredTaskCount: 5, avgScore: 9.2, finalGrade: 'A', selfReviewStatus: 'SUBMITTED' },
    { id: 2, userId: 102, userName: '李四', taskCount: 4, scoredTaskCount: 4, avgScore: 8.5, finalGrade: 'B', selfReviewStatus: 'SUBMITTED' },
    { id: 3, userId: 103, userName: '王五', taskCount: 6, scoredTaskCount: 6, avgScore: 7.8, finalGrade: 'B', selfReviewStatus: 'SKIPPED' },
    { id: 4, userId: 104, userName: '赵六', taskCount: 5, scoredTaskCount: 5, avgScore: 6.4, finalGrade: 'C', selfReviewStatus: 'SUBMITTED' }
  ]

  const rules = computeMemberRankingsAndRules(members)
  assert.deepEqual(rules.get(1)?.allowedGrades, ['A', 'B'])
  assert.equal(rules.get(1)?.rankNo, 1)
  assert.equal(rules.get(1)?.isHighest, true)
  assert.equal(rules.get(1)?.resolvedGrade, 'A')

  assert.deepEqual(rules.get(2)?.allowedGrades, ['B'])
  assert.equal(rules.get(2)?.rankNo, 2)

  assert.deepEqual(rules.get(3)?.allowedGrades, ['B'])
  assert.equal(rules.get(3)?.rankNo, 3)

  assert.deepEqual(rules.get(4)?.allowedGrades, ['C'])
  assert.equal(rules.get(4)?.rankNo, 4)
  assert.equal(rules.get(4)?.isLowest, true)
  assert.equal(rules.get(4)?.resolvedGrade, 'C')

  assert.equal(validatePerformanceCycleForFinalize(members, { selfReviewEnabled: true }).canFinalize, true)

  // 开启自评且存在 PENDING 成员 -> 拦截定稿并提示可跳过自评
  const pendingSelf = members.map((m) => (m.id === 2 ? { ...m, selfReviewStatus: 'PENDING' } : m))
  const vPendingSelf = validatePerformanceCycleForFinalize(pendingSelf, { selfReviewEnabled: true })
  assert.equal(vPendingSelf.canFinalize, false)
  assert.match(vPendingSelf.errors[0], /未提交自评.*李四/)

  // 中间名次强改 A -> 校验失败
  const badMiddle = members.map((m) => (m.id === 2 ? { ...m, finalGrade: 'A' } : m))
  const vBadMiddle = validatePerformanceCycleForFinalize(badMiddle)
  assert.equal(vBadMiddle.canFinalize, false)
  assert.match(vBadMiddle.errors[0], /李四/)

  // 唯一最低分不是 C -> 校验失败
  const badLowest = members.map((m) => (m.id === 4 ? { ...m, finalGrade: 'B' } : m))
  const vBadLowest = validatePerformanceCycleForFinalize(badLowest)
  assert.equal(vBadLowest.canFinalize, false)
  assert.match(vBadLowest.errors.join(' '), /赵六.*C/)

  // 存在未打分项 -> 校验失败
  const unscored = members.map((m) => (m.id === 3 ? { ...m, scoredTaskCount: 4 } : m))
  const vUnscored = validatePerformanceCycleForFinalize(unscored)
  assert.equal(vUnscored.canFinalize, false)
  assert.match(vUnscored.errors[0], /未完成最终打分/)
})

test('并列最高分与并列最低分由管理员裁决：并列最低至少须有1人评C，无计分任务成员默认B', () => {
  const tiedBoth = [
    { id: 1, userId: 101, userName: '甲', taskCount: 3, scoredTaskCount: 3, avgScore: 9.0, finalGrade: 'A', selfReviewStatus: 'SUBMITTED' },
    { id: 2, userId: 102, userName: '乙', taskCount: 3, scoredTaskCount: 3, avgScore: 9.0, finalGrade: 'B', selfReviewStatus: 'SUBMITTED' },
    { id: 3, userId: 103, userName: '丙', taskCount: 4, scoredTaskCount: 4, avgScore: 7.0, finalGrade: 'B', selfReviewStatus: 'SUBMITTED' },
    { id: 4, userId: 104, userName: '丁', taskCount: 4, scoredTaskCount: 4, avgScore: 7.0, finalGrade: 'C', selfReviewStatus: 'SUBMITTED' },
    { id: 5, userId: 105, userName: '戊', taskCount: 0, scoredTaskCount: 0, avgScore: null, finalGrade: 'B', selfReviewStatus: 'PENDING' }
  ]

  const rules = computeMemberRankingsAndRules(tiedBoth)
  assert.equal(rules.get(1)?.rankNo, 1)
  assert.equal(rules.get(2)?.rankNo, 1)
  assert.equal(rules.get(1)?.isTiedHighest, true)
  assert.deepEqual(rules.get(1)?.allowedGrades, ['A', 'B'])
  assert.deepEqual(rules.get(2)?.allowedGrades, ['A', 'B'])

  assert.equal(rules.get(3)?.rankNo, 3)
  assert.equal(rules.get(4)?.rankNo, 3)
  assert.equal(rules.get(3)?.isTiedLowest, true)
  assert.deepEqual(rules.get(3)?.allowedGrades, ['B', 'C'])
  assert.deepEqual(rules.get(4)?.allowedGrades, ['B', 'C'])

  assert.equal(rules.get(5)?.rankNo, null)
  assert.deepEqual(rules.get(5)?.allowedGrades, ['B'])

  // 并列最低中 1 人 B、1 人 C -> 通过，且无计分任务成员即使 PENDING 也不阻塞定稿
  const ok = validatePerformanceCycleForFinalize(tiedBoth, { selfReviewEnabled: true })
  assert.equal(ok.canFinalize, true)
  assert.equal(ok.warnings.length, 1)

  // 并列最低两人都给 B -> 拒绝定稿
  const noLowestC = tiedBoth.map((m) => (m.id === 4 ? { ...m, finalGrade: 'B' } : m))
  const fail = validatePerformanceCycleForFinalize(noLowestC, { selfReviewEnabled: true })
  assert.equal(fail.canFinalize, false)
  assert.match(fail.errors[0], /并列最低分/)
})

test('智能月份推荐双周迭代：按命名与占比天数准确匹配当月双周迭代', () => {
  const sprints = [
    { id: 1, name: '2026-10 Sprint-2', startDate: '2026-10-19', endDate: '2026-11-01' },
    { id: 2, name: '2026-11 Sprint-1', startDate: '2026-11-02', endDate: '2026-11-15' },
    { id: 3, name: '跨月迭代', startDate: '2026-11-23', endDate: '2026-12-06' }, // 8天在11月，6天在12月
    { id: 4, name: '2026-12 Sprint-2', startDate: '2026-12-07', endDate: '2026-12-20' }
  ]

  assert.deepEqual(recommendSprintIdsForMonth(sprints, '2026-11'), [2, 3])
  assert.deepEqual(recommendSprintIdsForMonth(sprints, '2026-12'), [4])
})

test('新建考核向导预览：关联迭代仅列出目标月份迭代，参评研发成员自动过滤管理员', async () => {
  const mockDb = {
    performanceCycle: {
      async findUnique() {
        return null
      },
      async findFirst() {
        return null
      }
    },
    sprint: {
      async findMany() {
        return [
          { id: 2, name: '2026-11 Sprint-1', startDate: new Date('2026-11-01'), endDate: new Date('2026-11-14'), status: 'CLOSED' },
          { id: 3, name: '2026-11 Sprint-2', startDate: new Date('2026-11-15'), endDate: new Date('2026-11-30'), status: 'CLOSED' },
          { id: 1, name: '2026-12 Sprint-1', startDate: new Date('2026-12-01'), endDate: new Date('2026-12-14'), status: 'ACTIVE' }
        ]
      }
    },
    user: {
      async findMany() {
        return [
          { id: 1, username: 'admin', realName: '管理员', role: 'ADMIN', userRoles: [{ role: { name: '超级管理员', isSuperAdmin: true, sortOrder: 10 } }] },
          { id: 9, username: 'dev_a', realName: '开发成员甲', role: 'MEMBER', userRoles: [{ role: { name: '研发成员', isSuperAdmin: false, sortOrder: 20 } }] },
          { id: 10, username: 'dev_b', realName: '开发成员乙', role: 'MEMBER', userRoles: [{ role: { name: '研发成员', isSuperAdmin: false, sortOrder: 20 } }] }
        ]
      }
    },
    workItem: {
      async groupBy() {
        return [{ sprintId: 2, _count: { _all: 5 } }, { sprintId: 3, _count: { _all: 4 } }]
      },
      async findMany() {
        return [
          {
            id: 101,
            code: 'REQ-20261102-000001',
            ownerId: 9,
            sprintId: 2,
            moduleName: '报表',
            type: 'REQ',
            priority: 'P1',
            description: '导出优化',
            status: 'RELEASED',
            dueDate: null,
            completedAt: null,
            carryOverCount: 0,
            project: { name: '核心平台', color: '#2563eb' },
            sprint: { id: 2, name: '2026-11 Sprint-1' }
          }
        ]
      }
    },
    sprintCarryOverRecord: {
      async groupBy() {
        return []
      },
      async findMany() {
        return []
      }
    }
  }

  const preview = await previewCycleSetup(mockDb, '2026-11')
  assert.deepEqual(
    preview.sprints.map((s) => s.name),
    ['2026-11 Sprint-1', '2026-11 Sprint-2']
  )
  assert.deepEqual(preview.selectedSprintIds, [2, 3])
  assert.deepEqual(
    preview.members.map((m) => m.realName),
    ['开发成员甲', '开发成员乙']
  )
  assert.equal(preview.members.find((m) => m.id === 9)?.taskCountInSprints, 1)
  assert.equal(preview.members.find((m) => m.id === 9)?.recommended, true)
})

test('任务快照汇总：跨月结转出任务自动纳入本月并冻结结转态，月内结转不重复计数', async () => {
  const mockDb = {
    workItem: {
      async findMany() {
        return [
          {
            id: 10,
            code: 'REQ-20261101-000001',
            ownerId: 2,
            sprintId: 2,
            moduleName: '结算',
            type: 'REQ',
            priority: 'P0',
            description: '对账导出',
            status: 'RELEASED',
            dueDate: new Date('2026-11-25'),
            completedAt: new Date('2026-11-24T10:00:00Z'),
            carryOverCount: 1,
            project: { name: '核心平台', color: '#2563eb' },
            sprint: { id: 2, name: '2026-11 Sprint-2' }
          },
          {
            id: 11,
            code: 'BUG-20261105-000002',
            ownerId: null,
            sprintId: 1,
            moduleName: '大屏',
            type: 'BUG',
            priority: 'P1',
            description: '未分配问题',
            status: 'NOT_STARTED',
            dueDate: null,
            completedAt: null,
            carryOverCount: 0,
            project: { name: '数据中台', color: '#16a34a' },
            sprint: { id: 1, name: '2026-11 Sprint-1' }
          }
        ]
      }
    },
    sprintCarryOverRecord: {
      async findMany() {
        return [
          {
            id: 99,
            workItemId: 12,
            fromSprintId: 2,
            toSprintId: 3,
            statusAtCarry: 'IN_PROGRESS',
            fromSprint: { id: 2, name: '2026-11 Sprint-2' },
            workItem: {
              id: 12,
              code: 'REQ-20261110-000003',
              ownerId: 2,
              sprintId: 3,
              moduleName: '报表',
              type: 'REQ',
              priority: 'P1',
              description: '跨月未完成需求',
              status: 'RELEASED',
              dueDate: new Date('2026-11-28'),
              completedAt: new Date('2026-12-05T10:00:00Z'),
              carryOverCount: 1,
              project: { name: '核心平台', color: '#2563eb' }
            }
          }
        ]
      }
    }
  }

  const res = await collectCycleTaskSnapshots(mockDb, [1, 2])
  assert.equal(res.unassignedCount, 1)
  assert.equal(res.tasks.length, 2)
  assert.equal(res.taskCountByUser.get(2), 2)

  const inCycle = res.tasks.find((t) => t.workItemId === 10)
  assert.equal(inCycle?.isCarriedOutOfCycle, false)
  assert.equal(inCycle?.statusSnapshot, 'RELEASED')

  const carriedOut = res.tasks.find((t) => t.workItemId === 12)
  assert.equal(carriedOut?.isCarriedOutOfCycle, true)
  assert.equal(carriedOut?.statusSnapshot, 'IN_PROGRESS')
  assert.equal(carriedOut?.completedAtSnapshot, null)

  assert.equal(
    suggestReferenceScoreForTask({
      statusSnapshot: 'IN_PROGRESS',
      dueDateSnapshot: '2026-11-28',
      completedAtSnapshot: null,
      carryOverCountSnapshot: 1,
      isCarriedOutOfCycle: true
    }),
    5.5
  )
  assert.equal(
    suggestReferenceScoreForTask({
      statusSnapshot: 'RELEASED',
      dueDateSnapshot: '2026-11-25',
      completedAtSnapshot: '2026-11-24T10:00:00.000Z',
      carryOverCountSnapshot: 0,
      isCarriedOutOfCycle: false
    }),
    8.5
  )
})

test('权限严格隔离、草稿期隐私脱敏与自评/复评接口契约', async (t) => {
  const app = Fastify()
  t.after(() => app.close())
  registerErrorHandler(app)

  markUserLoggedInToday(1)
  markUserLoggedInToday(2)

  await registerAuthPlugin(app, async (id) => {
    if (id === 1) {
      return {
        id: 1,
        username: 'manager',
        realName: '管理员',
        role: 'ADMIN',
        isActive: true,
        isSuperAdmin: true,
        roles: [],
        permissions: [
          'performance:view_self',
          'performance:view_all',
          'performance:manage',
          'performance:export'
        ]
      }
    }
    return {
      id: 2,
      username: 'dev1',
      realName: '张三',
      role: 'MEMBER',
      isActive: true,
      isSuperAdmin: false,
      roles: [],
      permissions: ['performance:view_self']
    }
  })

  let capturedMyWhere = null
  const mockPrisma = {
    performanceCycle: {
      async findUnique({ where }) {
        if (where.id === 1) return { id: 1, status: 'DRAFT', scoreMax: 10, selfReviewEnabled: true }
        if (where.id === 2) return { id: 2, status: 'DRAFT', scoreMax: 10, selfReviewEnabled: true }
        return null
      }
    },
    performanceMemberReview: {
      async findMany(args) {
        capturedMyWhere = args.where
        return [
          // 草稿期：管理员已预填管理复评分 7.0 与暂定等级 C，但员工接口必须严格脱敏为 null
          {
            id: 51,
            cycleId: 2,
            userId: 2,
            taskCount: 1,
            excludedTaskCount: 0,
            selfReviewStatus: 'PENDING',
            selfScoredTaskCount: 1,
            selfAvgScore: 9.0,
            selfSubmittedAt: null,
            selfSummary: '本月交付顺利',
            managerScoredTaskCount: 1,
            managerAvgScore: 7.0,
            doneTaskCount: 1,
            onTimeTaskCount: 1,
            carriedOutCount: 0,
            totalScore: 7.8,
            avgScore: 7.8,
            finalGrade: 'C',
            behaviorComment: '草稿期管理内部评语不可泄露',
            cycle: {
              month: '2026-12',
              title: '2026年12月研发团队绩效考核',
              status: 'DRAFT',
              scoreMax: 10,
              selfReviewEnabled: true,
              selfReviewDeadline: new Date('2027-01-05'),
              selfWeight: 0.4,
              allowSelfView: true,
              finalizedAt: null,
              sprints: []
            },
            taskScores: [
              {
                id: 201,
                cycleId: 2,
                memberReviewId: 51,
                userId: 2,
                workItemId: 501,
                workItemCode: 'REQ-20261201-000001',
                projectName: '核心平台',
                projectColor: '#2563eb',
                moduleName: '报表',
                workItemType: 'REQ',
                priority: 'P1',
                description: '年度报表开发',
                sprintId: 10,
                sprintName: '2026-12 Sprint-1',
                statusSnapshot: 'RELEASED',
                dueDateSnapshot: null,
                completedAtSnapshot: null,
                carryOverCountSnapshot: 0,
                isCarriedOutOfCycle: false,
                selfScore: 9.0,
                selfComment: '自测覆盖完整',
                selfScoredAt: new Date('2026-12-20T09:00:00Z'),
                managerScore: 7.0,
                score: 7.8,
                weight: 1,
                comment: '草稿期内部复评意见不可泄露',
                isExcluded: false,
                excludeReason: null,
                scoredById: 1,
                scoredBy: { realName: '管理员' },
                scoredAt: new Date('2026-12-21T09:00:00Z'),
                updatedAt: new Date('2026-12-21T09:00:00Z')
              }
            ]
          },
          // 定稿期且开放查看：允许员工看到完整双评对比凭据
          {
            id: 50,
            cycleId: 1,
            userId: 2,
            taskCount: 2,
            excludedTaskCount: 0,
            selfReviewStatus: 'SUBMITTED',
            selfScoredTaskCount: 2,
            selfAvgScore: 9.0,
            selfSubmittedAt: new Date('2026-12-01T10:00:00Z'),
            selfSummary: '11月按期交付',
            managerScoredTaskCount: 2,
            managerAvgScore: 8.5,
            doneTaskCount: 2,
            onTimeTaskCount: 2,
            carriedOutCount: 0,
            totalScore: 17.4,
            avgScore: 8.7,
            finalGrade: 'B',
            behaviorComment: '交付稳定',
            cycle: {
              month: '2026-11',
              title: '2026年11月研发团队绩效考核',
              status: 'FINALIZED',
              scoreMax: 10,
              selfReviewEnabled: true,
              selfReviewDeadline: null,
              selfWeight: 0.4,
              allowSelfView: true,
              finalizedAt: new Date('2026-12-02T09:00:00Z'),
              sprints: []
            },
            taskScores: []
          }
        ]
      },
      async findUnique({ where }) {
        if (where.cycleId_userId) {
          // 模拟员工提交时仍有 1 条任务未填自评
          return {
            id: 51,
            cycleId: 2,
            userId: 2,
            selfReviewStatus: 'PENDING',
            cycle: { status: 'DRAFT', selfReviewEnabled: true },
            taskScores: [
              { id: 201, selfScore: 9.0 },
              { id: 202, selfScore: null }
            ]
          }
        }
        return {
          id: 20,
          cycleId: 1,
          userId: 3,
          cycle: {
            status: 'DRAFT',
            memberReviews: [
              { id: 10, userId: 2, userRealNameSnapshot: '甲', taskCount: 2, scoredTaskCount: 2, avgScore: 9.0, finalGrade: 'B' },
              { id: 20, userId: 3, userRealNameSnapshot: '乙', taskCount: 2, scoredTaskCount: 2, avgScore: 8.0, finalGrade: 'B' },
              { id: 30, userId: 4, userRealNameSnapshot: '丙', taskCount: 2, scoredTaskCount: 2, avgScore: 6.0, finalGrade: 'C' }
            ]
          }
        }
      }
    },
    performanceTaskScore: {
      async findUnique({ where }) {
        // 100: 管理复评目标
        if (where.id === 100) {
          return {
            id: 100,
            cycleId: 1,
            userId: 2,
            isExcluded: false,
            excludeReason: null,
            cycle: { id: 1, status: 'DRAFT', scoreMax: 10, selfReviewEnabled: true },
            memberReview: { id: 50, selfReviewStatus: 'PENDING' }
          }
        }
        // 101: 属于他人(userId=3)的任务
        if (where.id === 101) {
          return {
            id: 101,
            cycleId: 2,
            userId: 3,
            isExcluded: false,
            excludeReason: null,
            cycle: { id: 2, status: 'DRAFT', scoreMax: 10, selfReviewEnabled: true },
            memberReview: { id: 52, selfReviewStatus: 'PENDING' }
          }
        }
        // 102: 已提交锁定(SUBMITTED)的自评任务
        if (where.id === 102) {
          return {
            id: 102,
            cycleId: 2,
            userId: 2,
            isExcluded: false,
            excludeReason: null,
            cycle: { id: 2, status: 'DRAFT', scoreMax: 10, selfReviewEnabled: true },
            memberReview: { id: 51, selfReviewStatus: 'SUBMITTED' }
          }
        }
        // 103: 已排除任务
        if (where.id === 103) {
          return {
            id: 103,
            cycleId: 2,
            userId: 2,
            isExcluded: true,
            excludeReason: '需求取消',
            cycle: { id: 2, status: 'DRAFT', scoreMax: 10, selfReviewEnabled: true },
            memberReview: { id: 51, selfReviewStatus: 'PENDING' }
          }
        }
        return null
      },
      async findMany() {
        // 模拟所选任务均未填写员工自评分
        return [{ id: 100, selfScore: null }]
      }
    },
    async $transaction(fn) {
      return fn(mockPrisma)
    }
  }

  await performanceRoutes(app, mockPrisma)

  const devAuth = { authorization: `Bearer ${app.jwt.sign({ id: 2 })}` }
  const mgrAuth = { authorization: `Bearer ${app.jwt.sign({ id: 1 })}` }

  // 1) 普通研发尝试访问管理端全员榜单、趋势、导出、新建、批量采纳、退回自评 -> 全部 403
  for (const [method, url] of [
    ['GET', '/api/performance/cycles'],
    ['GET', '/api/performance/cycles/1'],
    ['GET', '/api/performance/trends'],
    ['GET', '/api/performance/cycles/1/export'],
    ['POST', '/api/performance/cycles'],
    ['POST', '/api/performance/cycles/1/task-scores/batch-adopt-self'],
    ['POST', '/api/performance/member-reviews/20/self-review-action']
  ]) {
    const res = await app.inject({ method, url, headers: devAuth })
    assert.equal(res.statusCode, 403, `${method} ${url} 应对普通研发返回 403`)
  }

  // 2) 普通研发访问本人接口 -> 200，查询严格锁定本人 + (开启自评草稿 OR 定稿可见)，且草稿期严禁泄露管理复评分/评语/等级
  const myRes = await app.inject({ method: 'GET', url: '/api/performance/my', headers: devAuth })
  assert.equal(myRes.statusCode, 200)
  assert.deepEqual(capturedMyWhere, {
    userId: 2,
    cycle: {
      OR: [
        { status: 'DRAFT', selfReviewEnabled: true },
        { status: 'FINALIZED', allowSelfView: true }
      ]
    }
  })
  const myBody = myRes.json()
  assert.equal(myBody.items.length, 2)

  // 草稿期脱敏断言
  const draftItem = myBody.items.find((i) => i.status === 'DRAFT')
  assert.ok(draftItem)
  assert.equal(draftItem.review.selfAvgScore, 9.0)
  assert.equal(draftItem.review.selfSummary, '本月交付顺利')
  assert.equal(draftItem.review.managerAvgScore, null)
  assert.equal(draftItem.review.avgScore, null)
  assert.equal(draftItem.review.totalScore, null)
  assert.equal(draftItem.review.finalGrade, null)
  assert.equal(draftItem.review.behaviorComment, null)
  assert.equal(draftItem.review.tasks[0].selfScore, 9.0)
  assert.equal(draftItem.review.tasks[0].selfComment, '自测覆盖完整')
  assert.equal(draftItem.review.tasks[0].managerScore, null)
  assert.equal(draftItem.review.tasks[0].score, null)
  assert.equal(draftItem.review.tasks[0].comment, null)
  assert.equal(draftItem.review.tasks[0].scoredByName, null)
  assert.equal('rankNo' in draftItem.review, false)

  // 定稿期完整双评数据断言 & 趋势仅含定稿期
  const finItem = myBody.items.find((i) => i.status === 'FINALIZED')
  assert.ok(finItem)
  assert.equal(finItem.review.avgScore, 8.7)
  assert.equal(finItem.review.selfAvgScore, 9.0)
  assert.equal(finItem.review.managerAvgScore, 8.5)
  assert.equal(finItem.review.finalGrade, 'B')
  assert.equal(myBody.trend.length, 1)
  assert.equal(myBody.trend[0].month, '2026-11')

  // 3) 员工自评防越权、锁定保护与提交完整性校验
  const otherTaskRes = await app.inject({
    method: 'PATCH',
    url: '/api/performance/my/task-scores/101',
    headers: devAuth,
    payload: { selfScore: 9 }
  })
  assert.equal(otherTaskRes.statusCode, 403)

  const lockedSelfRes = await app.inject({
    method: 'PATCH',
    url: '/api/performance/my/task-scores/102',
    headers: devAuth,
    payload: { selfScore: 9 }
  })
  assert.equal(lockedSelfRes.statusCode, 409)
  assert.match(lockedSelfRes.json().message, /已提交并锁定/)

  const excludedSelfRes = await app.inject({
    method: 'PATCH',
    url: '/api/performance/my/task-scores/103',
    headers: devAuth,
    payload: { selfScore: 9 }
  })
  assert.equal(excludedSelfRes.statusCode, 400)
  assert.match(excludedSelfRes.json().message, /已.*排除/)

  const incompleteSubmitRes = await app.inject({
    method: 'POST',
    url: '/api/performance/my/cycles/2/submit',
    headers: devAuth
  })
  assert.equal(incompleteSubmitRes.statusCode, 400)
  assert.match(incompleteSubmitRes.json().message, /还有 1 条/)

  // 4) 管理端 10 分制越界拦截（提交 85 分 -> 400）
  const overScore = await app.inject({
    method: 'PATCH',
    url: '/api/performance/task-scores/100',
    headers: mgrAuth,
    payload: { managerScore: 85 }
  })
  assert.equal(overScore.statusCode, 400)
  assert.match(overScore.json().message, /10/)

  // 5) 排除考核未填原因 -> 400
  const noReason = await app.inject({
    method: 'PATCH',
    url: '/api/performance/task-scores/100',
    headers: mgrAuth,
    payload: { isExcluded: true }
  })
  assert.equal(noReason.statusCode, 400)

  // 6) 中间名次强行评 A -> 400 拦截
  const illegalMiddleA = await app.inject({
    method: 'PATCH',
    url: '/api/performance/member-reviews/20',
    headers: mgrAuth,
    payload: { finalGrade: 'A' }
  })
  assert.equal(illegalMiddleA.statusCode, 400)
  assert.match(illegalMiddleA.json().message, /固定B/)

  // 7) 批量采纳自评分：所选任务均无自评分 -> 400
  const adoptEmpty = await app.inject({
    method: 'POST',
    url: '/api/performance/cycles/1/task-scores/batch-adopt-self',
    headers: mgrAuth,
    payload: { ids: [100] }
  })
  assert.equal(adoptEmpty.statusCode, 400)
  assert.match(adoptEmpty.json().message, /尚未填写员工自评分/)

  // 8) 批量修改接口权限与参数校验
  const devBatch = await app.inject({
    method: 'POST',
    url: '/api/performance/cycles/1/task-scores/batch-update',
    headers: devAuth,
    payload: { ids: [100], data: { managerScore: 8.5 } }
  })
  assert.equal(devBatch.statusCode, 403)

  const overBatchScore = await app.inject({
    method: 'POST',
    url: '/api/performance/cycles/1/task-scores/batch-update',
    headers: mgrAuth,
    payload: { ids: [100], data: { managerScore: 11 } }
  })
  assert.equal(overBatchScore.statusCode, 400)

  const emptyBatchData = await app.inject({
    method: 'POST',
    url: '/api/performance/cycles/1/task-scores/batch-update',
    headers: mgrAuth,
    payload: { ids: [100], data: {} }
  })
  assert.equal(emptyBatchData.statusCode, 400)

  // 9) 操作日志目录登记校验
  assert.deepEqual(resolveOperationMeta('POST', '/api/performance/cycles/:id/finalize'), {
    module: '绩效考核',
    action: '定稿归档月度绩效考核'
  })
  assert.deepEqual(
    resolveOperationMeta('POST', '/api/performance/cycles/:id/task-scores/batch-adopt-self'),
    {
      module: '绩效考核',
      action: '批量采纳员工自评分'
    }
  )
  assert.deepEqual(
    resolveOperationMeta('POST', '/api/performance/member-reviews/:id/self-review-action'),
    {
      module: '绩效考核',
      action: '调整成员自评状态（退回/跳过/恢复）'
    }
  )
  assert.deepEqual(resolveOperationMeta('POST', '/api/performance/my/cycles/:id/submit'), {
    module: '绩效考核',
    action: '研发提交月度绩效自评'
  })
})

test('导出月度绩效 Excel 与单人 Markdown 凭据（含 40% 自评 + 60% 管理双评明细）格式完整', async () => {
  const detail = {
    id: 1,
    month: '2026-11',
    title: '2026年11月研发团队绩效考核',
    status: 'FINALIZED',
    scoreMax: 10,
    selfReviewEnabled: true,
    selfReviewDeadline: '2026-12-03',
    selfWeight: 0.4,
    managerWeight: 0.6,
    allowSelfView: true,
    remark: null,
    sprints: [
      { id: 1, sprintId: 1, sprintName: '2026-11 Sprint-1', startDate: '2026-11-02', endDate: '2026-11-15', currentStatus: 'CLOSED' },
      { id: 2, sprintId: 2, sprintName: '2026-11 Sprint-2', startDate: '2026-11-16', endDate: '2026-11-29', currentStatus: 'CLOSED' }
    ],
    memberCount: 2,
    selfSubmittedCount: 2,
    selfSkippedCount: 0,
    taskCount: 2,
    scoredTaskCount: 2,
    teamAvgScore: 7.75,
    gradeCounts: { A: 1, B: 0, C: 1, ungraded: 0 },
    createdByName: '管理员',
    finalizedByName: '管理员',
    finalizedAt: '2026-12-01T10:00:00.000Z',
    createdAt: '2026-12-01T09:00:00.000Z',
    updatedAt: '2026-12-01T10:00:00.000Z',
    unassignedTaskCount: 0,
    validation: { canFinalize: true, errors: [], warnings: [] },
    members: [
      {
        id: 1,
        cycleId: 1,
        userId: 11,
        userName: '张三',
        username: 'zhangsan',
        isActive: true,
        taskCount: 1,
        excludedTaskCount: 1,
        scoredTaskCount: 1,
        selfReviewStatus: 'SUBMITTED',
        selfScoredTaskCount: 1,
        selfAvgScore: 9.0,
        selfSubmittedAt: '2026-12-01T09:10:00.000Z',
        selfSummary: '核心结算性能提升 3 倍',
        managerScoredTaskCount: 1,
        managerAvgScore: 9.5,
        doneTaskCount: 1,
        onTimeTaskCount: 1,
        carriedOutCount: 0,
        totalScore: 9.3,
        avgScore: 9.3,
        rankNo: 1,
        isHighest: true,
        isLowest: false,
        isTiedHighest: false,
        isTiedLowest: false,
        suggestedGrade: 'B',
        finalGrade: 'A',
        allowedGrades: ['A', 'B'],
        ruleHint: '最高分 · 结合表现可评A',
        behaviorComment: '主动攻坚核心模块',
        gradedById: 1,
        gradedByName: '管理员',
        gradedAt: '2026-12-01T09:30:00.000Z',
        tasks: [
          {
            id: 1,
            cycleId: 1,
            memberReviewId: 1,
            userId: 11,
            workItemId: 101,
            workItemCode: 'REQ-20261102-000001',
            projectName: '核心平台',
            projectColor: '#2563eb',
            moduleName: '结算',
            workItemType: 'REQ',
            priority: 'P0',
            description: '优化结算导出性能',
            sprintId: 1,
            sprintName: '2026-11 Sprint-1',
            statusSnapshot: 'RELEASED',
            dueDateSnapshot: '2026-11-12',
            completedAtSnapshot: '2026-11-11T10:00:00.000Z',
            carryOverCountSnapshot: 0,
            isCarriedOutOfCycle: false,
            selfScore: 9.0,
            selfComment: '重写 SQL 并补充索引',
            selfScoredAt: '2026-12-01T09:05:00.000Z',
            managerScore: 9.5,
            score: 9.3,
            weight: 1,
            comment: '提前完成且性能提升明显',
            isExcluded: false,
            excludeReason: null,
            scoredById: 1,
            scoredByName: '管理员',
            scoredAt: '2026-12-01T09:20:00.000Z',
            updatedAt: '2026-12-01T09:20:00.000Z'
          },
          {
            id: 2,
            cycleId: 1,
            memberReviewId: 1,
            userId: 11,
            workItemId: 102,
            workItemCode: 'OTH-20261110-000002',
            projectName: '核心平台',
            projectColor: '#2563eb',
            moduleName: '其他',
            workItemType: 'OTHER',
            priority: 'P2',
            description: '客户取消的临时调整',
            sprintId: 2,
            sprintName: '2026-11 Sprint-2',
            statusSnapshot: 'NOT_STARTED',
            dueDateSnapshot: null,
            completedAtSnapshot: null,
            carryOverCountSnapshot: 0,
            isCarriedOutOfCycle: false,
            selfScore: null,
            selfComment: null,
            selfScoredAt: null,
            managerScore: null,
            score: null,
            weight: 1,
            comment: null,
            isExcluded: true,
            excludeReason: '客户主动取消',
            scoredById: null,
            scoredByName: null,
            scoredAt: null,
            updatedAt: '2026-12-01T09:21:00.000Z'
          }
        ]
      }
    ]
  }

  const xlsx = await buildPerformanceExcelBuffer(detail)
  assert.ok(xlsx.length > 2000)
  assert.equal(xlsx[0], 0x50) // 'P'
  assert.equal(xlsx[1], 0x4b) // 'K'

  const md = buildMemberEvidenceFromDetail(detail, detail.members[0], true)
  assert.match(md, /40%.*60%/)
  assert.match(md, /9\.30 \/ 10/)
  assert.match(md, /核心结算性能提升 3 倍/)
  assert.match(md, /最终等级.*\*\*A\*\*/)
  assert.match(md, /REQ-20261102-000001/)
  assert.match(md, /重写 SQL 并补充索引/)
  assert.match(md, /客户主动取消/)
})

test('性能优化回归：countUnassignedWorkItems 与轻量补丁接口返回准确且无隐私泄露', async () => {
  // 1) countUnassignedWorkItems：仅统计未指派数且去重仍在周期内的结转记录
  const mockCountDb = {
    workItem: {
      async count() {
        return 2
      }
    },
    sprintCarryOverRecord: {
      async findMany() {
        return [
          { workItemId: 501, workItem: { sprintId: 3 } },
          { workItemId: 501, workItem: { sprintId: 3 } }, // 重复结转应去重
          { workItemId: 502, workItem: { sprintId: 2 } } // 当前仍在周期内迭代，不重复计数
        ]
      }
    }
  }
  assert.equal(await countUnassignedWorkItems(mockCountDb, [1, 2]), 3)

  // 2) getPerformanceCyclePatch：仅返回受影响任务与成员摘要（不含 tasks 列表）
  const mockPatchDb = {
    performanceCycle: {
      async findUnique() {
        return {
          id: 2,
          selfReviewEnabled: true,
          updatedAt: new Date('2026-12-22T03:00:00Z'),
          memberReviews: [
            {
              id: 10,
              cycleId: 2,
              userId: 101,
              userRealNameSnapshot: '张三',
              user: { username: 'zs', realName: '张三', isActive: true },
              gradedById: 1,
              gradedBy: { realName: '管理员' },
              gradedAt: new Date('2026-12-22T03:00:00Z'),
              taskCount: 2,
              excludedTaskCount: 0,
              scoredTaskCount: 2,
              selfReviewStatus: 'SUBMITTED',
              selfScoredTaskCount: 2,
              selfAvgScore: 9.0,
              selfSubmittedAt: new Date('2026-12-21T09:00:00Z'),
              selfSummary: '按期交付',
              managerScoredTaskCount: 2,
              managerAvgScore: 8.5,
              doneTaskCount: 2,
              onTimeTaskCount: 2,
              carriedOutCount: 0,
              totalScore: 17.4,
              avgScore: 8.7,
              finalGrade: 'B',
              behaviorComment: null
            }
          ]
        }
      }
    },
    performanceTaskScore: {
      async findMany() {
        return [
          {
            id: 99,
            memberReviewId: 10,
            selfScore: 9.0,
            selfComment: '完成',
            selfScoredAt: new Date('2026-12-21T08:00:00Z'),
            managerScore: 8.5,
            score: 8.7,
            comment: '不错',
            isExcluded: false,
            excludeReason: null,
            scoredById: 1,
            scoredBy: { realName: '管理员' },
            scoredAt: new Date('2026-12-22T03:00:00Z'),
            updatedAt: new Date('2026-12-22T03:00:00Z')
          }
        ]
      }
    }
  }
  const cyclePatch = await getPerformanceCyclePatch(mockPatchDb, 2, [99])
  assert.equal(cyclePatch.cycleId, 2)
  assert.equal(cyclePatch.members.length, 1)
  assert.equal('tasks' in cyclePatch.members[0], false)
  assert.equal(cyclePatch.updatedTasks.length, 1)
  assert.equal(cyclePatch.updatedTasks[0].score, 8.7)
  assert.equal(cyclePatch.teamAvgScore, 8.7)

  // 3) getSelfPerformancePatch：仅返回本人自评字段，绝不含管理分/评语/等级
  const mockSelfPatchDb = {
    performanceMemberReview: {
      async findUnique() {
        return {
          id: 10,
          taskCount: 2,
          excludedTaskCount: 0,
          selfReviewStatus: 'PENDING',
          selfScoredTaskCount: 1,
          selfAvgScore: 9.0,
          selfSubmittedAt: null,
          selfSummary: '进展顺利'
        }
      }
    },
    performanceTaskScore: {
      async findMany() {
        return [
          {
            id: 99,
            selfScore: 9.0,
            selfComment: '自测通过',
            selfScoredAt: new Date('2026-12-21T08:00:00Z'),
            updatedAt: new Date('2026-12-21T08:00:00Z')
          }
        ]
      }
    }
  }
  const selfPatch = await getSelfPerformancePatch(mockSelfPatchDb, 2, 101, [99])
  assert.equal(selfPatch.review.selfAvgScore, 9.0)
  assert.equal('managerAvgScore' in selfPatch.review, false)
  assert.equal('finalGrade' in selfPatch.review, false)
  assert.equal(selfPatch.updatedTasks[0].selfScore, 9.0)
  assert.equal('managerScore' in selfPatch.updatedTasks[0], false)
  assert.equal('score' in selfPatch.updatedTasks[0], false)
})

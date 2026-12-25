import assert from 'node:assert/strict'
import { test } from 'node:test'
import Fastify from 'fastify'
import { registerErrorHandler } from '../src/lib/errors.ts'
import { registerAuthPlugin } from '../src/plugins/auth.ts'
import { feedbackRoutes } from '../src/modules/feedback/routes.ts'
import { workItemRoutes } from '../src/modules/work-items/routes.ts'
import { performanceRoutes } from '../src/modules/performance/routes.ts'

test('单条需求 PATCH / DELETE 在事务内对 work_items 加 FOR UPDATE 锁，并发变更迭代时返回 409 SPRINT_CHANGED', async () => {
  const app = Fastify()
  registerErrorHandler(app)

  const member = {
    id: 5,
    username: 'dev',
    realName: '研发',
    role: 'MEMBER',
    isSuperAdmin: false,
    roles: [],
    permissions: ['work_item:write']
  }
  const auth = async (req) => {
    req.user = member
  }
  app.decorate('authenticate', auth)
  app.decorate('requirePermission', () => auth)
  app.decorate('requireAnyPermission', () => auth)

  const sqlCalls = []
  let mutated = false
  const mockTx = {
    async $queryRaw(strings) {
      const sql = Array.isArray(strings) ? strings.join(' ') : String(strings)
      sqlCalls.push(sql)
      if (sql.includes('FROM sprints')) {
        return [{ id: 10, name: '2026-12 Sprint-2', status: 'ACTIVE' }]
      }
      if (sql.includes('FROM work_items')) {
        // 模拟并发事务在锁定 sprints 后将需求移入未锁定的迭代 99
        return [
          {
            id: 101,
            ownerId: 5,
            createdById: 5,
            sprintId: 99,
            status: 'IN_PROGRESS',
            completedAt: null,
            releasedAt: null
          }
        ]
      }
      return []
    },
    workItem: {
      async findUnique() {
        return {
          id: 101,
          ownerId: 5,
          createdById: 5,
          sprintId: 10,
          status: 'IN_PROGRESS',
          sprint: { id: 10, name: '2026-12 Sprint-2', status: 'ACTIVE' }
        }
      },
      async update() {
        mutated = true
        throw new Error('should not update on SPRINT_CHANGED')
      },
      async deleteMany() {
        mutated = true
        throw new Error('should not delete on SPRINT_CHANGED')
      }
    }
  }

  await workItemRoutes(app, { $transaction: (fn) => fn(mockTx) })

  const patchRes = await app.inject({
    method: 'PATCH',
    url: '/api/work-items/101',
    payload: { status: 'RELEASED' }
  })
  assert.equal(patchRes.statusCode, 409)
  assert.equal(patchRes.json().code, 'SPRINT_CHANGED')

  const delRes = await app.inject({
    method: 'DELETE',
    url: '/api/work-items/101'
  })
  assert.equal(delRes.statusCode, 409)
  assert.equal(delRes.json().code, 'SPRINT_CHANGED')
  assert.equal(mutated, false)
  assert.ok(sqlCalls.some((s) => s.includes('FROM work_items') && s.includes('FOR UPDATE')))

  await app.close()
})

test('客户反馈建单锁定父看板行串行化 seqNo，批量转研发锁定反馈行防止并发重复建单', async () => {
  const app = Fastify()
  registerErrorHandler(app)

  await registerAuthPlugin(app, async () => ({
    id: 5,
    username: 'pm_limited',
    realName: '普通成员',
    role: 'MEMBER',
    isActive: true,
    tokenVersion: 0,
    isSuperAdmin: false,
    roles: [],
    permissions: ['feedback:submit', 'feedback:convert']
  }))

  const sqlCalls = []
  const fakePrisma = {
    customerFeedbackBoard: {
      findUnique: async () => ({ id: 1, name: '某医院', code: 'HOSP' })
    },
    $transaction: async (fn) =>
      fn({
        $queryRaw: async (strings) => {
          const sql = Array.isArray(strings) ? strings.join(' ') : String(strings)
          sqlCalls.push(sql)
          return [{ id: 1 }]
        },
        customerFeedbackSection: { findUnique: async () => null },
        customerRelease: { findUnique: async () => null },
        customerFeedbackItem: {
          aggregate: async () => ({ _max: { seqNo: 7, sortOrder: 70 } }),
          findMany: async () => [
            {
              id: 88,
              seqNo: 8,
              board: { name: '某医院', code: 'HOSP', defaultProjectId: 1 },
              section: null,
              _count: { workItemLinks: 1 }
            }
          ],
          create: async ({ data }) => ({
            id: 88,
            boardId: data.boardId,
            sectionId: null,
            seqNo: data.seqNo,
            moduleName: data.moduleName,
            reporterName: data.reporterName,
            reporterContact: null,
            reportedAt: data.reportedAt,
            type: data.type,
            content: data.content,
            priority: data.priority,
            status: data.status,
            plannedReleaseHint: null,
            estimatedDays: null,
            customerReply: null,
            internalNote: null,
            source: 'INTERNAL',
            releaseId: null,
            closedAt: null,
            sortOrder: data.sortOrder,
            createdById: 5,
            createdAt: new Date(),
            updatedAt: new Date(),
            board: { id: 1, name: '某医院', code: 'HOSP', color: '#2563eb' },
            section: null,
            release: null,
            createdBy: { id: 5, realName: '普通成员' },
            workItemLinks: []
          })
        },
        customerFeedbackLog: { create: async () => ({}) }
      })
  }

  await feedbackRoutes(app, fakePrisma, async () => false)
  const token = app.jwt.sign({
    id: 5,
    username: 'pm_limited',
    realName: '普通成员',
    role: 'MEMBER',
    tv: 0
  })

  // 1. 创建反馈必先锁定 customer_feedback_boards FOR UPDATE
  const createRes = await app.inject({
    method: 'POST',
    url: '/api/feedback/items',
    headers: { authorization: `Bearer ${token}` },
    payload: {
      boardId: 1,
      moduleName: '药房',
      content: '测试并发序号锁定',
      type: 'REQ',
      priority: 'P1'
    }
  })
  assert.equal(createRes.statusCode, 201)
  assert.equal(createRes.json().item.seqNo, 8)
  assert.ok(sqlCalls.some((s) => s.includes('customer_feedback_boards') && s.includes('FOR UPDATE')))

  // 2. 批量转研发先锁定 customer_feedback_items FOR UPDATE，发现已被关联时跳过并返回 400 EMPTY_TARGETS
  const batchConvertRes = await app.inject({
    method: 'POST',
    url: '/api/feedback/items/batch-convert',
    headers: { authorization: `Bearer ${token}` },
    payload: {
      ids: [88],
      skipAlreadyLinked: true
    }
  })
  assert.equal(batchConvertRes.statusCode, 400)
  assert.equal(batchConvertRes.json().code, 'EMPTY_TARGETS')
  assert.ok(sqlCalls.some((s) => s.includes('customer_feedback_items') && s.includes('FOR UPDATE')))

  await app.close()
})

test('绩效考核写操作在事务内锁定 performance_cycles FOR UPDATE 后校验 FINALIZED，消除 TOCTOU', async () => {
  const app = Fastify()
  registerErrorHandler(app)

  await registerAuthPlugin(app, async () => ({
    id: 1,
    username: 'admin',
    realName: '管理员',
    role: 'ADMIN',
    isActive: true,
    tokenVersion: 0,
    isSuperAdmin: true,
    roles: [],
    permissions: ['performance:manage', 'performance:view_all', 'performance:view_self']
  }))

  const sqlCalls = []
  let scoreUpdated = false
  const fakePrisma = {
    $transaction: async (fn) =>
      fn({
        $queryRaw: async (strings) => {
          const sql = Array.isArray(strings) ? strings.join(' ') : String(strings)
          sqlCalls.push(sql)
          if (sql.includes('performance_cycles')) {
            // 事务加锁后发现周期已被并发定稿为 FINALIZED
            return [{ id: 10, status: 'FINALIZED', scoreMax: 10, selfReviewEnabled: 1 }]
          }
          return []
        },
        performanceTaskScore: {
          findUnique: async () => ({ id: 200, cycleId: 10, memberReviewId: 30, isExcluded: false }),
          update: async () => {
            scoreUpdated = true
            throw new Error('should not mutate finalized cycle')
          }
        }
      })
  }

  await performanceRoutes(app, fakePrisma)
  const token = app.jwt.sign({
    id: 1,
    username: 'admin',
    realName: '管理员',
    role: 'ADMIN',
    tv: 0
  })

  const res = await app.inject({
    method: 'PATCH',
    url: '/api/performance/task-scores/200',
    headers: { authorization: `Bearer ${token}` },
    payload: { managerScore: 9 }
  })
  assert.equal(res.statusCode, 409)
  assert.equal(res.json().code, 'CYCLE_FINALIZED')
  assert.equal(scoreUpdated, false)
  assert.ok(sqlCalls.some((s) => s.includes('performance_cycles') && s.includes('FOR UPDATE')))

  await app.close()
})

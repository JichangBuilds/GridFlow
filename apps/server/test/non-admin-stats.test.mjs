import assert from 'node:assert/strict'
import { test } from 'node:test'
import Fastify from 'fastify'
import { analyticsRoutes } from '../src/modules/analytics/routes.ts'
import { workItemSummary } from '../src/modules/work-items/summary.ts'
import { buildWorkbenchMemberLoads } from '../src/modules/workbench/routes.ts'

function createMockUsers() {
  return [
    { id: 1, realName: '超级管理员', role: 'ADMIN', userRoles: [{ role: { isSuperAdmin: true } }] },
    { id: 2, realName: 'RBAC超管', role: 'MEMBER', userRoles: [{ role: { isSuperAdmin: true } }] },
    { id: 3, realName: '张工', role: 'MEMBER', userRoles: [{ role: { isSuperAdmin: false } }] },
    { id: 4, realName: '李工', role: 'MEMBER', userRoles: [] }
  ]
}

test('analytics/overview: 成员任务负载仅统计非管理员（保留未分配），不影响整体 KPI 口径', async (t) => {
  const users = createMockUsers()
  const mockPrisma = {
    workItem: {
      groupBy: async () => [
        { projectId: 10, ownerId: 1, status: 'IN_PROGRESS', _count: { _all: 3 } },
        { projectId: 10, ownerId: 2, status: 'RELEASED', _count: { _all: 2 } },
        { projectId: 10, ownerId: 3, status: 'RELEASED', _count: { _all: 4 } },
        { projectId: 10, ownerId: 3, status: 'PENDING_RELEASE', _count: { _all: 1 } },
        { projectId: 10, ownerId: 4, status: 'NOT_STARTED', _count: { _all: 2 } },
        { projectId: 10, ownerId: null, status: 'NOT_STARTED', _count: { _all: 1 } }
      ],
      count: async () => 1
    },
    project: {
      findMany: async () => [{ id: 10, name: '核心平台', color: '#2563eb', sortOrder: 1 }]
    },
    user: {
      findMany: async () => users
    },
    sprint: {
      findMany: async () => []
    },
    sprintCarryOverRecord: {
      groupBy: async () => []
    }
  }

  const app = Fastify()
  t.after(() => app.close())
  app.decorate('requirePermission', () => async (req) => {
    req.user = { id: 1, isSuperAdmin: true, permissions: [] }
  })
  await analyticsRoutes(app, mockPrisma)

  const res = await app.inject({ method: 'GET', url: '/api/analytics/overview?sprintId=all' })
  assert.equal(res.statusCode, 200)
  const body = res.json()

  // KPI 仍统计全部 13 项需求
  assert.equal(body.kpi.total, 13)
  assert.equal(body.kpi.released, 6)

  // memberWorkload 彻底排除管理员 id=1 和 id=2，仅保留非管理员 id=3, id=4 及未分配
  assert.deepEqual(
    body.memberWorkload.map((m) => m.ownerId),
    [3, 4, null]
  )
  assert.deepEqual(
    body.memberWorkload.map((m) => m.ownerName),
    ['张工', '李工', '未分配']
  )
  assert.equal(body.memberWorkload[0].total, 5)
  assert.equal(body.memberWorkload[0].released, 4)
  assert.equal(body.memberWorkload[0].pendingRelease, 1)
})

test('workItemSummary: byOwner 仅统计非管理员与未分配', async () => {
  const users = createMockUsers()
  const mockDb = {
    workItem: {
      groupBy: async () => [
        { projectId: 10, ownerId: 1, status: 'RELEASED', _count: { _all: 2 } },
        { projectId: 10, ownerId: 2, status: 'IN_PROGRESS', _count: { _all: 1 } },
        { projectId: 10, ownerId: 3, status: 'RELEASED', _count: { _all: 3 } },
        { projectId: 10, ownerId: null, status: 'NOT_STARTED', _count: { _all: 1 } }
      ],
      count: async () => 0
    },
    project: {
      findMany: async () => [{ id: 10, name: '核心平台', color: '#2563eb' }]
    },
    user: {
      findMany: async () => users
    }
  }

  const summary = await workItemSummary(mockDb, {})
  assert.equal(summary.total, 7)
  assert.deepEqual(
    summary.byOwner.map((o) => ({ ownerId: o.ownerId, name: o.name, total: o.total, done: o.done })),
    [
      { ownerId: 3, name: '张工', total: 3, done: 3 },
      { ownerId: null, name: '未分配', total: 1, done: 0 }
    ]
  )
})

test('buildWorkbenchMemberLoads: 工作台成员负载仅统计非管理员与未分配', () => {
  const makeItem = (id, ownerId, owner, status = 'IN_PROGRESS') => ({
    id,
    code: `REQ-${id}`,
    projectId: 1,
    moduleName: '',
    type: 'REQ',
    description: `task-${id}`,
    priority: 'P1',
    ownerId,
    owner,
    sprintId: 10,
    status,
    carryOverCount: 0,
    dueDate: null,
    completedAt: null,
    remark: null,
    sortOrder: id,
    releaseVersion: null,
    releasedAt: null,
    createdById: 1,
    createdAt: '2026-12-20T00:00:00.000Z',
    updatedAt: '2026-12-20T00:00:00.000Z'
  })

  const loads = buildWorkbenchMemberLoads([
    makeItem(1, 1, { id: 1, realName: '超管A', username: 'admin', role: 'ADMIN', isSuperAdmin: true }),
    makeItem(2, 2, { id: 2, realName: '超管B', username: 'admin2', role: 'MEMBER', isSuperAdmin: true }),
    makeItem(3, 3, { id: 3, realName: '研发甲', username: 'dev1', role: 'MEMBER', isSuperAdmin: false }, 'IN_PROGRESS'),
    makeItem(4, 3, { id: 3, realName: '研发甲', username: 'dev1', role: 'MEMBER', isSuperAdmin: false }, 'RELEASED'),
    makeItem(5, null, null, 'NOT_STARTED')
  ])

  assert.deepEqual(
    loads.map((m) => ({ ownerId: m.ownerId, ownerName: m.ownerName, total: m.total, openCount: m.openCount })),
    [
      { ownerId: 3, ownerName: '研发甲', total: 2, openCount: 1 },
      { ownerId: null, ownerName: '未分配', total: 1, openCount: 1 }
    ]
  )
})

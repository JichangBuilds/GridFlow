// 仅显式运行。每个用例都在外层回滚，路由复用外层事务，不执行 DDL 或应用启动钩子。
import 'dotenv/config'
import { randomUUID } from 'node:crypto'
import assert from 'node:assert/strict'
import { after, test } from 'node:test'
import { PrismaClient } from '@prisma/client'
import Fastify from 'fastify'
import ExcelJS from 'exceljs'
import { registerErrorHandler } from '../src/lib/errors.ts'
import { sprintRoutes } from '../src/modules/sprints/routes.ts'
import { helpRoutes } from '../src/modules/help/routes.ts'
import { publicBundle } from '../src/modules/help/public-bundle.ts'
import { applyDomainSync } from '../src/modules/assets/domain-sync.ts'
import { assetSummary } from '../src/modules/assets/summary.ts'
import { projectRoutes } from '../src/modules/projects/routes.ts'
import { analyticsRoutes } from '../src/modules/analytics/routes.ts'
import { attentionFeedback } from '../src/modules/workbench/routes.ts'
import { personalCards, personalOpenStats } from '../src/modules/workbench/personal.ts'
import {
  activeConnection,
  createModelConfig,
  deleteModelConfig,
  listModelConfigs,
  setPrimaryModelConfig,
  updateModelConfig
} from '../src/modules/model/settings.ts'
import { excelRoutes } from '../src/modules/excel/routes.ts'
import { workItemRoutes } from '../src/modules/work-items/routes.ts'
import { syncFeedbackByIds } from '../src/modules/feedback/sync.ts'
import { feedbackRoutes } from '../src/modules/feedback/routes.ts'
import { ensureBacklogFeedbackItemsRepaired } from '../src/modules/feedback/repair.ts'
import { registerDomainRoutes } from '../src/modules/assets/domains-routes.ts'

const url = new URL(process.env.DATABASE_URL)
assert.ok(['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname))
assert.equal(url.pathname, '/proj_manager')
assert.notEqual(process.env.NODE_ENV, 'production')
const db = new PrismaClient({ datasourceUrl: url.href })
after(() => db.$disconnect())

function scenario(name, run) {
  test(name, async () => {
    const key = 'qa' + randomUUID().replaceAll('-', '').slice(0, 14)
    const rollback = new Error('rollback test fixtures')
    await db.$transaction(async tx => {
      const engines = await tx.$queryRaw`SELECT ENGINE AS engine FROM information_schema.tables
        WHERE table_schema = DATABASE() AND table_type = 'BASE TABLE'`
      assert.ok(engines.length && engines.every(r => r.engine === 'InnoDB'))
      const user = await tx.user.create({
        data: { username: key, realName: key, passwordHash: 'test-only', isActive: false }
      })
      const app = Fastify()
      registerErrorHandler(app)
      const auth = async req => { req.user = { ...user, isSuperAdmin: true } }
      app.decorate('authenticate', auth)
      app.decorate('requirePermission', () => auth)
      app.decorate('requireAnyPermission', () => auth)
      const scoped = new Proxy(tx, {
        get(target, prop) {
          if (prop !== '$transaction') return target[prop]
          return fn => fn(tx)
        }
      })
      const request = async (method, path, payload, status = 200) => {
        const res = await app.inject({ method, url: '/api/' + path, payload })
        assert.equal(res.statusCode, status, method + ' ' + path + ' ' + res.statusCode + ' ' + (res.json().code ?? ''))
        return res.json()
      }
      try {
        await sprintRoutes(app, scoped)
        await analyticsRoutes(app, scoped)
        await projectRoutes(app, scoped)
        await helpRoutes(app, scoped, { skipBackgroundWorkers: true })
        await workItemRoutes(app, scoped)
        await excelRoutes(app, scoped)
        await feedbackRoutes(app, scoped, async () => false)
        await app.register(async sub => registerDomainRoutes(sub, scoped), { prefix: '/api/assets' })
        const { id: projectId } = await tx.project.create({ data: { name: key } })
        const sprint = suffix => tx.sprint.create({ data: {
          name: key + suffix, startDate: new Date('2026-12-01'), endDate: new Date('2026-12-14')
        } })
        const item = (code, data = {}) => tx.workItem.create({ data: {
          projectId, description: key, code: key + code, ...data
        } })
        const board = suffix => tx.customerFeedbackBoard.create({ data: {
          name: key + suffix, code: key + suffix, shareEnabled: true, shareToken: key + suffix
        } })
        const feedback = (boardId, seqNo, data = {}) => tx.customerFeedbackItem.create({ data: {
          boardId, seqNo, reportedAt: new Date(), content: key, ...data
        } })
        await run({ tx, app, request, key, user, projectId, sprint, item, board, feedback })
      } finally {
        await app.close()
      }
      throw rollback
    }, { timeout: 30000 }).catch(err => { if (err !== rollback) throw err })
    assert.equal(await db.user.count({ where: { username: key } }), 0)
  })
}

scenario('结转复核最新状态、缺失目标、已归档目标及重复请求', async ({ tx, sprint, item, request }) => {
  const a = await sprint('a'), b = await sprint('b')
  const first = await item('1', { sprintId: a.id, status: 'NOT_STARTED' })
  const second = await item('2', { sprintId: a.id, status: 'NOT_STARTED' })
  const path = 'sprints/' + a.id + '/carry-over'
  const input = { workItemIds: [first.id,second.id], targetSprintId: b.id }
  assert.equal((await request('GET', path + '-preview')).unfinishedItems.length, 2)
  await tx.workItem.update({ where: { id: first.id }, data: { status: 'RELEASED' } })
  await request('POST', path, input, 409)
  await request('POST', path, { ...input, targetSprintId: 2147483647 }, 404)
  await tx.sprint.update({ where: { id: b.id }, data: { status: 'CLOSED' } })
  await request('POST', path, { ...input, workItemIds: [second.id] }, 409)
  assert.equal((await tx.sprint.findUnique({ where: { id: a.id } })).status, 'PLANNED')
  assert.equal(await tx.sprintCarryOverRecord.count({ where: { fromSprintId: a.id } }), 0)
  await tx.sprint.update({ where: { id: b.id }, data: { status: 'PLANNED' } })
  const selected = { ...input, workItemIds: [second.id] }
  assert.equal((await request('POST', path, selected)).movedCount, 1)
  await request('POST', path, selected, 409)
  const saved = await tx.workItem.findUnique({ where: { id: second.id } })
  assert.equal(saved.sprintId, b.id)
  assert.equal(saved.carryOverCount, 1)
  assert.equal(await tx.sprintCarryOverRecord.count({ where: { fromSprintId: a.id } }), 1)
})

scenario('日期倒置不创建迭代，空选仅归档，不能激活目标', async ({ tx, key, sprint, item, request }) => {
  const a = await sprint('a'), b = await sprint('b')
  const path = 'sprints/' + a.id + '/carry-over'
  const work = await item('1', { sprintId: a.id, status: 'NOT_STARTED' })
  await request('POST', path, {
    workItemIds: [work.id], newSprint: { name: key, startDate: '2026-12-02', endDate: '2026-12-01' }
  }, 400)
  const res = await request('POST', path, { workItemIds: [], targetSprintId: b.id })
  assert.equal(res.targetSprint, null)
  assert.equal((await tx.sprint.findUnique({ where: { id: b.id } })).status, 'PLANNED')
  assert.equal((await tx.sprint.findUnique({ where: { id: a.id } })).status, 'CLOSED')
})

scenario('批量创建保持输入顺序和变更日志', async ({ tx, projectId, request }) => {
  const row = { projectId, description: '一' }
  const path = 'work-items/batch-create'
  const { items } = await request('POST', path, { items: [row, { ...row, description: '二' }] }, 201)
  assert.deepEqual(items.map(i => i.description), ['一', '二'])
  assert.equal(items[1].sortOrder - items[0].sortOrder, 10)
  assert.equal(await tx.workItemLog.count({ where: { workItemId: { in: items.map(i => i.id) } } }), 2)
})

scenario('排期导入失败回滚项目、成员和迭代，重试无编号行不重复建单', async ({ tx, key, request }) => {
  const projectName = key + 'project', username = key + 'member'
  const row = { projectName, type: 'REQ', description: key, status: 'NOT_STARTED', priority: 'P1',
    ownerName: username, sprintSheetKey: 'a' }
  const payload = {
    members: [{ realName: username, username }],
    sprints: [{ sheetKey: 'a', name: key, startDate: '2026-10-01', endDate: '2026-10-12' }],
    items: [row], importId: randomUUID()
  }
  const path = 'excel/import/commit'
  await request('POST', path, { ...payload, items: [row, { ...row, sprintSheetKey: 'missing' }] }, 400)
  assert.equal(await tx.project.count({ where: { name: projectName } }), 0)
  assert.equal(await tx.user.count({ where: { username } }), 0)
  assert.equal(await tx.sprint.count({ where: { name: key } }), 0)
  const res = await request('POST', path, payload)
  assert.equal(res.summary.createdItems, 1)
  assert.equal(res.summary.createdMembers, 1)
  assert.ok(!('defaultMemberPassword' in res.summary))
  await request('POST', path, payload)
  await request('POST', path, { ...payload, conflictStrategy: 'overwrite' }, 409)
  assert.equal(await tx.workItem.count({ where: { project: { name: projectName } } }), 1)
  assert.equal(await tx.userRoleBinding.count({ where: { user: { username } } }), 1)
})

scenario('反馈拒绝跨本专题和版本，公开页过滤已有错链', async ({ tx, key, board, feedback, request }) => {
  const a = await board('a'), b = await board('b')
  const section = await tx.customerFeedbackSection.create({ data: { boardId: b.id, name: key } })
  const version = await tx.customerRelease.create({ data: {
    boardId: b.id, version: key, summary: key, releasedAt: new Date()
  } })
  const fa = await feedback(a.id, 1), fb = await feedback(b.id, 1)
  const base = 'feedback/items'
  await request('POST', base, { boardId: a.id, content: key, sectionId: section.id }, 409)
  await request('POST', base + '/batch-create', { boardId: a.id, items: [{ content: key }], sectionId: section.id }, 409)
  await request('PATCH', base + '/' + fa.id, { releaseId: version.id }, 409)
  await request('POST', base + '/batch-update', { ids: [fb.id, fa.id], data: { sectionId: section.id } }, 409)
  await request('POST', 'feedback/boards/' + b.id + '/releases', {
    version: 'next', summary: key, feedbackItemIds: [fb.id, fa.id]
  }, 409)
  await request('PATCH', 'feedback/releases/' + version.id, { feedbackItemIds: [fa.id] }, 409)
  assert.equal((await tx.customerFeedbackItem.findUnique({ where: { id: fb.id } })).sectionId, null)
  await request('PATCH', base + '/' + fb.id, { sectionId: section.id, releaseId: version.id })
  await tx.customerFeedbackItem.update({ where: { id: fa.id }, data: { sectionId: section.id, releaseId: version.id } })
  const aView = await request('GET', 'public/feedback/' + a.shareToken)
  assert.equal(aView.items[0].sectionName, null)
  assert.equal(aView.items[0].releaseVersion, null)
  const bView = await request('GET', 'public/feedback/' + b.shareToken)
  assert.deepEqual(bView.releases[0].items.map(i => i.id), [fb.id])
  await request('PATCH', base + '/' + fb.id, { sectionId: null, releaseId: null })
})

scenario('单改、批改、迭代退回和导入覆盖同步反馈并返回最新状态', async ({ tx, key, sprint, item, board, feedback, request }) => {
  const a = await sprint('a'), b = await board('b')
  const work = await item('1', { status: 'UNSCHEDULED' })
  const fb = await feedback(b.id, 1, { status: 'CONFIRMED', workItemLinks: { create: { workItemId: work.id } } })
  const status = async () => (await tx.customerFeedbackItem.findUnique({ where: { id: fb.id } })).status
  const single = await request('PATCH', 'work-items/' + work.id, { sprintId: a.id })
  assert.equal(single.item.feedbackRefs[0].status, 'SCHEDULED')
  const batch = await request('POST', 'work-items/batch-update', { ids: [work.id], data: { status: 'IN_PROGRESS' } })
  assert.equal(batch.items[0].feedbackRefs[0].status, 'IN_PROGRESS')
  await request('PATCH', 'work-items/' + work.id, { status: 'NOT_STARTED' })
  await request('DELETE', 'sprints/' + a.id + '?workItemAction=unschedule')
  assert.equal(await status(), 'CONFIRMED')
  const payload = { members: [], sprints: [], items: [{
    code: work.code, projectName: key, type: 'REQ', description: key, status: 'RELEASED', priority: 'P1'
  }] }
  const skip = await request('POST', 'excel/import/commit', payload)
  assert.equal(skip.summary.skippedItems, 1)
  assert.ok(!('defaultMemberPassword' in skip.summary))
  assert.equal(await status(), 'CONFIRMED')
  await request('POST', 'excel/import/commit', { ...payload, conflictStrategy: 'overwrite' })
  assert.equal(await status(), 'RELEASED')
  assert.equal(await tx.customerFeedbackLog.count({ where: { feedbackId: fb.id, action: 'AUTO_SYNC_STATUS' } }), 5)
})

scenario('删除需求后按剩余关联重算，保护终态、关闭联动和最后一条解绑', async ({ tx, sprint, item, board, feedback, request }) => {
  const b = await board('b')
  for (const mode of ['single', 'batch', 'sprint']) {
    const a = await sprint(mode)
    const work = await item(mode, { sprintId: a.id, status: 'IN_PROGRESS' })
    const other = await item(mode + '2')
    const links = { create: [{ workItemId: work.id }, { workItemId: other.id }] }
    const cases = [['IN_PROGRESS', true], ['DEFERRED', true], ['REJECTED', true], ['RELEASED', true], ['SCHEDULED', false]]
    const offset = { single: 0, batch: 10, sprint: 20 }[mode]
    const ids = []
    for (const [status, autoSyncStatus] of cases) {
      const row = await feedback(b.id, offset + ids.length + 1, { status, autoSyncStatus, workItemLinks: links })
      ids.push(row.id)
    }
    if (mode === 'single') await request('DELETE', 'work-items/' + work.id)
    if (mode === 'batch') await request('POST', 'work-items/batch-delete', { ids: [work.id] })
    if (mode === 'sprint') await request('DELETE', 'sprints/' + a.id + '?workItemAction=delete_items')
    const rows = await tx.customerFeedbackItem.findMany({ where: { id: { in: ids } }, orderBy: { seqNo: 'asc' } })
    assert.deepEqual(rows.map(i => i.status), ['CONFIRMED', 'DEFERRED', 'REJECTED', 'RELEASED', 'SCHEDULED'])
    await request('DELETE', 'work-items/' + other.id)
    assert.equal((await tx.customerFeedbackItem.findUnique({ where: { id: ids[0] } })).status, 'CONFIRMED')
  }
  // 仅关联一条进行中需求时，删除该唯一需求应自动回退至 CONFIRMED
  const soloSprint = await sprint('solo')
  const soloWork = await item('solo', { sprintId: soloSprint.id, status: 'IN_PROGRESS' })
  const soloFb = await feedback(b.id, 99, {
    status: 'IN_PROGRESS',
    autoSyncStatus: true,
    workItemLinks: { create: [{ workItemId: soloWork.id }] }
  })
  await request('DELETE', 'work-items/' + soloWork.id)
  assert.equal((await tx.customerFeedbackItem.findUnique({ where: { id: soloFb.id } })).status, 'CONFIRMED')
})

scenario('反馈批量导入单事务原子回滚并支持 importId 幂等重试', async ({ tx, key, board, request }) => {
  const existing = await board('dup')
  const newName = key + 'batchNew'
  await request('POST', 'feedback/import/tencent-docs/commit', {
    importId: randomUUID(),
    boards: [
      { mode: 'create', boardName: newName, conflictStrategy: 'skip', items: [], releases: [] },
      { mode: 'create', boardName: existing.name, conflictStrategy: 'skip', items: [], releases: [] }
    ]
  }, 409)
  assert.equal(await tx.customerFeedbackBoard.count({ where: { name: newName } }), 0)

  const okPayload = {
    importId: randomUUID(),
    boards: [{
      mode: 'create',
      boardName: newName,
      conflictStrategy: 'skip',
      items: [{
        sectionName: '默认', moduleName: '模块', reporterName: '客户',
        content: key + '反馈条目', reportedAt: '2026-12-10',
        type: 'REQ', priority: 'P1', status: 'PENDING'
      }],
      releases: []
    }]
  }
  const first = await request('POST', 'feedback/import/tencent-docs/commit', okPayload)
  assert.equal(first.totalBoardsCreated, 1)
  assert.equal(first.totalItemsCreated, 1)
  const replay = await request('POST', 'feedback/import/tencent-docs/commit', okPayload)
  assert.equal(replay.totalBoardsCreated, 1)
  assert.equal(await tx.customerFeedbackBoard.count({ where: { name: newName } }), 1)
})

scenario('域名支持关联多个项目、按任意关联项目筛选、清空与删除项目级联保留其余关联', async ({ tx, key, projectId, request }) => {
  const p2 = await tx.project.create({ data: { name: key + 'p2', sortOrder: 20 } })
  const p3 = await tx.project.create({ data: { name: key + 'p3', sortOrder: 30 } })
  const domainName = `${key}.example.com`

  const created = await request('POST', 'assets/domains', {
    domainName,
    projectIds: [projectId, p2.id]
  })
  assert.ok(created.id > 0)

  const byP1 = await request('GET', `assets/domains?projectId=${projectId}&keyword=${encodeURIComponent(domainName)}`)
  assert.equal(byP1.items.length, 1)
  assert.deepEqual(byP1.items[0].projectIds, [projectId, p2.id])
  assert.deepEqual(byP1.items[0].projects.map(p => p.id), [projectId, p2.id])

  const byP2 = await request('GET', `assets/domains?projectId=${p2.id}&keyword=${encodeURIComponent(domainName)}`)
  assert.equal(byP2.items.length, 1)
  assert.equal(byP2.items[0].id, created.id)

  const byP3 = await request('GET', `assets/domains?projectId=${p3.id}&keyword=${encodeURIComponent(domainName)}`)
  assert.equal(byP3.items.length, 0)

  const byProjectKeyword = await request('GET', `assets/domains?keyword=${encodeURIComponent(p2.name)}`)
  assert.ok(byProjectKeyword.items.some(d => d.id === created.id))

  await request('PATCH', `assets/domains/${created.id}`, { projectIds: [p2.id, p3.id] })
  const afterPatchP1 = await request('GET', `assets/domains?projectId=${projectId}&keyword=${encodeURIComponent(domainName)}`)
  assert.equal(afterPatchP1.items.length, 0)
  const afterPatchP3 = await request('GET', `assets/domains?projectId=${p3.id}&keyword=${encodeURIComponent(domainName)}`)
  assert.equal(afterPatchP3.items.length, 1)
  assert.deepEqual(afterPatchP3.items[0].projectIds, [p2.id, p3.id])

  // 删除其中一个关联项目后，级联清理该关联并保留剩余项目关联
  await tx.project.delete({ where: { id: p2.id } })
  const afterDeleteP2 = await request('GET', `assets/domains?keyword=${encodeURIComponent(domainName)}`)
  assert.equal(afterDeleteP2.items.length, 1)
  assert.deepEqual(afterDeleteP2.items[0].projectIds, [p3.id])
  assert.equal(afterDeleteP2.items[0].projectId, p3.id)

  // 清空关联项目
  await request('PATCH', `assets/domains/${created.id}`, { projectIds: [] })
  const afterClear = await request('GET', `assets/domains?keyword=${encodeURIComponent(domainName)}`)
  assert.equal(afterClear.items.length, 1)
  assert.deepEqual(afterClear.items[0].projectIds, [])
  assert.equal(afterClear.items[0].projectId, null)
  assert.equal(afterClear.items[0].project, null)
})

scenario('客户反馈转入迭代后可退回客户反馈池，且启动修复脚本能安全清理待办池中的历史反馈需求', async ({ tx, key, projectId, sprint, item, board, feedback, request }) => {
  const sp = await sprint('cur')
  const b = await board('fb')
  const fb1 = await feedback(b.id, 1, { status: 'CONFIRMED' })
  const fb2 = await feedback(b.id, 2, { status: 'CONFIRMED' })
  const fb3 = await feedback(b.id, 3, { status: 'CONFIRMED' })

  // 1. 客户反馈转入当前迭代，然后通过退回接口退回客户反馈池
  const converted = await request('POST', `feedback/items/${fb1.id}/convert`, {
    tasks: [{ projectId, type: 'REQ', description: key + 'fb1', priority: 'P1', sprintId: sp.id }]
  }, 201)
  const wi1 = converted.workItems[0]
  assert.equal(wi1.createdFromFeedback, true)
  assert.equal(converted.feedback.status, 'SCHEDULED')

  const returned1 = await request('POST', 'work-items/return-to-feedback', { ids: [wi1.id] })
  assert.deepEqual(returned1.deletedWorkItemIds, [wi1.id])
  assert.deepEqual(returned1.affectedFeedbackIds, [fb1.id])
  assert.equal(await tx.workItem.findUnique({ where: { id: wi1.id } }), null)
  assert.equal((await tx.customerFeedbackItem.findUnique({ where: { id: fb1.id } })).status, 'CONFIRMED')
  assert.equal(await tx.feedbackWorkItemLink.count({ where: { feedbackId: fb1.id } }), 0)

  // 2. 标准产品需求手动关联客户反馈，退回客户反馈池时保留原研发需求仅解除关联
  const stdWork = await item('std', { sprintId: sp.id, status: 'NOT_STARTED' })
  await request('POST', `feedback/items/${fb2.id}/links`, { workItemId: stdWork.id })
  assert.equal((await tx.customerFeedbackItem.findUnique({ where: { id: fb2.id } })).status, 'SCHEDULED')
  const returned2 = await request('POST', 'work-items/return-to-feedback', { ids: [stdWork.id] })
  assert.deepEqual(returned2.deletedWorkItemIds, [])
  assert.deepEqual(returned2.unlinkedWorkItemIds, [stdWork.id])
  assert.notEqual(await tx.workItem.findUnique({ where: { id: stdWork.id } }), null)
  assert.equal((await tx.customerFeedbackItem.findUnique({ where: { id: fb2.id } })).status, 'CONFIRMED')

  // 3. 模拟生产环境历史脏数据：客户反馈转入迭代后又被退回产品待办池（sprintId=null, UNSCHEDULED）
  const converted3 = await request('POST', `feedback/items/${fb3.id}/convert`, {
    tasks: [{ projectId, type: 'REQ', description: key + 'fb3', priority: 'P1', sprintId: sp.id }]
  }, 201)
  const wi3 = converted3.workItems[0]
  await request('PATCH', `work-items/${wi3.id}`, { sprintId: null })
  assert.equal((await tx.workItem.findUnique({ where: { id: wi3.id } })).status, 'UNSCHEDULED')
  assert.equal((await tx.customerFeedbackItem.findUnique({ where: { id: fb3.id } })).status, 'CONFIRMED')
  // 纯产品待办不受影响
  const pureBacklog = await item('pure', { sprintId: null, status: 'UNSCHEDULED' })

  const scoped = new Proxy(tx, {
    get(target, prop) {
      if (prop !== '$transaction') return target[prop]
      return fn => fn(tx)
    }
  })
  const repairRes = await ensureBacklogFeedbackItemsRepaired(scoped, { force: true, silent: true })
  assert.ok(repairRes.repairedWorkItemCodes.includes(wi3.code))
  assert.equal(await tx.workItem.findUnique({ where: { id: wi3.id } }), null)
  assert.notEqual(await tx.workItem.findUnique({ where: { id: pureBacklog.id } }), null)
  assert.equal(await tx.feedbackWorkItemLink.count({ where: { feedbackId: fb3.id } }), 0)
  assert.equal((await tx.customerFeedbackItem.findUnique({ where: { id: fb3.id } })).status, 'CONFIRMED')
})

scenario('工作台个人统计不受 60/24 条卡片上限影响，排除完成和归档任务', async ({ tx, user, key, projectId, sprint, item }) => {
  const owned = { ownerId: user.id, createdById: user.id }
  assert.equal((await personalOpenStats(tx, user.id, '2026-12-20')).allOpenTotal, 0)
  await tx.workItem.createMany({ data: Array.from({ length: 60 }, (_, i) => ({
    ...owned, code: key + i, projectId, description: key,
    dueDate: i < 3 ? new Date(['2026-12-20', '2026-12-22', '2026-12-23'][i]) : null
  })) })
  const risk = { ...owned, priority: 'P0', type: 'BUG', carryOverCount: 1, dueDate: new Date('2026-12-19') }
  await item('old', risk)
  const closed = await sprint('closed')
  await tx.sprint.update({ where: { id: closed.id }, data: { status: 'CLOSED' } })
  await item('closed', { ...risk, sprintId: closed.id })
  await item('done', { ...risk, status: 'RELEASED', completedAt: new Date('2026-12-19') })
  await item('released', { ...risk, status: 'RELEASED' })
  await item('created', { createdById: user.id })
  assert.deepEqual(await personalOpenStats(tx, user.id, '2026-12-20'), {
    allOpenTotal: 61, createdOpen: 62, p0Open: 1, bugOpen: 1,
    carriedOverOpen: 1, overdueOpen: 1, dueSoonOpen: 2
  })
})

scenario('个人卡片先按风险选取再限制数量，久未更新的任务不会被截断', async ({ tx, user, projectId, key, item, sprint }) => {
  const mine = { ownerId: user.id, createdById: user.id }
  await tx.workItem.createMany({ data: Array.from({ length: 65 }, (_, i) => ({
    ...mine, projectId, code: key + i, description: key, updatedAt: new Date('2026-12-20')
  })) })
  const old = { ...mine, updatedAt: new Date('2025-01-01') }
  const carried = await item('carried', { ...old, carryOverCount: 1 })
  const p0 = await item('high', { ...old, priority: 'P0' })
  const urgent = await item('urgent', { ...old, dueDate: new Date('2026-12-19') })
  const current = await sprint('active')
  const active = await item('active', { ...old, sprintId: current.id })
  for (const kind of ['owned', 'created']) {
    const cards = await personalCards(tx, user.id, current.id, '2026-12-20', kind)
    assert.equal(cards.length, kind === 'owned' ? 20 : 12)
    assert.deepEqual(cards.slice(0, 4).map(x => x.id), [active.id, urgent.id, p0.id, carried.id])
  }
  assert.equal((await personalCards(tx, user.id, null, '2026-12-20', 'owned'))[0].id, urgent.id)
})

scenario('台账、Excel、Markdown 同步组合筛选和多迭代范围，导出忽略分页', async ({ app, request, user, projectId, sprint, item }) => {
  const a = await sprint('A'), b = await sprint('B'), other = await sprint('C')
  const common = { ownerId: user.id, sprintId: a.id, status: 'IN_PROGRESS', priority: 'P0',
    type: 'BUG', moduleName: '导出', description: '核对口径', dueDate: new Date('2020-01-01'), carryOverCount: 1 }
  const first = await item('first', common)
  const second = await item('second', { ...common, sprintId: b.id, ownerId: null })
  for (const [i, change] of [{ status: 'NOT_STARTED' }, { dueDate: null }, { carryOverCount: 0 },
    { sprintId: other.id }, { priority: 'P2' }, { type: 'REQ' }, { moduleName: '' }, { description: '无关' }].entries()) {
    await item('skip' + i, { ...common, ...change })
  }
  const params = { projectIds: [projectId], sprintIds: [a.id, b.id], ownerIds: [user.id, 'unassigned'],
    statuses: ['IN_PROGRESS'], types: ['BUG'], priorities: ['P0'], moduleNames: ['导出'], keyword: '核对',
    onlyCarriedOver: true, dueState: 'overdue', month: '2026-12' }
  const query = new URLSearchParams(params).toString()
  const list = await request('GET', 'work-items?' + query)
  assert.deepEqual(list.items.map(x => x.id).sort(), [first.id, second.id].sort())
  const res = await app.inject({ method: 'GET', url: '/api/excel/export?' + query + '&page=2&pageSize=10' })
  assert.equal(res.statusCode, 200)
  const wb = new ExcelJS.Workbook()
  await wb.xlsx.load(res.rawPayload)
  const sheet = wb.worksheets[0]
  assert.equal(sheet.rowCount, 3)
  assert.deepEqual(['C2', 'C3'].map(c => sheet.getCell(c).value).sort(), [first.code, second.code].sort())
  assert.equal((await request('POST', 'excel/export-report', params)).count, 2)
  assert.equal((await request('POST', 'excel/export-report', { ...params, onlyMine: true })).count, 1)
  assert.equal((await request('POST', 'excel/export-report', { ...params, ownerIds: ['unassigned'] })).count, 1)
  assert.equal((await request('POST', 'excel/export-report', { ...params, month: '2026-11' })).count, 0)
  assert.equal((await request('POST', 'excel/export-report', { projectIds: [projectId], sprintId: a.id })).count, 8)
})

scenario('截止日双向排序跨页稳定、空值沉底，汇总和月份选项不受分页影响', async ({ tx, user, key, projectId, request }) => {
  const data = Array.from({ length: 23 }, (_, i) => ({
    projectId, description: key, code: key + '-20240201-' + i,
    dueDate: i < 12 ? new Date(i < 6 ? '2020-01-01' : '2021-02-01') : null,
    sortOrder: i % 2, ownerId: i < 8 ? user.id : null,
    status: i < 5 ? 'RELEASED' : 'INTEGRATING', carryOverCount: i % 2
  }))
  await tx.workItem.createMany({ data })
  const path = `work-items?projectIds=${projectId}&sortBy=dueDate`
  for (const dir of ['asc', 'desc']) {
    const full = await request('GET', path + '&sortDir=' + dir)
    const ordered = [...full.items].sort((a, b) => {
      if (!!a.dueDate !== !!b.dueDate) return a.dueDate ? -1 : 1
      return (a.dueDate || '').localeCompare(b.dueDate || '') * (dir === 'asc' ? 1 : -1) || a.sortOrder - b.sortOrder || a.id - b.id
    })
    assert.deepEqual(full.items, ordered)
    const pages = []
    for (let page = 1; page <= 3; page++) {
      const res = await request('GET', `${path}&sortDir=${dir}&pageSize=10&page=${page}`)
      pages.push(...res.items)
      assert.equal(res.pagination.totalPages, 3)
      assert.equal(res.summary.total, 23)
      assert.equal(res.summary.overdue, 7)
      assert.equal(res.summary.carriedOver, 11)
      assert.equal(res.summary.inProgress, 18)
      assert.equal(res.summary.byProject[0].done, 5)
      assert.equal(res.summary.byOwner.find(x => x.ownerId === null).total, 15)
      assert.equal(res.summary.byOwner.find(x => x.ownerId === user.id).done, 5)
      assert.ok(res.facets.months.includes('2024-02'))
    }
    assert.deepEqual(pages, ordered)
  }
  const pageOnly = await request('GET', path + '&page=2&pageSize=10&includeSummary=false&includeFacets=false')
  assert.equal(pageOnly.pagination.total, 23)
  assert.equal(pageOnly.items.length, 10)
  assert.ok(!('summary' in pageOnly) && !('facets' in pageOnly))
  const filtered = await request('GET', path + '&page=1&statuses=RELEASED&includeFacets=false')
  assert.equal(filtered.summary.total, 5)
  assert.ok(!('facets' in filtered))
  const empty = await request('GET', path + '&page=1&statuses=NOT_STARTED')
  assert.deepEqual(empty.items, [])
  assert.equal(empty.summary.total, 0)
  assert.equal(empty.summary.overdue, 0)
  assert.deepEqual(empty.summary.byOwner, [])
})

scenario('工作台关注反馈按完整优先级取前六，旧客户 P0 不被最近更新挤掉', async ({ tx, board, feedback, key }) => {
  const b = await board('attention')
  const top = await feedback(b.id, 1, { status: 'PENDING', source: 'PUBLIC_FORM', priority: 'P0',
    reportedAt: new Date('9999-12-31'), updatedAt: new Date('2000-01-01') })
  await tx.customerFeedbackItem.createMany({ data: Array.from({ length: 30 }, (_, i) => ({
    boardId: b.id, seqNo: i + 2, content: key, reportedAt: new Date(), status: 'PENDING', priority: 'P1'
  })) })
  const rows = await attentionFeedback(tx)
  assert.equal(rows.length, 6)
  assert.equal(rows[0].id, top.id)
  await tx.customerFeedbackBoard.update({ where: { id: b.id }, data: { isArchived: true } })
  assert.ok((await attentionFeedback(tx)).every(row => row.boardId !== b.id))
})

scenario('反馈统计保留待排期和未关联两种口径，跨页汇总不重复计算多条关联', async ({ request, board, feedback, item }) => {
  const before = await request('GET', 'feedback/summary')
  const b = await board('stats'), w1 = await item('a'), w2 = await item('b')
  await feedback(b.id, 1, { status: 'CONFIRMED', workItemLinks: { create: [w1, w2].map(w => ({ workItemId: w.id })) } })
  await feedback(b.id, 2, { status: 'CONFIRMED' })
  await feedback(b.id, 3, { status: 'REJECTED' })
  await feedback(b.id, 4, { status: 'RELEASED' })
  for (let i = 5; i <= 11; i++) await feedback(b.id, i)
  const path = `feedback/items?boardId=${b.id}&pageSize=10`
  const page = await request('GET', path + '&page=2')
  assert.equal(page.items.length, 1)
  assert.equal(page.summary.total, 11)
  assert.equal(page.summary.resolutionRate, 10)
  assert.equal(page.summary.confirmedUnlinked, 1)
  assert.equal(page.summary.confirmed, 2)
  assert.equal((await request('GET', path + '&statuses=PENDING')).summary.confirmedUnlinked, 0)
  assert.equal((await request('GET', 'feedback/summary')).confirmedUnlinkedCount, before.confirmedUnlinkedCount + 2)
})

scenario('反馈本汇总按专题聚合，归档本不进入全局统计', async ({ tx, request, board, feedback, key, item }) => {
  const before = await request('GET', 'feedback/boards')
  const b = await board('boardStats')
  const { id: sectionId } = await tx.customerFeedbackSection.create({ data: { boardId: b.id, name: key } })
  await feedback(b.id, 1, { sectionId })
  await feedback(b.id, 2, { sectionId })
  await feedback(b.id, 3, { status: 'CONFIRMED', sectionId })
  await feedback(b.id, 4, { status: 'CONFIRMED', workItemLinks: { create: { workItemId: (await item('1')).id } } })
  const active = await request('GET', 'feedback/boards')
  const row = active.items.find(x => x.id === b.id)
  assert.equal(row.stats.confirmedUnlinked, 1)
  assert.equal(row.sections[0].itemCount, 3)
  assert.equal(row.sections[0].pendingCount, 2)
  assert.equal(active.globalStats.total, before.globalStats.total + 4)
  await tx.customerFeedbackBoard.update({ where: { id: b.id }, data: { isArchived: true } })
  const archived = await request('GET', 'feedback/boards?includeArchived=true')
  assert.deepEqual(archived.globalStats, before.globalStats)
  assert.deepEqual(archived.items.find(x => x.id === b.id).stats, row.stats)
})

scenario('迭代聚合保留空迭代、未分配去重和完成率口径', async ({ request, key, sprint, item, user }) => {
  const a = await sprint('a'), b = await sprint('b')
  for (const [i, status] of ['RELEASED', 'RELEASED', 'INTEGRATING', 'NOT_STARTED'].entries()) {
    await item(String(i), { sprintId: a.id, status, ownerId: i ? user.id : null, carryOverCount: i === 1 ? 2 : 0 })
  }
  const { items } = await request('GET', 'sprints?keyword=' + key)
  assert.equal(items.find(x => x.id === b.id).stats.total, 0)
  const stats = items.find(x => x.id === a.id).stats
  assert.deepEqual([stats.total, stats.ownerCount, stats.projectCount, stats.inProgress, stats.carriedIn,
    stats.notStarted, stats.completionRate, stats.releaseRate], [4, 1, 1, 1, 1, 1, 50, 50])
})

scenario('研发分析按聚合数量计算项目、人员和状态，空迭代不产生虚假数据', async ({ request, sprint, item, user }) => {
  const a = await sprint('analysis')
  const path = 'analytics/overview?sprintId=' + a.id
  assert.equal((await request('GET', path)).kpi.total, 0)
  for (const [i, status] of ['RELEASED', 'RELEASED', 'RELEASED', 'INTEGRATING', 'PENDING_RELEASE', 'UNSCHEDULED'].entries()) {
    await item(String(i), { sprintId: a.id, status, ownerId: i < 3 ? user.id : null, carryOverCount: i < 2 ? 1 : 0 })
  }
  const result = await request('GET', path)
  assert.deepEqual(result.kpi, { total: 6, released: 3, inProgress: 1, notStarted: 1,
    pendingRelease: 1, carriedOver: 2, completionRate: 50, releaseRate: 50 })
  assert.equal(result.projectBreakdown[0].done, 3)
  assert.equal(result.memberWorkload.find(m => m.ownerId === user.id).released, 3)
  assert.equal(result.memberWorkload.find(m => m.ownerId === null).total, 3)
  assert.equal(result.statusDistribution.find(m => m.status === 'RELEASED').count, 3)
})

scenario('公开帮助目录无正文，详情按继承优先级只加载命中正文，完整模式排除其他客户', async ({ tx, key, request }) => {
  const site = suffix => tx.helpSite.create({ data: { name: key, productLine: key, customerName: suffix,
    slug: key + suffix, shareToken: key + suffix, isGeneral: suffix === 'general', description: '' } })
  const a = await site('a'), b = await site('b'), general = await site('general')
  const cat = await tx.helpDocCategory.create({ data: { name: key, slug: key } })
  const doc = (siteId, slug, content) => tx.helpDoc.create({ data: {
    siteId, slug, content, categoryId: cat.id, title: key, summary: key, status: 'PUBLISHED'
  } })
  await doc(null, key, 'global')
  await doc(general.id, key, 'general')
  await doc(a.id, key, 'own')
  await doc(b.id, key + 'hidden', 'other')
  const nav = await publicBundle(tx, a, 'nav')
  assert.ok(nav.flatDocs.every(d => d.content === ''))
  const full = await publicBundle(tx, a, 'full')
  assert.equal(full.flatDocs.find(d => d.slug === key).content, 'own')
  assert.ok(!full.flatDocs.some(d => d.siteId === b.id))
  const path = `public/help/${a.shareToken}/docs/`
  assert.equal((await request('GET', path + key)).content, 'own')
  await request('GET', path + key + 'hidden', undefined, 404)
})

scenario('模块字典在数据库精确去重，保留大小写和末尾空格', async ({ request, projectId, item }) => {
  for (const [i, moduleName] of ['', 'ERP', 'erp', 'ERP', 'ERP ', '排期', '排期'].entries()) {
    await item(String(i), { moduleName })
  }
  const { modulesByProject } = await request('GET', 'projects/modules')
  assert.deepEqual(modulesByProject[projectId].sort(), ['ERP', 'erp', 'ERP ', '排期'].sort())
})

scenario('分组批改保留完成时间差异，排序重复 ID 末次生效且缺失 ID 整批拒绝', async ({ tx, request, item, sprint }) => {
  const a = await item('a'), old = new Date('2025-01-01')
  const b = await item('b', { status: 'RELEASED', completedAt: old })
  const ids = [a.id, b.id, b.id]
  const batch = data => request('POST', 'work-items/batch-update', { ids, data })
  const moved = await batch({ sprintId: (await sprint('m')).id, dueDate: '2026-12-23' })
  assert.equal(moved.count, 2)
  assert.deepEqual(moved.items.map(x => x.status), ['NOT_STARTED', 'RELEASED'])
  const result = await batch({ status: 'RELEASED' })
  assert.ok(result.items.every(x => x.releasedAt && x.completedAt))
  assert.equal(result.items[1].completedAt, old.toISOString())
  assert.equal(await tx.workItemLog.count({ where: { workItemId: { in: ids }, action: 'BATCH_UPDATE' } }), 4)
  const reorder = (items, status) => request('POST', 'work-items/reorder', { items }, status)
  await reorder([{ id: a.id, sortOrder: 1 }, { id: b.id, sortOrder: 2 }, { id: a.id, sortOrder: 3 }])
  await reorder([{ id: b.id, sortOrder: 6 }, { id: 2147483647, sortOrder: 5 }], 404)
  const rows = await tx.workItem.findMany({ where: { id: { in: ids } }, orderBy: { id: 'asc' } })
  assert.deepEqual(rows.map(x => x.sortOrder), [3, 2])
})

scenario('批量反馈联动去重、跳过人工终态和关闭自动同步的反馈，日志与变更一致', async ({ tx, board, feedback, item, user }) => {
  const b = await board('sync')
  await tx.customerFeedbackBoard.update({ where: { id: b.id }, data: { autoReleaseOnWorkItemsDone: true } })
  const w = await item('release', { status: 'RELEASED' })
  const ids = []
  for (const [i, status] of ['CONFIRMED', 'CONFIRMED', 'IN_PROGRESS', 'DEFERRED', 'REJECTED', 'SCHEDULED'].entries()) {
    const f = await feedback(b.id, i + 1, { status, autoSyncStatus: i !== 5, workItemLinks: { create: { workItemId: w.id } } })
    ids.push(f.id)
  }
  const sync = () => syncFeedbackByIds(tx, [...ids, ids[0]], user.id, '测试')
  assert.equal(await sync(), 3)
  assert.equal(await sync(), 0)
  assert.equal(await tx.customerFeedbackLog.count({ where: { feedbackId: { in: ids }, action: 'AUTO_SYNC_STATUS' } }), 3)
  assert.equal(await tx.customerFeedbackItem.count({ where: { boardId: b.id, status: 'RELEASED', closedAt: { not: null } } }), 3)
})

scenario('资产聚合按权限裁剪，并保留临期边界、废弃及已移除排除规则', async ({ tx, user, key }) => {
  const window = { today: '2026-12-21', review: '2027-01-20', expiry: '2027-02-19' }
  const admin = { ...user, isSuperAdmin: true }
  const before = await assetSummary(tx, admin, window)
  for (const [i, date] of ['2026-12-20', '2026-12-21', window.review, window.expiry, null, '2020-01-01'].entries()) {
    const expireAt = date ? new Date(date) : null
    await tx.assetServer.create({ data: { name: key, ip: key + i, provider: key, expireAt, status: i === 5 ? 'DEPRECATED' : 'ACTIVE' } })
    await tx.assetDomain.create({ data: { domainName: key + i, expireAt, syncStatus: i === 5 ? 'REMOVED' : 'ACTIVE' } })
    await tx.assetMiniProgram.create({ data: { name: key, appId: key + i, customerName: key, annualReviewDate: expireAt } })
  }
  const after = await assetSummary(tx, admin, window)
  for (const type of ['servers', 'domains', 'miniPrograms']) {
    assert.equal(after[type].total - before[type].total, 6)
    assert.equal(after[type].expiredCount - before[type].expiredCount, type === 'miniPrograms' ? 2 : 1)
    assert.equal(after[type].expiringCount - before[type].expiringCount, type === 'miniPrograms' ? 2 : 3)
  }
  const limited = await assetSummary(tx, { permissions: ['asset:domain:view'] }, window)
  assert.deepEqual(limited.domains, after.domains)
  assert.equal(limited.servers.total, 0)
  assert.equal(limited.cloudAccounts, null)
})

scenario('域名同步批量新增、差异更新与失效确认，保留手动数据和部分成功时的历史字段', async ({ tx, key, projectId }) => {
  const account = await tx.assetCloudAccount.create({ data: { account: key, entityName: key, provider: '阿里云' } })
  const where = { cloudAccountId: account.id }
  const domain = i => `${key}-${i}.example`
  const dns = Array.from({ length: 105 }, (_, i) => ({ domainName: domain(i), domainId: String(i),
    recordCount: i, dnsServers: [], remark: null, punycode: null, versionCode: null }))
  const reg = [{ domainName: domain(0), instanceId: key, expireAt: '2027-01-01', remark: '云端' }]
  const sync = (d, r) => applyDomainSync(tx, account, d, r, [])
  assert.deepEqual(await sync(dns, reg), { created: 105, updated: 0, removed: 0 })
  await tx.assetDomain.updateMany({ where: { ...where, domainName: domain(0) }, data: { remark: '本地', projectId, isReadOnly: true } })
  await tx.assetDomain.create({ data: { ...where, domainName: domain(999), source: 'MANUAL' } })
  const changed = dns.map(d => ({ ...d, recordCount: d.recordCount + 5, versionCode: '新版本' }))
  assert.equal((await sync(changed, null)).updated, 105)
  const first = () => tx.assetDomain.findFirst({ where: { ...where, domainName: domain(0) } })
  const row = await first()
  assert.deepEqual([row.source, row.recordCount, row.remark, row.isReadOnly, row.projectId], ['BOTH', 5, '本地', true, projectId])
  assert.equal(row.expireAt.toISOString().slice(0, 10), '2027-01-01')
  assert.equal((await sync(changed, [{ ...reg[0], expireAt: '2027-02-02' }])).updated, 105)
  assert.equal((await first()).expireAt.toISOString().slice(0, 10), '2027-02-02')
  assert.equal((await sync([], null)).removed, 104)
  assert.equal((await sync([], [])).removed, 1)
  assert.equal(await tx.assetDomain.count({ where: { ...where, syncStatus: 'ACTIVE' } }), 1)
  await sync([dns[0]], [])
  assert.equal((await first()).syncStatus, 'ACTIVE')
})

scenario('快速搜索先按编号精确或前缀匹配，保留普通包含搜索及筛选、导出一致性', async ({ tx, request, key, projectId }) => {
  const prefix = 'OTH-20991231-'
  const code = prefix + '123456'
  await tx.workItem.createMany({ data: Array.from({ length: 9 }, (_, i) => ({
    code: i === 0 ? code : prefix + '90000' + i, description: '模糊测试 ' + code + ' BUG-21000101-123456', projectId
  })) })
  const lookup = (keyword, quickSearch = true) => request('GET', 'work-items?' + new URLSearchParams({ keyword, quickSearch, projectIds: projectId }))
  assert.equal((await lookup(code.toLowerCase())).items.length, 1)
  assert.equal((await lookup(prefix)).items.length, 6)
  assert.equal((await lookup('模糊测试')).items.length, 6)
  assert.equal((await lookup('BUG-21000101-123456')).items.length, 6)
  assert.equal((await lookup(code, false)).items.length, 9)
  const keyword = '编号：' + code
  assert.equal((await lookup(keyword, false)).items.length, 1)
  assert.equal((await request('POST', 'excel/export-report', { keyword, projectIds: [projectId] })).count, 1)
})

scenario('大模型多配置加密保存、唯一主配置切换、停用与受控删除均在事务内生效', async ({ tx, key }) => {
  await tx.modelConfig.deleteMany()
  await tx.systemSetting.deleteMany({ where: { key: 'model.weekly.v1' } })

  const apiKey1 = 'sk-ws-' + 'H.' + key + '1'
  const apiKey2 = 'sk-ws-' + 'H.' + key + '2'

  const first = await createModelConfig(tx, {
    name: '北京主配置',
    provider: 'bailian',
    enabled: true,
    isPrimary: true,
    model: 'qwen-plus',
    workspace: '',
    region: 'cn-beijing',
    apiKey: apiKey1
  })
  assert.equal(first.hasKey, true)
  assert.equal(first.isPrimary, true)
  assert.ok(!JSON.stringify(first).includes(apiKey1))
  const row1 = await tx.modelConfig.findUniqueOrThrow({ where: { id: first.id } })
  assert.equal(row1.primarySlot, 1)
  assert.ok(!row1.apiKeyEnc.includes(apiKey1))

  const second = await createModelConfig(tx, {
    name: '新加坡备用',
    provider: 'bailian',
    enabled: false,
    isPrimary: false,
    model: 'qwen-flash',
    workspace: 'ws-sg',
    region: 'ap-southeast-1',
    apiKey: apiKey2
  })
  assert.equal(second.isPrimary, false)
  assert.equal((await tx.modelConfig.findUniqueOrThrow({ where: { id: second.id } })).primarySlot, null)

  // 设第二套为主配置：原子切换且数据库仅有一条 primary_slot = 1
  const promoted = await setPrimaryModelConfig(tx, second.id)
  assert.equal(promoted.isPrimary, true)
  assert.equal(promoted.enabled, true)
  const primaries = await tx.modelConfig.findMany({ where: { isPrimary: true } })
  assert.deepEqual(primaries.map((p) => p.id), [second.id])
  assert.equal((await tx.modelConfig.findUniqueOrThrow({ where: { id: first.id } })).primarySlot, null)
  assert.equal((await tx.modelConfig.findUniqueOrThrow({ where: { id: second.id } })).primarySlot, 1)

  const selected = await activeConnection(tx)
  assert.equal(selected.key, apiKey2)
  assert.equal(selected.model, 'qwen-flash')

  // 数据库唯一约束 physical guard：直接并发/强制写第二条 primarySlot=1 会触发唯一索引报错
  await assert.rejects(() =>
    tx.modelConfig.update({ where: { id: first.id }, data: { isPrimary: true, primarySlot: 1 } })
  )

  // 停用主配置后回退本地规则
  await updateModelConfig(tx, second.id, { enabled: false })
  assert.equal(await activeConnection(tx), null)

  // 删非主配置再删最后一套主配置
  await deleteModelConfig(tx, first.id)
  await deleteModelConfig(tx, second.id)
  assert.equal((await listModelConfigs(tx)).items.length, 0)
})

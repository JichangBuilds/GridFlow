import assert from 'node:assert/strict'
import { test } from 'node:test'
import ExcelJS from 'exceljs'
import {
  diffDateOnlyDays,
  getWorkItemDueMeta,
  isValidDateOnly,
  isWorkItemDueSoon,
  isWorkItemOverdue
} from '@proj-manager/shared'
import { computeLifecycleTimestampPatch, toDbDateOnly } from '../src/modules/work-items/service.ts'
import {
  buildUtcDateRangeForMonth,
  buildUtcDateRangeForYear,
  buildWorkItemWhere
} from '../src/modules/work-items/query.ts'
import { carryOverSchema } from '../src/modules/sprints/carry-over.ts'
import { buildExcelExportBuffer, buildMarkdownReport } from '../src/modules/excel/exporter.ts'
import { sortMyWorkItems, sortRiskWorkItems } from '../src/modules/workbench/routes.ts'

test('isValidDateOnly 与 diffDateOnlyDays 严格校验日历日期且不受时区偏差影响', () => {
  assert.equal(isValidDateOnly('2026-12-20'), true)
  assert.equal(isValidDateOnly('2026-02-29'), false)
  assert.equal(isValidDateOnly('2026-13-01'), false)
  assert.equal(isValidDateOnly('2026/12/20'), false)
  assert.equal(isValidDateOnly(null), false)
  assert.equal(diffDateOnlyDays('2026-12-20', '2026-12-25'), 5)
  assert.equal(diffDateOnlyDays('2026-12-20', '2026-12-18'), -2)
  assert.equal(toDbDateOnly('2026-12-20')?.toISOString(), '2026-12-20T00:00:00.000Z')
  assert.equal(toDbDateOnly(null), null)
})

test('getWorkItemDueMeta 完整兼容历史已完成任务、兜底迭代结束日与各类逾期状态', () => {
  const today = '2026-12-20'

  // 历史已完成且无 dueDate：零噪音、绝不报逾期
  const legacyDone = getWorkItemDueMeta(
    { dueDate: null, completedAt: null, status: 'RELEASED', sprint: { status: 'CLOSED', endDate: '2026-11-30' } },
    today
  )
  assert.equal(legacyDone.state, 'NONE')
  assert.equal(legacyDone.source, 'NONE')
  assert.equal(legacyDone.isOverdue, false)
  assert.equal(legacyDone.label, '—')

  // 已上线有 dueDate 但无 completedAt（历史补录/导入）
  const doneNoCompletedAt = getWorkItemDueMeta(
    { dueDate: '2026-12-10', completedAt: null, status: 'RELEASED', sprint: { status: 'CLOSED', endDate: '2026-12-14' } },
    today
  )
  assert.equal(doneNoCompletedAt.state, 'DONE')
  assert.equal(doneNoCompletedAt.isOverdue, false)
  assert.equal(doneNoCompletedAt.label, '12-10')

  // 按期完成 vs 晚完成
  const onTime = getWorkItemDueMeta(
    { dueDate: '2026-12-18', completedAt: '2026-12-18T10:00:00.000Z', status: 'RELEASED' },
    today
  )
  assert.equal(onTime.state, 'DONE_ON_TIME')
  assert.equal(onTime.label, '按期完成')

  const late = getWorkItemDueMeta(
    { dueDate: '2026-12-15', completedAt: '2026-12-18T10:00:00.000Z', status: 'RELEASED' },
    today
  )
  assert.equal(late.state, 'DONE_LATE')
  assert.equal(late.label, '晚 3 天完成')
  assert.equal(late.isOverdue, false)

  // 未完成且未设 dueDate（在活跃迭代中只作为兜底提示，不报任务级逾期）
  const fallback = getWorkItemDueMeta(
    { dueDate: null, completedAt: null, status: 'IN_PROGRESS', sprint: { status: 'ACTIVE', endDate: '2026-12-18' } },
    today
  )
  assert.equal(fallback.state, 'NONE')
  assert.equal(fallback.source, 'SPRINT_END')
  assert.equal(fallback.isOverdue, false)
  assert.match(fallback.tooltip, /2026-12-18/)

  // 未完成且显式逾期 / 今日 / 即将到期 / 正常
  const overdue = getWorkItemDueMeta({ dueDate: '2026-12-17', status: 'IN_PROGRESS' }, today)
  assert.equal(overdue.state, 'OVERDUE')
  assert.equal(overdue.isOverdue, true)
  assert.equal(overdue.label, '逾期 3 天')

  const dueToday = getWorkItemDueMeta({ dueDate: '2026-12-20', status: 'NOT_STARTED' }, today)
  assert.equal(dueToday.state, 'TODAY')
  assert.equal(dueToday.isDueSoon, true)

  const soon2 = getWorkItemDueMeta({ dueDate: '2026-12-22', status: 'PENDING_RELEASE' }, today)
  assert.equal(soon2.state, 'SOON')
  assert.equal(soon2.isDueSoon, true)

  const normal = getWorkItemDueMeta({ dueDate: '2026-12-30', status: 'NOT_STARTED' }, today)
  assert.equal(normal.state, 'NORMAL')
  assert.equal(normal.isDueSoon, false)
  assert.equal(normal.label, '12-30')

  assert.equal(isWorkItemOverdue({ dueDate: '2026-12-19', status: 'IN_PROGRESS' }, today), true)
  assert.equal(isWorkItemOverdue({ dueDate: '2026-12-19', status: 'RELEASED' }, today), false)
  assert.equal(isWorkItemDueSoon({ dueDate: '2026-12-22', status: 'IN_PROGRESS' }, 2, today), true)
  assert.equal(isWorkItemDueSoon({ dueDate: '2026-12-23', status: 'IN_PROGRESS' }, 2, today), false)
})

test('computeLifecycleTimestampPatch 正确维护 completedAt 与 releasedAt', () => {
  const t1 = new Date('2026-12-20T08:00:00.000Z')
  const t2 = new Date('2026-12-21T08:00:00.000Z')

  // 新建即为已上线 / 进行中 / 待上线
  assert.deepEqual(computeLifecycleTimestampPatch(null, 'RELEASED', null, null, t1), { completedAt: t1, releasedAt: t1 })
  assert.deepEqual(computeLifecycleTimestampPatch(null, 'PENDING_RELEASE', null, null, t1), {})
  assert.deepEqual(computeLifecycleTimestampPatch(null, 'IN_PROGRESS', null, null, t1), {})

  // 未完成 -> 已上线（同时补齐 completedAt 与 releasedAt；已有 completedAt 时仅补齐 releasedAt）
  assert.deepEqual(computeLifecycleTimestampPatch('IN_PROGRESS', 'RELEASED', null, null, t1), { completedAt: t1, releasedAt: t1 })
  assert.deepEqual(computeLifecycleTimestampPatch('PENDING_RELEASE', 'RELEASED', t1, null, t2), { releasedAt: t2 })

  // 已上线退回未完成态 -> 同时清空 completedAt 与 releasedAt，便于后续重新上线准确记录上线时间
  assert.deepEqual(computeLifecycleTimestampPatch('RELEASED', 'IN_PROGRESS', t1, t2, t2), {
    completedAt: null,
    releasedAt: null
  })
  // 退回后再次上线 -> 记录新的 completedAt 与 releasedAt
  const t3 = new Date('2026-12-22T09:00:00.000Z')
  assert.deepEqual(computeLifecycleTimestampPatch('IN_PROGRESS', 'RELEASED', null, null, t3), {
    completedAt: t3,
    releasedAt: t3
  })
})

test('buildWorkItemWhere：按月/年筛选 @db.Date 使用精确 UTC 零点边界，并拦截非法枚举参数返回 400', () => {
  const mRange = buildUtcDateRangeForMonth('2026-12')
  assert.equal(mRange?.start.toISOString(), '2026-12-01T00:00:00.000Z')
  assert.equal(mRange?.end.toISOString(), '2026-12-31T00:00:00.000Z')
  assert.equal(buildUtcDateRangeForMonth('2026-02')?.end.toISOString(), '2026-02-28T00:00:00.000Z')
  assert.equal(buildUtcDateRangeForMonth('2024-02')?.end.toISOString(), '2024-02-29T00:00:00.000Z')
  assert.equal(buildUtcDateRangeForMonth('2026-13'), null)

  const yRange = buildUtcDateRangeForYear('2026')
  assert.equal(yRange?.start.toISOString(), '2026-01-01T00:00:00.000Z')
  assert.equal(yRange?.end.toISOString(), '2026-12-31T00:00:00.000Z')

  const whereMonth = buildWorkItemWhere({ month: '2026-12' }, 1)
  const monthOr = whereMonth.AND?.[0]?.OR
  assert.equal(monthOr?.[0]?.sprint?.startDate?.gte?.toISOString(), '2026-12-01T00:00:00.000Z')
  assert.equal(monthOr?.[0]?.sprint?.startDate?.lte?.toISOString(), '2026-12-31T00:00:00.000Z')

  const whereYear = buildWorkItemWhere({ year: '2026' }, 1)
  const yearOr = whereYear.AND?.[0]?.OR
  assert.equal(yearOr?.[0]?.sprint?.startDate?.gte?.toISOString(), '2026-01-01T00:00:00.000Z')
  assert.equal(yearOr?.[0]?.sprint?.startDate?.lte?.toISOString(), '2026-12-31T00:00:00.000Z')

  assert.throws(
    () => buildWorkItemWhere({ statuses: 'INVALID_STATUS' }, 1),
    (err) => err?.statusCode === 400 && err?.code === 'INVALID_QUERY_ENUM'
  )
  assert.throws(
    () => buildWorkItemWhere({ types: 'REQ,BAD_TYPE' }, 1),
    (err) => err?.statusCode === 400 && err?.code === 'INVALID_QUERY_ENUM'
  )
  assert.throws(
    () => buildWorkItemWhere({ priorities: 'P9' }, 1),
    (err) => err?.statusCode === 400 && err?.code === 'INVALID_QUERY_ENUM'
  )
})

test('carryOverSchema 默认保留原截止日期并校验合法策略', () => {
  const parsed = carryOverSchema.parse({ workItemIds: [1], targetSprintId: 2 })
  assert.equal(parsed.dueDateStrategy, 'keep')
  assert.equal(carryOverSchema.parse({ workItemIds: [1], targetSprintId: 2, dueDateStrategy: 'sync_target_end' }).dueDateStrategy, 'sync_target_end')
  assert.equal(carryOverSchema.parse({ workItemIds: [1], targetSprintId: 2, dueDateStrategy: 'clear' }).dueDateStrategy, 'clear')
  assert.equal(carryOverSchema.safeParse({ workItemIds: [1], targetSprintId: 2, dueDateStrategy: 'invalid' }).success, false)
})

test('工作台排序将已逾期与今日截止任务前置', () => {
  const base = (id, overrides = {}) => ({
    id,
    code: `REQ-${id}`,
    projectId: 1,
    moduleName: '',
    type: 'REQ',
    description: `d-${id}`,
    priority: 'P1',
    ownerId: 1,
    sprintId: 10,
    status: 'NOT_STARTED',
    carryOverCount: 0,
    dueDate: null,
    completedAt: null,
    remark: null,
    sortOrder: id,
    releaseVersion: null,
    releasedAt: null,
    createdById: 1,
    createdAt: '2026-12-10T00:00:00.000Z',
    updatedAt: '2026-12-10T00:00:00.000Z',
    ...overrides
  })
  const today = '2026-12-20'
  const mine = sortMyWorkItems(
    [
      base(1, { priority: 'P0', type: 'BUG', dueDate: null }),
      base(2, { priority: 'P2', dueDate: '2026-12-19' }),
      base(3, { priority: 'P1', dueDate: '2026-12-20' })
    ],
    10,
    today
  )
  assert.deepEqual(mine.map((i) => i.id), [2, 3, 1])

  const risk = sortRiskWorkItems(
    [
      base(1, { priority: 'P0', carryOverCount: 3 }),
      base(2, { priority: 'P1', dueDate: '2026-12-18' }),
      base(3, { priority: 'P1', dueDate: '2026-12-21' })
    ],
    today
  )
  assert.deepEqual(risk.map((i) => i.id), [2, 3, 1])
})

test('Excel 导出包含截止日期列，Markdown 报告仅给未完成设截止项打标签', async () => {
  const sampleItems = [
    {
      id: 1,
      code: 'REQ-20261220-000001',
      project: { name: '核心平台', color: '#2563eb' },
      moduleName: '登录',
      type: 'REQ',
      description: '完成截止日测试任务',
      priority: 'P1',
      owner: { realName: '张三' },
      sprint: { name: '2026-12 Sprint-2', status: 'ACTIVE', endDate: new Date('2026-12-31T00:00:00.000Z') },
      status: 'IN_PROGRESS',
      carryOverCount: 1,
      dueDate: new Date('2026-12-25T00:00:00.000Z'),
      completedAt: null,
      remark: null
    },
    {
      id: 2,
      code: 'REQ-20261110-000002',
      project: { name: '核心平台', color: '#2563eb' },
      moduleName: '历史',
      type: 'REQ',
      description: '历史完成无截止日任务',
      priority: 'P1',
      owner: { realName: '李四' },
      sprint: { name: '2026-11 Sprint-1', status: 'CLOSED', endDate: new Date('2026-11-14T00:00:00.000Z') },
      status: 'RELEASED',
      carryOverCount: 0,
      dueDate: null,
      completedAt: null,
      remark: null
    }
  ]

  const buf = await buildExcelExportBuffer(sampleItems, '测试')
  const wb = new ExcelJS.Workbook()
  await wb.xlsx.load(buf)
  const ws = wb.worksheets[0]
  assert.equal(ws.getRow(1).getCell(8).value, '截止日期')
  assert.equal(ws.getRow(2).getCell(8).value, '2026-12-25')
  assert.equal(ws.getRow(3).getCell(8).value, '')

  const md = buildMarkdownReport(sampleItems, { title: '测试周报', groupBy: 'project' })
  assert.match(md, /完成截止日测试任务.*\[结转1\]/)
  assert.match(md, /\[(截止 12-25|逾期 \d+ 天|今日截止)\]/)
  assert.doesNotMatch(md, /历史完成无截止日任务.*截止/)
})

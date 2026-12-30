import assert from 'node:assert/strict'
import { test } from 'node:test'
import Fastify from 'fastify'
import { registerErrorHandler } from '../src/lib/errors.ts'
import { buildRequestSummary } from '../src/lib/request-meta.ts'
import { weeklyRoutes } from '../src/modules/weekly/routes.ts'
import { weeklyPdf } from '../src/modules/weekly/pdf.ts'
import { buildWeekly, clean, weekMs } from '../src/modules/weekly/summary.ts'
import { checkPhrases } from '../src/modules/weekly/writer.ts'

// 单元测试绝不连接实际模型。
delete process.env.WEEKLY_AI_URL
const now = new Date('2026-12-25T08:00:00Z')
const old = new Date(now.getTime() - weekMs - 1)
const item = (id, status, patch = {}) => ({
  id,
  status,
  project: { id: 1234, name: '移动应用' },
  moduleName: '',
  description: '订单详情展示',
  createdAt: now,
  updatedAt: now,
  dueDate: null,
  releasedAt: null,
  logs: [],
  ...patch
})
const build = (rows, all = false, notes = '') => buildWeekly(rows, '12月第二次迭代', now, all, false, notes)

test('周报按工作项统计，按相同状态和交付内容归并，不把待上线当已上线', async () => {
  const rows = Array.from({ length: 117 }, (_, i) =>
    item(i + 1, i < 60 ? 'RELEASED' : i < 89 ? 'PENDING_RELEASE' : i < 94 ? 'INTEGRATING' : 'NOT_STARTED', {
      description:
        i < 60
          ? '订单列表展示'
          : i < 89
            ? (i === 60 ? '鸿蒙端' : 'APP') + '对接原生微信支付/支付宝支付'
            : '页面适配'
    })
  )
  const r = await build(rows)
  assert.deepEqual(r.header, {
    date: '2026-12-25',
    sprint: '12月第二次迭代',
    total: 117,
    released: 60,
    pending: 29,
    active: 5,
    filtered: false
  })
  assert.equal(r.progress[0].group, '移动应用')
  assert.equal(r.progress[0].ids.length, 94)
  assert.match(r.progress[0].text, /APP及鸿蒙端原生微信、支付宝支付.*待上线/)
  assert.equal(r.plan[0].ids.length, 57)
  assert.doesNotMatch(r.plan[0].text, /订单列表展示/)
})

test('周报统计包含较早工作，剔除仅改备注的进展，跨年计划保留明确节点', async () => {
  const rows = [
    item(1, 'RELEASED', { releasedAt: old, createdAt: old }),
    item(2, 'IN_PROGRESS', { createdAt: old, logs: [{ action: 'UPDATE', fieldName: '备注' }] }),
    item(3, 'NOT_STARTED', { createdAt: old, updatedAt: old, dueDate: new Date('2027-01-03') }),
    item(4, 'NOT_STARTED', { dueDate: new Date('2027-01-04') }),
    item(5, 'PENDING_RELEASE', { dueDate: old }),
    item(6, 'RELEASED', { releasedAt: new Date(now.getTime() - weekMs) })
  ]
  const r = await build(rows)
  assert.equal(r.header.released, 2)
  assert.deepEqual(r.progress[0].ids, [6, 5])
  assert.deepEqual(r.plan[0].ids, [5, 2, 3])
  assert.match(r.plan[0].text, /【0103】/)
  assert.doesNotMatch(r.plan[0].text, /0104|1218|逾期/)
  assert.equal((await build(rows, true)).progress[0].ids.length, 4)
})

test('周报支持按项目与自定义映射归类，内部补充和需求去掉附件占位及敏感信息', async (t) => {
  process.env.WEEKLY_PROJECT_GROUPS = JSON.stringify({
    90: ['核心产品线', '客户A'],
    91: ['数据服务', '中台']
  })
  t.after(() => {
    delete process.env.WEEKLY_PROJECT_GROUPS
  })
  const desc = '工单统计 [附图1张]（@测试） https://example.com 授权码：demo'
  const r = await build(
    [
      item(1, 'RELEASED', { project: { name: '项目A', id: 90 }, description: desc }),
      item(2, 'RELEASED', { project: { name: '数据中台', id: 91 }, description: desc }),
      item(3, 'RELEASED', { project: { name: '平台建设', id: 92 }, moduleName: '帮助中心', description: desc })
    ],
    false,
    '演示环境已更新'
  )
  assert.deepEqual(
    r.progress.map((b) => [b.group, b.label]),
    [
      ['重点事项', ''],
      ['平台建设', '帮助中心'],
      ['数据服务', '中台'],
      ['核心产品线', '客户A']
    ]
  )
  assert.equal(clean(desc), '工单统计')
  assert.doesNotMatch(JSON.stringify(r), /demo|@测试|example.com|附图/)
})

test('模型返回不匹配的来源、虚构的状态或数字时回退', async (t) => {
  const groups = [{ entries: [{ id: 1, text: '设备查询', module: '' }] }]
  for (const bad of [
    { ids: [2], subject: '设备查询' },
    { ids: [1], subject: '设备已上线' },
    { ids: [1], subject: '新增12项' }
  ]) {
    assert.equal(checkPhrases({ groups: [{ index: 0, ...bad }] }, groups, []).phrases.size, 0)
  }
  process.env.WEEKLY_AI_URL = 'http://localhost/mock'
  process.env.WEEKLY_AI_MODEL = 'mock'
  t.after(() => {
    delete process.env.WEEKLY_AI_URL
  })
  const model = t.mock.method(globalThis, 'fetch', async (_, init) => {
    const request = JSON.parse(init.body)
    assert.doesNotMatch(request.messages[1].content, /demo-secret/)
    return Response.json({
      choices: [
        {
          message: { content: JSON.stringify({ groups: [{ index: 0, ids: [1], subject: '订单详情优化' }] }) }
        }
      ]
    })
  })
  const rows = [item(1, 'PENDING_RELEASE', { description: '订单详情调整 密码：demo-secret' })]
  const r = await build(rows)
  assert.equal(r.mode, 'ai')
  assert.equal(r.progress[0].text, '订单详情优化待上线')
  model.mock.mockImplementation(async () => new Response('', { status: 503 }))
  assert.equal((await build(rows)).mode, 'fallback')
})

test('周报接口要求导出权限，拒绝跨用户复用或篡改统计，不记录正文', async (t) => {
  const app = Fastify()
  t.after(() => app.close())
  registerErrorHandler(app)
  let user = 8
  app.decorate('requirePermission', (code) => {
    assert.equal(code, 'weekly:export')
    return async (req) => {
      req.user = { id: user }
    }
  })
  await weeklyRoutes(app, {
    systemSetting: { findUnique: async () => null },
    sprint: { findUnique: () => ({ name: '2026-12 Sprint-2' }) },
    workItem: {
      findMany: ({ where }) => {
        assert.deepEqual(where.AND, [{ sprintId: 1 }])
        return [item(1, 'IN_PROGRESS')]
      }
    },
    $transaction: async (ops) => Promise.all(ops)
  })
  const post = (path, payload) => app.inject({ url: '/api/weekly/' + path, method: 'POST', payload })
  assert.equal((await post('draft', { sprintId: 'all' })).statusCode, 400)
  const r = await post('draft', { sprintId: 1, range: 'all' })
  assert.equal(r.statusCode, 200)
  const d = r.json()
  assert.equal(d.header.sprint, '12月第二次迭代')
  const pdf = await post('pdf', d)
  assert.equal(pdf.statusCode, 200)
  assert.equal(pdf.headers['content-type'], 'application/pdf')
  assert.equal(pdf.rawPayload.subarray(0, 5).toString(), '%PDF-')
  assert.match(pdf.rawPayload.toString('latin1'), /\/Subtype \/Type0/)
  assert.equal(pdf.rawPayload.toString('latin1').match(/\/Type \/Page\b/g)?.length, 2)
  user = 9
  assert.equal((await post('pdf', d)).json().code, 'STALE_REPORT')
  user = 8
  d.header.total++
  assert.equal((await post('pdf', d)).json().code, 'STALE_REPORT')
  for (const path of ['pdf', 'draft']) {
    const out = buildRequestSummary({
      method: 'POST',
      routeOptions: { url: '/api/weekly/' + path },
      body: { extra: 'private-text' },
      isMultipart: () => false
    })
    assert.doesNotMatch(out, /private-text/)
  }
})

test('周报长列表分页，超长单段明确提示分行，空栏目仍保留两页', async () => {
  const header = {
    date: '2026-12-25',
    sprint: '12月第二次迭代',
    total: 1,
    released: 1,
    active: 0,
    pending: 0
  }
  const report = (text) =>
    weeklyPdf({ header, progress: [{ group: '核心平台', label: '模块', text }], plan: [] })
  const pageCount = (pdf) => pdf.toString('latin1').match(/\/Type \/Page\b/g)?.length
  assert.equal(pageCount(await report('')), 2)
  assert.ok(pageCount(await report('测试工作项【1228】\n'.repeat(86))) > 2)
  await assert.rejects(report('测试'.repeat(2400)), { code: 'LONG_PARAGRAPH', statusCode: 400 })
})

test('同一功能跨端进展合并，计划保留各自的到期日和来源，不发送负责人', async () => {
  const r = await build([
    item(1, 'PENDING_RELEASE', {
      description: '甲某 APP原生微信支付',
      owner: { realName: '甲某' },
      dueDate: new Date('2026-12-28')
    }),
    item(2, 'PENDING_RELEASE', { description: '鸿蒙端原生微信支付', dueDate: new Date('2026-12-29') })
  ])
  assert.equal(r.progress[0].text, 'APP及鸿蒙端原生微信支付待上线')
  assert.doesNotMatch(JSON.stringify(r), /甲某/)
  assert.match(r.plan[0].text, /APP端原生微信支付上线【1228】.*鸿蒙端原生微信支付上线【1229】/s)
})

const withModel = (rows, notes = '') =>
  buildWeekly(rows, '测试迭代', now, false, false, notes, async () => ({
    url: 'https://example.invalid',
    model: 'mock',
    bailian: true
  }))
const reply = (groups, notes = []) =>
  Response.json({ choices: [{ message: { content: JSON.stringify({ groups, notes }) } }] })

test('单组超长、来源错误、补充事项格式错误均不影响其他有效摘要', async (t) => {
  t.mock.method(globalThis, 'fetch', async () =>
    reply(
      [
        { index: 0, ids: [1], subject: '摘要'.repeat(39) },
        { index: '1', ids: ['2'], subject: '订单详情优化' },
        { index: 2, ids: [99], subject: '错误来源' }
      ],
      [null]
    )
  )
  const report = await withModel(
    [
      item(1, 'RELEASED', {
        project: { name: '平台建设', id: 1 },
        moduleName: '通用优化',
        description: '最新帮助中心手册构建补充，放最新的业务截图，在梳理帮助中心手册的过程中开始理解业务'
      }),
      item(2, 'PENDING_RELEASE'),
      item(3, 'IN_PROGRESS')
    ],
    '内部协同演示'
  )
  assert.equal(report.mode, 'fallback')
  assert.deepEqual(report.review, {
    total: 3,
    accepted: 1,
    reasons: ['摘要超过 76 字', '来源编号与原始需求不一致'],
    notesKept: 1
  })
  assert.equal(report.progress[0].text, '内部协同演示')
  assert.match(report.progress[1].text, /操作手册更新及业务截图补充已上线/)
  assert.match(report.progress[2].text, /订单详情优化待上线/)
  assert.match(report.plan[0].text, /跟进订单详情优化上线/)
  assert.equal(report.plan[0].review.length, 1)
  assert.doesNotMatch(JSON.stringify(report), /错误来源/)
})

test('大迭代按组拆分，单批服务失败保留另一批，计划复用进展，提示不泄露响应内容', async (t) => {
  const sent = []
  t.mock.method(globalThis, 'fetch', async (_, init) => {
    const { groups, notes } = JSON.parse(JSON.parse(init.body).messages[1].content)
    sent.push(...notes)
    if (notes.length) return new Response('private-data', { status: 429 })
    return reply(
      groups.map(({ index, entries }) => ({
        index,
        ids: entries.map((e) => e.id),
        subject: '详情页展示优化'
      }))
    )
  })
  const rows = Array.from({ length: 142 }, (_, i) =>
    item(i + 1, 'PENDING_RELEASE', {
      project: { id: (i % 20) + 1, name: '项目' + (i % 20) }
    })
  )
  const report = await withModel(rows, '补充事项')
  assert.equal(report.header.total, 142)
  assert.equal(report.review.total, 20)
  assert.equal(report.review.accepted, 10)
  assert.match(report.review.reasons[0], /429/)
  assert.doesNotMatch(JSON.stringify(report), /private-data/)
  assert.deepEqual(sent, ['补充事项'])
  for (const blocks of [report.progress, report.plan]) {
    assert.equal(blocks.filter((b) => b.text.includes('详情页展示优化')).length, 10)
    assert.equal(blocks.flatMap((b) => b.ids).length, 142)
  }
})

test('区分模型鉴权、输出截断、格式异常和网络故障，不返回凭据或原始错误', async (t) => {
  const mock = t.mock.method(globalThis, 'fetch')
  for (const [response, pattern] of [
    [() => new Response('sensitive', { status: 401 }), /401/],
    [
      () => Response.json({ choices: [{ finish_reason: 'length', message: { content: 'sensitive' } }] }),
      /长度上限/
    ],
    [() => new Response('sensitive'), /格式/],
    [
      () => {
        throw new Error('sensitive')
      },
      /连接模型服务失败/
    ]
  ]) {
    mock.mock.mockImplementation(response)
    const report = await withModel([item(1, 'RELEASED')])
    assert.equal(report.review.accepted, 0)
    assert.match(report.review.reasons[0], pattern)
    assert.doesNotMatch(JSON.stringify(report), /sensitive/)
  }
})

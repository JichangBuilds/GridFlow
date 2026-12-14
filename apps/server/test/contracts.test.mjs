import assert from 'node:assert/strict'
import { test } from 'node:test'
import Fastify from 'fastify'
import { buildRequestSummary } from '../src/lib/request-meta.ts'
import { deriveFeedbackStatusFromWorkItems } from '../src/modules/feedback/sync.ts'
import { registerAuthPlugin } from '../src/plugins/auth.ts'
import { registerErrorHandler } from '../src/lib/errors.ts'
import { markUserLoggedInToday } from '../src/lib/login-session.ts'

test('日志摘要递归隐藏访问码、Webhook 与令牌，配置只记录修改字段', () => {
  const meta = { method: 'PATCH', isMultipart: () => false }
  const secrets = { sharePasscode: 'mock-value', dingtalkWebhook: 'mock-value', token: 'mock-value' }
  const entry = buildRequestSummary({ ...meta, body: { items: [secrets], status: 'ACTIVE' } })
  assert.doesNotMatch(entry, /mock-value/)
  assert.match(entry, /ACTIVE/)
  const config = buildRequestSummary({
    ...meta, params: { id: '7' }, routeOptions: { url: '/api/feedback/boards/:id' },
    body: { ...secrets, name: 'mock-name' }
  })
  assert.doesNotMatch(config, /mock-value|mock-name/)
  assert.match(config, /sharePasscode/)
  assert.match(config, /"7"/)
})

test('反馈状态保留无关联、已排期、待上线和自动发布规则', () => {
  const derive = (status, sprintId = null, release = false) =>
    deriveFeedbackStatusFromWorkItems([{ status, sprintId }], release)
  assert.equal(deriveFeedbackStatusFromWorkItems([], true), null)
  assert.equal(derive('UNSCHEDULED'), 'CONFIRMED')
  assert.equal(derive('NOT_STARTED', 1), 'SCHEDULED')
  assert.equal(derive('PENDING_RELEASE'), 'COMPLETED')
  assert.equal(derive('RELEASED'), 'COMPLETED')
  assert.equal(derive('RELEASED', 1, true), 'RELEASED')
})

test('鉴权区分令牌失效、停用、权限不足、数据库故障与未知异常', async t => {
  const app = Fastify()
  t.after(() => app.close())
  registerErrorHandler(app)
  markUserLoggedInToday(2)
  await registerAuthPlugin(app, async id => {
    if (id <= 2) return { id, roles: [], permissions: [], isActive: id === 2, username: 'demo' }
    const err = new Error('private-message')
    if (id === 3) err.code = 'P2024'
    throw err
  })
  app.get('/check', { preHandler: app.requirePermission('sprint:manage') }, async () => ({ ok: true }))
  const check = id => app.inject({
    url: '/check',
    headers: { authorization: 'Bearer ' + (id ? app.jwt.sign({ id }) : 'invalid') }
  })
  for (const [id, status] of [[0, 401], [1, 401], [2, 403], [3, 503], [4, 500]]) {
    const response = await check(id)
    assert.equal(response.statusCode, status)
    assert.doesNotMatch(response.body, /private-message/)
    if (status >= 500) {
      assert.ok(response.json().requestId)
      assert.ok(response.json().code)
    }
  }
})

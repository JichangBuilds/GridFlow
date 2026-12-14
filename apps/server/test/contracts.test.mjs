import assert from 'node:assert/strict'
import { test } from 'node:test'
import Fastify from 'fastify'
import { buildRequestSummary } from '../src/lib/request-meta.ts'
import { resolveOperationMeta } from '../src/modules/system/operation-catalog.ts'
import { deriveFeedbackStatusFromWorkItems } from '../src/modules/feedback/sync.ts'
import { registerAuthPlugin } from '../src/plugins/auth.ts'
import { HttpError, registerErrorHandler } from '../src/lib/errors.ts'
import { markUserLoggedInToday } from '../src/lib/login-session.ts'
import {
  buildImportReceiptKey,
  IMPORT_RECEIPT_PREFIX,
  LEGACY_EXCEL_IMPORT_PREFIX,
  runWithImportReceipt
} from '../src/lib/idempotency.ts'
import { purgeExpiredLogs } from '../src/lib/log-retention.ts'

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

  for (const url of [
    '/api/storage/obs/test',
    '/api/feedback/import/tencent-docs/commit',
    '/api/assets/excel/import/commit',
    '/api/assets/servers/:id/logs/credential'
  ]) {
    const out = buildRequestSummary({
      method: 'POST',
      isMultipart: () => false,
      routeOptions: { url },
      body: { accessKeyId: 'AK-RAW-VALUE', boards: [{ content: 'secret-doc' }], sshPassword: 'pw' }
    })
    assert.doesNotMatch(out, /AK-RAW-VALUE|secret-doc|pw/)
    assert.match(out, /"fields"/)
  }

  assert.deepEqual(resolveOperationMeta('PUT', '/api/assets/servers/:id/logs/credential'), {
    module: '资源台账',
    action: '保存服务器个人 SSH 凭据'
  })
  assert.deepEqual(resolveOperationMeta('POST', '/api/assets/servers/:id/logs/tail'), {
    module: '资源台账',
    action: '查看服务器在线日志'
  })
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

test('导入幂等执行器通过 INSERT IGNORE + FOR UPDATE 复用回执并拦截篡改载荷', async () => {
  const store = new Map()
  const mockTx = {
    async $executeRaw(_strings, key) {
      if (!store.has(key)) store.set(key, '')
      return 1
    },
    async $queryRaw(_strings, key) {
      return store.has(key) ? [{ value: store.get(key) }] : []
    },
    systemSetting: {
      async update({ where, data }) {
        store.set(where.key, data.value)
        return { key: where.key, value: data.value }
      }
    }
  }

  let runCount = 0
  const payload = { items: [{ code: 'REQ-1' }] }
  const first = await runWithImportReceipt(mockTx, {
    scope: 'excel',
    userId: 7,
    importId: 'batch-1',
    payload,
    run: async () => ({ createdItems: ++runCount })
  })
  assert.deepEqual(first, { createdItems: 1 })
  assert.equal(runCount, 1)

  const replay = await runWithImportReceipt(mockTx, {
    scope: 'excel',
    userId: 7,
    importId: 'batch-1',
    payload,
    run: async () => ({ createdItems: ++runCount })
  })
  assert.deepEqual(replay, { createdItems: 1 })
  assert.equal(runCount, 1)

  await assert.rejects(
    () =>
      runWithImportReceipt(mockTx, {
        scope: 'excel',
        userId: 7,
        importId: 'batch-1',
        payload: { items: [{ code: 'REQ-2' }] },
        run: async () => ({ createdItems: ++runCount })
      }),
    err => err instanceof HttpError && err.statusCode === 409 && err.code === 'IMPORT_CHANGED'
  )
  assert.equal(runCount, 1)

  const bypass = await runWithImportReceipt(mockTx, {
    scope: 'excel',
    userId: 7,
    importId: null,
    payload,
    run: async () => ({ createdItems: ++runCount })
  })
  assert.deepEqual(bypass, { createdItems: 2 })
  assert.ok(store.has(buildImportReceiptKey('excel', 7, 'batch-1')))
})

test('日志清理任务同时清理过期登录/操作日志与新旧前缀导入幂等回执', async () => {
  const captured = {}
  const mockDb = {
    loginLog: {
      async deleteMany(args) {
        captured.login = args
        return { count: 2 }
      }
    },
    operationLog: {
      async deleteMany(args) {
        captured.operation = args
        return { count: 5 }
      }
    },
    systemSetting: {
      async deleteMany(args) {
        captured.receipt = args
        return { count: 3 }
      }
    }
  }

  const res = await purgeExpiredLogs(90, mockDb, 7)
  assert.equal(res.login, 2)
  assert.equal(res.operation, 5)
  assert.equal(res.importReceipts, 3)
  assert.deepEqual(captured.receipt.where.OR, [
    { key: { startsWith: IMPORT_RECEIPT_PREFIX } },
    { key: { startsWith: LEGACY_EXCEL_IMPORT_PREFIX } }
  ])
  assert.ok(captured.receipt.where.updatedAt.lt instanceof Date)
})

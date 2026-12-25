import assert from 'node:assert/strict'
import { test } from 'node:test'
import Fastify from 'fastify'
import { registerErrorHandler } from '../src/lib/errors.ts'
import { registerAuthPlugin } from '../src/plugins/auth.ts'
import { feedbackRoutes } from '../src/modules/feedback/routes.ts'
import {
  defaultPublicRateLimiter,
  PUBLIC_PASSCODE_MAX_FAILURES,
  SlidingWindowRateLimiter,
  verifyPublicSharePasscode
} from '../src/modules/feedback/public-passcode.ts'

test('verifyPublicSharePasscode：错误次数达到上限后返回 rate_limited，空头访问与正确刷新不耗失败配额', () => {
  let clock = 1_700_000_000_000
  const limiter = new SlidingWindowRateLimiter({ now: () => clock })

  // GET 首次无头访问不消耗失败配额
  for (let i = 0; i < 30; i++) {
    assert.equal(
      verifyPublicSharePasscode({
        expectedPasscode: 'Secret99',
        providedPasscode: '',
        ip: '10.0.0.1',
        token: 'tok-abc',
        countMissingAsFailure: false,
        limiter
      }),
      'missing'
    )
  }

  // 正确访问码反复刷新不消耗失败配额
  for (let i = 0; i < 30; i++) {
    assert.equal(
      verifyPublicSharePasscode({
        expectedPasscode: 'Secret99',
        providedPasscode: 'Secret99',
        ip: '10.0.0.1',
        token: 'tok-abc',
        countMissingAsFailure: false,
        limiter
      }),
      'ok'
    )
  }

  // 连续 20 次错误后锁定，即使第 21 次猜对也会被 429 拦截
  for (let i = 0; i < PUBLIC_PASSCODE_MAX_FAILURES; i++) {
    assert.equal(
      verifyPublicSharePasscode({
        expectedPasscode: 'Secret99',
        providedPasscode: `wrong-${i}`,
        ip: '10.0.0.1',
        token: 'tok-abc',
        countMissingAsFailure: false,
        limiter
      }),
      'invalid'
    )
  }

  assert.equal(
    verifyPublicSharePasscode({
      expectedPasscode: 'Secret99',
      providedPasscode: 'Secret99',
      ip: '10.0.0.1',
      token: 'tok-abc',
      countMissingAsFailure: true,
      limiter
    }),
    'rate_limited'
  )

  // 10 分钟窗口过期后自动恢复
  clock += 10 * 60 * 1000 + 1
  assert.equal(
    verifyPublicSharePasscode({
      expectedPasscode: 'Secret99',
      providedPasscode: 'Secret99',
      ip: '10.0.0.1',
      token: 'tok-abc',
      countMissingAsFailure: false,
      limiter
    }),
    'ok'
  )
})

test('公网反馈 GET /verify /submit 共享同一访问码防暴破桶，无法通过 X-Share-Passcode 绕过限流', async () => {
  defaultPublicRateLimiter.reset()
  const shareToken = 'a1b2c3d4e5f6a1b2c3d4e5f6'
  const fakeBoard = {
    id: 1,
    name: '测试医院',
    code: 'TEST',
    color: '#2563eb',
    shareToken,
    shareEnabled: true,
    sharePasscode: 'Pass2026',
    allowPublicSubmit: true,
    isArchived: false,
    defaultProjectId: null,
    sections: []
  }

  const fakePrisma = {
    customerFeedbackBoard: {
      findFirst: async ({ where }) =>
        where?.shareToken === shareToken ? fakeBoard : null
    },
    customerFeedbackItem: {
      findMany: async () => []
    },
    customerRelease: {
      findMany: async () => []
    }
  }

  const app = Fastify()
  registerErrorHandler(app)
  await registerAuthPlugin(app, async () => null)
  await feedbackRoutes(app, fakePrisma, async () => false)

  // 1. 不带访问码头首次打开页面返回 requiresPasscode=true，不计入失败次数
  const promptRes = await app.inject({
    method: 'GET',
    url: `/api/public/feedback/${shareToken}`
  })
  assert.equal(promptRes.statusCode, 200)
  assert.equal(promptRes.json().requiresPasscode, true)

  // 2. 在 GET 头试错 10 次 + 在 /verify 试错 5 次 + 在 /submit 头试错 5 次 = 共 20 次失败
  for (let i = 0; i < 10; i++) {
    const r = await app.inject({
      method: 'GET',
      url: `/api/public/feedback/${shareToken}`,
      headers: { 'x-share-passcode': `guess-${i}` }
    })
    assert.equal(r.statusCode, 200)
    assert.equal(r.json().requiresPasscode, true)
  }
  for (let i = 0; i < 5; i++) {
    const r = await app.inject({
      method: 'POST',
      url: `/api/public/feedback/${shareToken}/verify`,
      payload: { passcode: `verify-wrong-${i}` }
    })
    assert.equal(r.statusCode, 403)
  }
  for (let i = 0; i < 5; i++) {
    const r = await app.inject({
      method: 'POST',
      url: `/api/public/feedback/${shareToken}/submit`,
      headers: { 'x-share-passcode': `submit-wrong-${i}` },
      payload: {}
    })
    assert.equal(r.statusCode, 403)
  }

  // 3. 第 21 次无论走 GET、/verify 还是 /submit，哪怕带上正确访问码也全部被 429 拦截
  const blockedGet = await app.inject({
    method: 'GET',
    url: `/api/public/feedback/${shareToken}`,
    headers: { 'x-share-passcode': 'Pass2026' }
  })
  assert.equal(blockedGet.statusCode, 429)

  const blockedVerify = await app.inject({
    method: 'POST',
    url: `/api/public/feedback/${shareToken}/verify`,
    payload: { passcode: 'Pass2026' }
  })
  assert.equal(blockedVerify.statusCode, 429)

  const blockedSubmit = await app.inject({
    method: 'POST',
    url: `/api/public/feedback/${shareToken}/submit`,
    headers: { 'x-share-passcode': 'Pass2026' },
    payload: {}
  })
  assert.equal(blockedSubmit.statusCode, 429)

  defaultPublicRateLimiter.reset()
  await app.close()
})

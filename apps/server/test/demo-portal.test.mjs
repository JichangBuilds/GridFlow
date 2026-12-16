import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  expandPermissionDependencies,
  isValidPermissionCode
} from '../../../packages/shared/dist/index.js'
import {
  DEMO_UNLOCK_COOKIE,
  hashDemoAccessCode,
  parseCookieHeader,
  serializeDemoCookie,
  signDemoUnlockToken,
  verifyDemoAccessCode,
  verifyDemoUnlockToken
} from '../src/modules/demo-portal/crypto.ts'
import {
  DEFAULT_DEMO_COMPANY_PROFILE,
  parseCompanyProfile,
  parseSubLinks,
  parseValuePoints
} from '../src/modules/demo-portal/bootstrap.ts'
import { buildRequestSummary } from '../src/lib/request-meta.ts'

test('demo-portal scrypt 口令哈希与校验', () => {
  const hash = hashDemoAccessCode('gridflow-demo-2026')
  assert.ok(hash.startsWith('scrypt$'))
  assert.equal(hash.split('$').length, 3)
  assert.equal(verifyDemoAccessCode('gridflow-demo-2026', hash), true)
  assert.equal(verifyDemoAccessCode('wrong-code', hash), false)
  assert.equal(verifyDemoAccessCode('', hash), false)
  assert.equal(verifyDemoAccessCode('gridflow-demo-2026', 'invalid-hash'), false)
})

test('demo-portal 解锁会话 Token 签发、验签与篡改/过期拦截', () => {
  const token = signDemoUnlockToken(3600)
  const payload = verifyDemoUnlockToken(token)
  assert.ok(payload)
  assert.equal(payload.scope, 'unlock')
  assert.ok(payload.exp > payload.iat)

  // 篡改签名必须失败
  const tampered = `${token.slice(0, -1)}${token.endsWith('a') ? 'b' : 'a'}`
  assert.equal(verifyDemoUnlockToken(tampered), null)

  // 已过期 token 必须失败
  const expired = signDemoUnlockToken(-10)
  assert.equal(verifyDemoUnlockToken(expired), null)
})

test('demo-portal Cookie 解析与序列化规范', () => {
  const header = serializeDemoCookie(DEMO_UNLOCK_COOKIE, 'abc.def', {
    maxAge: 604800,
    secure: true
  })
  assert.ok(header.includes(`${DEMO_UNLOCK_COOKIE}=abc.def`))
  assert.ok(header.includes('HttpOnly'))
  assert.ok(header.includes('SameSite=Lax'))
  assert.ok(header.includes('Secure'))
  assert.ok(header.includes('Max-Age=604800'))

  const parsed = parseCookieHeader(`foo=1; ${DEMO_UNLOCK_COOKIE}=abc.def; bar=2`)
  assert.equal(parsed[DEMO_UNLOCK_COOKIE], 'abc.def')
  assert.equal(parsed.foo, '1')
  assert.deepEqual(parseCookieHeader(undefined), {})
})

test('demo-portal JSON 字段解析具备容错能力', () => {
  const fallback = parseCompanyProfile('not-json')
  assert.equal(fallback.name, DEFAULT_DEMO_COMPANY_PROFILE.name)

  const custom = parseCompanyProfile(
    JSON.stringify({ name: '测试公司', qualifications: ['资质A', '  '], brochureUrl: 'https://a/b.pdf' })
  )
  assert.equal(custom.name, '测试公司')
  assert.deepEqual(custom.qualifications, ['资质A'])
  assert.equal(custom.brochureUrl, 'https://a/b.pdf')

  assert.deepEqual(parseValuePoints('bad'), [])
  assert.deepEqual(parseValuePoints(JSON.stringify([{ head: '标题', sub: '说明' }, { head: '', sub: '' }])), [
    { head: '标题', sub: '说明' }
  ])
  assert.deepEqual(parseSubLinks('bad'), [])
})

test('demo-portal 权限码与依赖链注册完整', () => {
  assert.equal(isValidPermissionCode('demo:portal:view'), true)
  assert.equal(isValidPermissionCode('demo:portal:manage'), true)
  const expanded = expandPermissionDependencies(['demo:portal:manage'])
  assert.ok(expanded.includes('demo:portal:view'))
  assert.ok(expanded.includes('demo:portal:manage'))
})

test('操作日志摘要不记录演示密码、口令与 Webhook 明文', () => {
  const fakeReq = {
    method: 'PUT',
    params: { code: 'core-app' },
    routeOptions: { url: '/api/demo-portal/security' },
    isMultipart: () => false,
    body: {
      newAccessCode: 'SuperSecretCode123',
      alertWebhookUrl: 'https://oapi.dingtalk.com/robot/send?access_token=secret'
    }
  }
  const summary = buildRequestSummary(fakeReq)
  assert.ok(summary)
  assert.ok(!summary.includes('SuperSecretCode123'))
  assert.ok(!summary.includes('access_token=secret'))
})

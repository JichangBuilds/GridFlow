import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import { test } from 'node:test'
import Fastify from 'fastify'
import {
  expandPermissionDependencies,
  isValidPermissionCode
} from '../../../packages/shared/dist/index.js'
import { env } from '../src/config/env.ts'
import { encryptAssetSecret } from '../src/lib/crypto.ts'
import {
  DEMO_UNLOCK_COOKIE,
  deriveDemoAccessCodeFingerprint,
  hashDemoAccessCode,
  parseCookieHeader,
  serializeDemoCookie,
  signDemoUnlockToken,
  verifyDemoAccessCode,
  verifyDemoUnlockToken
} from '../src/modules/demo-portal/crypto.ts'
import {
  DEFAULT_DEMO_COMPANY_PROFILE,
  DEMO_SETTING_KEYS,
  parseCompanyProfile,
  parseSubLinks,
  parseValuePoints
} from '../src/modules/demo-portal/bootstrap.ts'
import { demoPortalRoutes, resetDemoUnlockRateLimit } from '../src/modules/demo-portal/routes.ts'
import { invalidateRemoteCredentialCache, maskDemoSecret } from '../src/modules/demo-portal/credential-sync.ts'
import { buildRequestSummary } from '../src/lib/request-meta.ts'
import { buildDemoPrefillUrl } from '../../web/src/utils/demo-prefill.ts'

test('demo-portal scrypt 口令哈希与校验', () => {
  const hash = hashDemoAccessCode('gridflow-demo-2026')
  assert.ok(hash.startsWith('scrypt$'))
  assert.equal(hash.split('$').length, 3)
  assert.equal(verifyDemoAccessCode('gridflow-demo-2026', hash), true)
  assert.equal(verifyDemoAccessCode('wrong-code', hash), false)
  assert.equal(verifyDemoAccessCode('', hash), false)
  assert.equal(verifyDemoAccessCode('gridflow-demo-2026', 'invalid-hash'), false)
})

test('demo-portal 解锁会话 Token 签发、验签、口令指纹绑定与旧格式拦截', () => {
  const hashV1 = hashDemoAccessCode('old-pass-2026')
  const hashV2 = hashDemoAccessCode('new-pass-2026')
  const token = signDemoUnlockToken(hashV1, 3600)
  const payload = verifyDemoUnlockToken(token, hashV1)
  assert.ok(payload)
  assert.equal(payload.scope, 'unlock')
  assert.equal(payload.cv, deriveDemoAccessCodeFingerprint(hashV1))
  assert.ok(payload.exp > payload.iat)

  // 口令变更后，旧 token 必须立即失效
  assert.equal(verifyDemoUnlockToken(token, hashV2), null)

  // 篡改签名必须失败
  const tampered = `${token.slice(0, -1)}${token.endsWith('a') ? 'b' : 'a'}`
  assert.equal(verifyDemoUnlockToken(tampered, hashV1), null)

  // 已过期 token 必须失败
  const expired = signDemoUnlockToken(hashV1, -10)
  assert.equal(verifyDemoUnlockToken(expired, hashV1), null)

  // 缺失 cv 指纹的旧版合法签名 token 也必须被拒绝
  const signingKey = crypto
    .createHash('sha256')
    .update(`${env.JWT_SECRET}:demo-portal-unlock-v1`, 'utf8')
    .digest()
  const now = Math.floor(Date.now() / 1000)
  const legacyBody = Buffer.from(
    JSON.stringify({ scope: 'unlock', iat: now, exp: now + 3600 }),
    'utf8'
  ).toString('base64url')
  const legacySig = crypto.createHmac('sha256', signingKey).update(legacyBody, 'utf8').digest('base64url')
  const legacyToken = `${legacyBody}.${legacySig}`
  assert.equal(verifyDemoUnlockToken(legacyToken, hashV1), null)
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

test('操作日志摘要不记录演示密码、口令、授权码与 Webhook 明文', () => {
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

  const testCredReq = {
    method: 'POST',
    params: {},
    routeOptions: { url: '/api/demo-portal/credential/test' },
    isMultipart: () => false,
    body: {
      credentialApiUrl: 'https://demo.example.com/server/admin-api/system/user-password-reset/open/credential',
      credentialAuthCode: 'demo_SuperSecretAuthCodeValue123456'
    }
  }
  const credSummary = buildRequestSummary(testCredReq)
  assert.ok(credSummary)
  assert.ok(!credSummary.includes('demo_SuperSecretAuthCodeValue123456'))
})

test('P2-7: 管理员修改演示门户访问口令后，旧解锁 Cookie 立即失效且不再泄露凭据', async () => {
  resetDemoUnlockRateLimit()
  const settings = new Map([
    [DEMO_SETTING_KEYS.ACCESS_CODE_HASH, hashDemoAccessCode('old-code-8888')],
    [DEMO_SETTING_KEYS.COMPANY_PROFILE, JSON.stringify(DEFAULT_DEMO_COMPANY_PROFILE)]
  ])
  const encryptedPwd = encryptAssetSecret('DemoPass!2026')
  const products = [
    {
      id: 1,
      code: 'core-app',
      theme: 'light',
      indexLabel: '01',
      audience: '企业',
      productName: '核心平台演示',
      thesis: '简介',
      valuePointsJson: '[]',
      pcUrl: 'https://demo.example.com',
      pcEntryUrl: 'https://demo.example.com/login',
      subLinksJson: '[]',
      tenantName: '演示租户',
      demoUsername: 'demo_admin',
      demoPasswordEnc: encryptedPwd,
      miniappName: '',
      miniappDesc: '',
      miniappQrUrl: '',
      sortOrder: 1,
      isEnabled: true,
      createdAt: new Date(),
      updatedAt: new Date()
    }
  ]

  const mockPrisma = {
    demoPortalProduct: {
      findMany: async () => products
    },
    demoPortalAuditLog: {
      create: async () => ({ id: 1 })
    },
    systemSetting: {
      findUnique: async ({ where }) => {
        const val = settings.get(where.key)
        return val !== undefined ? { key: where.key, value: val } : null
      },
      upsert: async ({ where, update, create }) => {
        const nextVal = settings.has(where.key) ? update.value : create.value
        settings.set(where.key, nextVal)
        return { key: where.key, value: nextVal }
      }
    }
  }

  const app = Fastify()
  app.decorate('requirePermission', () => async (req) => {
    req.user = { id: 1, username: 'admin', realName: '管理员', role: 'ADMIN' }
  })
  await demoPortalRoutes(app, mockPrisma, {
    getHealthSnapshot: async () => ({})
  })

  try {
    // 1) 使用旧口令解锁并获取 Cookie
    const unlockOld = await app.inject({
      method: 'POST',
      url: '/api/public/demo/unlock',
      payload: { code: 'old-code-8888' }
    })
    assert.equal(unlockOld.statusCode, 200)
    const oldSetCookie = String(unlockOld.headers['set-cookie'] || '')
    const oldCookiePair = oldSetCookie.split(';')[0]
    assert.ok(oldCookiePair.startsWith(`${DEMO_UNLOCK_COOKIE}=`))

    // 2) 携带旧 Cookie 可正常读取凭据
    const portalBefore = await app.inject({
      method: 'GET',
      url: '/api/public/demo/portal',
      headers: { cookie: oldCookiePair }
    })
    assert.equal(portalBefore.statusCode, 200)
    assert.equal(portalBefore.json().unlocked, true)
    assert.equal(portalBefore.json().products[0].demoUsername, 'demo_admin')
    assert.equal(portalBefore.json().products[0].demoPassword, 'DemoPass!2026')

    // 3) 管理员修改访问口令
    const updateSec = await app.inject({
      method: 'PUT',
      url: '/api/demo-portal/security',
      payload: { newAccessCode: 'new-code-9999' }
    })
    assert.equal(updateSec.statusCode, 200)

    // 4) 再次携带旧 Cookie 请求公开门户 -> 立即失效、不返回凭据且清理旧 Cookie
    const portalAfterRotate = await app.inject({
      method: 'GET',
      url: '/api/public/demo/portal',
      headers: { cookie: oldCookiePair }
    })
    assert.equal(portalAfterRotate.statusCode, 200)
    assert.equal(portalAfterRotate.json().unlocked, false)
    assert.equal(portalAfterRotate.json().products[0].demoUsername, undefined)
    assert.equal(portalAfterRotate.json().products[0].demoPassword, undefined)
    assert.ok(String(portalAfterRotate.headers['set-cookie'] || '').includes('Max-Age=0'))

    // 5) 使用新口令重新解锁 -> 恢复正常读取凭据
    const unlockNew = await app.inject({
      method: 'POST',
      url: '/api/public/demo/unlock',
      payload: { code: 'new-code-9999' }
    })
    assert.equal(unlockNew.statusCode, 200)
    const newCookiePair = String(unlockNew.headers['set-cookie'] || '').split(';')[0]
    const portalWithNew = await app.inject({
      method: 'GET',
      url: '/api/public/demo/portal',
      headers: { cookie: newCookiePair }
    })
    assert.equal(portalWithNew.statusCode, 200)
    assert.equal(portalWithNew.json().unlocked, true)
    assert.equal(portalWithNew.json().products[0].demoUsername, 'demo_admin')
    assert.equal(portalWithNew.json().products[0].demoPassword, 'DemoPass!2026')
  } finally {
    await app.close()
  }
})

test('REMOTE_API 动态同步：未解锁不触发远端拉取，解锁后自动拉取最新周期密码并支持短缓存与强制刷新', async () => {
  resetDemoUnlockRateLimit()
  invalidateRemoteCredentialCache()

  const settings = new Map([
    [DEMO_SETTING_KEYS.ACCESS_CODE_HASH, hashDemoAccessCode('demo-sync-2026')],
    [DEMO_SETTING_KEYS.COMPANY_PROFILE, JSON.stringify(DEFAULT_DEMO_COMPANY_PROFILE)]
  ])
  const encryptedAuthCode = encryptAssetSecret('demo_valid_auth_code_1234567890')
  const products = [
    {
      id: 1,
      code: 'core-app',
      theme: 'light',
      indexLabel: '01',
      audience: '企业',
      productName: '核心平台演示',
      thesis: '简介',
      valuePointsJson: '[]',
      pcUrl: 'https://demo.example.com',
      pcEntryUrl: 'https://demo.example.com/index',
      subLinksJson: '[]',
      tenantName: '默认租户',
      demoUsername: '',
      demoPasswordEnc: '',
      credentialMode: 'REMOTE_API',
      credentialApiUrl: 'https://demo.example.com/server/admin-api/system/user-password-reset/open/credential',
      credentialAuthCodeEnc: encryptedAuthCode,
      credentialCacheTtlSec: 60,
      miniappName: '',
      miniappDesc: '',
      miniappQrUrl: '',
      sortOrder: 1,
      isEnabled: true,
      createdAt: new Date(),
      updatedAt: new Date()
    }
  ]

  let fetchCalls = 0
  const mockPrisma = {
    demoPortalProduct: {
      findMany: async () => products,
      findUnique: async ({ where }) => products.find((p) => p.code === where.code) || null
    },
    demoPortalAuditLog: {
      create: async () => ({ id: 1 })
    },
    systemSetting: {
      findUnique: async ({ where }) => {
        const val = settings.get(where.key)
        return val !== undefined ? { key: where.key, value: val } : null
      }
    }
  }

  const app = Fastify()
  app.decorate('requirePermission', () => async (req) => {
    req.user = { id: 1, username: 'admin', realName: '管理员', role: 'ADMIN' }
  })
  await demoPortalRoutes(app, mockPrisma, {
    getHealthSnapshot: async () => ({}),
    fetchRemoteCredential: async ({ authCode }) => {
      fetchCalls += 1
      assert.equal(authCode, 'demo_valid_auth_code_1234567890')
      return {
        credential: {
          tenantId: 174,
          tenantName: '示例演示租户',
          username: 'demo_user',
          nickname: '演示账号',
          password: `CyclePass#${fetchCalls}AbCd`,
          passwordVersion: fetchCalls,
          lastResetTime: '2026-12-24 10:00:00',
          nextResetTime: '2026-12-31 10:00:00'
        },
        latencyMs: 18
      }
    }
  })

  try {
    // 1) 未解锁请求公开门户 -> 绝不调用远端接口，不泄露账号密码
    const lockedRes = await app.inject({ method: 'GET', url: '/api/public/demo/portal' })
    assert.equal(lockedRes.statusCode, 200)
    assert.equal(fetchCalls, 0)
    assert.equal(lockedRes.json().products[0].credentialMode, 'REMOTE_API')
    assert.equal(lockedRes.json().products[0].credentialsConfigured, true)
    assert.equal(lockedRes.json().products[0].demoPassword, undefined)

    // 2) 解锁后拉取 -> 调用远端 1 次并覆盖租户/账号/密码
    const unlock = await app.inject({
      method: 'POST',
      url: '/api/public/demo/unlock',
      payload: { code: 'demo-sync-2026' }
    })
    assert.equal(unlock.statusCode, 200)
    const cookiePair = String(unlock.headers['set-cookie'] || '').split(';')[0]

    const first = await app.inject({
      method: 'GET',
      url: '/api/public/demo/portal',
      headers: { cookie: cookiePair }
    })
    assert.equal(first.statusCode, 200)
    assert.equal(fetchCalls, 1)
    assert.equal(first.json().products[0].tenantName, '示例演示租户')
    assert.equal(first.json().products[0].demoUsername, 'demo_user')
    assert.equal(first.json().products[0].demoPassword, 'CyclePass#1AbCd')
    assert.equal(first.json().products[0].nextResetTime, '2026-12-31 10:00:00')

    // 3) 短缓存窗口内重复访问 -> 命中缓存不再打远端
    const cached = await app.inject({
      method: 'GET',
      url: '/api/public/demo/portal',
      headers: { cookie: cookiePair }
    })
    assert.equal(cached.statusCode, 200)
    assert.equal(fetchCalls, 1)
    assert.equal(cached.json().products[0].demoPassword, 'CyclePass#1AbCd')

    // 4) 带 refresh=1 -> 穿透缓存实时拉最新密码
    const refreshed = await app.inject({
      method: 'GET',
      url: '/api/public/demo/portal?refresh=1',
      headers: { cookie: cookiePair }
    })
    assert.equal(refreshed.statusCode, 200)
    assert.equal(fetchCalls, 2)
    assert.equal(refreshed.json().products[0].demoPassword, 'CyclePass#2AbCd')

    // 5) 后台联调测试接口复用已保存授权码，返回掩码密码
    const testRes = await app.inject({
      method: 'POST',
      url: '/api/demo-portal/credential/test',
      payload: {
        productCode: 'core-app',
        credentialApiUrl: 'https://demo.example.com/server/admin-api/system/user-password-reset/open/credential'
      }
    })
    assert.equal(testRes.statusCode, 200)
    assert.equal(testRes.json().tenantName, '示例演示租户')
    assert.equal(testRes.json().username, 'demo_user')
    assert.equal(testRes.json().passwordMasked, maskDemoSecret('CyclePass#3AbCd'))
  } finally {
    invalidateRemoteCredentialCache()
    await app.close()
  }
})

test('演示门户前端链接预填：支持中文租户与特殊字符密码、同源子入口带参、异域与大屏跳过', () => {
  const now = 1766578000000
  const creds = {
    tenantName: '示例演示租户',
    username: 'demo_user',
    password: 'Abc#2026!@$%中文Pass'
  }
  const baseUrls = ['https://demo.example.com', 'https://demo.example.com/index']

  // 1) 主入口与同源子入口自动拼接 #demo-prefill=
  const mainUrl = buildDemoPrefillUrl('https://demo.example.com/index', creds, baseUrls, now)
  assert.ok(mainUrl.startsWith('https://demo.example.com/index#demo-prefill='))
  const subUrl = buildDemoPrefillUrl(
    'https://demo.example.com/ai/assistant',
    creds,
    baseUrls,
    now
  )
  assert.ok(subUrl.startsWith('https://demo.example.com/ai/assistant#demo-prefill='))

  // 解码核对 UTF-8 中文与特殊字符完整性
  const encoded = new URL(mainUrl).hash.replace(/^#demo-prefill=/, '')
  const decoded = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8'))
  assert.equal(decoded.t, '示例演示租户')
  assert.equal(decoded.u, 'demo_user')
  assert.equal(decoded.p, 'Abc#2026!@$%中文Pass')
  assert.equal(decoded.ts, now)

  // 2) 异域第三方链接（智慧物联）绝不带凭据
  const thirdParty = 'https://iot.other-example.com/#/assetModule/assetManagement'
  assert.equal(buildDemoPrefillUrl(thirdParty, creds, baseUrls, now), thirdParty)

  // 3) 免登录大屏路由跳过预填
  const screenUrl = 'https://demo.example.com/device-monitor-screen?tenantId=174'
  assert.equal(buildDemoPrefillUrl(screenUrl, creds, baseUrls, now), screenUrl)

  // 4) 缺少账号或密码时不改写链接
  assert.equal(
    buildDemoPrefillUrl('https://demo.example.com/index', { tenantName: '演示', username: 'u', password: '' }, baseUrls, now),
    'https://demo.example.com/index'
  )
})

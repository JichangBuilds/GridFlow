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
  parseDemoDocUploadMaxMb,
  parseSubLinks,
  parseValuePoints
} from '../src/modules/demo-portal/bootstrap.ts'
import {
  buildDemoDocDownloadFilename,
  isValidDemoDocObsKey,
  resetDemoDocDownloadRateLimit
} from '../src/modules/demo-portal/documents.ts'
import { validateAndDetectDemoDoc } from '../src/modules/storage/obs-demo-docs.ts'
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
      tenantName: '',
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

    // 2) 解锁后拉取 -> 调用远端 1 次获取最新账号/密码，不自动回填/暴露远端租户名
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
    assert.equal(first.json().products[0].tenantName, '')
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

test('演示门户前端链接预填：仅携带账号密码与时间戳（不带租户）、同源子入口带参、异域与大屏跳过', () => {
  const now = 1766578000000
  const creds = {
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

  // 解码核对 UTF-8 特殊字符完整性，且不包含租户字段 t
  const encoded = new URL(mainUrl).hash.replace(/^#demo-prefill=/, '')
  const decoded = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8'))
  assert.equal('t' in decoded, false)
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
    buildDemoPrefillUrl('https://demo.example.com/index', { username: 'u', password: '' }, baseUrls, now),
    'https://demo.example.com/index'
  )
})

test('产品文档格式魔数校验（支持文档与图片、拒绝视频与伪造文件）、动态大小上限与安全路径防线', () => {
  const pngBuf = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d])
  const pdfBuf = Buffer.from('%PDF-1.7\n1 0 obj\n<<>>\nendobj\n', 'utf8')
  const zipBuf = Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x14, 0x00, 0x00, 0x00])

  // 支持图片、PDF、PPTX
  const pngValidated = validateAndDetectDemoDoc(pngBuf, '架构宣传图.png', 10 * 1024 * 1024)
  assert.equal(pngValidated.ext, 'png')
  assert.equal(pngValidated.mime, 'image/png')
  assert.equal(pngValidated.suggestedTitle, '架构宣传图')

  const pptxValidated = validateAndDetectDemoDoc(zipBuf, '核心产线产品介绍v3.pptx', 10 * 1024 * 1024)
  assert.equal(pptxValidated.ext, 'pptx')
  assert.equal(pptxValidated.suggestedTitle, '核心产线产品介绍v3')

  const pdfValidated = validateAndDetectDemoDoc(pdfBuf, '产品方案书.pdf', 10 * 1024 * 1024)
  assert.equal(pdfValidated.ext, 'pdf')

  // 拒绝视频文件
  assert.throws(
    () => validateAndDetectDemoDoc(Buffer.from('00000018ftypmp42'), '宣传片.mp4', 10 * 1024 * 1024),
    (err) => err?.code === 'UNSUPPORTED_FILE_TYPE'
  )

  // 拒绝伪造后缀图片
  assert.throws(
    () => validateAndDetectDemoDoc(Buffer.from('not-a-real-png-binary'), 'fake.png', 10 * 1024 * 1024),
    (err) => err?.code === 'INVALID_FILE_CONTENT'
  )

  // 拒绝超过动态上限
  assert.throws(
    () => validateAndDetectDemoDoc(pdfBuf, 'oversize.pdf', 8),
    (err) => err?.statusCode === 413 && err?.code === 'FILE_TOO_LARGE'
  )

  // 下载文件名自动拼接自定义标题 + 原后缀，不重复拼接
  assert.equal(buildDemoDocDownloadFilename('核心产线产品介绍 PPT', 'pptx'), '核心产线产品介绍 PPT.pptx')
  assert.equal(buildDemoDocDownloadFilename('宣传手册.PDF', 'pdf'), '宣传手册.PDF')
  assert.equal(buildDemoDocDownloadFilename('  /危险\\名:称*  ', 'docx'), '危险 名 称.docx')

  // 动态上限解析范围保护 [1, 500]，非法值回退默认 100
  assert.equal(parseDemoDocUploadMaxMb(undefined), 100)
  assert.equal(parseDemoDocUploadMaxMb('abc'), 100)
  assert.equal(parseDemoDocUploadMaxMb('0'), 1)
  assert.equal(parseDemoDocUploadMaxMb('999'), 500)
  assert.equal(parseDemoDocUploadMaxMb('200'), 200)

  // OBS Key 越权防线：仅允许 demo-portal/docs/ 目录，禁止 internal-notes 与路径穿越
  assert.equal(
    isValidDemoDocObsKey('feedback/demo-portal/docs/202612/doc-20261230-120000-aabbccddeeff.pptx'),
    true
  )
  assert.equal(isValidDemoDocObsKey('feedback/internal-notes/demo-portal/docs/202612/doc-1.pdf'), false)
  assert.equal(isValidDemoDocObsKey('feedback/attachments/202612/file.pdf'), false)
  assert.equal(isValidDemoDocObsKey('feedback/demo-portal/docs/202612/../doc-1.pdf'), false)
})

test('产品文档口令保护全链路：未解锁隐藏与 401 拦截、解锁后按自定义名下载/预览、停用产品 404 及上限动态可调', async () => {
  resetDemoUnlockRateLimit()
  resetDemoDocDownloadRateLimit()

  const settings = new Map([
    [DEMO_SETTING_KEYS.ACCESS_CODE_HASH, hashDemoAccessCode('docs-pass-2026')],
    [DEMO_SETTING_KEYS.COMPANY_PROFILE, JSON.stringify(DEFAULT_DEMO_COMPANY_PROFILE)],
    [DEMO_SETTING_KEYS.DOC_UPLOAD_MAX_MB, '100']
  ])

  const products = [
    {
      id: 1,
      code: 'hospital',
      theme: 'light',
      indexLabel: '01',
      audience: '企业团队',
      productName: '核心业务系统',
      thesis: '简介',
      valuePointsJson: '[]',
      pcUrl: 'https://hospital.example.com',
      pcEntryUrl: 'https://hospital.example.com/index',
      subLinksJson: '[]',
      tenantName: '',
      demoUsername: 'demo',
      demoPasswordEnc: encryptAssetSecret('Pass123'),
      credentialMode: 'STATIC',
      credentialApiUrl: '',
      credentialAuthCodeEnc: '',
      credentialCacheTtlSec: 60,
      miniappName: '',
      miniappDesc: '',
      miniappQrUrl: '',
      sortOrder: 10,
      isEnabled: true,
      createdAt: new Date(),
      updatedAt: new Date()
    },
    {
      id: 2,
      code: 'disabled_line',
      theme: 'tint',
      indexLabel: '02',
      audience: '停用测试',
      productName: '已停用产线',
      thesis: '',
      valuePointsJson: '[]',
      pcUrl: 'https://disabled.example.com',
      pcEntryUrl: 'https://disabled.example.com',
      subLinksJson: '[]',
      tenantName: '',
      demoUsername: '',
      demoPasswordEnc: '',
      credentialMode: 'STATIC',
      credentialApiUrl: '',
      credentialAuthCodeEnc: '',
      credentialCacheTtlSec: 60,
      miniappName: '',
      miniappDesc: '',
      miniappQrUrl: '',
      sortOrder: 20,
      isEnabled: false,
      createdAt: new Date(),
      updatedAt: new Date()
    }
  ]

  let nextDocId = 100
  const docs = [
    {
      id: 99,
      productId: 2,
      title: '停用产线绝密PPT',
      fileName: 'secret.pptx',
      fileExt: 'pptx',
      fileSize: 128,
      contentType: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
      obsConfigId: 1,
      obsKey: 'feedback/demo-portal/docs/202612/doc-20261230-100000-001122334455.pptx',
      sortOrder: 0,
      createdAt: new Date(),
      updatedAt: new Date()
    }
  ]

  const fakeStorage = new Map([
    [
      'feedback/demo-portal/docs/202612/doc-20261230-110000-aabbccddeeff.pptx',
      Buffer.from('FAKE_PPTX_BINARY_CONTENT')
    ],
    [
      'feedback/demo-portal/docs/202612/doc-20261230-110001-112233445566.pdf',
      Buffer.from('%PDF-1.7\nFAKE_PDF_CONTENT')
    ],
    [
      'feedback/demo-portal/docs/202612/doc-20261230-100000-001122334455.pptx',
      Buffer.from('DISABLED_PRODUCT_DOC')
    ]
  ])

  const docRepo = {
    findMany: async ({ where } = {}) =>
      docs
        .filter((d) => (!where?.productId ? true : d.productId === where.productId))
        .sort((a, b) => a.sortOrder - b.sortOrder || a.id - b.id),
    findUnique: async ({ where, include } = {}) => {
      const found = docs.find((d) => d.id === where.id)
      if (!found) return null
      if (include?.product) {
        const prod = products.find((p) => p.id === found.productId) || null
        return { ...found, product: prod }
      }
      return found
    },
    create: async ({ data }) => {
      const row = {
        id: nextDocId++,
        ...data,
        createdAt: new Date(),
        updatedAt: new Date()
      }
      docs.push(row)
      return row
    },
    update: async ({ where, data }) => {
      const idx = docs.findIndex((d) => d.id === where.id)
      docs[idx] = { ...docs[idx], ...data, updatedAt: new Date() }
      return docs[idx]
    },
    deleteMany: async ({ where }) => {
      const removeIds = new Set(where?.id?.in || [])
      let count = 0
      for (let i = docs.length - 1; i >= 0; i--) {
        if (docs[i].productId === where.productId && removeIds.has(docs[i].id)) {
          docs.splice(i, 1)
          count += 1
        }
      }
      return { count }
    }
  }

  const mockPrisma = {
    demoPortalProduct: {
      findMany: async ({ where } = {}) =>
        products
          .filter((p) => (where?.isEnabled === undefined ? true : p.isEnabled === where.isEnabled))
          .map((p) => ({
            ...p,
            documents: docs
              .filter((d) => d.productId === p.id)
              .sort((a, b) => a.sortOrder - b.sortOrder || a.id - b.id)
          })),
      findUnique: async ({ where }) => products.find((p) => p.code === where.code) || null
    },
    demoPortalProductDoc: docRepo,
    demoPortalHealthLog: { findMany: async () => [] },
    demoPortalAuditLog: {
      findMany: async () => [],
      create: async () => ({ id: 1 })
    },
    systemSetting: {
      findUnique: async ({ where }) => {
        const val = settings.get(where.key)
        return val !== undefined ? { key: where.key, value: val } : null
      },
      findMany: async ({ where }) => {
        const keys = where?.key?.in || []
        return keys
          .filter((k) => settings.has(k))
          .map((k) => ({ key: k, value: settings.get(k) }))
      },
      upsert: async ({ where, update, create }) => {
        const nextVal = settings.has(where.key) ? update.value : create.value
        settings.set(where.key, nextVal)
        return { key: where.key, value: nextVal }
      }
    },
    $transaction: async (fn) => fn({ demoPortalProductDoc: docRepo })
  }

  const app = Fastify()
  app.decorate('requirePermission', () => async (req) => {
    req.user = { id: 1, username: 'admin', realName: '管理员', role: 'ADMIN' }
  })
  await demoPortalRoutes(app, mockPrisma, {
    getHealthSnapshot: async () => ({}),
    readDemoDoc: async (_cid, obsKey) => {
      const buf = fakeStorage.get(obsKey)
      if (!buf) throw new Error('NOT_FOUND')
      return { buffer: buf, contentType: 'application/octet-stream', etag: '"etag-1"' }
    }
  })

  try {
    // 1) 后台保存该产线的 2 份自定义命名产品文档
    const saveRes = await app.inject({
      method: 'PUT',
      url: '/api/demo-portal/products/hospital/documents',
      payload: {
        documents: [
          {
            title: '核心产线产品介绍 PPT',
            fileName: 'final_v3.pptx',
            fileExt: 'pptx',
            fileSize: 24,
            contentType: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
            obsConfigId: 1,
            obsKey: 'feedback/demo-portal/docs/202612/doc-20261230-110000-aabbccddeeff.pptx'
          },
          {
            title: '企业版落地方案书',
            fileName: 'solution.pdf',
            fileExt: 'pdf',
            fileSize: 25,
            contentType: 'application/pdf',
            obsConfigId: 1,
            obsKey: 'feedback/demo-portal/docs/202612/doc-20261230-110001-112233445566.pdf'
          }
        ]
      }
    })
    assert.equal(saveRes.statusCode, 200)
    const savedDocs = saveRes.json().documents
    assert.equal(savedDocs.length, 2)
    const pptDocId = savedDocs[0].id
    const pdfDocId = savedDocs[1].id

    // 2) 后台动态调整文档上传上限为 200MB，bootstrap 立刻反映最新上限
    const secRes = await app.inject({
      method: 'PUT',
      url: '/api/demo-portal/security',
      payload: { docUploadMaxMb: 200 }
    })
    assert.equal(secRes.statusCode, 200)
    const bootRes = await app.inject({ method: 'GET', url: '/api/demo-portal/bootstrap' })
    assert.equal(bootRes.statusCode, 200)
    assert.equal(bootRes.json().security.docUploadMaxMb, 200)

    // 3) 未解锁访问公开门户：仅返回 documentCount=2，绝不暴露 documents 详情与链接
    const lockedPortal = await app.inject({ method: 'GET', url: '/api/public/demo/portal' })
    assert.equal(lockedPortal.statusCode, 200)
    assert.equal(lockedPortal.json().unlocked, false)
    assert.equal(lockedPortal.json().products[0].documentCount, 2)
    assert.equal(lockedPortal.json().products[0].documents, undefined)

    // 4) 未解锁直接下载公开文档接口 -> 强制 401 拦截
    const lockedDl = await app.inject({
      method: 'GET',
      url: `/api/public/demo/docs/${pptDocId}/download`
    })
    assert.equal(lockedDl.statusCode, 401)
    assert.equal(lockedDl.json().code, 'DEMO_UNLOCK_REQUIRED')

    // 5) 口令解锁后访问公开门户 -> 返回排序后的产品资料列表（PDF 带 previewUrl，PPTX 不带）
    const unlock = await app.inject({
      method: 'POST',
      url: '/api/public/demo/unlock',
      payload: { code: 'docs-pass-2026' }
    })
    assert.equal(unlock.statusCode, 200)
    const cookiePair = String(unlock.headers['set-cookie'] || '').split(';')[0]

    const unlockedPortal = await app.inject({
      method: 'GET',
      url: '/api/public/demo/portal',
      headers: { cookie: cookiePair }
    })
    assert.equal(unlockedPortal.statusCode, 200)
    const pubDocs = unlockedPortal.json().products[0].documents
    assert.equal(pubDocs.length, 2)
    assert.equal(pubDocs[0].title, '核心产线产品介绍 PPT')
    assert.equal(pubDocs[0].previewUrl, null)
    assert.equal(pubDocs[1].title, '企业版落地方案书')
    assert.equal(pubDocs[1].previewUrl, `/api/public/demo/docs/${pdfDocId}/download?preview=1`)

    // 6) 解锁后下载 PPTX -> 200，下载名自动采用自定义文档名 + .pptx，且带 nosniff/no-store
    const dlPpt = await app.inject({
      method: 'GET',
      url: `/api/public/demo/docs/${pptDocId}/download`,
      headers: { cookie: cookiePair }
    })
    assert.equal(dlPpt.statusCode, 200)
    assert.equal(dlPpt.body, 'FAKE_PPTX_BINARY_CONTENT')
    assert.equal(dlPpt.headers['x-content-type-options'], 'nosniff')
    assert.equal(dlPpt.headers['cache-control'], 'private, no-store')
    const pptDisp = String(dlPpt.headers['content-disposition'] || '')
    assert.ok(pptDisp.startsWith('attachment;'))
    assert.ok(pptDisp.includes(encodeURIComponent('核心产线产品介绍 PPT.pptx')))

    // 7) 解锁后预览 PDF -> inline 模式
    const previewPdf = await app.inject({
      method: 'GET',
      url: `/api/public/demo/docs/${pdfDocId}/download?preview=1`,
      headers: { cookie: cookiePair }
    })
    assert.equal(previewPdf.statusCode, 200)
    assert.ok(String(previewPdf.headers['content-disposition'] || '').startsWith('inline;'))

    // 8) 停用产线的文档在公开下载入口即使解锁也返回 404，但管理端接口允许下载
    const disabledPublicDl = await app.inject({
      method: 'GET',
      url: '/api/public/demo/docs/99/download',
      headers: { cookie: cookiePair }
    })
    assert.equal(disabledPublicDl.statusCode, 404)

    const disabledAdminDl = await app.inject({
      method: 'GET',
      url: '/api/demo-portal/docs/99/download'
    })
    assert.equal(disabledAdminDl.statusCode, 200)
    assert.equal(disabledAdminDl.body, 'DISABLED_PRODUCT_DOC')

    // 9) 管理员重置口令后，旧解锁 Cookie 立刻无法下载文档
    await app.inject({
      method: 'PUT',
      url: '/api/demo-portal/security',
      payload: { newAccessCode: 'rotated-pass-9999' }
    })
    const afterRotateDl = await app.inject({
      method: 'GET',
      url: `/api/public/demo/docs/${pptDocId}/download`,
      headers: { cookie: cookiePair }
    })
    assert.equal(afterRotateDl.statusCode, 401)
    assert.ok(String(afterRotateDl.headers['set-cookie'] || '').includes('Max-Age=0'))
  } finally {
    await app.close()
  }
})

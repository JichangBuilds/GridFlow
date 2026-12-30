import assert from 'node:assert/strict'
import { test } from 'node:test'
import Fastify from 'fastify'
import { expandPermissionDependencies, PRESET_ROLE_TEMPLATES } from '@proj-manager/shared'
import { markUserLoggedInToday } from '../src/lib/login-session.ts'
import { registerErrorHandler } from '../src/lib/errors.ts'
import { buildRequestSummary } from '../src/lib/request-meta.ts'
import { registerAuthPlugin } from '../src/plugins/auth.ts'
import { encryptAssetSecret } from '../src/lib/crypto.ts'
import { modelRoutes } from '../src/modules/model/routes.ts'
import { activeConnection } from '../src/modules/model/settings.ts'
import { weeklyRoutes } from '../src/modules/weekly/routes.ts'
import { excelRoutes } from '../src/modules/excel/routes.ts'

delete process.env.WEEKLY_AI_URL
delete process.env.WEEKLY_AI_KEY

function createModelStore(initialLegacy) {
  let nextId = 1
  const rows = []
  const settings = new Map()
  if (initialLegacy !== undefined) {
    settings.set('model.weekly.v1', { key: 'model.weekly.v1', value: JSON.stringify(initialLegacy) })
  }

  const matchesWhere = (row, where) => {
    if (!where) return true
    for (const [k, v] of Object.entries(where)) {
      if (row[k] !== v) return false
    }
    return true
  }

  const assertUniquePrimarySlot = (candidate, ignoreId) => {
    if (candidate.primarySlot !== null && candidate.primarySlot !== undefined) {
      const dup = rows.find((r) => r.id !== ignoreId && r.primarySlot === candidate.primarySlot)
      if (dup) {
        const err = new Error('Unique constraint failed on primary_slot')
        err.code = 'P2002'
        throw err
      }
    }
  }

  const sortRows = (list, orderBy) => {
    const items = [...list]
    if (!Array.isArray(orderBy)) return items
    items.sort((a, b) => {
      for (const spec of orderBy) {
        const [field, dir] = Object.entries(spec)[0]
        const mul = dir === 'desc' ? -1 : 1
        const av = a[field]
        const bv = b[field]
        if (av === bv) continue
        if (av instanceof Date && bv instanceof Date) return (av.getTime() - bv.getTime()) * mul
        if (typeof av === 'boolean' && typeof bv === 'boolean') return (Number(av) - Number(bv)) * mul
        if (av < bv) return -1 * mul
        if (av > bv) return 1 * mul
      }
      return 0
    })
    return items
  }

  const modelConfig = {
    count: async ({ where } = {}) => rows.filter((r) => matchesWhere(r, where)).length,
    findMany: async ({ where, orderBy } = {}) =>
      sortRows(
        rows.filter((r) => matchesWhere(r, where)).map((r) => ({ ...r })),
        orderBy
      ),
    findFirst: async ({ where, orderBy } = {}) => {
      const list = sortRows(
        rows.filter((r) => matchesWhere(r, where)),
        orderBy
      )
      return list[0] ? { ...list[0] } : null
    },
    findUnique: async ({ where }) => {
      const found = rows.find((r) => matchesWhere(r, where))
      return found ? { ...found } : null
    },
    create: async ({ data }) => {
      const now = new Date()
      const row = {
        id: nextId++,
        name: data.name,
        provider: data.provider ?? 'bailian',
        enabled: data.enabled ?? true,
        isPrimary: data.isPrimary ?? false,
        primarySlot: data.primarySlot ?? null,
        region: data.region ?? 'cn-beijing',
        workspace: data.workspace ?? '',
        model: data.model ?? 'qwen-plus',
        apiKeyEnc: data.apiKeyEnc ?? null,
        lastTestAt: data.lastTestAt ?? null,
        lastTestOk: data.lastTestOk ?? null,
        lastTestMessage: data.lastTestMessage ?? null,
        remark: data.remark ?? null,
        createdAt: now,
        updatedAt: now
      }
      assertUniquePrimarySlot(row, -1)
      rows.push(row)
      return { ...row }
    },
    update: async ({ where, data }) => {
      const idx = rows.findIndex((r) => matchesWhere(r, where))
      if (idx < 0) throw new Error('Record not found')
      const next = { ...rows[idx], ...data, updatedAt: new Date() }
      assertUniquePrimarySlot(next, next.id)
      rows[idx] = next
      return { ...next }
    },
    updateMany: async ({ where, data }) => {
      let count = 0
      for (let i = 0; i < rows.length; i++) {
        if (matchesWhere(rows[i], where)) {
          rows[i] = { ...rows[i], ...data, updatedAt: new Date() }
          count++
        }
      }
      return { count }
    },
    delete: async ({ where }) => {
      const idx = rows.findIndex((r) => matchesWhere(r, where))
      if (idx < 0) throw new Error('Record not found')
      const [removed] = rows.splice(idx, 1)
      return { ...removed }
    }
  }

  const systemSetting = {
    findUnique: async ({ where }) => settings.get(where.key) ?? null,
    deleteMany: async ({ where }) => {
      const existed = settings.delete(where.key)
      return { count: existed ? 1 : 0 }
    }
  }

  return {
    rows,
    settings,
    modelConfig,
    systemSetting
  }
}

const setup = async (t, options = {}) => {
  const app = Fastify()
  t.after(() => app.close())
  const id = 456
  markUserLoggedInToday(id)
  let permissions = ['system:model:manage']
  registerErrorHandler(app)
  await registerAuthPlugin(app, async () => ({ id, role: 'MEMBER', isActive: true, permissions }))
  const store = createModelStore(options.legacy)
  const db = {
    modelConfig: store.modelConfig,
    systemSetting: store.systemSetting,
    $queryRaw: async () => [],
    sprint: { findUnique: () => ({ name: '2026-12 Sprint-2' }) },
    workItem: {
      findMany: () => [
        {
          id: 22,
          project: { id: 1, name: '移动应用' },
          moduleName: '订单',
          status: 'RELEASED',
          description: '优化订单页面展示',
          createdAt: new Date(),
          updatedAt: new Date(),
          logs: []
        }
      ]
    },
    $transaction: async (arg) => (typeof arg === 'function' ? arg(db) : Promise.all(arg))
  }
  await modelRoutes(app, db)
  await weeklyRoutes(app, db)
  await excelRoutes(app, db)
  const headers = { authorization: 'Bearer ' + app.jwt.sign({ id }) }
  const request = (method, url, payload) => app.inject({ method, url: '/api/' + url, payload, headers })
  return {
    db,
    store,
    request,
    as: (...codes) => {
      permissions = codes
    }
  }
}

const baseInput = {
  name: '北京百炼主模型',
  provider: 'bailian',
  region: 'cn-beijing',
  workspace: '',
  model: 'qwen-plus',
  enabled: true,
  isPrimary: true
}
const credential = 'sk-' + 'testonly'
const modelResponse = (value) => Response.json({ choices: [{ message: { content: JSON.stringify(value) } }] })

test('只有超级管理员默认拥有两项权限，PDF、普通导出与模型维护彼此隔离', async (t) => {
  for (const preset of PRESET_ROLE_TEMPLATES) {
    for (const c of ['system:model:manage', 'weekly:export'])
      assert.equal(preset.permissions.includes(c), preset.isSuperAdmin)
  }
  assert.deepEqual(expandPermissionDependencies(['weekly:export']), ['project:sprints:view', 'weekly:export'])
  const { request, as } = await setup(t)
  for (const codes of [['work_item:export'], ['system:model:manage']]) {
    as(...codes)
    for (const route of ['weekly/draft', 'weekly/pdf'])
      assert.equal((await request('POST', route, {})).statusCode, 403)
  }
  for (const code of ['weekly:export', 'work_item:export']) {
    as(code)
    for (const [verb, path] of [
      ['GET', 'system/model/configs'],
      ['POST', 'system/model/configs'],
      ['PATCH', 'system/model/configs/1'],
      ['POST', 'system/model/configs/1/set-primary'],
      ['POST', 'system/model/configs/1/test'],
      ['DELETE', 'system/model/configs/1'],
      ['POST', 'system/model/test'],
      ['POST', 'system/model/models']
    ])
      assert.equal((await request(verb, path, verb === 'GET' || verb === 'DELETE' ? undefined : {})).statusCode, 403)
  }
  as('weekly:export')
  assert.equal((await request('GET', 'excel/export')).statusCode, 403)
  assert.equal((await request('POST', 'excel/export-report', {})).statusCode, 403)
  assert.equal((await request('POST', 'weekly/draft', { sprintId: 1 })).json().mode, 'rules')
})

test('多套大模型配置支持列表管理、唯一主配置切换、行测试落库、停用与受控删除', async (t) => {
  const { request, db, store, as } = await setup(t)
  const initial = (await request('GET', 'system/model/configs')).json()
  assert.deepEqual(initial, { items: [], environmentModel: '' })

  const calls = []
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    calls.push({ url, headers: init.headers, body: JSON.parse(init.body) })
    if (calls.length === 2) {
      return modelResponse({ groups: [{ index: 0, ids: [22], subject: '订单展示优化' }] })
    }
    return modelResponse({ ok: true })
  })

  // 1) 草稿测试不落库
  const draftPayload = {
    provider: 'bailian',
    region: 'cn-beijing',
    workspace: '',
    model: 'qwen-plus',
    apiKey: credential
  }
  const testResult = await request('POST', 'system/model/test', draftPayload)
  assert.equal(testResult.statusCode, 200)
  assert.equal(testResult.json().ok, true)
  assert.equal(store.rows.length, 0)
  assert.equal(calls[0].url, 'https://dashscope.aliyuncs.com/compatible-mode/v1/chat/completions')
  assert.equal(calls[0].body.enable_thinking, false)
  assert.equal(calls[0].body.response_format.type, 'json_object')

  // 2) 创建第一套配置并设为主配置，响应与库内不泄露明文密钥
  const created1 = await request('POST', 'system/model/configs', { ...baseInput, apiKey: credential })
  assert.equal(created1.statusCode, 201)
  const item1 = created1.json().item
  assert.equal(item1.isPrimary, true)
  assert.equal(item1.hasKey, true)
  const listBody = (await request('GET', 'system/model/configs')).body
  for (const text of [JSON.stringify(store.rows), created1.body, listBody]) {
    assert.ok(!text.includes(credential))
  }
  assert.ok(!created1.body.includes('apiKeyEnc'))
  assert.ok(!listBody.includes('apiKeyEnc'))

  // 3) 周报生成立即使用当前主配置
  as('weekly:export')
  const draft = (await request('POST', 'weekly/draft', { sprintId: 1 })).json()
  assert.equal(draft.mode, 'ai')
  assert.equal(draft.progress[0].text, '订单展示优化已上线')
  assert.equal(calls[1].headers.Authorization, 'Bearer ' + credential)
  assert.equal(calls[1].body.model, 'qwen-plus')

  // 4) 创建第二套停用备用配置（不抢占主配置）
  as('system:model:manage')
  const created2 = await request('POST', 'system/model/configs', {
    name: '新加坡备用空间',
    provider: 'bailian',
    region: 'ap-southeast-1',
    workspace: 'ws-demo',
    model: 'qwen-flash',
    enabled: false,
    isPrimary: false,
    apiKey: credential + '2',
    remark: '海外备用'
  })
  assert.equal(created2.statusCode, 201)
  const item2 = created2.json().item
  assert.equal(item2.isPrimary, false)
  assert.equal(item2.enabled, false)

  // 5) 多套配置存在时禁止直接删除主配置、禁止编辑取消主配置
  assert.equal((await request('DELETE', `system/model/configs/${item1.id}`)).statusCode, 400)
  assert.equal((await request('PATCH', `system/model/configs/${item1.id}`, { isPrimary: false })).statusCode, 400)

  // 6) 切换地域/空间未重新填写密钥时拦截 MODEL_KEY_SCOPE
  assert.equal(
    (await request('PATCH', `system/model/configs/${item1.id}`, { workspace: 'ws-other' })).statusCode,
    400
  )

  // 7) 行级测试会记录 lastTestAt / lastTestOk / lastTestMessage
  const rowTest = await request('POST', `system/model/configs/${item2.id}/test`)
  assert.equal(rowTest.statusCode, 200)
  assert.equal(rowTest.json().result.ok, true)
  assert.equal(rowTest.json().item.lastTestOk, true)
  assert.ok(rowTest.json().item.lastTestAt)

  // 8) 切换主配置到第二套（自动启用并保证全局唯一主配置）
  const switched = await request('POST', `system/model/configs/${item2.id}/set-primary`)
  assert.equal(switched.statusCode, 200)
  assert.equal(switched.json().item.isPrimary, true)
  assert.equal(switched.json().item.enabled, true)

  const listAfterSwitch = (await request('GET', 'system/model/configs')).json().items
  assert.equal(listAfterSwitch.filter((x) => x.isPrimary).length, 1)
  assert.equal(listAfterSwitch[0].id, item2.id)
  const active = await activeConnection(db)
  assert.equal(
    active.url,
    'https://ws-demo.ap-southeast-1.maas.aliyuncs.com/compatible-mode/v1/chat/completions'
  )
  assert.equal(active.key, credential + '2')
  assert.equal(active.model, 'qwen-flash')

  // 9) 删除已卸任的第一套配置，再停用并清空最后一套主配置的密钥
  assert.equal((await request('DELETE', `system/model/configs/${item1.id}`)).statusCode, 200)
  const disabled = await request('PATCH', `system/model/configs/${item2.id}`, { enabled: false })
  assert.equal(disabled.statusCode, 200)
  assert.equal(disabled.json().item.hasKey, true)
  assert.equal(await activeConnection(db), null)

  const cleared = await request('PATCH', `system/model/configs/${item2.id}`, { clearKey: true })
  assert.equal(cleared.statusCode, 200)
  assert.equal(cleared.json().item.hasKey, false)
  assert.equal(cleared.json().item.enabled, false)

  // 10) 最后一套主配置允许删除
  assert.equal((await request('DELETE', `system/model/configs/${item2.id}`)).statusCode, 200)
  assert.equal((await request('GET', 'system/model/configs')).json().items.length, 0)
})

test('百炼按量付费的带点密钥可在公共地址和业务空间专属地址使用，保存后原样鉴权', async (t) => {
  const { request, db, store } = await setup(t)
  const apiKey = 'sk-ws-' + 'H.example_only-123.fake'
  const fetch = t.mock.method(globalThis, 'fetch', async () => modelResponse({ ok: true }))
  const draft = {
    provider: 'bailian',
    region: 'cn-beijing',
    model: 'qwen-plus',
    apiKey
  }
  for (const workspace of ['', 'llm-demo']) {
    const result = await request('POST', 'system/model/test', { ...draft, workspace })
    assert.equal(result.statusCode, 200)
    assert.ok(!result.body.includes(apiKey))
  }
  const saved = await request('POST', 'system/model/configs', {
    ...baseInput,
    workspace: 'llm-demo',
    apiKey
  })
  assert.equal(saved.statusCode, 201)
  assert.ok(!JSON.stringify(store.rows).includes(apiKey) && !saved.body.includes(apiKey))
  const active = await activeConnection(db)
  assert.equal(
    active.url,
    'https://llm-demo.cn-beijing.maas.aliyuncs.com/compatible-mode/v1/chat/completions'
  )
  assert.equal(active.key, apiKey)
  assert.equal(fetch.mock.calls[1].arguments[0], active.url)
  assert.equal(fetch.mock.calls[1].arguments[1].headers.Authorization, 'Bearer ' + apiKey)
})

test('脱敏值、错误格式和套餐密钥分别提示，均不发送到百炼', async (t) => {
  const { request } = await setup(t)
  const fetch = t.mock.method(globalThis, 'fetch', async () => modelResponse({ ok: true }))
  for (const [apiKey, hint] of [
    ['sk-ws-H.demo****hidden', /脱敏/],
    ['invalid', /格式/],
    ['sk-sp-demo', /套餐/],
    ['sk-ws-H.line\nbreak', /换行/]
  ]) {
    const res = await request('POST', 'system/model/test', {
      provider: 'bailian',
      region: 'cn-beijing',
      workspace: '',
      model: 'qwen-plus',
      apiKey
    })
    assert.equal(res.statusCode, 400)
    assert.match(res.json().message, hint)
    assert.ok(!res.body.includes(apiKey))
  }
  assert.equal(fetch.mock.callCount(), 0)
})

test('模型管理不接受自定义跳转地址，测试失败和审计均不返回密钥', async (t) => {
  const { request } = await setup(t)
  const fetch = t.mock.method(globalThis, 'fetch', async () => new Response(credential, { status: 401 }))
  const draft = {
    provider: 'bailian',
    region: 'cn-beijing',
    workspace: '',
    model: 'qwen-plus',
    apiKey: credential
  }
  for (const patch of [
    { workspace: 'example.com' },
    { region: 'other' },
    { url: 'https://example.org' },
    { apiKey: '' },
    { apiKey: 'sk-sp-test' }
  ]) {
    const rejected = await request('POST', 'system/model/test', { ...draft, ...patch })
    assert.equal(rejected.statusCode, 400)
  }
  assert.equal(fetch.mock.callCount(), 0)
  const failed = await request('POST', 'system/model/test', draft)
  assert.equal(failed.statusCode, 400)
  assert.match(failed.json().message, /地域/)
  assert.ok(!failed.body.includes(credential))
  for (const path of [
    '/api/system/model/configs',
    '/api/system/model/configs/:id',
    '/api/system/model/configs/:id/set-primary',
    '/api/system/model/configs/:id/test',
    '/api/system/model/test',
    '/api/system/model/models'
  ]) {
    const summary = buildRequestSummary({
      method: 'POST',
      routeOptions: { url: path },
      body: draft,
      isMultipart: () => false
    })
    assert.deepEqual(JSON.parse(summary).fields, Object.keys(draft))
  }
})

test('旧环境配置默认可用，页面创建并停用配置后不会回退到环境密钥', async (t) => {
  process.env.WEEKLY_AI_URL = 'https://example.org/v1/chat/completions'
  process.env.WEEKLY_AI_MODEL = 'demo'
  t.after(() => {
    delete process.env.WEEKLY_AI_URL
    delete process.env.WEEKLY_AI_MODEL
  })
  const { request, db } = await setup(t)
  assert.equal((await activeConnection(db)).model, 'demo')
  assert.equal((await request('GET', 'system/model/configs')).json().environmentModel, 'demo')

  const created = await request('POST', 'system/model/configs', {
    name: '服务端默认模型',
    provider: 'environment',
    enabled: false,
    isPrimary: false,
    region: 'cn-beijing',
    workspace: '',
    model: 'demo'
  })
  assert.equal(created.statusCode, 201)
  assert.equal(await activeConnection(db), null)

  await request('POST', `system/model/configs/${created.json().item.id}/set-primary`)
  assert.equal((await activeConnection(db)).model, 'demo')
})

test('历史 system_settings 单配置自动无损迁移至 model_configs 主配置且清理旧键', async (t) => {
  const { request, db, store } = await setup(t, {
    legacy: {
      provider: 'bailian',
      enabled: true,
      region: 'cn-beijing',
      workspace: 'legacy-ws',
      model: 'qwen-max',
      encryptedKey: encryptAssetSecret(credential)
    }
  })

  const list = (await request('GET', 'system/model/configs')).json()
  assert.equal(list.items.length, 1)
  assert.equal(list.items[0].isPrimary, true)
  assert.equal(list.items[0].enabled, true)
  assert.equal(list.items[0].workspace, 'legacy-ws')
  assert.equal(list.items[0].model, 'qwen-max')
  assert.equal(list.items[0].hasKey, true)
  assert.equal(store.settings.has('model.weekly.v1'), false)

  const active = await activeConnection(db)
  assert.equal(active.key, credential)
  assert.equal(active.model, 'qwen-max')
  assert.equal(
    active.url,
    'https://legacy-ws.cn-beijing.maas.aliyuncs.com/compatible-mode/v1/chat/completions'
  )
})

test('百炼目录按页拉取文本生成模型，去重且只返回模型 ID，可使用新密钥或按 configId 复用已存密钥', async (t) => {
  const { request, store } = await setup(t)
  const scope = { region: 'cn-beijing', workspace: 'llm-demo' }
  const catalog = (input) => request('POST', 'system/model/models', input)
  const fetch = t.mock.method(globalThis, 'fetch', async (url) => {
    const page = Number(new URL(url).searchParams.get('page_no'))
    const ids =
      page === 1 ? ['qwen-plus', 'example-model-2'] : ['example-model-2', 'vendor/example-v3', credential]
    return Response.json({
      success: true,
      output: { total: 5, page_no: page, models: ids.map((model) => ({ model, description: credential })) }
    })
  })
  const first = await catalog({ ...scope, apiKey: credential })
  assert.equal(first.statusCode, 200)
  assert.equal(first.headers['cache-control'], 'no-store')
  assert.deepEqual(first.json(), { models: ['qwen-plus', 'example-model-2', 'vendor/example-v3'] })
  assert.equal(store.rows.length, 0)
  assert.equal(fetch.mock.callCount(), 2)
  const [url, opts] = fetch.mock.calls[1].arguments
  assert.equal(new URL(url).pathname, '/api/v1/models')
  assert.equal(new URL(url).hostname, 'llm-demo.cn-beijing.maas.aliyuncs.com')
  assert.equal(new URL(url).searchParams.get('capabilities'), 'TG')
  assert.equal(new URL(url).searchParams.get('page_no'), '2')
  assert.equal(opts.method, 'GET')
  assert.equal(opts.body, undefined)
  assert.equal(opts.redirect, 'error')
  assert.equal(opts.headers.Authorization, 'Bearer ' + credential)

  const saved = await request('POST', 'system/model/configs', {
    ...baseInput,
    ...scope,
    enabled: false,
    isPrimary: false,
    apiKey: credential
  })
  const configId = saved.json().item.id
  const reuse = { ...scope, configId }
  assert.deepEqual((await catalog(reuse)).json(), first.json())
  assert.equal(fetch.mock.calls[2].arguments[1].headers.Authorization, 'Bearer ' + credential)
  assert.equal((await catalog({ ...reuse, workspace: 'llm-other' })).statusCode, 400)
  assert.equal((await catalog({ ...reuse, workspace: 'other.example' })).statusCode, 400)
  assert.equal((await catalog({ ...reuse, provider: 'environment' })).statusCode, 400)
  assert.equal((await catalog({ ...scope, configId: 9999 })).statusCode, 404)
  assert.equal(fetch.mock.callCount(), 4)
})

test('百炼模型目录兼容公共地址，鉴权失败不重试，不泄露响应原文，分页异常不返回残缺结果', async (t) => {
  const { request } = await setup(t)
  const query = () =>
    request('POST', 'system/model/models', {
      region: 'cn-beijing',
      workspace: '',
      apiKey: credential
    })
  const responses = [
    new Response('', { status: 404 }),
    Response.json({ data: [{ id: 'one' }, { id: 'two' }] }),
    new Response(credential, { status: 401 }),
    Response.json({ output: { total: 2, models: [] } }),
    Response.json({ output: { total: 0, models: [] } }),
    Response.json({ success: false, message: credential })
  ]
  const fetch = t.mock.method(globalThis, 'fetch', async () => responses.shift())
  assert.deepEqual((await query()).json().models, ['one', 'two'])
  assert.equal(fetch.mock.calls[1].arguments[0], 'https://dashscope.aliyuncs.com/compatible-mode/v1/models')
  const failed = await query()
  assert.equal(failed.statusCode, 400)
  assert.match(failed.json().message, /401/)
  assert.ok(!failed.body.includes(credential))
  assert.equal(fetch.mock.callCount(), 3)
  assert.equal((await query()).json().code, 'CATALOG_INCOMPLETE')
  assert.deepEqual((await query()).json().models, [])
  const invalid = await query()
  assert.equal(invalid.statusCode, 400)
  assert.ok(!invalid.body.includes(credential))
})

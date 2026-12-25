import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  ALL_PERMISSION_CODES,
  expandPermissionDependencies,
  getPermissionMeta
} from '@proj-manager/shared'
import {
  createYunxiaoCodeGroup,
  createYunxiaoPipeline,
  createYunxiaoRepo,
  getYunxiaoPipeline,
  listYunxiaoCodeGroups,
  listYunxiaoHostGroups,
  listYunxiaoServiceConnections,
  YunxiaoApiError
} from '../src/modules/yunxiao/client.ts'
import { resolveOperationMeta } from '../src/modules/system/operation-catalog.ts'
import { buildRequestSummary } from '../src/lib/request-meta.ts'

const CENTRAL_BASE = 'https://openapi-rdc.aliyuncs.com'
const ORG_ID = '65f1a2b3c4d5e6f7a8b9c0d1'

test('listYunxiaoCodeGroups 兼容 fullPath、递归探测子组并自动补齐直属仓库计数', async (t) => {
  const calls = []
  t.mock.method(globalThis, 'fetch', async (url) => {
    const u = new URL(url)
    calls.push(`${u.pathname}${u.search}`)
    if (u.pathname === `/oapi/v1/codeup/organizations/${ORG_ID}/namespaces`) {
      const parentId = u.searchParams.get('parentId')
      if (!parentId) {
        return Response.json([
          { id: 1, name: ORG_ID, path: ORG_ID, fullPath: ORG_ID, type: 'group' },
          { id: 2, name: 'personal-user', path: 'personal-user', fullPath: `${ORG_ID}/personal-user`, type: 'user' },
          { id: 100, name: '核心产品', path: 'core', fullPath: `${ORG_ID}/core`, type: 'group', visibility: 'private' },
          { id: 200, name: '平台底座', path: 'platform', fullPath: `${ORG_ID}/platform`, type: 'group', visibility: 'internal' }
        ])
      }
      if (parentId === '100') {
        return Response.json([
          {
            id: 101,
            name: '示例客户A',
            path: 'client-a',
            fullPath: `${ORG_ID}/core/client-a`,
            nameWithNamespace: `${ORG_ID} / 核心产品 / 示例客户A`,
            parentId: 100,
            type: 'group'
          }
        ])
      }
      return Response.json([])
    }
    if (u.pathname === `/oapi/v1/codeup/organizations/${ORG_ID}/repositories`) {
      return Response.json([
        {
          id: 901,
          name: 'core-server',
          path: 'core-server',
          pathWithNamespace: `${ORG_ID}/core/core-server`,
          namespaceId: 100
        },
        {
          id: 902,
          name: 'client-a-web',
          path: 'client-a-web',
          pathWithNamespace: `${ORG_ID}/core/client-a/client-a-web`,
          namespaceId: 101
        },
        {
          id: 903,
          name: 'client-a-api',
          path: 'client-a-api',
          pathWithNamespace: `${ORG_ID}/core/client-a/client-a-api`,
          namespaceId: 101
        }
      ])
    }
    throw new Error(`Unexpected fetch: ${url}`)
  })

  const res = await listYunxiaoCodeGroups(CENTRAL_BASE, 'pt-test', ORG_ID)
  assert.equal(res.source, 'api')
  assert.deepEqual(
    res.items.map((g) => ({
      id: g.id,
      name: g.name,
      parentId: g.parentId,
      depth: g.depth,
      repoCount: g.repoCount
    })),
    [
      { id: '100', name: '核心产品', parentId: null, depth: 0, repoCount: 1 },
      { id: '101', name: '示例客户A', parentId: '100', depth: 1, repoCount: 2 },
      { id: '200', name: '平台底座', parentId: null, depth: 0, repoCount: 0 }
    ]
  )
  assert.ok(calls.some((c) => c.includes('parentId=100')))
})

test('createYunxiaoCodeGroup 发送正确载荷并在上游 400/409 时映射为 422 校验错误', async (t) => {
  const captured = []
  let failNext = false
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    captured.push({ url, method: init.method, body: JSON.parse(init.body) })
    if (failNext) {
      return Response.json({ errorMessage: '代码组路径已存在' }, { status: 409 })
    }
    return Response.json({
      id: 305,
      name: '示例客户B',
      path: 'client-b',
      pathWithNamespace: `${ORG_ID}/core/client-b`,
      parentId: 100,
      visibility: 'private'
    })
  })

  const created = await createYunxiaoCodeGroup(CENTRAL_BASE, 'pt-test', ORG_ID, {
    name: '示例客户B',
    path: 'client-b',
    parentId: '100',
    visibility: 'private',
    description: '客户定制代码组'
  })
  assert.equal(created.id, '305')
  assert.equal(created.parentId, '100')
  assert.equal(created.depth, 1)
  assert.equal(captured[0].method, 'POST')
  assert.equal(
    captured[0].url,
    `${CENTRAL_BASE}/oapi/v1/codeup/organizations/${ORG_ID}/groups`
  )
  assert.deepEqual(captured[0].body, {
    name: '示例客户B',
    path: 'client-b',
    visibility: 'private',
    description: '客户定制代码组',
    parentId: 100
  })

  failNext = true
  await assert.rejects(
    () =>
      createYunxiaoCodeGroup(CENTRAL_BASE, 'pt-test', ORG_ID, {
        name: '示例客户B',
        path: 'client-b'
      }),
    (err) =>
      err instanceof YunxiaoApiError &&
      err.statusCode === 422 &&
      err.code === 'YUNXIAO_INVALID_PARAMS' &&
      err.message.includes('代码组路径已存在')
  )
})

test('createYunxiaoRepo 正确传递 readMeType、namespaceId 与外部导入参数', async (t) => {
  const captured = []
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    captured.push({ url, method: init.method, body: JSON.parse(init.body) })
    return Response.json({
      id: 8801,
      name: 'demo-web',
      path: 'demo-web',
      pathWithNamespace: `${ORG_ID}/core/demo-web`,
      namespaceId: 100,
      visibility: 'internal',
      defaultBranch: 'master'
    })
  })

  const repo = await createYunxiaoRepo(CENTRAL_BASE, 'pt-test', ORG_ID, {
    name: 'demo-web',
    path: 'demo-web',
    namespaceId: '100',
    visibility: 'internal',
    readmeType: 'USER_GUIDE',
    gitignoreType: 'Node',
    importUrl: 'https://github.com/example/demo-web.git',
    importAccount: 'bot',
    importToken: 'secret-token'
  })

  assert.equal(repo.id, '8801')
  assert.equal(repo.groupPath, 'core')
  assert.equal(captured[0].method, 'POST')
  assert.deepEqual(captured[0].body, {
    name: 'demo-web',
    path: 'demo-web',
    visibility: 'internal',
    namespaceId: 100,
    readMeType: 'USER_GUIDE',
    gitignoreType: 'Node',
    importUrl: 'https://github.com/example/demo-web.git',
    importAccount: 'bot',
    importToken: 'secret-token'
  })
})

test('getYunxiaoPipeline 保留 YAML 缩进并识别 schema: tb 旧格式；createYunxiaoPipeline 归组失败时不丢失创建结果', async (t) => {
  const calls = []
  let failJoin = false

  t.mock.method(globalThis, 'fetch', async (url, init) => {
    const u = new URL(url)
    calls.push({ method: init.method, path: u.pathname, search: u.search, body: init.body ? JSON.parse(init.body) : null })

    if (init.method === 'GET' && u.pathname.endsWith('/pipelines/10')) {
      return Response.json({
        pipeline: {
          id: 10,
          name: 'legacy-pipe',
          groupId: 88,
          type: 'VISUAL',
          pipelineConfig: {
            flow: 'schema: tb\npipeline:\n  - name: step1\n',
            sources: []
          }
        }
      })
    }
    if (init.method === 'GET' && u.pathname.endsWith('/pipelines/11')) {
      return Response.json({
        pipeline: {
          id: 11,
          name: 'modern-pipe',
          groupId: 99,
          type: 'PIPELINEASCODE',
          pipelineConfig: {
            flow: 'stages:\n  build:\n    name: 构建\n',
            sources: []
          }
        }
      })
    }
    if (init.method === 'POST' && u.pathname.endsWith('/pipelines')) {
      return Response.json(667788)
    }
    if (init.method === 'POST' && u.pathname.endsWith('/pipelineGroups/join')) {
      if (failJoin) {
        return Response.json({ errorMessage: '无分组写入权限' }, { status: 403 })
      }
      return Response.json({ success: true })
    }
    throw new Error(`Unexpected call: ${init.method} ${url}`)
  })

  const legacy = await getYunxiaoPipeline(CENTRAL_BASE, 'pt-test', ORG_ID, '10')
  assert.equal(legacy.isLegacyFlowSchema, true)
  assert.equal(legacy.groupId, 88)
  assert.equal(legacy.content, 'schema: tb\npipeline:\n  - name: step1\n')

  const modern = await getYunxiaoPipeline(CENTRAL_BASE, 'pt-test', ORG_ID, '11')
  assert.equal(modern.isLegacyFlowSchema, false)
  assert.equal(modern.content, 'stages:\n  build:\n    name: 构建\n')

  const ok = await createYunxiaoPipeline(CENTRAL_BASE, 'pt-test', ORG_ID, {
    name: 'modern-pipe-copy',
    content: modern.content,
    groupId: 99
  })
  assert.equal(ok.pipelineId, '667788')
  assert.equal(ok.groupJoined, true)
  assert.equal(ok.groupWarning, null)
  const joinCall = calls.find((c) => c.path.endsWith('/pipelineGroups/join'))
  assert.equal(joinCall.search, '?pipelineIds=667788&groupId=99')

  failJoin = true
  const partial = await createYunxiaoPipeline(CENTRAL_BASE, 'pt-test', ORG_ID, {
    name: 'modern-pipe-copy-2',
    content: modern.content,
    groupId: 99
  })
  assert.equal(partial.pipelineId, '667788')
  assert.equal(partial.groupJoined, false)
  assert.match(partial.groupWarning || '', /缺少当前接口权限/)
})

test('研发交付新建/复制权限码、操作日志目录与敏感字段脱敏契约生效', () => {
  assert.ok(ALL_PERMISSION_CODES.includes('devops:repo:manage'))
  assert.ok(ALL_PERMISSION_CODES.includes('devops:deploy:manage'))
  assert.deepEqual(getPermissionMeta('devops:repo:manage').dependsOn, ['devops:repo:view'])
  assert.deepEqual(getPermissionMeta('devops:deploy:manage').dependsOn, ['devops:deploy:view'])

  const expanded = expandPermissionDependencies(['devops:repo:manage', 'devops:deploy:manage'])
  assert.ok(expanded.includes('devops:repo:view'))
  assert.ok(expanded.includes('devops:deploy:view'))

  assert.deepEqual(resolveOperationMeta('POST', '/api/yunxiao/codeup/groups'), {
    module: '云效',
    action: '新建代码组'
  })
  assert.deepEqual(resolveOperationMeta('POST', '/api/yunxiao/codeup/repositories'), {
    module: '云效',
    action: '新建代码库'
  })
  assert.deepEqual(resolveOperationMeta('POST', '/api/yunxiao/flow/pipelines'), {
    module: '云效',
    action: '创建/复制部署流水线'
  })

  const repoSummary = buildRequestSummary({
    method: 'POST',
    isMultipart: () => false,
    routeOptions: { url: '/api/yunxiao/codeup/repositories' },
    body: { name: 'demo', path: 'demo', importToken: 'RAW-SECRET-PAT' }
  })
  assert.doesNotMatch(repoSummary || '', /RAW-SECRET-PAT/)

  const pipeSummary = buildRequestSummary({
    method: 'POST',
    isMultipart: () => false,
    routeOptions: { url: '/api/yunxiao/flow/pipelines' },
    body: { name: 'pipe-a', content: 'run: echo MY_SECRET_TOKEN', groupId: 12 }
  })
  assert.doesNotMatch(pipeSummary || '', /MY_SECRET_TOKEN/)
  assert.match(pipeSummary || '', /"fields"/)
})

test('listYunxiaoServiceConnections 与 listYunxiaoHostGroups 正确透传参数并优先取 uuid 作为 yamlRef', async (t) => {
  const seen = []
  t.mock.method(globalThis, 'fetch', async (url) => {
    const u = new URL(url)
    seen.push(`${u.pathname}${u.search}`)
    if (u.pathname.endsWith('/serviceConnections')) {
      return Response.json([
        { id: 101, uuid: 'sc-uuid-101', name: '公司 Codeup 连接', type: 'Codeup', ownerAccountId: 99 },
        { id: 102, uuid: '', name: '备用连接', type: 'Codeup' }
      ])
    }
    if (u.pathname.endsWith('/hostGroups')) {
      return Response.json({
        hostGroups: [
          { id: 501, uuid: 'hg-uuid-501', name: '生产集群', type: 'ECS', hostNum: 3, description: '线上' },
          { id: 502, uuid: '', name: '测试机', type: 'ECS', hostNum: 1 }
        ]
      })
    }
    throw new Error(`Unexpected fetch: ${url}`)
  })

  const scs = await listYunxiaoServiceConnections(CENTRAL_BASE, 'pt-test', ORG_ID, 'Codeup')
  assert.deepEqual(
    scs.map((s) => [s.id, s.yamlRef, s.name]),
    [
      ['101', 'sc-uuid-101', '公司 Codeup 连接'],
      ['102', '102', '备用连接']
    ]
  )

  const hgs = await listYunxiaoHostGroups(CENTRAL_BASE, 'pt-test', ORG_ID, { name: '生产' })
  assert.deepEqual(
    hgs.map((h) => [h.id, h.yamlRef, h.name, h.hostNum]),
    [
      ['501', 'hg-uuid-501', '生产集群', 3],
      ['502', '502', '测试机', 1]
    ]
  )
  assert.ok(seen.some((s) => s.includes('serviceConnectionType=Codeup')))
  assert.ok(seen.some((s) => s.includes('/hostGroups') && s.includes('name=%E7%94%9F%E4%BA%A7')))
})

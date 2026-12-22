import { test } from 'node:test'
import assert from 'node:assert/strict'
import { listYunxiaoPipelineGroups, listYunxiaoPipelines } from '../src/modules/yunxiao/client.ts'

const baseUrl = 'https://flow.test.invalid'
const row = (id, name, groupId) => ({ pipelineId: id, pipelineName: name, groupId })

function mockFlow(t, handler) {
  const requests = []
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    assert.equal(init.method, 'GET')
    const { pathname, searchParams } = new URL(url)
    const path = pathname.replace('/oapi/v1/flow/', '')
    requests.push(path)
    const data = handler(path, Object.fromEntries(searchParams), init.headers['x-yunxiao-token'])
    return data instanceof Response ? data : Response.json(data)
  })
  t.after(() => assert.ok(!requests.includes('pipelineGroups/pipelines')))
  return requests
}

test('只有单条授权时，按详情的分组编号归组，选组只读可见项并仅拉取当前页运行记录', async t => {
  const args = [baseUrl, 'single-grants', 'org']
  const rows = [row(1, 'frontend-shop-prod'), row(2, 'backend-shop-prod'), row(3, 'api')]
  const requests = mockFlow(t, path => {
    if (path === 'pipelineGroups') return []
    if (path === 'pipelines') return rows
    if (path === 'pipelines/2/runs') return [{ pipelineRunId: 9, status: 'SUCCESS' }]
    if (path === 'pipelines/3') return { groupId: 20 }
    if (path === 'pipelines/1' || path === 'pipelines/2') return { groupId: '12' }
    throw new Error(path)
  })
  const groups = await listYunxiaoPipelineGroups(...args)
  assert.deepEqual(groups.items.map(g => [g.id, g.name, g.pipelineCount, g.derived]), [
    [12, 'shop #12', 2, true], [20, 'api #20', 1, true]
  ])
  assert.equal(requests.some(p => p.endsWith('/runs')), false)
  const result = await listYunxiaoPipelines(...args, { groupId: 12, page: 2, perPage: 1 })
  assert.equal(result.total, 2)
  assert.deepEqual(result.items.map(p => [p.id, p.latestRun.status]), [['2', 'SUCCESS']])
  assert.deepEqual(requests.filter(p => p.endsWith('/runs')), ['pipelines/2/runs'])
  assert.equal(requests.filter(p => p === 'pipelines/1').length, 1)
  rows.splice(0, 2)
  assert.equal((await listYunxiaoPipelines(...args, { groupId: 12 })).total, 0)
  assert.deepEqual((await listYunxiaoPipelineGroups(...args)).items.map(g => g.id), [20])
})

test('目录只补充组名，跨页去重后分组，搜索和状态条件保留到每一页', async t => {
  const args = [baseUrl, 'mixed-grants', 'org']
  const queries = []
  mockFlow(t, (path, params) => {
    if (path === 'pipelineGroups') return [{ id: 7, name: '测试' }, { id: 9, name: '其他组' }]
    if (path !== 'pipelines') throw new Error(path)
    queries.push(params)
    const items = params.page === '1'
      ? [row(1, 'api-a', 7), row(2, 'api-b', 8)]
      : [row(2, 'api-b', 8), row(3, 'api-c', 7)]
    return Response.json(items, { headers: { 'x-total-pages': '2' } })
  })
  const groups = await listYunxiaoPipelineGroups(...args)
  assert.equal(groups.total, 2)
  assert.deepEqual(groups.items.map(g => [g.id, g.pipelineCount]), [[7, 2], [8, 1]])
  assert.equal(groups.items[0].name, '测试')
  assert.equal(groups.items[0].derived, false)
  const filtered = await listYunxiaoPipelines(...args, {
    groupId: 7, pipelineName: 'api', statusList: 'SUCCESS', perPage: 1, page: 2, includeLatestRun: false
  })
  assert.equal(filtered.total, 2)
  assert.deepEqual(filtered.items.map(p => p.id), ['3'])
  assert.deepEqual(queries.slice(2).map(q => [q.page, q.pipelineName, q.statusList]), [
    ['1', 'api', 'SUCCESS'], ['2', 'api', 'SUCCESS']
  ])
})

test('分组目录拒绝访问仍可归组，详情拒绝访问不误入未分组，列表拒绝时不返回缓存', async t => {
  const args = [baseUrl, 'restricted', 'org']
  let revoked = false
  mockFlow(t, path => {
    if (!revoked && path === 'pipelines') return [row(1, 'no-detail'), row(2, 'none', 0), row(3, 'test', 123)]
    return Response.json({ message: 'forbidden' }, { status: 403 })
  })
  assert.deepEqual((await listYunxiaoPipelineGroups(...args)).items.map(g => g.id), [123])
  const ungrouped = await listYunxiaoPipelines(...args, { groupId: 0, includeLatestRun: false })
  assert.deepEqual(ungrouped.items.map(p => p.id), ['2'])
  revoked = true
  await assert.rejects(listYunxiaoPipelineGroups(...args), { code: 'YUNXIAO_FORBIDDEN' })
  await assert.rejects(listYunxiaoPipelines(...args, { groupId: 123 }), { code: 'YUNXIAO_FORBIDDEN' })
})

test('流水线编号相同的不同账号和组织不共享分组信息，并发请求复用详情', async t => {
  let groupId = 4
  const requests = mockFlow(t, (path, params, token) => {
    if (path === 'pipelineGroups') return []
    if (path === 'pipelines') return [row(1, 'client')]
    if (path === 'pipelines/1') return { groupId: token === 'first' ? groupId : 7 }
    throw new Error(path)
  })
  const fetchGroup = async (token, org) => (await listYunxiaoPipelineGroups(baseUrl, token, org)).items[0].id
  assert.deepEqual(await Promise.all([fetchGroup('first', 'a'), fetchGroup('first', 'a'), fetchGroup('second', 'a')]), [4, 4, 7])
  groupId = 10
  assert.equal(await fetchGroup('first', 'b'), 10)
  assert.equal(requests.filter(p => p === 'pipelines/1').length, 3)
})

test('中文目录仅补齐可见组的缺失名称，不新增其他组、不覆盖原名和可见数量', async t => {
  const args = [baseUrl, 'labels', 'org']
  let visible = [row(1, 'web', 1), row(2, 'api', 1), row(3, 'store', 2), row(4, 'ops', 4)]
  mockFlow(t, path => path === 'pipelines' ? visible : [{ id: 2, name: '当前组名' }])
  const groups = await listYunxiaoPipelineGroups(...args, async ids => {
    assert.deepEqual(ids, [1, 4])
    return new Map([[1, '研发平台'], [2, '目录旧名'], [3, '无权限分组'], [4, ' ']])
  })
  assert.equal(groups.total, 3)
  assert.deepEqual(groups.items.map(g => [g.id, g.name, g.pipelineCount, g.derived]), [
    [1, '研发平台', 2, false], [2, '当前组名', 1, false], [4, 'ops #4', 1, true]
  ])
  visible = [row(3, 'store', 2)]
  const known = await listYunxiaoPipelineGroups(...args, () => assert.fail('已有真实组名无需再查询'))
  assert.deepEqual(known.items.map(g => g.name), ['当前组名'])
  visible = []
  const empty = await listYunxiaoPipelineGroups(...args, () => assert.fail('无可见流水线无需查询'))
  assert.deepEqual(empty, { items: [], total: 0 })
})

test('中文目录限定接入点和组织，合并并发请求且仅返回各自已可见的组名', async t => {
  const { createGroupNameLookup } = await import('../src/modules/yunxiao/group-names.ts')
  const endpoint = 'https://openapi-rdc.aliyuncs.com'
  let count = 0
  let now = 0
  t.mock.method(Date, 'now', () => now)
  const lookup = createGroupNameLookup('org', async () => {
    count++
    if (count === 2) throw new Error('目录不可用')
    return new Map([[8, '甲组'], [9, count === 1 ? '乙组' : '更新名称']])
  })
  assert.equal((await lookup(endpoint, 'other', [8])).size, 0)
  assert.equal((await lookup(endpoint + '.invalid', 'org', [8])).size, 0)
  assert.equal((await lookup(endpoint, 'org', [])).size, 0)
  assert.equal(count, 0)
  const [a, b] = await Promise.all([lookup(endpoint, 'org', [8]), lookup(endpoint + '/', 'org', [9])])
  assert.deepEqual([...a], [[8, '甲组']])
  assert.deepEqual([...b], [[9, '乙组']])
  assert.equal((await lookup(endpoint, 'other', [8])).size, 0)
  assert.equal(count, 1)
  now = 300001
  assert.equal((await lookup(endpoint, 'org', [9])).size, 0)
  assert.equal((await lookup(endpoint, 'org', [9])).size, 0)
  assert.equal(count, 2)
  now += 30001
  assert.deepEqual([...(await lookup(endpoint, 'org', [9]))], [[9, '更新名称']])
})

test('管理员绑定只用于读取同组织分组名称，不获取流水线或暴露目录其他字段', async t => {
  const { loadGroupNames } = await import('../src/modules/yunxiao/group-names.ts')
  const { encryptSecret } = await import('../src/lib/crypto.ts')
  const db = { userYunxiaoBinding: { findMany: async ({ where }) => {
    assert.equal(where.orgId, 'org')
    assert.equal(where.user.isActive, true)
    assert.equal(where.user.userRoles.some.role.isSuperAdmin, true)
    return [
      { orgId: 'other', tokenEncrypted: encryptSecret('other') },
      { orgId: 'org', tokenEncrypted: 'expired' },
      { orgId: 'org', tokenEncrypted: encryptSecret('directory') }
    ]
  } } }
  const calls = []
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    calls.push([init.method, init.redirect, init.headers['x-yunxiao-token'], url.split('?')[0]])
    return Response.json([{ id: 45, name: '中文组', gmtCreate: 123, members: ['unrelated'] }])
  })
  assert.deepEqual([...(await loadGroupNames('org', db))], [[45, '中文组']])
  assert.deepEqual(calls, [[
    'GET', 'error', 'directory', 'https://openapi-rdc.aliyuncs.com/oapi/v1/flow/organizations/org/pipelineGroups'
  ]])
})

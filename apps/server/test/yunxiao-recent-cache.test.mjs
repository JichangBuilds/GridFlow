import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  buildYunxiaoScopeKey,
  YunxiaoSwrCache
} from '../src/modules/yunxiao/cache.ts'
import { YunxiaoApiError } from '../src/modules/yunxiao/client.ts'
import {
  fetchLatestRunsForPipelines,
  listRecentYunxiaoPipelines,
  listYunxiaoPipelinesByIds
} from '../src/modules/yunxiao/recent-pipelines.ts'

const baseUrl = 'https://flow.test.invalid'

function mockFlowFetch(t, handler) {
  const calls = []
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    const parsed = new URL(url)
    const path = parsed.pathname.replace('/oapi/v1/flow/', '')
    const query = Object.fromEntries(parsed.searchParams)
    calls.push({ path, query, token: init?.headers?.['x-yunxiao-token'] })
    const res = await handler(path, query, init?.headers?.['x-yunxiao-token'])
    return res instanceof Response ? res : Response.json(res)
  })
  return calls
}

test('YunxiaoSwrCache: 新鲜命中不回源，陈旧命中秒返并后台单飞刷新且更新指纹', async () => {
  let now = 1_000_000
  const cache = new YunxiaoSwrCache({ now: () => now })
  const scope = buildYunxiaoScopeKey(baseUrl, 'org-1', 'pat-a')
  let upstreamCount = 0
  let resolveBg = null

  const policy = { freshTtlMs: 10_000, staleTtlMs: 60_000 }

  // 1. 冷启动 miss
  const r1 = await cache.getOrFetch({
    scope,
    domain: 'flow:recent',
    subKey: 'k1',
    policy,
    fetcher: async () => {
      upstreamCount++
      return { items: [{ id: '1', status: 'RUNNING' }] }
    }
  })
  assert.equal(r1.cache.hit, false)
  assert.equal(r1.cache.stale, false)
  assert.equal(upstreamCount, 1)

  // 2. 新鲜期命中（5 秒后）
  now += 5_000
  const r2 = await cache.getOrFetch({
    scope,
    domain: 'flow:recent',
    subKey: 'k1',
    policy,
    fetcher: async () => {
      upstreamCount++
      return { items: [] }
    }
  })
  assert.equal(r2.cache.hit, true)
  assert.equal(r2.cache.stale, false)
  assert.equal(r2.cache.fingerprint, r1.cache.fingerprint)
  assert.equal(upstreamCount, 1)

  // 3. 陈旧期命中（再过 10 秒，总 15 秒）：秒返旧数据并触发后台刷新
  now += 10_000
  const r3 = await cache.getOrFetch({
    scope,
    domain: 'flow:recent',
    subKey: 'k1',
    policy,
    fetcher: () =>
      new Promise((resolve) => {
        upstreamCount++
        resolveBg = () => resolve({ items: [{ id: '1', status: 'SUCCESS' }] })
      })
  })
  assert.equal(r3.cache.hit, true)
  assert.equal(r3.cache.stale, true)
  assert.equal(r3.value.items[0].status, 'RUNNING')
  assert.equal(upstreamCount, 2)

  // 4. 并发前端 forceRefresh=true 应复用同一在途刷新（不重复发第 3 次上游请求）
  const followUpPromise = cache.getOrFetch({
    scope,
    domain: 'flow:recent',
    subKey: 'k1',
    policy,
    forceRefresh: true,
    fetcher: async () => {
      upstreamCount++
      return { items: [] }
    }
  })
  assert.equal(upstreamCount, 2)
  resolveBg()
  const r4 = await followUpPromise
  assert.equal(r4.value.items[0].status, 'SUCCESS')
  assert.notEqual(r4.cache.fingerprint, r1.cache.fingerprint)
})

test('YunxiaoSwrCache: 不同凭据严格隔离，失效拦截旧在途回写，403 自动驱逐作用域缓存', async () => {
  let now = 2_000_000
  const cache = new YunxiaoSwrCache({ now: () => now })
  const scopeA = buildYunxiaoScopeKey(baseUrl, 'org-1', 'pat-a')
  const scopeB = buildYunxiaoScopeKey(baseUrl, 'org-1', 'pat-b')

  // 凭据隔离
  await cache.getOrFetch({
    scope: scopeA,
    domain: 'codeup:groups',
    subKey: 'all',
    fetcher: async () => ['group-a']
  })
  const bRes = await cache.getOrFetch({
    scope: scopeB,
    domain: 'codeup:groups',
    subKey: 'all',
    fetcher: async () => ['group-b']
  })
  assert.deepEqual(bRes.value, ['group-b'])
  assert.equal(bRes.cache.hit, false)

  // 写操作失效期间，慢速旧请求返回不得污染缓存
  let resolveSlow = null
  const slowReq = cache.getOrFetch({
    scope: scopeA,
    domain: 'flow:recent',
    subKey: 'race',
    fetcher: () =>
      new Promise((resolve) => {
        resolveSlow = () => resolve('stale-pre-trigger')
      })
  })
  cache.invalidateScope(scopeA, ['flow:recent'])
  resolveSlow()
  await slowReq

  const afterInvalidation = await cache.getOrFetch({
    scope: scopeA,
    domain: 'flow:recent',
    subKey: 'race',
    fetcher: async () => 'fresh-post-trigger'
  })
  assert.equal(afterInvalidation.value, 'fresh-post-trigger')
  assert.equal(afterInvalidation.cache.hit, false)

  // 上游 403 拒绝时立即清空该凭据全部缓存
  await assert.rejects(
    cache.getOrFetch({
      scope: scopeA,
      domain: 'flow:groups',
      subKey: 'all',
      forceRefresh: true,
      fetcher: async () => {
        throw new YunxiaoApiError(422, 'forbidden', 'YUNXIAO_FORBIDDEN', 403)
      }
    }),
    { code: 'YUNXIAO_FORBIDDEN' }
  )
  // scopeA 下的 codeup:groups 也应被同步驱逐，但 scopeB 不受影响
  const aAfterRevoke = await cache.getOrFetch({
    scope: scopeA,
    domain: 'codeup:groups',
    subKey: 'all',
    fetcher: async () => ['refetched-a']
  })
  assert.equal(aAfterRevoke.cache.hit, false)
  const bStillHit = await cache.getOrFetch({
    scope: scopeB,
    domain: 'codeup:groups',
    subKey: 'all',
    fetcher: async () => ['should-not-run']
  })
  assert.equal(bStillHit.cache.hit, true)
  assert.deepEqual(bStillHit.value, ['group-b'])
})

test('listRecentYunxiaoPipelines: 成对透传 executeStartTime+executeEndTime、24h严格边界过滤、分页复用缓存与7d空结果放宽30d', async (t) => {
  const now = 1_750_000_000_000
  const cache = new YunxiaoSwrCache({ now: () => now })
  const ctx = {
    apiBaseUrl: baseUrl,
    orgId: 'org-1',
    token: 'pat-recent',
    yunxiaoUserId: 'acc-alice',
    yunxiaoName: '张工'
  }

  const calls = mockFlowFetch(t, (path, query) => {
    if (path === 'pipelines') {
      assert.ok(query.executeStartTime, '必须传 executeStartTime')
      assert.ok(query.executeEndTime, '必须成对传 executeEndTime，否则云效忽略时间过滤')
      assert.ok(Number(query.executeEndTime) >= now, 'executeEndTime 不应早于当前时间')
      const start = Number(query.executeStartTime)
      const diffDays = Math.round((now - start) / 86_400_000)
      if (diffDays === 1) {
        // 模拟云效额外带出一条 36 小时前的旧流水线，验证本地二次时间边界过滤
        return [
          { pipelineId: '20', pipelineName: 'svc-2h-ago', groupId: 101 },
          { pipelineId: '21', pipelineName: 'svc-36h-old-leak', groupId: 101 },
          { pipelineId: '22', pipelineName: 'svc-running-26h', groupId: 102 }
        ]
      }
      if (diffDays <= 7) {
        return []
      }
      return [
        { pipelineId: '10', pipelineName: 'svc-old-success', groupId: 101 },
        { pipelineId: '11', pipelineName: 'svc-running', groupId: 102 },
        { pipelineId: '12', pipelineName: 'svc-newest-success', groupId: 101 }
      ]
    }
    if (path === 'pipelines/20/runs') {
      return [{ pipelineRunId: '200', status: 'SUCCESS', startTime: now - 2 * 3600_000, creatorAccountId: 'acc-alice' }]
    }
    if (path === 'pipelines/21/runs') {
      return [{ pipelineRunId: '210', status: 'SUCCESS', startTime: now - 36 * 3600_000, creatorAccountId: 'acc-other' }]
    }
    if (path === 'pipelines/22/runs') {
      return [{ pipelineRunId: '220', status: 'RUNNING', startTime: now - 26 * 3600_000, creatorAccountId: 'acc-alice' }]
    }
    if (path === 'pipelines/10/runs') {
      return [{ pipelineRunId: '100', status: 'SUCCESS', startTime: now - 10 * 86_400_000, creatorAccountId: 'acc-other' }]
    }
    if (path === 'pipelines/11/runs') {
      return [{ pipelineRunId: '110', status: 'RUNNING', startTime: now - 20 * 86_400_000, creatorAccountId: 'acc-alice' }]
    }
    if (path === 'pipelines/12/runs') {
      return [{ pipelineRunId: '120', status: 'SUCCESS', startTime: now - 8 * 86_400_000, creatorAccountId: 'acc-alice' }]
    }
    throw new Error(`unexpected path: ${path}`)
  })

  // 1. 验证近 24h：剔除 36h 前已结束记录(21)，保留运行中(22)与 2h 前记录(20)
  const dayRes = await listRecentYunxiaoPipelines(
    ctx,
    { windowDays: 1, page: 1, perPage: 10 },
    { cache, now: () => now }
  )
  assert.equal(dayRes.windowDays, 1)
  assert.equal(dayRes.actualWindowDays, 1)
  assert.equal(dayRes.fallbackApplied, false)
  assert.equal(dayRes.total, 2)
  assert.deepEqual(dayRes.items.map((p) => p.id), ['22', '20'])

  // 2. 验证近 7 天空结果自动放宽到 30 天 + 分页
  const page1 = await listRecentYunxiaoPipelines(
    ctx,
    { windowDays: 7, page: 1, perPage: 2 },
    {
      cache,
      now: () => now,
      lookupGroupNames: async () => new Map([[101, '核心服务组'], [102, '业务应用组']]),
      resolveAccountNames: async () => new Map([['acc-alice', '张工'], ['acc-other', '李工']])
    }
  )

  assert.equal(page1.windowDays, 7)
  assert.equal(page1.actualWindowDays, 30)
  assert.equal(page1.fallbackApplied, true)
  assert.equal(page1.total, 3)
  assert.equal(page1.page, 1)
  assert.equal(page1.perPage, 2)
  assert.equal(page1.runningCount, 1)
  // 第 1 页：RUNNING 置顶(11) → 最新 SUCCESS(12)
  assert.deepEqual(page1.items.map((p) => p.id), ['11', '12'])
  assert.equal(page1.items[0].groupName, '业务应用组')
  assert.equal(page1.items[0].latestRun?.creatorName, '张工')

  // 第 2 页与切换「仅看我触发」直接复用缓存，零新增云效请求
  const callsBeforeCachedOps = calls.length
  const page2 = await listRecentYunxiaoPipelines(
    ctx,
    { windowDays: 7, page: 2, perPage: 2 },
    { cache, now: () => now }
  )
  assert.equal(calls.length, callsBeforeCachedOps)
  assert.equal(page2.page, 2)
  assert.equal(page2.total, 3)
  assert.deepEqual(page2.items.map((p) => p.id), ['10'])

  // 超出最大页码时自动钳位回最后一页
  const clamped = await listRecentYunxiaoPipelines(
    ctx,
    { windowDays: 7, page: 9, perPage: 2 },
    { cache, now: () => now }
  )
  assert.equal(clamped.page, 2)
  assert.deepEqual(clamped.items.map((p) => p.id), ['10'])

  const mine = await listRecentYunxiaoPipelines(
    ctx,
    { windowDays: 7, mineOnly: true, page: 1, perPage: 10 },
    { cache, now: () => now }
  )
  assert.equal(calls.length, callsBeforeCachedOps)
  assert.deepEqual(mine.items.map((p) => p.id), ['11', '12'])
})

test('listYunxiaoPipelinesByIds 与 fetchLatestRunsForPipelines: 保持置顶顺序、支持分页、遵守可见性并就地修补缓存状态', async (t) => {
  let now = 1_760_000_000_000
  const cache = new YunxiaoSwrCache({ now: () => now })
  const ctx = { apiBaseUrl: baseUrl, orgId: 'org-1', token: 'pat-pin' }
  let runStatus = 'RUNNING'

  const calls = mockFlowFetch(t, (path) => {
    if (path === 'pipelines') {
      return [
        { pipelineId: 'p1', pipelineName: 'alpha-prod', groupId: 1 },
        { pipelineId: 'p2', pipelineName: 'beta-prod', groupId: 2 }
      ]
    }
    if (path === 'pipelines/p1/runs') {
      return [{ pipelineRunId: '1', status: 'SUCCESS', startTime: now - 3600_000, creatorAccountId: 'u1' }]
    }
    if (path === 'pipelines/p2/runs') {
      return [{ pipelineRunId: '2', status: runStatus, startTime: now - 60_000, endTime: runStatus === 'SUCCESS' ? now : null, creatorAccountId: 'u2' }]
    }
    throw new Error(`unexpected path: ${path}`)
  })

  const pinned = await listYunxiaoPipelinesByIds(
    ctx,
    { ids: ['p2', 'p-deleted', 'p1'], page: 1, perPage: 1 },
    { cache, now: () => now }
  )
  assert.equal(pinned.total, 2)
  assert.equal(pinned.page, 1)
  assert.deepEqual(pinned.items.map((p) => p.id), ['p2'])
  assert.deepEqual(pinned.missingIds, ['p-deleted'])
  assert.equal(pinned.items[0].latestRun?.status, 'RUNNING')

  const callsBeforePage2 = calls.length
  const pinnedPage2 = await listYunxiaoPipelinesByIds(
    ctx,
    { ids: ['p2', 'p-deleted', 'p1'], page: 2, perPage: 1 },
    { cache, now: () => now }
  )
  assert.equal(calls.length, callsBeforePage2)
  assert.deepEqual(pinnedPage2.items.map((p) => p.id), ['p1'])

  // 模拟 p2 执行完成，仅对 p2 发增量轮询
  runStatus = 'SUCCESS'
  now += 6_000
  const callsBeforePoll = calls.length
  const polled = await fetchLatestRunsForPipelines(ctx, ['p2'], { cache, now: () => now })
  assert.equal(calls.length - callsBeforePoll, 1)
  assert.equal(polled.items.p2?.status, 'SUCCESS')

  // 缓存已被就地修补，下次命中缓存直接看到 SUCCESS 而无需重拉全列表
  const pinnedAfterPoll = await listYunxiaoPipelinesByIds(
    ctx,
    { ids: ['p2', 'p-deleted', 'p1'], page: 1, perPage: 10 },
    { cache, now: () => now }
  )
  assert.equal(pinnedAfterPoll.cache.hit, true)
  assert.equal(pinnedAfterPoll.items[0].latestRun?.status, 'SUCCESS')
})

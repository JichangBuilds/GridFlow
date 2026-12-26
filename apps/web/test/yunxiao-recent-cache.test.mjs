import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  readPinnedPipelineIds,
  togglePinnedPipelineId,
  writePinnedPipelineIds
} from '../src/utils/pipeline-pins.ts'
import {
  buildFrontendYunxiaoScope,
  clearYunxiaoSwrCache,
  formatRelativeYunxiaoTime,
  readSwrSnapshot,
  writeSwrSnapshot
} from '../src/utils/yunxiao-swr-cache.ts'

function createMemoryStorage() {
  const map = new Map()
  return {
    get length() {
      return map.size
    },
    key(i) {
      return Array.from(map.keys())[i] ?? null
    },
    getItem(k) {
      return map.has(k) ? map.get(k) : null
    },
    setItem(k, v) {
      map.set(k, String(v))
    },
    removeItem(k) {
      map.delete(k)
    }
  }
}

test('pipeline-pins: 按用户与组织隔离持久化置顶流水线，新置顶排在最前并自动去重', () => {
  const storage = createMemoryStorage()
  assert.deepEqual(readPinnedPipelineIds(1, 'org-a', storage), [])

  let state = togglePinnedPipelineId([], '100001')
  assert.equal(state.pinned, true)
  assert.deepEqual(state.nextIds, ['100001'])

  state = togglePinnedPipelineId(state.nextIds, '999001')
  assert.deepEqual(state.nextIds, ['999001', '100001'])

  writePinnedPipelineIds(1, 'org-a', ['999001', '100001', '999001'], storage)
  assert.deepEqual(readPinnedPipelineIds(1, 'org-a', storage), ['999001', '100001'])
  // 其他用户或其他组织互不干扰
  assert.deepEqual(readPinnedPipelineIds(2, 'org-a', storage), [])
  assert.deepEqual(readPinnedPipelineIds(1, 'org-b', storage), [])

  // 取消置顶
  const removed = togglePinnedPipelineId(state.nextIds, '999001')
  assert.equal(removed.pinned, false)
  assert.deepEqual(removed.nextIds, ['100001'])

  // 损坏 JSON 安全兜底
  storage.setItem('pm_pipeline_pinned_ids:1:org-a', '{bad-json')
  assert.deepEqual(readPinnedPipelineIds(1, 'org-a', storage), [])
})

test('yunxiao-swr-cache: 快照读写、过期淘汰、按前缀清理与相对时间格式化', () => {
  const storage = createMemoryStorage()
  clearYunxiaoSwrCache(undefined, { storage })

  const scope = buildFrontendYunxiaoScope(7, 'org-x')
  const now = 1_750_000_000_000

  writeSwrSnapshot(
    scope,
    'flow:recent:7',
    { data: [{ id: '1' }], syncedAt: now, fingerprint: 'fp-1' },
    { now, storage }
  )
  writeSwrSnapshot(
    scope,
    'codeup:groups',
    { data: [{ id: 'g1' }], syncedAt: now, fingerprint: 'fp-g1' },
    { now, storage }
  )

  const hit = readSwrSnapshot(scope, 'flow:recent:7', 60_000, { now: now + 10_000, storage })
  assert.ok(hit)
  assert.equal(hit.fingerprint, 'fp-1')
  assert.deepEqual(hit.data, [{ id: '1' }])

  // 超期自动淘汰
  const expired = readSwrSnapshot(scope, 'flow:recent:7', 60_000, { now: now + 90_000, storage })
  assert.equal(expired, null)

  // 按前缀仅清理 flow，不影响 codeup
  writeSwrSnapshot(
    scope,
    'flow:recent:7',
    { data: [{ id: '2' }], syncedAt: now, fingerprint: 'fp-2' },
    { now, storage }
  )
  clearYunxiaoSwrCache(`${scope}:flow:`, { storage })
  assert.equal(readSwrSnapshot(scope, 'flow:recent:7', 60_000, { now, storage }), null)
  assert.ok(readSwrSnapshot(scope, 'codeup:groups', 60_000, { now, storage }))

  // 相对时间格式化
  assert.equal(formatRelativeYunxiaoTime(now - 5_000, now), '刚刚')
  assert.equal(formatRelativeYunxiaoTime(now - 42_000, now), '42 秒前')
  assert.equal(formatRelativeYunxiaoTime(now - 7 * 60_000, now), '7 分钟前')
})

import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  buildCodeGroupIndex,
  getCodeGroupBadgeStyle,
  getCodeGroupBreadcrumb,
  getCodeGroupInitial,
  getCodeGroupRelativePath,
  isRealCodeGroup,
  readPinnedCodeGroupIds,
  resolveVisibleDrillItems,
  writePinnedCodeGroupIds
} from '../src/utils/code-group-nav.ts'

const ORG_ID = '65f1a2b3c4d5e6f7a8b9c0d1'

function makeGroup(overrides) {
  return {
    id: '1',
    name: '默认组',
    path: 'default',
    pathWithNamespace: `${ORG_ID}/default`,
    displayPath: '默认组',
    parentId: null,
    depth: 0,
    visibility: 'private',
    description: null,
    webUrl: null,
    repoCount: 0,
    ...overrides
  }
}

const SAMPLE_GROUPS = [
  makeGroup({
    id: '100',
    name: '核心业务平台',
    path: 'acme-platform',
    pathWithNamespace: `${ORG_ID}/acme-platform`,
    displayPath: '核心业务平台',
    repoCount: 2
  }),
  makeGroup({
    id: '101',
    name: '核心平台服务',
    path: 'core',
    pathWithNamespace: `${ORG_ID}/acme-platform/core`,
    displayPath: '核心业务平台 / 核心平台服务',
    parentId: '100',
    depth: 1,
    repoCount: 4
  }),
  makeGroup({
    id: '102',
    name: '客户定制交付',
    path: 'clients',
    pathWithNamespace: `${ORG_ID}/acme-platform/clients`,
    displayPath: '核心业务平台 / 客户定制交付',
    parentId: '100',
    depth: 1,
    repoCount: 1
  }),
  makeGroup({
    id: '103',
    name: '示例客户交付线',
    path: 'client-a',
    pathWithNamespace: `${ORG_ID}/acme-platform/clients/client-a`,
    displayPath: '核心业务平台 / 客户定制交付 / 示例客户交付线',
    parentId: '102',
    depth: 2,
    repoCount: 3
  }),
  makeGroup({
    id: '200',
    name: '公共基础组件',
    path: 'shared-infra',
    pathWithNamespace: `${ORG_ID}/shared-infra`,
    displayPath: '公共基础组件',
    repoCount: 5
  }),
  makeGroup({
    id: 'derived:legacy',
    name: '历史推断组',
    path: 'legacy',
    pathWithNamespace: `${ORG_ID}/legacy`,
    displayPath: '历史推断组',
    derived: true,
    repoCount: 1
  })
]

test('buildCodeGroupIndex 正确聚合仓库数、继承顶级域色标并构建父子索引', () => {
  const index = buildCodeGroupIndex(SAMPLE_GROUPS, ORG_ID)

  assert.equal(index.roots.length, 3)
  assert.deepEqual(
    index.branchIds.sort(),
    ['100', '102'].sort(),
    '仅包含子组的节点应进入 branchIds'
  )

  const platform = index.byId.get('100')
  const clients = index.byId.get('102')
  const clientA = index.byId.get('103')

  assert.ok(platform && clients && clientA)
  assert.equal(platform.directRepoCount, 2)
  assert.equal(platform.totalRepoCount, 10)
  assert.equal(clients.totalRepoCount, 4)
  assert.equal(clientA.totalRepoCount, 3)

  // 同顶级业务域下的所有后代节点均继承顶层组名，确保共享同一套低饱和色标
  assert.equal(platform.rootGroupName, '核心业务平台')
  assert.equal(clients.rootGroupName, '核心业务平台')
  assert.equal(clientA.rootGroupName, '核心业务平台')
  assert.deepEqual(
    getCodeGroupBadgeStyle(clientA.rootGroupName),
    getCodeGroupBadgeStyle(platform.rootGroupName)
  )

  // 去除企业 orgId 前缀的相对 URL 路径
  assert.equal(clientA.relativePath, 'acme-platform/clients/client-a')
  assert.equal(getCodeGroupRelativePath(SAMPLE_GROUPS[0], ORG_ID), 'acme-platform')
  assert.equal(getCodeGroupInitial('  gridflow-web'), 'G')
  assert.equal(isRealCodeGroup(SAMPLE_GROUPS[0]), true)
  assert.equal(isRealCodeGroup(SAMPLE_GROUPS[5]), false)
})

test('getCodeGroupBreadcrumb 与 resolveVisibleDrillItems 正确支持下钻与全局跨层级搜索', () => {
  const index = buildCodeGroupIndex(SAMPLE_GROUPS, ORG_ID)

  // 1) 顶层视图只展示根节点
  const topItems = resolveVisibleDrillItems(index, null, '')
  assert.equal(topItems.length, 3)
  assert.deepEqual(getCodeGroupBreadcrumb(index, null), [])

  // 2) 下钻到「核心业务平台」后只展示直接子组
  const level1 = resolveVisibleDrillItems(index, '100', '')
  assert.deepEqual(
    level1.map((n) => n.group.id).sort(),
    ['101', '102'].sort()
  )
  assert.deepEqual(
    getCodeGroupBreadcrumb(index, '103').map((n) => n.group.name),
    ['核心业务平台', '客户定制交付', '示例客户交付线']
  )

  // 3) 即使处于顶层，全局搜索也能跨层级命中深层子组「示例客户交付线」并按匹配优先级排序
  const hitBySlug = resolveVisibleDrillItems(index, null, 'client-a')
  assert.equal(hitBySlug.length, 1)
  assert.equal(hitBySlug[0].group.id, '103')

  const hitByPrefix = resolveVisibleDrillItems(index, '102', '公共')
  assert.equal(hitByPrefix.length, 1)
  assert.equal(hitByPrefix[0].group.id, '200')

  // 4) 无效 drillParentId 自动安全回退到顶层列表
  const fallback = resolveVisibleDrillItems(index, 'not-exist', '')
  assert.equal(fallback.length, 3)
})

test('星标常用代码组按企业 orgId 独立持久化并自动去重', () => {
  const map = new Map()
  const storage = {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => map.set(k, String(v))
  }

  writePinnedCodeGroupIds('org-a', ['101', '103', '101'], storage)
  writePinnedCodeGroupIds('org-b', ['200'], storage)

  assert.deepEqual(readPinnedCodeGroupIds('org-a', storage), ['101', '103'])
  assert.deepEqual(readPinnedCodeGroupIds('org-b', storage), ['200'])
  assert.deepEqual(readPinnedCodeGroupIds('org-c', storage), [])
})

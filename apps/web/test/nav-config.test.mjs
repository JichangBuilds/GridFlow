import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  ALL_NAV_GROUPS,
  normalizeActiveRouteName,
  readInitialOpenGroups,
  resolveBreadcrumbMeta,
  SIDEBAR_GROUPS_STORAGE_KEY
} from '../src/components/layout/nav-config.ts'

test('nav-config: 分组结构合理精简，高频域默认展开且低频域默认收起', () => {
  const byKey = new Map(ALL_NAV_GROUPS.map((g) => [g.key, g]))

  // 版本发布合并入研发与发布，消灭单子项分组
  const devops = byKey.get('devops')
  assert.ok(devops)
  assert.equal(devops.label, '研发与发布')
  assert.equal(devops.defaultOpen, true)
  assert.deepEqual(
    devops.children.map((c) => c.name),
    ['code-repos', 'deployments', 'release-app-updates']
  )

  // 产品演示外链整合为行尾快捷打开入口
  const demo = byKey.get('demo')
  assert.ok(demo)
  assert.equal(demo.children.length, 1)
  assert.equal(demo.children[0].quickExternal?.path, '/demo')

  // 默认展开状态：项目管理 + 研发与发布展开，其余低频域收起
  const defaults = readInitialOpenGroups()
  assert.deepEqual(defaults, {
    project: true,
    devops: true,
    assets: false,
    help: false,
    demo: false,
    system: false
  })
})

test('nav-config: readInitialOpenGroups 支持持久化读取并对异常 JSON 安全兜底', () => {
  const store = new Map()
  const prevStorage = globalThis.localStorage
  globalThis.localStorage = {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => store.set(k, String(v)),
    removeItem: (k) => store.delete(k),
    clear: () => store.clear(),
    key: () => null,
    length: 0
  }

  try {
    store.set(SIDEBAR_GROUPS_STORAGE_KEY, JSON.stringify({ assets: true, project: false }))
    const loaded = readInitialOpenGroups()
    assert.equal(loaded.assets, true)
    assert.equal(loaded.project, false)
    assert.equal(loaded.devops, true)

    store.set(SIDEBAR_GROUPS_STORAGE_KEY, '{broken-json')
    const fallback = readInitialOpenGroups()
    assert.equal(fallback.project, true)
    assert.equal(fallback.assets, false)
  } finally {
    globalThis.localStorage = prevStorage
  }
})

test('nav-config: normalizeActiveRouteName 与 resolveBreadcrumbMeta 准确解析面包屑与文档子路由', () => {
  assert.equal(normalizeActiveRouteName('help-doc-create'), 'help-docs')
  assert.equal(normalizeActiveRouteName('help-doc-edit'), 'help-docs')
  assert.equal(normalizeActiveRouteName('assets-database-console'), 'assets-databases')
  assert.equal(normalizeActiveRouteName('sprints'), 'sprints')

  const assetsGroup = ALL_NAV_GROUPS.find((g) => g.key === 'assets')
  assert.ok(assetsGroup)
  const svcIdx = assetsGroup.children.findIndex((c) => c.name === 'assets-services')
  const dbIdx = assetsGroup.children.findIndex((c) => c.name === 'assets-databases')
  assert.ok(svcIdx >= 0 && dbIdx === svcIdx + 1, '数据库管理应紧跟在服务与端口之后')

  const dbConsoleCrumb = resolveBreadcrumbMeta('assets-database-console')
  assert.equal(dbConsoleCrumb.groupLabel, '资源台账')
  assert.equal(dbConsoleCrumb.pageLabel, 'SQL 工作台')

  assert.deepEqual(resolveBreadcrumbMeta('workbench'), {
    groupLabel: null,
    pageLabel: '工作台',
    description: '管理全局与个人研发双视角实时态势概览',
    icon: 'home'
  })

  const sprintCrumb = resolveBreadcrumbMeta('sprints')
  assert.equal(sprintCrumb.groupLabel, '项目管理')
  assert.equal(sprintCrumb.pageLabel, '双周迭代')

  const releaseCrumb = resolveBreadcrumbMeta('release-app-updates')
  assert.equal(releaseCrumb.groupLabel, '研发与发布')
  assert.equal(releaseCrumb.pageLabel, '应用热更新')

  const editCrumb = resolveBreadcrumbMeta('help-doc-edit')
  assert.equal(editCrumb.groupLabel, '帮助中心')
  assert.equal(editCrumb.pageLabel, '编辑文档')

  const fallback = resolveBreadcrumbMeta('unknown-route', '自定义标题')
  assert.equal(fallback.groupLabel, null)
  assert.equal(fallback.pageLabel, '自定义标题')
})

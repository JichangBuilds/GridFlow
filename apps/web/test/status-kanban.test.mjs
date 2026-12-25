/**
 * 双周迭代看板（kanban-layout.ts + StatusKanban.vue + KanbanCard.vue）逻辑单测与真实 SFC 组件回归测试：
 * - 列内按项目分组顺序、UNSCHEDULED 兜底归入 NOT_STARTED、逾期计数
 * - 组内三种排序规则（urgency / module / default）及已上线列排序特化
 * - 横向项目泳道聚合统计、独立折叠/全部折叠展开
 * - 真实 SFC 拖拽流转：目标折叠分组自动展开 + 泳道同项目拖拽生效 + 泳道跨项目拖放拦截
 */
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { after, before, test } from 'node:test'
import { createServer } from '../node_modules/vite/dist/node/index.js'
import vuePlugin from '../node_modules/@vitejs/plugin-vue/dist/index.mjs'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const WEB_ROOT = path.resolve(__dirname, '..')
const webRequire = createRequire(path.join(WEB_ROOT, 'package.json'))

function createClientVuePluginForTest() {
  const base = vuePlugin()
  const origTransform = base.transform
  return {
    ...base,
    transform(code, id, options) {
      return origTransform.call(this, code, id, { ...(options || {}), ssr: false })
    }
  }
}

class VNodeElement {
  constructor(tag) {
    this.nodeType = 1
    this.tag = tag
    this.props = {}
    this.listeners = {}
    this.children = []
    this.parentNode = null
    this.style = {}
  }
  setAttribute(k, v) {
    this.props[k] = v
  }
  removeAttribute(k) {
    delete this.props[k]
  }
  contains(node) {
    let cur = node
    while (cur) {
      if (cur === this) return true
      cur = cur.parentNode
    }
    return false
  }
  scrollIntoView() {}
  querySelector(selector) {
    const match = /^\[([^=\]]+)="([^"]+)"\]$/.exec(selector)
    if (!match) return null
    const [, attr, val] = match
    return this.findAll((el) => String(el.props[attr] ?? '') === val)[0] ?? null
  }
  click() {
    this.dispatch('click', {
      target: this,
      currentTarget: this,
      preventDefault() {},
      stopPropagation() {}
    })
  }
  dispatch(eventName, event = {}) {
    const fn = this.listeners[eventName]
    const payload = {
      currentTarget: this,
      target: this,
      preventDefault() {},
      stopPropagation() {},
      ...event
    }
    if (Array.isArray(fn)) {
      for (const h of fn) h(payload)
    } else if (typeof fn === 'function') {
      fn(payload)
    }
  }
  textContent() {
    let out = ''
    for (const c of this.children) {
      if (c.nodeType === 3) out += c.text
      else if (c.nodeType === 1) out += c.textContent()
    }
    return out
  }
  findAll(predicate, acc = []) {
    if (predicate(this)) acc.push(this)
    for (const c of this.children) {
      if (c.nodeType === 1) c.findAll(predicate, acc)
    }
    return acc
  }
}

class VNodeText {
  constructor(text) {
    this.nodeType = 3
    this.text = text
    this.parentNode = null
  }
}

class VNodeComment {
  constructor(text) {
    this.nodeType = 8
    this.text = text
    this.parentNode = null
  }
}

function createTestRenderer(vueMod) {
  const teleportTarget = new VNodeElement('div')
  return vueMod.createRenderer({
    querySelector: () => teleportTarget,
    createElement: (type) => new VNodeElement(type),
    createText: (text) => new VNodeText(text),
    createComment: (text) => new VNodeComment(text),
    setText: (node, text) => {
      node.text = text
    },
    setElementText: (el, text) => {
      el.children = [new VNodeText(text)]
    },
    insert: (child, parent, anchor) => {
      if (child.parentNode) {
        const prevIdx = child.parentNode.children.indexOf(child)
        if (prevIdx >= 0) child.parentNode.children.splice(prevIdx, 1)
      }
      child.parentNode = parent
      if (anchor) {
        const idx = parent.children.indexOf(anchor)
        if (idx >= 0) {
          parent.children.splice(idx, 0, child)
          return
        }
      }
      parent.children.push(child)
    },
    remove: (child) => {
      if (!child.parentNode) return
      const idx = child.parentNode.children.indexOf(child)
      if (idx >= 0) child.parentNode.children.splice(idx, 1)
      child.parentNode = null
    },
    parentNode: (node) => node.parentNode,
    nextSibling: (node) => {
      if (!node.parentNode) return null
      const idx = node.parentNode.children.indexOf(node)
      return idx >= 0 ? (node.parentNode.children[idx + 1] ?? null) : null
    },
    insertStaticContent: (content, parent, anchor) => {
      const node = new VNodeText(content)
      node.parentNode = parent
      if (anchor) {
        const idx = parent.children.indexOf(anchor)
        if (idx >= 0) {
          parent.children.splice(idx, 0, node)
          return [node, node]
        }
      }
      parent.children.push(node)
      return [node, node]
    },
    patchProp: (el, key, _prevValue, nextValue) => {
      if (key.startsWith('on') && key.length > 2) {
        const ev = key.slice(2).toLowerCase()
        if (nextValue) el.listeners[ev] = nextValue
        else delete el.listeners[ev]
      } else {
        el.props[key] = nextValue
      }
    }
  })
}

function makeProject(id, name, color = '#2563eb', sortOrder = id) {
  return {
    id,
    name,
    color,
    category: 'CUSTOMER',
    sortOrder,
    isArchived: false
  }
}

function makeItem(overrides = {}) {
  const project = overrides.project ?? makeProject(overrides.projectId ?? 1, '默认项目')
  return {
    id: overrides.id ?? 1,
    code: overrides.code ?? `REQ-20261224-00000${overrides.id ?? 1}`,
    projectId: project.id,
    project,
    moduleName: overrides.moduleName ?? '',
    type: overrides.type ?? 'REQ',
    description: overrides.description ?? `需求描述 #${overrides.id ?? 1}`,
    priority: overrides.priority ?? 'P1',
    ownerId: overrides.ownerId ?? 1,
    owner: overrides.owner ?? { id: 1, username: 'dev1', realName: '张工', role: 'MEMBER', isActive: true },
    sprintId: 10,
    sprint: { id: 10, name: '2026-12下', startDate: '2026-12-15', endDate: '2026-12-31', status: 'ACTIVE' },
    status: overrides.status ?? 'IN_PROGRESS',
    dueDate: overrides.dueDate ?? null,
    remark: overrides.remark ?? null,
    carryOverCount: overrides.carryOverCount ?? 0,
    sortOrder: overrides.sortOrder ?? overrides.id ?? 1,
    createdById: 1,
    createdAt: '2026-12-20T00:00:00.000Z',
    updatedAt: '2026-12-20T00:00:00.000Z',
    ...overrides,
    projectId: project.id,
    project
  }
}

async function flushPromises(ms = 10) {
  await new Promise((r) => setTimeout(r, ms))
}

let viteServer
let vueMod
let piniaMod
let renderer
let elStubs

before(async () => {
  const lsStore = new Map()
  globalThis.localStorage = {
    getItem: (k) => (lsStore.has(k) ? lsStore.get(k) : null),
    setItem: (k, v) => lsStore.set(k, String(v)),
    removeItem: (k) => lsStore.delete(k),
    clear: () => lsStore.clear()
  }
  globalThis.window = {
    navigator: { userAgent: 'Mozilla/5.0' },
    location: { origin: 'http://localhost:5173', pathname: '/sprints', href: '' },
    addEventListener: () => {},
    removeEventListener: () => {}
  }

  viteServer = await createServer({
    root: WEB_ROOT,
    configFile: false,
    plugins: [createClientVuePluginForTest()],
    resolve: {
      alias: {
        '@': path.join(WEB_ROOT, 'src')
      }
    },
    server: { middlewareMode: true, hmr: false },
    appType: 'custom',
    logLevel: 'silent',
    ssr: {
      external: ['vue', 'pinia', 'vue-router', 'element-plus', '@element-plus/icons-vue']
    }
  })

  vueMod = await import(pathToFileURL(webRequire.resolve('vue')).href)
  piniaMod = await import(pathToFileURL(path.join(WEB_ROOT, 'node_modules/pinia/dist/pinia.mjs')).href)
  renderer = createTestRenderer(vueMod)

  const { defineComponent, h } = vueMod
  const PassThrough = (name) =>
    defineComponent({
      name,
      setup(_props, { slots }) {
        return () => h('div', { class: `stub-${name}` }, slots.default?.())
      }
    })
  elStubs = {
    ElIcon: PassThrough('ElIcon'),
    ElSkeleton: PassThrough('ElSkeleton'),
    ElTooltip: PassThrough('ElTooltip')
  }

  const epMod = await import(pathToFileURL(path.join(WEB_ROOT, 'node_modules/element-plus/es/index.mjs')).href)
  epMod.ElMessage.success = () => {}
  epMod.ElMessage.warning = () => {}
  epMod.ElMessage.error = () => {}
})

after(async () => {
  if (viteServer) await viteServer.close()
})

test('kanban-layout: 列内按项目分组顺序遵循全局项目顺序，且 UNSCHEDULED 兜底归入 NOT_STARTED', async () => {
  const { buildKanbanColumns } = await viteServer.ssrLoadModule('/src/components/board/kanban-layout.ts')

  const projAlpha = makeProject(20, '示例客户A', '#2563eb', 1)
  const projBeta = makeProject(10, '示例客户B', '#16a34a', 2)
  const projects = [projAlpha, projBeta]

  const items = [
    makeItem({ id: 1, project: projBeta, status: 'IN_PROGRESS', priority: 'P2', sortOrder: 1 }),
    makeItem({ id: 2, project: projAlpha, status: 'IN_PROGRESS', priority: 'P1', sortOrder: 2 }),
    makeItem({ id: 3, project: projAlpha, status: 'UNSCHEDULED', priority: 'P0', sortOrder: 3 }),
    makeItem({ id: 4, project: projBeta, status: 'NOT_STARTED', priority: 'P1', sortOrder: 4 })
  ]

  const cols = buildKanbanColumns(items, {
    projects,
    sortMode: 'urgency',
    todayStr: '2026-12-24'
  })

  const inProgressCol = cols.find((c) => c.status === 'IN_PROGRESS')
  assert.deepEqual(
    inProgressCol.projectGroups.map((g) => g.projectId),
    [20, 10],
    '项目分组顺序必须遵循 workspace.projects（先示例客户A id=20，后示例客户B id=10）'
  )

  const notStartedCol = cols.find((c) => c.status === 'NOT_STARTED')
  assert.equal(notStartedCol.totalCount, 2, 'UNSCHEDULED 应兜底归入 NOT_STARTED，保证总数完整')
  assert.deepEqual(
    notStartedCol.projectGroups.map((g) => g.projectId),
    [20, 10]
  )
})

test('kanban-layout: 三种组内排序模式（urgency / module / default）与已上线列排序特化', async () => {
  const { buildKanbanColumns } = await viteServer.ssrLoadModule('/src/components/board/kanban-layout.ts')

  const proj = makeProject(1, '核心平台', '#2563eb', 1)
  const items = [
    makeItem({ id: 1, project: proj, status: 'IN_PROGRESS', priority: 'P2', moduleName: '订单管理', dueDate: '2026-12-20', sortOrder: 5 }), // 逾期但 P2
    makeItem({ id: 2, project: proj, status: 'IN_PROGRESS', priority: 'P0', moduleName: '', dueDate: '2026-12-30', sortOrder: 4 }),         // 未逾期 P0
    makeItem({ id: 3, project: proj, status: 'IN_PROGRESS', priority: 'P1', moduleName: '库存盘点', dueDate: '2026-12-25', sortOrder: 2 }), // 未逾期 P1 截止更近
    makeItem({ id: 4, project: proj, status: 'IN_PROGRESS', priority: 'P1', moduleName: '基础档案', dueDate: null, carryOverCount: 2, sortOrder: 1 }), // 未逾期 P1 无截止但结转
    makeItem({ id: 5, project: proj, status: 'IN_PROGRESS', priority: 'P1', moduleName: '基础档案', dueDate: null, carryOverCount: 0, sortOrder: 0 }), // 未逾期 P1 无截止非结转
    // 已上线列：不按逾期，按模块名 + sortOrder
    makeItem({ id: 11, project: proj, status: 'RELEASED', priority: 'P2', moduleName: '', dueDate: '2026-12-10', sortOrder: 1 }),
    makeItem({ id: 12, project: proj, status: 'RELEASED', priority: 'P1', moduleName: '采购单', dueDate: null, sortOrder: 3 }),
    makeItem({ id: 13, project: proj, status: 'RELEASED', priority: 'P0', moduleName: '报销单', dueDate: null, sortOrder: 2 })
  ]

  // 1) urgency：逾期(#1) > P0(#2) > P1早截止(#3) > P1结转(#4) > P1普通(#5)
  const urgencyCols = buildKanbanColumns(items, { projects: [proj], sortMode: 'urgency', todayStr: '2026-12-24' })
  const inProgUrgency = urgencyCols.find((c) => c.status === 'IN_PROGRESS').projectGroups[0]
  assert.equal(inProgUrgency.overdueCount, 1)
  assert.deepEqual(
    inProgUrgency.items.map((i) => i.id),
    [1, 2, 3, 4, 5]
  )

  // 已上线列 urgency：有模块名优先（zh-CN: 报销单 < 采购单），无模块置后(#11)
  const releasedUrgency = urgencyCols.find((c) => c.status === 'RELEASED').projectGroups[0]
  assert.equal(releasedUrgency.overdueCount, 0)
  assert.deepEqual(
    releasedUrgency.items.map((i) => i.id),
    [13, 12, 11]
  )

  // 2) module：有模块按 zh-CN 排序，未分模块置后；同模块按优先级/sortOrder
  const moduleCols = buildKanbanColumns(items, { projects: [proj], sortMode: 'module', todayStr: '2026-12-24' })
  const inProgModule = moduleCols.find((c) => c.status === 'IN_PROGRESS').projectGroups[0]
  assert.deepEqual(
    inProgModule.items.map((i) => i.id),
    [1, 5, 4, 3, 2],
    'zh-CN 模块顺序：订单管理(#1) < 基础档案(#5 sortOrder=0, #4 sortOrder=1) < 库存盘点(#3) < 未分模块(#2)'
  )

  // 3) default：严格遵循 sortOrder 升序
  const defaultCols = buildKanbanColumns(items, { projects: [proj], sortMode: 'default', todayStr: '2026-12-24' })
  const inProgDefault = defaultCols.find((c) => c.status === 'IN_PROGRESS').projectGroups[0]
  assert.deepEqual(
    inProgDefault.items.map((i) => i.id),
    [5, 4, 3, 2, 1]
  )
})

test('kanban-layout: buildKanbanSwimlanes 聚合项目泳道进度与逾期统计', async () => {
  const { buildKanbanSwimlanes } = await viteServer.ssrLoadModule('/src/components/board/kanban-layout.ts')

  const projA = makeProject(100, '示例客户A', '#2563eb', 1)
  const projB = makeProject(200, '示例客户B', '#16a34a', 2)
  const items = [
    makeItem({ id: 1, project: projA, status: 'RELEASED' }),
    makeItem({ id: 2, project: projA, status: 'PENDING_RELEASE', dueDate: '2026-12-20' }),
    makeItem({ id: 3, project: projA, status: 'IN_PROGRESS' }),
    makeItem({ id: 4, project: projA, status: 'NOT_STARTED' }),
    makeItem({ id: 5, project: projB, status: 'RELEASED' })
  ]

  const lanes = buildKanbanSwimlanes(items, {
    projects: [projA, projB],
    sortMode: 'urgency',
    todayStr: '2026-12-24'
  })

  assert.equal(lanes.length, 2)
  assert.equal(lanes[0].projectId, 100)
  assert.equal(lanes[0].total, 4)
  assert.equal(lanes[0].released, 1)
  assert.equal(lanes[0].pendingRelease, 1)
  assert.equal(lanes[0].inProgress, 1)
  assert.equal(lanes[0].notStarted, 1)
  assert.equal(lanes[0].overdueCount, 1)
  assert.equal(lanes[0].rate, 25)

  assert.equal(lanes[1].projectId, 200)
  assert.equal(lanes[1].rate, 100)
})

test('真实组件回归: StatusKanban 支持列内项目分组折叠/展开、拖拽自动展开目标分组，及横向泳道防跨项目误拖', async () => {
  const { default: StatusKanban } = await viteServer.ssrLoadModule('/src/components/board/StatusKanban.vue')
  const { workItemApi } = await viteServer.ssrLoadModule('/src/api/index.ts')
  const { useAuthStore } = await viteServer.ssrLoadModule('/src/stores/auth.ts')
  const { useWorkspaceStore } = await viteServer.ssrLoadModule('/src/stores/workspace.ts')

  const origUpdate = workItemApi.update
  const updateCalls = []
  workItemApi.update = async (id, payload) => {
    updateCalls.push({ id, payload })
    const found = itemsRef.value.find((it) => it.id === id)
    return { ...found, ...payload }
  }

  const projA = makeProject(1, '示例客户A', '#2563eb', 1)
  const projB = makeProject(2, '示例客户B', '#16a34a', 2)

  const { defineComponent, h, nextTick, ref } = vueMod
  const itemsRef = ref([
    makeItem({ id: 101, project: projA, moduleName: '耗材验收', status: 'IN_PROGRESS', description: '项目A开发中需求' }),
    makeItem({ id: 102, project: projA, moduleName: 'SPD结算', status: 'PENDING_RELEASE', description: '项目A待上线需求' }),
    makeItem({ id: 201, project: projB, moduleName: '器械入库', status: 'IN_PROGRESS', description: '项目B开发中需求' })
  ])
  const groupModeRef = ref('project')
  const sortModeRef = ref('urgency')
  const kanbanRef = ref(null)
  const allCollapsedEvents = []
  const updatedItems = []

  const pinia = piniaMod.createPinia()
  const Host = defineComponent({
    setup() {
      const auth = useAuthStore()
      auth.user = {
        id: 1,
        username: 'admin',
        realName: '刘工',
        role: 'ADMIN',
        isSuperAdmin: true,
        permissions: ['work_item:write', 'work_item:manage_all']
      }
      const ws = useWorkspaceStore()
      ws.projects = [projA, projB]

      return () =>
        h(StatusKanban, {
          ref: kanbanRef,
          items: itemsRef.value,
          groupMode: groupModeRef.value,
          sortMode: sortModeRef.value,
          onItemUpdated: (updated) => {
            updatedItems.push(updated)
            itemsRef.value = itemsRef.value.map((i) => (i.id === updated.id ? updated : i))
          },
          'onUpdate:allCollapsed': (val) => allCollapsedEvents.push(val)
        })
    }
  })

  const container = new VNodeElement('div')
  const app = renderer.createApp(Host)
  app.use(pinia)
  for (const [k, comp] of Object.entries(elStubs)) app.component(k, comp)
  app.mount(container)

  try {
    await nextTick()

    // 1) 列内项目分组模式：验证 IN_PROGRESS 列包含 2 个项目分组，且卡片不重复展示项目名
    const inProgGroups = container.findAll((el) =>
      String(el.props['data-project-group'] ?? '').startsWith('IN_PROGRESS-p-')
    )
    assert.deepEqual(
      inProgGroups.map((el) => el.props['data-project-group']),
      ['IN_PROGRESS-p-1', 'IN_PROGRESS-p-2']
    )
    const card101 = container.findAll((el) => String(el.props['data-kanban-card-id'] ?? '') === '101')[0]
    assert.ok(card101)
    assert.ok(card101.textContent().includes('耗材验收'), '分组模式下卡片应突出展示模块名')
    assert.equal(card101.textContent().includes('示例客户A'), false, '分组模式下卡片内部不再重复项目名')

    // 2) 折叠全部 -> 再全部展开
    kanbanRef.value.toggleAllGroups()
    await nextTick()
    assert.equal(allCollapsedEvents.at(-1), true, '一键折叠后应同步 allCollapsed=true')
    assert.equal(
      container.findAll((el) => el.props['data-kanban-card-id'] !== undefined).length,
      0,
      '全部折叠后所有卡片应隐藏'
    )

    kanbanRef.value.toggleAllGroups()
    await nextTick()
    assert.equal(allCollapsedEvents.at(-1), false)
    assert.equal(container.findAll((el) => el.props['data-kanban-card-id'] !== undefined).length, 3)

    // 3) 先手动折叠 PENDING_RELEASE 列的示例客户A分组，再把 #101 拖入 PENDING_RELEASE 列 -> 目标分组自动展开
    const targetGroupHead = container
      .findAll((el) => el.props['data-project-group'] === 'PENDING_RELEASE-p-1')[0]
      .findAll((el) => el.tag === 'button')[0]
    targetGroupHead.click()
    await nextTick()
    assert.equal(
      container.findAll((el) => String(el.props['data-kanban-card-id'] ?? '') === '102').length,
      0,
      '折叠 PENDING_RELEASE-p-1 后 #102 应暂时隐藏'
    )

    const dragCard101 = container.findAll((el) => String(el.props['data-kanban-card-id'] ?? '') === '101')[0]
    const pendingCol = container.findAll((el) => el.props['data-kanban-col'] === 'PENDING_RELEASE')[0]
    dragCard101.dispatch('dragstart', { dataTransfer: { effectAllowed: '', setData() {} } })
    pendingCol.dispatch('dragover', { dataTransfer: { dropEffect: '' } })
    pendingCol.dispatch('drop', {})
    await flushPromises(20)
    await nextTick()

    assert.equal(updateCalls.length, 1)
    assert.deepEqual(updateCalls[0], { id: 101, payload: { status: 'PENDING_RELEASE' } })
    assert.equal(updatedItems.length, 1)
    assert.equal(
      container.findAll((el) => String(el.props['data-kanban-card-id'] ?? '') === '101').length,
      1,
      '拖入被折叠的目标项目分组后应自动展开并可见落点卡片 #101'
    )
    assert.equal(
      container.findAll((el) => String(el.props['data-kanban-card-id'] ?? '') === '102').length,
      1,
      '同组既有卡片 #102 也随分组自动展开可见'
    )

    // 4) 切换到横向项目泳道模式
    groupModeRef.value = 'swimlane'
    await nextTick()
    const lanes = container.findAll((el) => el.props['data-swimlane-project'] !== undefined)
    assert.deepEqual(
      lanes.map((el) => Number(el.props['data-swimlane-project'])),
      [1, 2],
      '横向泳道应按项目顺序渲染 2 行泳道'
    )

    // 4a) 泳道内禁止跨项目误拖：拖项目B的 #201 放到项目A的 RELEASED 格 -> 不得触发更新
    const card201 = container.findAll((el) => String(el.props['data-kanban-card-id'] ?? '') === '201')[0]
    const wrongCell = container.findAll((el) => el.props['data-swimlane-cell'] === '1-RELEASED')[0]
    const dtWrong = { dropEffect: '' }
    card201.dispatch('dragstart', { dataTransfer: { effectAllowed: '', setData() {} } })
    wrongCell.dispatch('dragover', { dataTransfer: dtWrong })
    assert.equal(dtWrong.dropEffect, 'none', '跨项目泳道 dragover 必须拒绝放置')
    wrongCell.dispatch('drop', {})
    await flushPromises(20)
    assert.equal(updateCalls.length, 1, '跨项目泳道 drop 绝不可调用更新接口')

    // 4b) 泳道内同项目合法拖拽：拖项目B的 #201 放到项目B的 RELEASED 格 -> 正常流转
    const rightCell = container.findAll((el) => el.props['data-swimlane-cell'] === '2-RELEASED')[0]
    const dtRight = { dropEffect: '' }
    card201.dispatch('dragstart', { dataTransfer: { effectAllowed: '', setData() {} } })
    rightCell.dispatch('dragover', { dataTransfer: dtRight })
    assert.equal(dtRight.dropEffect, 'move')
    rightCell.dispatch('drop', {})
    await flushPromises(20)
    await nextTick()
    assert.equal(updateCalls.length, 2)
    assert.deepEqual(updateCalls[1], { id: 201, payload: { status: 'RELEASED' } })

    // 5) 切换到平铺模式：卡片应重新展示项目名
    groupModeRef.value = 'none'
    await nextTick()
    const flatCard101 = container.findAll((el) => String(el.props['data-kanban-card-id'] ?? '') === '101')[0]
    assert.ok(flatCard101.textContent().includes('示例客户A'), '平铺模式下卡片应展示项目名')
  } finally {
    app.unmount()
    workItemApi.update = origUpdate
  }
})

/**
 * 非管理员人员过滤与任务负载统计回归测试：
 * - shared: isAdminUser / isNonAdminUser 覆盖 role=ADMIN、isSuperAdmin=true、roles 含超管等场景
 * - workspace store: memberUsers 仅返回非管理员，adminUserIdSet 准确收集管理员 ID
 * - MemberLoadBoard.vue: 真实 SFC 渲染成员负载卡片时彻底排除管理员，保留非管理员与未分配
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
})

after(async () => {
  if (viteServer) await viteServer.close()
})

test('workspace.memberUsers 与 MemberLoadBoard 均只显示/统计非管理员', async () => {
  const { isAdminUser, isNonAdminUser } = await viteServer.ssrLoadModule('@proj-manager/shared')
  const { useWorkspaceStore } = await viteServer.ssrLoadModule('/src/stores/workspace.ts')
  const { default: MemberLoadBoard } = await viteServer.ssrLoadModule('/src/components/board/MemberLoadBoard.vue')

  assert.equal(isAdminUser({ role: 'ADMIN' }), true)
  assert.equal(isAdminUser({ role: 'MEMBER', isSuperAdmin: true }), true)
  assert.equal(isAdminUser({ role: 'MEMBER', roles: [{ isSuperAdmin: true }] }), true)
  assert.equal(isNonAdminUser({ role: 'MEMBER', isSuperAdmin: false }), true)
  assert.equal(isNonAdminUser({ role: 'ADMIN', isSuperAdmin: true }), false)

  const pinia = piniaMod.createPinia()
  const { defineComponent, h, nextTick } = vueMod

  const makeItem = (id, ownerId, owner) => ({
    id,
    code: `REQ-${id}`,
    projectId: 1,
    project: { id: 1, name: '核心平台', color: '#2563eb', category: 'PRODUCT' },
    moduleName: '通用优化',
    type: 'REQ',
    description: `任务 #${id}`,
    priority: 'P1',
    ownerId,
    owner,
    sprintId: 10,
    status: 'IN_PROGRESS',
    dueDate: null,
    remark: null,
    carryOverCount: 0,
    sortOrder: id,
    createdById: 1,
    createdAt: '2026-12-20T00:00:00.000Z',
    updatedAt: '2026-12-20T00:00:00.000Z'
  })

  const items = [
    makeItem(1, 1, { id: 1, realName: '刘纪昌', username: 'admin', role: 'ADMIN', isSuperAdmin: true }),
    makeItem(2, 2, { id: 2, realName: '停用超管', username: 'old_admin', role: 'MEMBER', isSuperAdmin: true }),
    makeItem(3, 3, { id: 3, realName: '李永吉', username: 'lyj', role: 'MEMBER', isSuperAdmin: false }),
    makeItem(4, null, null)
  ]

  let capturedMemberIds = []
  let capturedAdminIds = []

  const Host = defineComponent({
    setup() {
      const ws = useWorkspaceStore()
      ws.users = [
        { id: 1, username: 'admin', realName: '刘纪昌', role: 'ADMIN', isSuperAdmin: true, isActive: true, createdAt: '' },
        { id: 3, username: 'lyj', realName: '李永吉', role: 'MEMBER', isSuperAdmin: false, isActive: true, createdAt: '' },
        { id: 4, username: 'hsj', realName: '郝双江', role: 'MEMBER', isSuperAdmin: false, isActive: true, createdAt: '' }
      ]
      capturedMemberIds = ws.memberUsers.map((u) => u.id)
      capturedAdminIds = [...ws.adminUserIdSet]
      return () => h(MemberLoadBoard, { items })
    }
  })

  const container = new VNodeElement('div')
  const app = renderer.createApp(Host)
  app.use(pinia)
  for (const [k, comp] of Object.entries(elStubs)) app.component(k, comp)
  app.mount(container)

  try {
    await nextTick()
    assert.deepEqual(capturedMemberIds, [3, 4], 'workspace.memberUsers 应只包含非管理员成员')
    assert.deepEqual(capturedAdminIds, [1], 'workspace.adminUserIdSet 应包含管理员 ID')

    const text = container.textContent()
    assert.equal(text.includes('刘纪昌'), false, '成员负载视图不得展示管理员卡片')
    assert.equal(text.includes('停用超管'), false, '成员负载视图不得展示历史超管卡片')
    assert.ok(text.includes('李永吉'), '成员负载视图应正常展示非管理员成员')
    assert.ok(text.includes('未分配'), '成员负载视图应保留未分配任务卡片')
  } finally {
    app.unmount()
  }
})

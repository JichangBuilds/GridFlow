/**
 * 真实 Vue 3 SFC 组件与完整交互流程回归测试：
 * 通过 Vite 编译加载真实 .vue 单文件组件，使用 Vue 3 原生 createRenderer + 真实 Pinia + 真实 vue-router 挂载并驱动交互。
 *
 * 覆盖：
 *   ② WorkItemDraftRow.vue：挂载 -> 发起慢上传 -> 取消并卸载草稿 A -> 重开挂载草稿 B -> A 上传完成 -> 断言 B 零污染且无残留 uploading 态
 *   ⑧ HelpDocEditorView.vue：新建保存期间追加编辑 -> router.replace 卸载重挂载 + 异步 listSites/listCategories -> 保留追加编辑与未保存态并可再次保存；以及同实例路由切换不丢失
 *   ⑨ AttachmentPreviewModal.vue：损坏 %PDF-1.4（截断无 %%EOF）进入错误态 -> 点击「重试预览」恢复有效 PDF iframe -> 工具栏「重新加载」切换并回收 Blob URL -> 关闭/卸载全量 revoke
 */
import assert from 'node:assert/strict'
import { testWeeklyPanel } from './weekly-sfc.mjs'
import { testReportPermissions, testModelForm } from './model-sfc.mjs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { after, before, test } from 'node:test'
import { createServer } from '../node_modules/vite/dist/node/index.js'
import vuePlugin from '../node_modules/@vitejs/plugin-vue/dist/index.mjs'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const WEB_ROOT = path.resolve(__dirname, '..')
const webRequire = createRequire(path.join(WEB_ROOT, 'package.json'))

function createDomPurifyStubPlugin() {
  return {
    name: 'test-dompurify-stub',
    enforce: 'pre',
    resolveId(id) {
      if (id === 'dompurify') return '\0dompurify-stub'
    },
    load(id) {
      if (id === '\0dompurify-stub') {
        return 'export default { sanitize: (html) => String(html ?? "") }'
      }
    }
  }
}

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

// ---- 最小化虚拟 DOM 节点，驱动 Vue 3 createRenderer 挂载真实 SFC ----
class VNodeElement {
  constructor(tag) {
    this.nodeType = 1
    this.tag = tag
    this.props = {}
    this.listeners = {}
    this.children = []
    this.parentNode = null
    this.value = ''
    this.files = []
    this.options = []
    this.innerHTML = ''
    this.style = {}
  }
  get selectedIndex() {
    return -1
  }
  set selectedIndex(_v) {}
  setAttribute(k, v) {
    this.props[k] = v
  }
  removeAttribute(k) {
    delete this.props[k]
  }
  getRootNode() {
    return globalThis.document
  }
  scrollIntoView() {}
  focus() {}
  setSelectionRange() {}
  addEventListener(eventName, fn) {
    const key = eventName.toLowerCase()
    const existing = this.listeners[key]
    if (!existing) this.listeners[key] = [fn]
    else if (Array.isArray(existing)) existing.push(fn)
    else this.listeners[key] = [existing, fn]
  }
  removeEventListener(eventName, fn) {
    const key = eventName.toLowerCase()
    const existing = this.listeners[key]
    if (Array.isArray(existing)) {
      this.listeners[key] = existing.filter((h) => h !== fn)
    } else if (existing === fn) {
      delete this.listeners[key]
    }
  }
  click() {
    this.dispatch('click', {
      target: this,
      preventDefault() {},
      stopPropagation() {}
    })
  }
  dispatch(eventName, event = {}) {
    const fn = this.listeners[eventName]
    if (Array.isArray(fn)) {
      for (const h of fn) h(event)
    } else if (typeof fn === 'function') {
      fn(event)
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
        if (key === 'value') el.value = nextValue ?? ''
      }
    }
  })
}

function createElementPlusStubs(vueMod) {
  const { defineComponent, h } = vueMod
  const ElButton = defineComponent({
    name: 'ElButton',
    props: { disabled: Boolean, loading: Boolean, type: String, size: String, plain: Boolean, text: Boolean, link: Boolean, icon: [Object, Function] },
    emits: ['click'],
    setup(props, { slots, emit }) {
      return () =>
        h(
          'button',
          {
            type: 'button',
            disabled: props.disabled || props.loading,
            onClick: (e) => {
              if (!props.disabled && !props.loading) emit('click', e)
            }
          },
          slots.default?.()
        )
    }
  })
  const ElDialog = defineComponent({
    name: 'ElDialog',
    props: { modelValue: Boolean },
    emits: ['update:modelValue'],
    setup(props, { slots }) {
      return () =>
        props.modelValue
          ? h('div', { class: 'el-dialog-stub' }, [slots.header?.(), slots.default?.(), slots.footer?.()])
          : null
    }
  })
  const PassThrough = (name) =>
    defineComponent({
      name,
      setup(_props, { slots }) {
        return () =>
          h('div', { class: `stub-${name}` }, [
            slots.reference?.(),
            slots.default?.(),
            slots.header?.({ titleId: 'stub-title', titleClass: 'stub-title-cls', close: () => {} }),
            slots.footer?.()
          ])
      }
    })
  const ElImage = defineComponent({
    name: 'ElImage',
    props: { src: String },
    setup(props) {
      return () => h('img', { src: props.src })
    }
  })

  return {
    ElButton,
    ElDialog,
    ElImage,
    ElIcon: PassThrough('ElIcon'),
    ElInput: PassThrough('ElInput'),
    ElInputNumber: PassThrough('ElInputNumber'),
    ElSelect: PassThrough('ElSelect'),
    ElOption: PassThrough('ElOption'),
    ElOptionGroup: PassThrough('ElOptionGroup'),
    ElTreeSelect: PassThrough('ElTreeSelect'),
    ElSwitch: PassThrough('ElSwitch'),
    ElPopover: PassThrough('ElPopover'),
    ElCheckbox: PassThrough('ElCheckbox'),
    ElRadioGroup: PassThrough('ElRadioGroup'),
    ElRadioButton: PassThrough('ElRadioButton'),
    ElForm: PassThrough('ElForm'),
    ElFormItem: PassThrough('ElFormItem'),
    ElTooltip: PassThrough('ElTooltip'),
    ElTag: PassThrough('ElTag'),
    ElEmpty: PassThrough('ElEmpty'),
    ElSkeleton: PassThrough('ElSkeleton'),
    ElDrawer: PassThrough('ElDrawer')
  }
}

function deferred() {
  let resolve
  let reject
  const promise = new Promise((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

function buildValidPdfBytes(tag = 'ok') {
  const header = '%PDF-1.7\n'
  const obj1 = `1 0 obj\n<< /Type /Catalog /Pages 2 0 R /Info (${tag}) >>\nendobj\n`
  const obj2 = '2 0 obj\n<< /Type /Pages /Kids [] /Count 0 >>\nendobj\n'
  const xrefOffset = header.length + obj1.length + obj2.length
  const xref =
    'xref\n0 3\n0000000000 65535 f \n0000000009 00000 n \n0000000070 00000 n \n' +
    `trailer\n<< /Size 3 /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`
  return new TextEncoder().encode(header + obj1 + obj2 + xref)
}

async function flushPromises(ms = 5) {
  await new Promise((r) => setTimeout(r, ms))
}

let viteServer
let vueMod
let piniaMod
let routerMod
let renderer
let elStubs

before(async () => {
  // 安装最小浏览器全局桩（不污染全局 fetch 直到用例内部接管）
  const lsStore = new Map()
  globalThis.localStorage = {
    getItem: (k) => (lsStore.has(k) ? lsStore.get(k) : null),
    setItem: (k, v) => lsStore.set(k, String(v)),
    removeItem: (k) => lsStore.delete(k),
    clear: () => lsStore.clear()
  }
  const winListeners = new Map()
  globalThis.window = {
    navigator: { userAgent: 'Mozilla/5.0' },
    location: { origin: 'http://localhost:5173', pathname: '/help/docs/new', href: '' },
    addEventListener: (ev, fn) => {
      const set = winListeners.get(ev) ?? new Set()
      set.add(fn)
      winListeners.set(ev, set)
    },
    removeEventListener: (ev, fn) => {
      winListeners.get(ev)?.delete(fn)
    },
    requestAnimationFrame: (cb) => setTimeout(cb, 0),
    open: () => null
  }
  globalThis.Document = class Document {}
  globalThis.ShadowRoot = class ShadowRoot {}
  globalThis.history = {
    state: null,
    replaceState: () => {},
    pushState: () => {}
  }
  globalThis.document = Object.assign(new globalThis.Document(), {
    title: '',
    activeElement: null,
    addEventListener: () => {},
    removeEventListener: () => {},
    querySelector: () => null,
    createElement: (tag) => new VNodeElement(tag),
    body: {
      appendChild: () => {},
      removeChild: () => {}
    }
  })

  viteServer = await createServer({
    root: WEB_ROOT,
    configFile: false,
    plugins: [createDomPurifyStubPlugin(), createClientVuePluginForTest()],
    resolve: {
      alias: {
        '@': path.join(WEB_ROOT, 'src')
      }
    },
    server: { middlewareMode: true, hmr: false },
    appType: 'custom',
    logLevel: 'silent',
    ssr: {
      external: ['vue', 'pinia', 'vue-router', 'element-plus', '@element-plus/icons-vue'],
      noExternal: ['dompurify']
    }
  })

  // 与 Vite SSR external 加载同一套 ESM 单例（避免 pinia/vue-router CJS vs ESM 双实例）
  vueMod = await import(pathToFileURL(webRequire.resolve('vue')).href)
  piniaMod = await import(pathToFileURL(path.join(WEB_ROOT, 'node_modules/pinia/dist/pinia.mjs')).href)
  routerMod = await import(pathToFileURL(path.join(WEB_ROOT, 'node_modules/vue-router/dist/vue-router.mjs')).href)
  renderer = createTestRenderer(vueMod)
  elStubs = createElementPlusStubs(vueMod)

  // 静默 Element Plus ElMessage 在无真实 DOM 环境下的弹窗调用
  const epMod = await import(pathToFileURL(path.join(WEB_ROOT, 'node_modules/element-plus/es/index.mjs')).href)
  epMod.ElMessage.success = () => {}
  epMod.ElMessage.warning = () => {}
  epMod.ElMessage.error = () => {}
  epMod.ElMessage.info = () => {}
  epMod.ElMessageBox.confirm = async () => 'confirm'
})

after(async () => {
  if (viteServer) await viteServer.close()
})

test('缺陷②真实组件回归: WorkItemDraftRow 取消卸载草稿 A 后重开挂载草稿 B，A 的在途慢上传彻底隔离零污染', async () => {
  const { default: WorkItemDraftRow } = await viteServer.ssrLoadModule('/src/components/grid/WorkItemDraftRow.vue')
  const { storageApi } = await viteServer.ssrLoadModule('/src/api/index.ts')
  const { useAuthStore } = await viteServer.ssrLoadModule('/src/stores/auth.ts')
  const { useWorkspaceStore } = await viteServer.ssrLoadModule('/src/stores/workspace.ts')

  const slowFileUploadA = deferred()
  const slowImgUploadA = deferred()
  const origUploadFile = storageApi.uploadFile
  const origUploadImage = storageApi.uploadImage
  storageApi.uploadFile = async () => slowFileUploadA.promise
  storageApi.uploadImage = async () => slowImgUploadA.promise

  const pinia = piniaMod.createPinia()
  const { defineComponent, h, nextTick, reactive, ref } = vueMod

  const makeFreshDraft = (id) =>
    reactive({
      _draftId: id,
      projectId: 1,
      moduleName: '',
      type: 'REQ',
      description: '',
      priority: 'P1',
      ownerId: null,
      sprintId: null,
      status: 'NOT_STARTED',
      remark: ''
    })

  const draftA = makeFreshDraft(1)
  const draftB = makeFreshDraft(2)
  const showDraft = ref(true)
  const currentDraft = ref(draftA)
  const draftToken = ref(1)
  const draftCompRef = ref(null)
  const uploadingEvents = []

  const Host = defineComponent({
    setup() {
      const auth = useAuthStore()
      auth.user = {
        id: 1,
        username: 'admin',
        realName: '管理员',
        role: 'ADMIN',
        isSuperAdmin: true,
        permissions: ['work_item:write', 'work_item:manage_all']
      }
      const ws = useWorkspaceStore()
      ws.projects = [{ id: 1, name: '测试项目', color: '#2563eb', category: 'PRODUCT', sortOrder: 1, isArchived: false }]
      ws.users = [{ id: 1, username: 'admin', realName: '管理员', role: 'ADMIN', isActive: true }]
      ws.sprints = []

      return () =>
        h(
          'tbody',
          {},
          showDraft.value
            ? [
                h(WorkItemDraftRow, {
                  key: `draft-${draftToken.value}`,
                  ref: draftCompRef,
                  draft: currentDraft.value,
                  draftToken: draftToken.value,
                  showSprintColumn: false,
                  saving: false,
                  colSpan: 10,
                  onUploadingChange: (v) => uploadingEvents.push(v)
                })
              ]
            : []
        )
    }
  })

  const container = new VNodeElement('table')
  const app = renderer.createApp(Host)
  app.use(pinia)
  for (const [k, comp] of Object.entries(elStubs)) app.component(k, comp)
  app.directive('loading', {})
  app.mount(container)

  try {
    await nextTick()
    assert.ok(draftCompRef.value, '草稿 A 组件应已挂载')

    // 1) 在草稿 A 上同时发起描述附件慢上传与备注截图慢上传
    const fileInputs = container.findAll((el) => el.tag === 'input' && el.props.type === 'file')
    assert.equal(fileInputs.length, 4, '应存在描述/备注的截图与附件 4 个文件输入框')
    const [, descAttachInput, remarkImgInput] = fileInputs

    const fakePdf = { name: 'draft-A-spec.pdf', type: 'application/pdf', size: 1024 }
    const fakePng = { name: 'draft-A-shot.png', type: 'image/png', size: 2048 }
    descAttachInput.files = [fakePdf]
    descAttachInput.dispatch('change', { target: descAttachInput })
    remarkImgInput.files = [fakePng]
    remarkImgInput.dispatch('change', { target: remarkImgInput })
    await nextTick()

    assert.equal(draftCompRef.value.isUploading(), true, '草稿 A 慢上传进行中必须处于 uploading 状态')

    // 2) 取消并卸载草稿 A（触发真实 onBeforeUnmount），再重新打开全新独立对象草稿 B
    showDraft.value = false
    draftToken.value += 1
    await nextTick()
    assert.equal(draftCompRef.value, null, '取消草稿 A 后组件应完全卸载')

    currentDraft.value = draftB
    draftToken.value += 1
    showDraft.value = true
    await nextTick()
    assert.ok(draftCompRef.value, '草稿 B 组件应重新挂载')
    assert.equal(draftCompRef.value.isUploading(), false, '草稿 B 初始绝不能有残留 uploading 状态')

    // 3) 此时草稿 A 的两个在途慢上传 resolve
    slowFileUploadA.resolve({
      url: '/api/storage/obs/file?cid=1&key=draft-a.pdf&name=draft-A-spec.pdf&sig=111111111111111111111111',
      name: 'draft-A-spec.pdf',
      ext: 'pdf',
      size: 1024
    })
    slowImgUploadA.resolve({
      url: '/api/storage/obs/image?cid=1&key=draft-a.png&sig=222222222222222222222222',
      name: 'draft-A-shot.png'
    })
    await flushPromises(20)
    await nextTick()

    // 4) 严格断言：草稿 B 与草稿 A 均零污染，且草稿 B 无残留 uploading 状态
    assert.equal(draftB.description, '', '草稿 A 的延迟附件绝不可串入草稿 B 的 description')
    assert.equal(draftB.remark, '', '草稿 A 的延迟截图绝不可串入草稿 B 的 remark')
    assert.equal(draftA.description, '', '卸载后草稿 A 自身也不得被过期回调写回')
    assert.equal(draftA.remark, '', '卸载后草稿 A 备注也不得被过期回调写回')
    assert.equal(draftCompRef.value.isUploading(), false, '草稿 B 不得出现残留 uploading 态')

    // 5) 验证同实例切换 props.draft 引用也能立刻隔离旧上传
    const slowFileUploadB = deferred()
    storageApi.uploadFile = async () => slowFileUploadB.promise
    const inputsB = container.findAll((el) => el.tag === 'input' && el.props.type === 'file')
    inputsB[1].files = [{ name: 'draft-B-old.pdf', type: 'application/pdf', size: 512 }]
    inputsB[1].dispatch('change', { target: inputsB[1] })
    await nextTick()
    assert.equal(draftCompRef.value.isUploading(), true)

    const draftC = makeFreshDraft(3)
    currentDraft.value = draftC
    await nextTick()
    assert.equal(draftCompRef.value.isUploading(), false, '切换 draft 引用后应立刻归零上传态')
    slowFileUploadB.resolve({
      url: '/api/storage/obs/file?cid=1&key=draft-b.pdf&name=draft-B-old.pdf&sig=333333333333333333333333',
      name: 'draft-B-old.pdf',
      ext: 'pdf',
      size: 512
    })
    await flushPromises(20)
    assert.equal(draftC.description, '', '切换 draft 引用后旧上传不得污染新草稿 C')
  } finally {
    app.unmount()
    storageApi.uploadFile = origUploadFile
    storageApi.uploadImage = origUploadImage
  }
})

test('核实项⑧真实组件回归: HelpDocEditorView 新建保存期间追加编辑，卸载重挂载与同实例路由切换均完整保留且不提前清缓存', async () => {
  const { default: HelpDocEditorView } = await viteServer.ssrLoadModule('/src/views/help/HelpDocEditorView.vue')
  const { helpApi } = await viteServer.ssrLoadModule('/src/api/help.ts')
  const { useAuthStore } = await viteServer.ssrLoadModule('/src/stores/auth.ts')
  const { clearPendingCreatedDocState } = await viteServer.ssrLoadModule('/src/utils/editor-save-guard.ts')

  const origApis = {
    listSites: helpApi.listSites,
    listCategories: helpApi.listCategories,
    listDocs: helpApi.listDocs,
    getDoc: helpApi.getDoc,
    createDoc: helpApi.createDoc,
    updateDoc: helpApi.updateDoc
  }

  async function runScenario(forceRemountWithKey) {
    const createDeferred = deferred()
    let getDocCalls = 0
    let lastUpdatePayload = null

    helpApi.listSites = async () => {
      // 模拟真实异步网络延迟，确保 router.replace 先 resolve 之后 listSites/listCategories 才返回
      await flushPromises(25)
      return { items: [{ id: 1, name: '通用版', productLine: '产品线A', customerName: '通用版', isGeneral: true, status: 'ACTIVE', sharedAudienceNames: [] }] }
    }
    helpApi.listCategories = async () => {
      await flushPromises(25)
      return { items: [{ id: 10, siteId: 1, parentId: null, name: '入门指南', slug: 'intro', sortOrder: 1, status: 'ACTIVE', isDefaultOpen: true, allowedSiteIds: [1, null] }] }
    }
    helpApi.listDocs = async () => ({ items: [] })
    helpApi.getDoc = async () => {
      getDocCalls++
      return {
        id: 888,
        siteId: 1,
        categoryId: 10,
        title: '新建文档标题',
        slug: 'new-doc-slug',
        summary: '',
        content: '第一段（服务端旧内容）',
        status: 'DRAFT',
        sortOrder: 0,
        isPinned: false,
        internalNote: ''
      }
    }
    helpApi.createDoc = async () => createDeferred.promise
    helpApi.updateDoc = async (_id, payload) => {
      lastUpdatePayload = payload
      return { id: 888, ...payload }
    }

    const pinia = piniaMod.createPinia()
    const router = routerMod.createRouter({
      history: routerMod.createMemoryHistory(),
      routes: [
        { path: '/help/docs/new', name: 'help-doc-create', component: HelpDocEditorView },
        { path: '/help/docs/:id/edit', name: 'help-doc-edit', component: HelpDocEditorView }
      ]
    })
    await router.push('/help/docs/new?siteId=1&categoryId=10')
    await router.isReady()

    const { defineComponent, h, nextTick } = vueMod
    const Shell = defineComponent({
      setup() {
        const auth = useAuthStore()
        auth.user = {
          id: 1,
          username: 'admin',
          realName: '管理员',
          role: 'ADMIN',
          isSuperAdmin: true,
          permissions: ['help:doc:view', 'help:doc:manage']
        }
        return () =>
          h(routerMod.RouterView, null, {
            default: ({ Component, route }) =>
              Component ? h(Component, forceRemountWithKey ? { key: route.fullPath } : {}) : null
          })
      }
    })

    const container = new VNodeElement('div')
    const app = renderer.createApp(Shell)
    app.use(pinia)
    app.use(router)
    for (const [k, comp] of Object.entries(elStubs)) app.component(k, comp)
    app.directive('loading', {})
    app.mount(container)

    try {
      await flushPromises(50)
      await nextTick()

      // 1) 输入标题和正文初稿
      const titleInput = container.findAll((el) => el.tag === 'input' && el.props.class === 'editor-title-input')[0]
      const contentTa = container.findAll((el) => el.tag === 'textarea')[0]
      assert.ok(titleInput && contentTa, '应渲染标题输入框与 Markdown 正文编辑器')

      titleInput.value = '新建文档标题'
      titleInput.dispatch('input', { target: titleInput })
      contentTa.value = '第一段（初始提交内容）'
      contentTa.dispatch('input', { target: contentTa })
      await nextTick()

      // 2) 点击「存草稿」触发 helpApi.createDoc（在途）
      const draftBtn = container.findAll((el) => el.tag === 'button' && el.textContent().includes('存草稿'))[0]
      assert.ok(draftBtn, '应找到存草稿按钮')
      draftBtn.click()
      await nextTick()

      // 3) 保存请求仍在途期间，用户继续在编辑器追加输入
      contentTa.value = '第一段（初始提交内容）\n第二段（保存期间追加编辑）'
      contentTa.dispatch('input', { target: contentTa })
      await nextTick()

      // 4) createDoc 返回新文档 ID=888，触发 router.replace 到 /help/docs/888/edit
      createDeferred.resolve({ id: 888 })
      await flushPromises(80)
      await nextTick()

      assert.equal(router.currentRoute.value.name, 'help-doc-edit')
      assert.equal(router.currentRoute.value.params.id, '888')
      assert.equal(getDocCalls, 0, '交接成功时不得调用 getDoc 用服务端旧内容回盖表单')

      // 5) 断言重挂载/切路由后的编辑器完整保留追加内容且维持「未保存」脏状态
      const afterTa = container.findAll((el) => el.tag === 'textarea')[0]
      assert.equal(
        afterTa.value,
        '第一段（初始提交内容）\n第二段（保存期间追加编辑）',
        `${forceRemountWithKey ? '卸载重挂载' : '同实例路由切换'}后必须完整保留保存期间追加的编辑`
      )
      assert.ok(
        container.textContent().includes('未保存'),
        `${forceRemountWithKey ? '卸载重挂载' : '同实例路由切换'}后 isDirty 必须保持为 true（显示未保存提示）`
      )

      // 6) 再次点击「存草稿」，确认将追加编辑内容提交到 updateDoc 且清空未保存态
      const draftBtn2 = container.findAll((el) => el.tag === 'button' && el.textContent().includes('存草稿'))[0]
      draftBtn2.click()
      await flushPromises(30)
      await nextTick()
      assert.equal(lastUpdatePayload?.content, '第一段（初始提交内容）\n第二段（保存期间追加编辑）')
      assert.equal(container.textContent().includes('未保存'), false, '二次保存成功后未保存标记应消失')
    } finally {
      app.unmount()
      clearPendingCreatedDocState(888)
    }
  }

  try {
    // (a) 完整 unmount -> remount -> async listSites/listCategories 流程
    await runScenario(true)
    // (b) 同实例路由 params 变更流程
    await runScenario(false)
  } finally {
    Object.assign(helpApi, origApis)
  }
})

test('核实项⑨真实组件回归: AttachmentPreviewModal 损坏 PDF 进入错误态并可点击重试恢复，工具栏重载与关闭严格回收 Blob URL', async () => {
  const { default: AttachmentPreviewModal } = await viteServer.ssrLoadModule(
    '/src/components/common/AttachmentPreviewModal.vue'
  )
  const { openAttachmentPreview, closeAttachmentPreview } = await viteServer.ssrLoadModule(
    '/src/composables/useAttachmentPreview.ts'
  )

  const createdBlobUrls = []
  const revokedBlobUrls = []
  let blobSeq = 1
  const origCreateObjUrl = URL.createObjectURL
  const origRevokeObjUrl = URL.revokeObjectURL
  const origFetch = globalThis.fetch

  URL.createObjectURL = () => {
    const u = `blob:sfc-pdf-${blobSeq++}`
    createdBlobUrls.push(u)
    return u
  }
  URL.revokeObjectURL = (u) => {
    revokedBlobUrls.push(u)
  }

  let fetchAttempt = 0
  globalThis.fetch = async () => {
    fetchAttempt += 1
    if (fetchAttempt === 1) {
      // 首次返回 HTTP 200 + application/pdf + 有效 %PDF-1.4 头，但截断损坏无 %%EOF
      return new Response(
        new TextEncoder().encode('%PDF-1.4\n1 0 obj\n<< /Type /Catalog /Length 1024 >>\nstream\ntruncated-binary-body'),
        {
          status: 200,
          headers: { 'content-type': 'application/pdf' }
        }
      )
    }
    return new Response(buildValidPdfBytes(`attempt-${fetchAttempt}`), {
      status: 200,
      headers: { 'content-type': 'application/pdf' }
    })
  }

  const container = new VNodeElement('div')
  const app = renderer.createApp(AttachmentPreviewModal)
  for (const [k, comp] of Object.entries(elStubs)) app.component(k, comp)
  app.directive('loading', {})
  app.mount(container)

  try {
    const { nextTick } = vueMod

    // 1) 打开损坏 PDF -> 必须进入错误态且展示「重试预览」按钮，不渲染 iframe
    openAttachmentPreview({
      name: '损坏需求书.pdf',
      url: '/api/storage/obs/file?cid=1&key=a.pdf&name=a.pdf&sig=1234567890abcdef12345678',
      ext: 'pdf',
      size: 2048
    })
    await flushPromises(30)
    await nextTick()

    assert.equal(fetchAttempt, 1)
    assert.ok(container.textContent().includes('在线预览加载失败'), '损坏 PDF 必须进入组件错误态')
    assert.ok(container.textContent().includes('%%EOF'), '错误信息应明确提示文件损坏/缺少结束标记')
    assert.equal(container.findAll((el) => el.tag === 'iframe').length, 0, '错误态下不得挂载 iframe')

    // 2) 点击错误态的「重试预览」按钮 -> 再次拉取有效 PDF 成功渲染 iframe
    const retryBtn = container.findAll((el) => el.tag === 'button' && el.textContent().includes('重试预览'))[0]
    assert.ok(retryBtn, '错误态下必须显示「重试预览」按钮')
    retryBtn.click()
    await flushPromises(30)
    await nextTick()

    assert.equal(fetchAttempt, 2)
    assert.equal(container.textContent().includes('在线预览加载失败'), false)
    const iframes = container.findAll((el) => el.tag === 'iframe')
    assert.equal(iframes.length, 1, '重试成功后应渲染 PDF iframe')
    assert.equal(iframes[0].props.src, 'blob:sfc-pdf-1')

    // 3) PDF 工具栏常驻「重新加载」按钮可用，且点击后回收旧 Blob URL 并生成新 Blob URL
    const reloadBtn = container.findAll((el) => el.tag === 'button' && el.textContent().includes('重新加载'))[0]
    assert.ok(reloadBtn, 'PDF 正常态工具栏应提供常驻「重新加载」按钮')
    reloadBtn.click()
    await flushPromises(30)
    await nextTick()

    assert.equal(fetchAttempt, 3)
    assert.deepEqual(revokedBlobUrls, ['blob:sfc-pdf-1'], '重新加载必须回收旧 Blob URL')
    assert.equal(container.findAll((el) => el.tag === 'iframe')[0].props.src, 'blob:sfc-pdf-2')

    // 4) 关闭弹窗 -> 回收最后一个 Blob URL，零泄漏
    closeAttachmentPreview()
    await nextTick()
    assert.deepEqual(revokedBlobUrls, ['blob:sfc-pdf-1', 'blob:sfc-pdf-2'])
    assert.deepEqual(createdBlobUrls, ['blob:sfc-pdf-1', 'blob:sfc-pdf-2'])
  } finally {
    closeAttachmentPreview()
    app.unmount()
    URL.createObjectURL = origCreateObjUrl
    URL.revokeObjectURL = origRevokeObjUrl
    globalThis.fetch = origFetch
  }
})

test('缺口③真实组件回归: AttachmentPreviewModal 拦截 46 字节假交叉引用对象 PDF 进入错误态，点击「重试预览」恢复有效 PDF iframe', async () => {
  const { default: AttachmentPreviewModal } = await viteServer.ssrLoadModule(
    '/src/components/common/AttachmentPreviewModal.vue'
  )
  const { openAttachmentPreview, closeAttachmentPreview } = await viteServer.ssrLoadModule(
    '/src/composables/useAttachmentPreview.ts'
  )

  const createdBlobUrls = []
  const revokedBlobUrls = []
  let blobSeq = 1
  const origCreateObjUrl = URL.createObjectURL
  const origRevokeObjUrl = URL.revokeObjectURL
  const origFetch = globalThis.fetch

  URL.createObjectURL = () => {
    const u = `blob:sfc-crafted46-${blobSeq++}`
    createdBlobUrls.push(u)
    return u
  }
  URL.revokeObjectURL = (u) => {
    revokedBlobUrls.push(u)
  }

  const crafted46Bytes = new TextEncoder().encode('%PDF-1.4\n1 0 obj\nnull\nendobj\nstartxref\n9\n%%EOF')
  assert.equal(crafted46Bytes.byteLength, 46)

  let fetchAttempt = 0
  globalThis.fetch = async () => {
    fetchAttempt += 1
    if (fetchAttempt === 1) {
      return new Response(crafted46Bytes, {
        status: 200,
        headers: { 'content-type': 'application/pdf' }
      })
    }
    return new Response(buildValidPdfBytes(`recovered-${fetchAttempt}`), {
      status: 200,
      headers: { 'content-type': 'application/pdf' }
    })
  }

  const container = new VNodeElement('div')
  const app = renderer.createApp(AttachmentPreviewModal)
  for (const [k, comp] of Object.entries(elStubs)) app.component(k, comp)
  app.directive('loading', {})
  app.mount(container)

  try {
    const { nextTick } = vueMod

    openAttachmentPreview({
      name: '伪造交叉引用.pdf',
      url: '/api/storage/obs/file?cid=1&key=crafted46.pdf&name=crafted46.pdf&sig=1234567890abcdef12345678',
      ext: 'pdf',
      size: 46
    })
    await flushPromises(30)
    await nextTick()

    assert.equal(fetchAttempt, 1)
    assert.ok(container.textContent().includes('在线预览加载失败'), '46 字节假 XRef PDF 必须进入组件错误态')
    assert.ok(container.textContent().includes('交叉引用'), '错误信息应提示交叉引用结构损坏')
    assert.equal(container.findAll((el) => el.tag === 'iframe').length, 0, '错误态不得渲染 iframe')
    assert.equal(createdBlobUrls.length, 0, '损坏 PDF 不得创建 Blob URL')

    // 点击「重试预览」恢复加载合法 PDF 并渲染 iframe
    const retryBtn = container.findAll((el) => el.tag === 'button' && el.textContent().includes('重试预览'))[0]
    assert.ok(retryBtn, '错误态必须提供「重试预览」按钮')
    retryBtn.click()
    await flushPromises(30)
    await nextTick()

    assert.equal(fetchAttempt, 2)
    assert.equal(container.textContent().includes('在线预览加载失败'), false)
    const iframes = container.findAll((el) => el.tag === 'iframe')
    assert.equal(iframes.length, 1, '重试成功后必须恢复渲染 PDF iframe')
    assert.equal(iframes[0].props.src, 'blob:sfc-crafted46-1')

    closeAttachmentPreview()
    await nextTick()
    assert.deepEqual(revokedBlobUrls, ['blob:sfc-crafted46-1'])
  } finally {
    closeAttachmentPreview()
    app.unmount()
    URL.createObjectURL = origCreateObjUrl
    URL.revokeObjectURL = origRevokeObjUrl
    globalThis.fetch = origFetch
  }
})

test('真实组件回归: PublicFeedbackView 排期/版本列与详情抽屉正确回显排期迭代名称并去重提示文案', async () => {
  const { default: PublicFeedbackView } = await viteServer.ssrLoadModule('/src/views/PublicFeedbackView.vue')
  const { publicFeedbackApi } = await viteServer.ssrLoadModule('/src/api/feedback.ts')

  const ssStore = new Map()
  const prevSessionStorage = globalThis.sessionStorage
  globalThis.sessionStorage = {
    getItem: (k) => (ssStore.has(k) ? ssStore.get(k) : null),
    setItem: (k, v) => ssStore.set(k, String(v)),
    removeItem: (k) => ssStore.delete(k),
    clear: () => ssStore.clear()
  }

  const origFetchPortal = publicFeedbackApi.fetchPortal
  const portalPayload = {
    requiresPasscode: false,
    board: {
      name: '示例客户',
      code: 'DEMO',
      color: '#2563eb',
      allowPublicSubmit: false,
      imageUploadEnabled: false,
      sections: [],
      stats: {
        total: 5,
        pending: 1,
        confirmed: 1,
        scheduled: 2,
        inProgress: 0,
        completed: 0,
        released: 1,
        deferred: 0,
        rejected: 0,
        resolutionRate: 20
      }
    },
    items: [
      {
        id: 1,
        seqNo: 5,
        displayCode: 'DEMO-005',
        sectionId: null,
        sectionName: null,
        moduleName: '台账管理',
        reporterName: '反馈人甲',
        reportedAt: '2026-12-18',
        type: 'REQ',
        content: '仅排入单迭代无手动提示',
        priority: 'P1',
        status: 'SCHEDULED',
        plannedReleaseHint: null,
        sprintNames: ['2026-12 Sprint-2'],
        customerReply: null,
        releaseId: null,
        releaseVersion: null,
        createdAt: '2026-12-18T00:00:00.000Z',
        updatedAt: '2026-12-18T00:00:00.000Z'
      },
      {
        id: 2,
        seqNo: 4,
        displayCode: 'DEMO-004',
        sectionId: null,
        sectionName: null,
        moduleName: '采购审批',
        reporterName: '反馈人乙',
        reportedAt: '2026-12-17',
        type: 'REQ',
        content: '跨两期迭代且手动提示与迭代名重复',
        priority: 'P0',
        status: 'SCHEDULED',
        plannedReleaseHint: '2026-12 Sprint-2',
        sprintNames: ['2026-12 Sprint-1', '2026-12 Sprint-2'],
        customerReply: null,
        releaseId: null,
        releaseVersion: null,
        createdAt: '2026-12-17T00:00:00.000Z',
        updatedAt: '2026-12-17T00:00:00.000Z'
      },
      {
        id: 3,
        seqNo: 3,
        displayCode: 'DEMO-003',
        sectionId: null,
        sectionName: null,
        moduleName: '报表统计',
        reporterName: '反馈人丙',
        reportedAt: '2026-12-16',
        type: 'OPT',
        content: '迭代名称与补充预计排期提示并存',
        priority: 'P1',
        status: 'SCHEDULED',
        plannedReleaseHint: '预计12月下旬上线',
        sprintNames: ['2026-12 Sprint-1'],
        customerReply: null,
        releaseId: null,
        releaseVersion: null,
        createdAt: '2026-12-16T00:00:00.000Z',
        updatedAt: '2026-12-16T00:00:00.000Z'
      },
      {
        id: 4,
        seqNo: 2,
        displayCode: 'DEMO-002',
        sectionId: null,
        sectionName: null,
        moduleName: '维修工单',
        reporterName: '反馈人丁',
        reportedAt: '2026-12-15',
        type: 'BUG',
        content: '已发版同时保留原排期迭代',
        priority: 'P1',
        status: 'RELEASED',
        plannedReleaseHint: '旧预计提示应被隐藏',
        sprintNames: ['2026-11 Sprint-2'],
        customerReply: null,
        releaseId: 9,
        releaseVersion: 'v2.3.0',
        createdAt: '2026-12-15T00:00:00.000Z',
        updatedAt: '2026-12-15T00:00:00.000Z'
      },
      {
        id: 5,
        seqNo: 1,
        displayCode: 'DEMO-001',
        sectionId: null,
        sectionName: null,
        moduleName: '库存预警',
        reporterName: '反馈人戊',
        reportedAt: '2026-12-14',
        type: 'REQ',
        content: '未进迭代但有手工预计排期',
        priority: 'P2',
        status: 'CONFIRMED',
        plannedReleaseHint: '明年Q1评估',
        sprintNames: [],
        customerReply: null,
        releaseId: null,
        releaseVersion: null,
        createdAt: '2026-12-14T00:00:00.000Z',
        updatedAt: '2026-12-14T00:00:00.000Z'
      }
    ],
    releases: []
  }

  publicFeedbackApi.fetchPortal = async () => portalPayload

  const router = routerMod.createRouter({
    history: routerMod.createMemoryHistory(),
    routes: [{ path: '/share/feedback/:token', component: PublicFeedbackView }]
  })
  await router.push('/share/feedback/tok-ui-test-12345678')
  await router.isReady()

  const { defineComponent, h, nextTick } = vueMod
  const ConditionalDrawer = defineComponent({
    name: 'ElDrawer',
    props: { modelValue: Boolean },
    emits: ['update:modelValue'],
    setup(props, { slots }) {
      return () =>
        props.modelValue
          ? h('div', { class: 'test-drawer-open' }, [
              slots.header?.({ titleId: 't', titleClass: 'tc', close: () => {} }),
              slots.default?.(),
              slots.footer?.()
            ])
          : null
    }
  })

  const container = new VNodeElement('div')
  const app = renderer.createApp(PublicFeedbackView)
  app.use(router)
  for (const [k, comp] of Object.entries(elStubs)) {
    if (k !== 'ElDrawer') app.component(k, comp)
  }
  app.component('ElDrawer', ConditionalDrawer)
  app.directive('loading', {})
  app.mount(container)

  try {
    await flushPromises(20)
    await nextTick()

    const rows = container.findAll((el) => el.tag === 'tr' && el.props.class?.includes('pm-grid-row'))
    assert.equal(rows.length, 5, '应渲染全部 5 条公开反馈行')

    const scheduleCellText = (row) => {
      const cells = row.findAll((el) => el.tag === 'td')
      return cells[7]?.textContent() || ''
    }

    // 行 1：仅排入单迭代 -> 直接回显迭代名称，不再显示空横杠
    assert.equal(scheduleCellText(rows[0]).trim(), '2026-12 Sprint-2')

    // 行 2：跨两期迭代且 plannedReleaseHint 与迭代名相同 -> 两个迭代均展示，且不重复输出
    const row2Schedule = scheduleCellText(rows[1])
    assert.ok(row2Schedule.includes('2026-12 Sprint-1'))
    assert.equal(row2Schedule.split('2026-12 Sprint-2').length - 1, 1, '重复的预计排期提示不得重复展示')

    // 行 3：迭代名称与不同预计排期提示并存
    const row3Schedule = scheduleCellText(rows[2])
    assert.ok(row3Schedule.includes('2026-12 Sprint-1'))
    assert.ok(row3Schedule.includes('预计12月下旬上线'))

    // 行 4：已上线版本号 + 排期迭代同时展示，不展示旧预计提示
    const row4Schedule = scheduleCellText(rows[3])
    assert.ok(row4Schedule.includes('v2.3.0'))
    assert.ok(row4Schedule.includes('2026-11 Sprint-2'))
    assert.equal(row4Schedule.includes('旧预计提示应被隐藏'), false)

    // 行 5：无迭代名称时回退展示手工预计排期
    assert.equal(scheduleCellText(rows[4]).trim(), '明年Q1评估')

    const findOpenDrawer = () =>
      container.findAll((el) => typeof el.props.class === 'string' && el.props.class.includes('test-drawer-open'))[0]

    // 点击行 1 -> 详情抽屉展示「排期迭代：2026-12 Sprint-2」
    rows[0].click()
    await nextTick()
    const drawer1 = findOpenDrawer()
    assert.ok(drawer1, '点击行后应打开详情抽屉')
    assert.ok(drawer1.textContent().includes('排期迭代：2026-12 Sprint-2'))

    // 点击行 3 -> 详情抽屉同时展示排期迭代与不同的预计排期
    rows[2].click()
    await nextTick()
    const drawer3 = findOpenDrawer()
    assert.ok(drawer3.textContent().includes('排期迭代：2026-12 Sprint-1'))
    assert.ok(drawer3.textContent().includes('预计排期：预计12月下旬上线'))

    // 点击行 5 -> 无迭代名称时详情抽屉回退展示「预计排期：明年Q1评估」
    rows[4].click()
    await nextTick()
    const drawer5 = findOpenDrawer()
    assert.ok(drawer5.textContent().includes('预计排期：明年Q1评估'))
  } finally {
    app.unmount()
    publicFeedbackApi.fetchPortal = origFetchPortal
    globalThis.sessionStorage = prevSessionStorage
  }
})

const modelHarness = () => ({ viteServer, vueMod, piniaMod, renderer, elStubs, VNodeElement, flushPromises })
test('导出抽屉按角色分别展示 PDF、Markdown 和 Excel', t => testReportPermissions(t, modelHarness()))
test('大模型配置列表支持新增、主配置切换、目录拉取中止与保存不回显密钥', t => testModelForm(t, modelHarness()))
for (const fallback of [true, false]) {
  test(fallback ? '团队周报规则回退时先预览，可定位待核对的计划段落' : '团队周报预览后编辑仅重排 PDF，直接下载复用同一稿件',
    t => testWeeklyPanel(t, { ...modelHarness(), buildValidPdfBytes }, fallback))
}

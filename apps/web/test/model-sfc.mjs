import assert from 'node:assert/strict'

export async function testReportPermissions(
  t,
  { viteServer, vueMod, piniaMod, renderer, elStubs, VNodeElement, flushPromises }
) {
  const { default: Modal } = await viteServer.ssrLoadModule('/src/components/excel/ReportExportModal.vue')
  const { useAuthStore } = await viteServer.ssrLoadModule('/src/stores/auth.ts')
  const { excelApi } = await viteServer.ssrLoadModule('/src/api/index.ts')
  const generate = t.mock.method(excelApi, 'generateReport', async () => ({ markdown: 'test', count: 1 }))
  for (const [weekly, permissions, labels] of [
    [true, ['weekly:export'], ['研发团队周报 PDF']],
    [true, ['work_item:export'], ['日报 / 周报 Markdown 摘要', '导出标准 Excel (.xlsx)']],
    [false, ['weekly:export', 'work_item:export'], ['日报 / 周报 Markdown 摘要', '导出标准 Excel (.xlsx)']],
    [
      true,
      ['weekly:export', 'work_item:export'],
      ['研发团队周报 PDF', '日报 / 周报 Markdown 摘要', '导出标准 Excel (.xlsx)']
    ]
  ]) {
    const container = new VNodeElement('div')
    const app = renderer.createApp(Modal, { modelValue: true, sprintId: 1, weekly })
    const pinia = piniaMod.createPinia()
    app.use(pinia)
    useAuthStore(pinia).user = { role: 'MEMBER', permissions }
    for (const [k, comp] of Object.entries(elStubs)) app.component(k, comp)
    app.component('ElTabs', elStubs.ElForm)
    app.component('ElTabPane', elStubs.ElFormItem)
    app.component('RouterLink', elStubs.ElButton)
    app.directive('loading', {})
    app.mount(container)
    await flushPromises()
    assert.deepEqual(
      container.findAll((el) => el.props.label).map((el) => el.props.label),
      labels
    )
    app.unmount()
    await vueMod.nextTick()
  }
  assert.equal(generate.mock.callCount(), 2)
}

function createTableStubs(vueMod) {
  const { defineComponent, h, inject, provide } = vueMod
  const TABLE_ROWS_KEY = Symbol('table-rows')
  const ElTable = defineComponent({
    name: 'ElTable',
    props: { data: { type: Array, default: () => [] } },
    setup(props, { slots }) {
      provide(TABLE_ROWS_KEY, () => props.data)
      return () =>
        h(
          'div',
          { class: 'el-table-stub' },
          props.data.length === 0 ? slots.empty?.() : slots.default?.()
        )
    }
  })
  const ElTableColumn = defineComponent({
    name: 'ElTableColumn',
    props: { label: String },
    setup(props, { slots }) {
      const getRows = inject(TABLE_ROWS_KEY, () => [])
      return () =>
        h(
          'div',
          { class: 'el-table-col-stub', 'data-label': props.label },
          getRows().map((row, idx) => h('div', { key: row.id ?? idx, class: 'el-table-cell-stub' }, slots.default?.({ row, $index: idx })))
        )
    }
  })
  const ElDrawer = defineComponent({
    name: 'ElDrawer',
    props: { modelValue: Boolean },
    emits: ['update:modelValue'],
    setup(props, { slots }) {
      return () =>
        props.modelValue
          ? h('div', { class: 'el-drawer-stub' }, [
              slots.header?.({ titleId: 'drawer-title', titleClass: 'drawer-title', close: () => {} }),
              slots.default?.(),
              slots.footer?.()
            ])
          : null
    }
  })
  return { ElTable, ElTableColumn, ElDrawer }
}

export async function testModelForm(t, { viteServer, vueMod, renderer, elStubs, VNodeElement, flushPromises }) {
  const { default: Page } = await viteServer.ssrLoadModule('/src/views/system/ModelConfigView.vue')
  const { modelApi } = await viteServer.ssrLoadModule('/src/api/model.ts')

  const now = '2026-12-27T14:00:00.000Z'
  let rows = []
  let seq = 1

  t.mock.method(modelApi, 'listConfigs', async () => ({
    items: rows.map((r) => ({ ...r })),
    environmentModel: ''
  }))
  const catalog = t.mock.method(modelApi, 'models', async () => ['qwen-plus', 'example-model-2'])
  const testDraft = t.mock.method(modelApi, 'testDraft', async () => ({
    ok: true,
    elapsedMs: 42,
    message: '连接成功，模型已返回有效 JSON（耗时 42 ms）'
  }))
  const createConfig = t.mock.method(modelApi, 'createConfig', async (input) => {
    const isPrimary = Boolean(input.isPrimary)
    if (isPrimary) rows = rows.map((r) => ({ ...r, isPrimary: false }))
    const item = {
      id: seq++,
      name: input.name,
      provider: input.provider,
      enabled: isPrimary ? true : input.enabled,
      isPrimary,
      region: input.region,
      workspace: input.workspace,
      model: input.model,
      baseUrl: input.workspace
        ? `https://${input.workspace}.${input.region}.maas.aliyuncs.com/compatible-mode/v1`
        : 'https://dashscope.aliyuncs.com/compatible-mode/v1',
      hasKey: Boolean(input.apiKey),
      lastTestAt: null,
      lastTestOk: null,
      lastTestMessage: null,
      remark: input.remark ?? null,
      createdAt: now,
      updatedAt: now
    }
    rows = [item, ...rows]
    return item
  })
  const setPrimary = t.mock.method(modelApi, 'setPrimaryConfig', async (id) => {
    rows = rows.map((r) => ({ ...r, isPrimary: r.id === id, enabled: r.id === id ? true : r.enabled }))
    return rows.find((r) => r.id === id)
  })
  const testRow = t.mock.method(modelApi, 'testConfigItem', async (id) => {
    const result = { ok: true, elapsedMs: 36, message: '连接成功，模型已返回有效 JSON（耗时 36 ms）' }
    rows = rows.map((r) =>
      r.id === id ? { ...r, lastTestAt: now, lastTestOk: true, lastTestMessage: result.message } : r
    )
    return { result, item: rows.find((r) => r.id === id) }
  })

  const container = new VNodeElement('div')
  const app = renderer.createApp(Page)
  const tableStubs = createTableStubs(vueMod)
  for (const [k, comp] of Object.entries(elStubs)) app.component(k, comp)
  app.component('ElAlert', elStubs.ElTag)
  app.component('ElTable', tableStubs.ElTable)
  app.component('ElTableColumn', tableStubs.ElTableColumn)
  app.component('ElDrawer', tableStubs.ElDrawer)
  app.directive('loading', {})
  app.mount(container)
  t.after(() => app.unmount())
  await flushPromises()

  const click = async (name, index = 0) => {
    const btns = container.findAll((el) => el.tag === 'button' && el.textContent().includes(name))
    assert.ok(btns[index], `应找到按钮「${name}」`)
    btns[index].click()
    await flushPromises()
  }

  // 1) 初始空态，点击「新增模型配置」打开编辑抽屉
  assert.match(container.textContent(), /尚未添加大模型配置/)
  await click('新增模型配置')

  const nameInput = () => container.findAll((el) => el.props.placeholder?.includes('北京按量付费主模型'))[0]
  const keyInput = () => container.findAll((el) => el.props.type === 'password')[0]
  const modelSelect = () => container.findAll((el) => el.props.placeholder === '搜索或输入模型名称')[0]
  const workspaceInput = () => container.findAll((el) => el.props.placeholder?.includes('Base URL'))[0]
  const openModels = async () => {
    modelSelect().listeners.visiblechange(true)
    await flushPromises()
  }
  const hasModel = (id) => container.findAll((el) => el.props.value === id).length > 0
  const paste = async (value) => {
    workspaceInput().listeners['update:modelvalue'](value)
    await flushPromises()
  }

  // 2) 未填密钥展开下拉不触发目录拉取
  await openModels()
  assert.equal(catalog.mock.callCount(), 0)
  assert.match(container.textContent(), /dashscope\.aliyuncs\.com/)

  // 3) 非法 Base URL 被拒绝，且不触发测试连接
  const base = 'https://llm-demo.cn-beijing.maas.aliyuncs.com/compatible-mode/v1'
  for (const invalid of [
    base + '?extra',
    base.replace('aliyuncs.com', 'aliyuncs.com.example.org'),
    base.replace('compatible-mode/v1', 'apps/anthropic')
  ]) {
    await paste(invalid)
    assert.doesNotMatch(container.textContent(), /maas\.aliyuncs\.com/)
    await click('测试连接')
    assert.equal(testDraft.mock.callCount(), 0)
  }

  // 4) 粘贴有效 Base URL 自动识别地域和业务空间
  await paste(base.replace('cn-beijing', 'ap-southeast-1'))
  assert.match(container.textContent(), /llm-demo\.ap-southeast-1\.maas/)
  await paste(base + '/')
  assert.equal(workspaceInput().props['model-value'], 'llm-demo')
  assert.ok(container.textContent().includes(base))

  // 5) 填写名称与密钥 -> 展开自动拉取模型 -> 选择模型 -> 测试连接 -> 创建第一套主配置
  nameInput().listeners['update:modelvalue']('北京主配置')
  keyInput().listeners['update:modelvalue']('sk-ws-' + 'H.testonly')
  await flushPromises()
  await openModels()
  assert.equal(catalog.mock.callCount(), 1)
  assert.equal(catalog.mock.calls[0].arguments[0].workspace, 'llm-demo')
  assert.equal(hasModel('example-model-2'), true)
  assert.equal(modelSelect().props.modelValue, 'qwen-plus')

  await click('刷新列表')
  assert.equal(catalog.mock.callCount(), 2)
  modelSelect().listeners['update:modelvalue']('example-model-2')
  await click('测试连接')
  assert.equal(testDraft.mock.callCount(), 1)
  assert.equal(testDraft.mock.calls[0].arguments[0].workspace, 'llm-demo')
  assert.equal(testDraft.mock.calls[0].arguments[0].model, 'example-model-2')
  assert.equal(createConfig.mock.callCount(), 0)

  await click('创建配置')
  assert.equal(createConfig.mock.callCount(), 1)
  assert.equal(createConfig.mock.calls[0].arguments[0].name, '北京主配置')
  assert.equal(createConfig.mock.calls[0].arguments[0].isPrimary, true)
  assert.match(container.textContent(), /主配置生效中：北京主配置/)

  // 6) 编辑已有配置：不回显密钥，可复用 configId 拉取模型，且变更空间时中止在途请求
  await click('编辑')
  assert.equal(keyInput().props.modelValue, '')
  assert.match(keyInput().props.placeholder, /留空沿用/)
  await click('拉取模型列表')
  assert.equal(catalog.mock.calls[2].arguments[0].configId, 1)
  assert.equal(catalog.mock.calls[2].arguments[0].apiKey, undefined)

  let finish
  catalog.mock.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve
      })
  )
  await click('刷新列表')
  await paste('llm-other')
  assert.equal(catalog.mock.calls[3].arguments[1].aborted, true)
  finish(['stale-model'])
  await flushPromises()
  assert.equal(hasModel('stale-model'), false)
  assert.equal(hasModel('example-model-2'), false)
  await click('取消')

  // 7) 新增第二套备用配置并在列表执行「测试」与「设为主配置」
  await click('新增模型配置')
  nameInput().listeners['update:modelvalue']('新加坡备用')
  keyInput().listeners['update:modelvalue']('sk-ws-' + 'H.backup')
  await flushPromises()
  await click('创建配置')
  assert.equal(createConfig.mock.callCount(), 2)
  assert.equal(createConfig.mock.calls[1].arguments[0].isPrimary, false)

  await click('测试', 0)
  assert.equal(testRow.mock.callCount(), 1)
  await click('设为主配置')
  assert.equal(setPrimary.mock.callCount(), 1)
  assert.equal(setPrimary.mock.calls[0].arguments[0], 2)
  assert.match(container.textContent(), /主配置生效中：新加坡备用/)
}

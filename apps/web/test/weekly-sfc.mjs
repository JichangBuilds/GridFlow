import assert from 'node:assert/strict'

export async function testWeeklyPanel(
  t,
  { viteServer, renderer, elStubs, VNodeElement, flushPromises, buildValidPdfBytes },
  fallback
) {
  const { default: Panel } = await viteServer.ssrLoadModule('/src/components/excel/WeeklyReportPanel.vue')
  const { apiClient } = await viteServer.ssrLoadModule('/src/api/client.ts')
  const calls = []
  t.mock.method(apiClient, 'post', async (url, body) => {
    calls.push([url, JSON.parse(JSON.stringify(body))])
    if (url.endsWith('pdf')) return { data: new Blob([buildValidPdfBytes()]) }
    return {
      data: {
        header: {
          date: '2026-12-25',
          sprint: '12月第二次迭代',
          total: 2,
          released: 1,
          pending: 1,
          active: 0
        },
        signature: 'test',
        mode: fallback ? 'fallback' : 'rules',
        range: '近7天',
        sources: {},
        progress: [{ group: '核心平台', label: '通用优化', text: '原始内容', ids: [] }],
        plan: fallback
          ? [
              {
                group: '核心平台',
                label: '客户',
                ids: [1],
                text: '跟进交付',
                review: ['待上线 · 摘要超过 76 字']
              }
            ]
          : [],
        review: fallback ? { total: 2, accepted: 1, reasons: ['摘要超过 76 字'], notesKept: 0 } : undefined
      }
    }
  })
  const container = new VNodeElement('div')
  const app = renderer.createApp(Panel, { sprintId: 6, filtered: true, filters: { projectIds: [3] } })
  for (const [k, comp] of Object.entries(elStubs)) app.component(k, comp)
  app.mount(container)
  t.after(() => app.unmount())
  const click = async (name) => {
    const btn = container.findAll((el) => el.tag === 'button' && el.textContent().includes(name))[0]
    assert.ok(btn, name)
    btn.click()
    await flushPromises()
  }
  if (fallback) {
    await click('直接下载 PDF')
    assert.equal(container.findAll((el) => el.tag === 'iframe').length, 1)
    assert.match(container.textContent(), /AI 归纳 1 组，规则整理 1 组/)
    await click('核对下周计划')
    assert.match(container.textContent(), /待上线 · 摘要超过 76 字/)
    await click('下载当前 PDF')
    assert.equal(calls.length, 2)
    return
  }
  await click('预览并微调')
  assert.equal(calls[0][1].range, 'week')
  assert.deepEqual(calls[0][1].filters, { projectIds: [3] })
  assert.equal(container.findAll((el) => el.tag === 'iframe').length, 1)
  await click('编辑正文')
  const field = container.findAll((el) => el.props.modelValue === '原始内容')[0]
  field.listeners['update:modelvalue']('修订内容')
  await click('更新预览')
  await click('下载当前 PDF')
  assert.deepEqual(
    calls.map((c) => c[0]),
    ['/weekly/draft', '/weekly/pdf', '/weekly/pdf']
  )
  assert.equal(calls[2][1].progress[0].text, '修订内容')
}

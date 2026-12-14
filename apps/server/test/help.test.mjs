import test from 'node:test'
import assert from 'node:assert/strict'
import {
  buildPublicDocTree,
  computeCategoryAllowedSiteIds,
  docCategoryMatchesScope,
  extractBrokenMdLinks,
  extractDocHeadings,
  getGeneralSiteMap,
  getReleaseAudiences,
  getSharedSiteIds,
  matchMdLinkTarget,
  suggestNextReleaseVersion
} from '../src/modules/help/scope.ts'
import { buildHelpMarkdownExport } from '../src/modules/help/export-md.ts'
import { buildHelpPdfExport, resolveChineseFontSpec } from '../src/modules/help/export-pdf.ts'

const sampleSites = [
  { id: 1, name: '独立产品', productLine: '独立产品', customerName: '标准客户', isGeneral: false, status: 'ACTIVE' },
  { id: 2, name: '产品线A通用版', productLine: '产品线A', customerName: '通用版', isGeneral: true, status: 'ACTIVE' },
  { id: 3, name: '客户A专版', productLine: '产品线A', customerName: '客户A', isGeneral: false, status: 'ACTIVE' },
  { id: 4, name: '停用客户专版', productLine: '产品线A', customerName: '停用客户', isGeneral: false, status: 'DISABLED' },
  { id: 5, name: 'ERP通用版', productLine: 'ERP', customerName: '通用版', isGeneral: true, status: 'ACTIVE' },
  { id: 6, name: '客户B专版', productLine: 'ERP', customerName: '客户B', isGeneral: false, status: 'ACTIVE' }
]

test('产线通用基线与受众聚合计算正确', () => {
  const generalMap = getGeneralSiteMap(sampleSites)
  assert.equal(generalMap.get('产品线a'), 2)
  assert.equal(generalMap.get('erp'), 5)
  assert.equal(generalMap.has('独立产品'), false)

  // 通用版自身不重复聚合；专版聚合自身 + 产线通用版
  assert.deepEqual(getSharedSiteIds(sampleSites[1], generalMap), [2])
  assert.deepEqual(getSharedSiteIds(sampleSites[2], generalMap), [3, 2])
  assert.deepEqual(getSharedSiteIds(sampleSites[0], generalMap), [1])

  // 受众名单仅包含已启用的同产线专版
  const audiences = getReleaseAudiences(sampleSites)
  assert.deepEqual(audiences.get(2), ['客户A'])
  assert.deepEqual(audiences.get(5), ['客户B'])
})

test('栏目作用域校验（含祖先链与停用检测）', () => {
  const categories = [
    { id: 10, siteId: null, parentId: null, name: '全局入门', slug: 'intro', sortOrder: 1, status: 'ACTIVE', isDefaultOpen: true },
    { id: 11, siteId: 2, parentId: 10, name: '通用子栏', slug: 'line-a-gen', sortOrder: 1, status: 'ACTIVE', isDefaultOpen: true },
    { id: 12, siteId: 3, parentId: 11, name: '客户A专属子栏', slug: 'cust-a-only', sortOrder: 1, status: 'ACTIVE', isDefaultOpen: true },
    { id: 13, siteId: null, parentId: 10, name: '已停用栏目', slug: 'off', sortOrder: 2, status: 'DISABLED', isDefaultOpen: true }
  ]

  assert.equal(docCategoryMatchesScope(10, null, categories, sampleSites), true)
  assert.equal(docCategoryMatchesScope(11, null, categories, sampleSites), false)
  assert.equal(docCategoryMatchesScope(11, 2, categories, sampleSites), true)
  assert.equal(docCategoryMatchesScope(11, 3, categories, sampleSites), true)
  assert.equal(docCategoryMatchesScope(11, 6, categories, sampleSites), false)
  assert.equal(docCategoryMatchesScope(12, 3, categories, sampleSites), true)
  assert.equal(docCategoryMatchesScope(12, 2, categories, sampleSites), false)
  assert.equal(docCategoryMatchesScope(13, 3, categories, sampleSites), false)

  const allowed = computeCategoryAllowedSiteIds(categories, sampleSites)
  assert.deepEqual(allowed.get(12), [3])
  assert.deepEqual(allowed.get(13), [])
})

test('公开文档树聚合、同 slug 优先级覆写与空栏目裁剪', () => {
  const categories = [
    { id: 1, siteId: null, parentId: null, name: '入门指南', slug: 'start', sortOrder: 1, status: 'ACTIVE', isDefaultOpen: true },
    { id: 2, siteId: null, parentId: null, name: '空栏目', slug: 'empty', sortOrder: 2, status: 'ACTIVE', isDefaultOpen: true }
  ]
  const now = new Date('2026-12-14T10:00:00Z')
  const docs = [
    { id: 101, siteId: null, categoryId: 1, title: '全局简介', slug: 'intro', summary: '', content: 'global', status: 'PUBLISHED', sortOrder: 1, isPinned: false, updatedAt: now },
    { id: 102, siteId: 2, categoryId: 1, title: '产品线A通用简介', slug: 'intro', summary: '', content: 'general', status: 'PUBLISHED', sortOrder: 1, isPinned: false, updatedAt: now },
    { id: 103, siteId: 3, categoryId: 1, title: '客户A专属简介', slug: 'intro', summary: '', content: 'custom-a', status: 'PUBLISHED', sortOrder: 1, isPinned: false, updatedAt: now },
    { id: 104, siteId: 2, categoryId: 1, title: '通用操作手册', slug: 'manual', summary: '', content: 'manual', status: 'PUBLISHED', sortOrder: 2, isPinned: true, updatedAt: now },
    { id: 105, siteId: 3, categoryId: 2, title: '草稿不应展示', slug: 'draft-doc', summary: '', content: 'draft', status: 'DRAFT', sortOrder: 1, isPinned: false, updatedAt: now }
  ]

  const { tree, flatDocs } = buildPublicDocTree(3, [3, 2], categories, docs)
  assert.equal(tree.length, 1, '空栏目与仅含草稿的栏目应被自动裁剪')
  assert.equal(flatDocs.length, 2)
  // 置顶文档排在最前
  assert.equal(flatDocs[0].slug, 'manual')
  assert.equal(flatDocs[0].sourceScope, 'GENERAL')
  // 同 slug 按 专版 > 通用 > 全局 覆写
  assert.equal(flatDocs[1].id, 103)
  assert.equal(flatDocs[1].title, '客户A专属简介')
  assert.equal(flatDocs[1].sourceScope, 'SITE')
})

test('版本号建议、目录锚点提取与历史 .md 相对链接匹配', () => {
  assert.equal(suggestNextReleaseVersion('产品线A', '2026-12-14', ['v1.12.1', 'v1.12.3']), 'v1.12.4')
  assert.equal(suggestNextReleaseVersion('独立产品', '2026-12-14', ['v1.12.1']), 'v1.12.2')
  assert.equal(suggestNextReleaseVersion('ERP', '2026-06-01', []), 'v1.6.1')

  const md = [
    '# 标题',
    '## 第一节',
    '```md',
    '## 代码块内不应提取',
    '```',
    '### 子节',
    '## 第一节'
  ].join('\n')
  const headings = extractDocHeadings(md)
  assert.equal(headings.length, 3)
  assert.equal(headings[0].anchor, '第一节')
  assert.equal(headings[1].level, 3)
  assert.equal(headings[2].anchor, '第一节-2')

  const links = extractBrokenMdLinks('参考 [用户管理](04-用户管理.md) 与 [收款](../财务管理/03-收款管理.md) 以及 [外链](https://example.com/a.md)')
  assert.deepEqual(links, ['04-用户管理.md', '../财务管理/03-收款管理.md'])

  const matched = matchMdLinkTarget('../财务管理/03-收款管理.md', [
    { slug: 'user-mgmt', title: '用户管理' },
    { slug: 'fin-receipt', title: '收款管理' }
  ])
  assert.equal(matched?.slug, 'fin-receipt')
})

test('Markdown 与 PDF 整本导出正常输出有效文件内容', async () => {
  const site = { productLine: '产品线A', customerName: '客户A', name: '客户A专版' }
  const tree = [
    {
      id: 1,
      name: '入门指南',
      slug: 'getting-started',
      isDefaultOpen: true,
      docs: [
        {
          id: 10,
          siteId: 3,
          categoryId: 1,
          title: '产品简介',
          slug: 'intro',
          summary: '快速了解系统核心功能',
          content: '# 产品简介\n\n## 功能概览\n\n- 协作工作台\n- 任务巡检\n\n| 模块 | 说明 |\n| --- | --- |\n| 巡检 | 计划与闭环 |\n',
          status: 'PUBLISHED',
          sortOrder: 1,
          isPinned: false,
          updatedAt: new Date('2026-12-14T08:00:00Z'),
          sourceScope: 'SITE',
          categoryPath: ['入门指南']
        }
      ],
      children: []
    }
  ]

  const mdRes = buildHelpMarkdownExport(site, tree)
  assert.equal(mdRes.filename, '产品线A-客户A-help.md')
  assert.ok(mdRes.buffer.toString('utf8').includes('# 产品线A 帮助文档'))
  assert.ok(mdRes.buffer.toString('utf8').includes('协作工作台'))

  const fontSpec = resolveChineseFontSpec()
  assert.ok(fontSpec, '本机应成功解析出支持简体中文的字体（含 .ttc 子字体）')

  const pdfRes = await buildHelpPdfExport(site, tree)
  assert.equal(pdfRes.filename, '产品线A-客户A-help.pdf')
  assert.equal(pdfRes.buffer.subarray(0, 5).toString('ascii'), '%PDF-')
  assert.ok(pdfRes.buffer.length > 10000, '嵌入中文字体子集后的 PDF 体积应大于 10KB')
  const pdfLatin1 = pdfRes.buffer.toString('latin1')
  assert.ok(pdfLatin1.includes('/Subtype /Type0'), 'PDF 必须嵌入 CID Type0 中文字体而非回退 Helvetica')
  assert.equal(pdfLatin1.includes('/BaseFont /Helvetica'), false, 'PDF 不应回退到无中文字符集的 Helvetica')
})

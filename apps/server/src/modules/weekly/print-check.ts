import { weeklyPdf } from './pdf.js'

// 在最终镜像中执行真实排版，不连接数据库或模型服务。
const pdf = await weeklyPdf({
  header: {
    date: '2026-01-02',
    sprint: '打印自检',
    filtered: false,
    total: 2,
    released: 1,
    pending: 0,
    active: 1
  },
  progress: [{ group: '核心平台', label: '', text: '中文周报打印测试' }],
  plan: [{ group: '核心平台', label: '', text: '检查下周计划分页' }]
})
if (!pdf.subarray(0, 5).equals(Buffer.from('%PDF-')) || !pdf.subarray(-32).includes('%%EOF')) {
  throw new Error('周报打印自检未生成完整 PDF')
}
const content = pdf.toString('latin1')
if (!content.includes('/Subtype /Type0') || content.match(/\/Type \/Page\b/g)?.length !== 2) {
  throw new Error('周报打印自检未通过中文字体与分页检查')
}
console.log('[weekly] 中文周报 PDF 打印自检通过，已嵌入中文字体，共 2 页，文件大小 %d 字节', pdf.length)

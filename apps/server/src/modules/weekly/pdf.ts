import PDFDocument from 'pdfkit'
import type { WeeklyBlock, WeeklyHeader } from '@proj-manager/shared'
import { HttpError } from '../../lib/errors.js'
import { resolveChineseFontSpec } from '../../lib/pdf-font.js'

type Block = Omit<WeeklyBlock, 'ids'>
interface PageData {
  header: WeeklyHeader
  progress: Block[]
  plan: Block[]
}

type Doc = PDFKit.PDFDocument
type Run = { text: string; bold: boolean }
const left = (16 * 72) / 25.4
const regular = 'weekly-regular'
const bold = 'weekly-bold'

// 同一套字宽用于换行和绘制。日期整体换行，中文标点跟随前字。
function wrap(doc: Doc, runs: Run[], size: number, width: number) {
  const lines: Run[][] = [[]]
  let used = 0
  for (const run of runs) {
    const tokens = run.text.match(/(?:【\d{4}】|[a-zA-Z0-9._/-]{1,24}|.)[，。；、：！？）”】]*/gu) || []
    for (const token of tokens) {
      const strong = run.bold || token.startsWith('【')
      const advance = doc
        .font(strong ? bold : regular)
        .fontSize(size)
        .widthOfString(token)
      if (used && used + advance > width) {
        lines.push([])
        used = 0
      }
      if (!used && !token.trim()) continue
      const line = lines[lines.length - 1]
      const prev = line[line.length - 1]
      if (prev && prev.bold === strong) prev.text += token
      else line.push({ text: token, bold: strong })
      used += advance
    }
  }
  return lines
}

function layout(doc: Doc, { header: h, progress, plan }: PageData) {
  const date = h.date.replaceAll('-', '.')
  const print = (text: string, x: number, y: number, size: number, strong = false) => {
    doc
      .font(strong ? bold : regular)
      .fontSize(size)
      .text(text, x, y, { lineBreak: false })
    return x + doc.widthOfString(text)
  }
  const drawLines = (lines: Run[][], x: number, top: number, size: number, leading: number) => {
    for (const line of lines) {
      let cursor = x
      for (const part of line) cursor = print(part.text, cursor, top, size, part.bold)
      top += leading
    }
  }
  // 以 A4 纸左上角为原点，单位为磅。进展和计划各自从新页开始。
  let y = 0
  let current = ''
  let pageEnd = 0
  let width = 0
  const newPage = (planning: boolean, continued: boolean) => {
    doc.addPage()
    current = ''
    width = doc.page.width - left * 2
    pageEnd = doc.page.height - 58
    print('研发团队工作周报', left, 36, 10)
    print(date, left + width - doc.widthOfString(date), 36, 10)
    doc
      .lineWidth(1.4)
      .moveTo(left, 58)
      .lineTo(left + width, 58)
      .stroke()
    print((planning ? '下周工作计划' : '本周工作进展') + (continued ? '（续）' : ''), left, 65, 20, true)
    y = 96
    if (!planning && !continued) {
      const values = [
        h.total,
        h.released,
        h.pending,
        h.active,
        Math.round((100 * h.released) / h.total) + '%'
      ]
      const stats = ['迭代需求', '已上线', '待上线', '开发及联调中', '上线率'].map((label, i) => {
        const value = String(values[i])
        const offset = doc.font(regular).fontSize(10).widthOfString(label) + 5
        return { label, value, offset, width: offset + doc.font(bold).fontSize(15).widthOfString(value) }
      })
      const gap = (width - stats.reduce((sum, item) => sum + item.width, 0)) / (stats.length - 1)
      let x = left
      for (const stat of stats) {
        print(stat.label, x, 108, 10)
        print(stat.value, x + stat.offset, 102, 15, true)
        x += stat.width + gap
      }
      doc
        .lineWidth(0.6)
        .moveTo(left, 128)
        .lineTo(left + width, 128)
        .stroke()
      y = 128
    }
  }

  for (const [phase, blocks] of [progress, plan].entries()) {
    const planning = phase === 1
    const size = planning ? 11 : 10.5
    const leading = size * (planning ? 1.78 : 1.46)
    const rows = blocks.flatMap((block) =>
      block.text
        .split(/\r?\n/)
        .filter((line) => line.trim())
        .map((text, i) => ({
          group: block.group,
          label: block.label,
          text,
          first: i === 0
        }))
    )
    if (!rows.length)
      rows.push({
        group: '',
        label: '',
        first: true,
        text: planning ? '暂无需跟进的工作事项' : '本期暂无可汇报的工作进展'
      })
    newPage(planning, false)
    let fresh = true
    for (const row of rows) {
      for (;;) {
        const title = row.group !== current ? wrap(doc, [{ text: row.group, bold: true }], 13, width - 9) : []
        const label = row.label && (row.first || fresh)
        const runs = label ? [{ text: row.label + '  ', bold: true }] : []
        runs.push({ text: row.text, bold: false })
        const body = wrap(doc, runs, size, width)
        const titleY = y + (planning ? 10 : 8)
        const bodyY = title.length ? titleY + title.length * 16 + 3 : y + (label ? (planning ? 8 : 4) : 1)
        const bottom = bodyY + body.length * leading
        if (bottom > pageEnd) {
          if (fresh) throw new HttpError(400, 'LONG_PARAGRAPH', '单段过长，请在预览中分行后重试')
          newPage(planning, true)
          fresh = true
          continue
        }
        if (title.length) {
          doc.rect(left, titleY + 2, 3, title.length * 16 - 2).fill()
          drawLines(title, left + 9, titleY, 13, 16)
        }
        drawLines(body, left, bodyY, size, leading)
        current = row.group
        fresh = false
        y = bottom + (planning ? 3 : 0)
        break
      }
    }
  }
  const { count } = doc.bufferedPageRange()
  const footer = h.sprint + (h.filtered ? ' · 当前筛选范围' : '')
  for (let i = 0; i < count; i++) {
    doc.switchToPage(i)
    const top = doc.page.height - 47
    doc
      .lineWidth(0.5)
      .moveTo(left, top)
      .lineTo(left + width, top)
      .stroke()
    doc.font(regular).fontSize(8.5)
    const number = String(i + 1).padStart(2, '0') + '　/　' + String(count).padStart(2, '0')
    print(number, left + width - doc.widthOfString(number), top + 5, 8.5)
    doc.text(footer, left, top + 5, { width: width * 0.82, height: 40, ellipsis: true })
  }
}

let rendering = 0
export async function weeklyPdf(data: PageData): Promise<Buffer> {
  if (rendering >= 2) throw new HttpError(429, 'PDF_BUSY', '正在生成其他周报，请稍后重试')
  const font = resolveChineseFontSpec()
  if (!font) throw new HttpError(503, 'NO_PDF_FONT', '未找到周报中文字体，请安装 Noto CJK 字体')
  rendering++
  try {
    const doc = new PDFDocument({
      size: 'A4',
      margin: 0,
      autoFirstPage: false,
      bufferPages: true,
      info: { Title: '研发团队工作周报 · ' + data.header.date.replaceAll('-', '.') }
    })
    doc.registerFont(regular, font.regularPath, font.regularFamily)
    doc.registerFont(bold, font.boldPath, font.boldFamily)
    return await new Promise<Buffer>((resolve, reject) => {
      const chunks: Buffer[] = []
      doc.on('data', (chunk: Buffer) => chunks.push(chunk))
      doc.on('end', () => resolve(Buffer.concat(chunks)))
      doc.on('error', reject)
      layout(doc, data)
      doc.end()
    })
  } catch (err) {
    if (err instanceof HttpError) throw err
    throw Object.assign(new HttpError(503, 'PRINT_ERROR', '生成 PDF 失败，请检查中文字体或稍后重试'), {
      cause: err
    })
  } finally {
    rendering--
  }
}

import ExcelJS from 'exceljs'
import dayjs from 'dayjs'
import {
  formatFeedbackDisplayCode,
  getFeedbackPriorityMeta,
  getFeedbackStatusMeta,
  getFeedbackTypeMeta,
  parseEmbeddedImages,
  type FeedbackImportPreviewItemDTO,
  type FeedbackImportPreviewReleaseDTO,
  type FeedbackImportPreviewResponse,
  type FeedbackStatus,
  type FeedbackType,
  type WorkItemPriority
} from '@proj-manager/shared'
import { prisma } from '../../lib/prisma.js'

function extractCellText(cell: ExcelJS.Cell | undefined): string {
  if (!cell) return ''
  let val: unknown = cell.value
  if (val === null || val === undefined) return ''

  if (val instanceof Date) {
    return dayjs(val).format('YYYY-MM-DD')
  }

  if (typeof val === 'object') {
    const obj = val as Record<string, unknown>
    if ('formula' in obj) {
      if (typeof obj.result === 'string' || typeof obj.result === 'number') {
        val = obj.result
      } else if (obj.result instanceof Date) {
        return dayjs(obj.result).format('YYYY-MM-DD')
      } else {
        return ''
      }
    } else if ('result' in obj) {
      val = obj.result
    } else if ('richText' in obj && Array.isArray(obj.richText)) {
      val = obj.richText.map((r: { text?: string }) => r.text || '').join('')
    } else if ('text' in obj && typeof obj.text === 'string') {
      val = obj.text
    } else if ('error' in obj) {
      return ''
    }
  }

  if (val === null || val === undefined) return ''
  if (val instanceof Date) return dayjs(val).format('YYYY-MM-DD')
  if (typeof val === 'object' && 'error' in (val as Record<string, unknown>)) return ''

  return String(val).trim()
}

function buildMergeLookup(ws: ExcelJS.Worksheet): Map<string, string> {
  const lookup = new Map<string, string>()
  const merges = (ws.model as { merges?: string[] }).merges || []
  for (const rangeStr of merges) {
    const [startAddr, endAddr] = rangeStr.split(':')
    if (!startAddr || !endAddr) continue
    const startCell = ws.getCell(startAddr)
    const endCell = ws.getCell(endAddr)
    const masterVal = extractCellText(startCell)
    const r1 = Number(startCell.row)
    const c1 = Number(startCell.col)
    const r2 = Number(endCell.row)
    const c2 = Number(endCell.col)
    for (let r = r1; r <= r2; r++) {
      for (let c = c1; c <= c2; c++) {
        lookup.set(`${r}:${c}`, masterVal)
      }
    }
  }
  return lookup
}

function getExpandedCellText(
  ws: ExcelJS.Worksheet,
  mergeLookup: Map<string, string>,
  row: number,
  col: number
): string {
  const merged = mergeLookup.get(`${row}:${col}`)
  if (merged !== undefined && merged !== '') return merged
  return extractCellText(ws.getCell(row, col))
}

/**
 * 兼容 7 份客户文档中出现的各种脏日期格式：
 * 2026/12/10、2026.11.24、2026.11/27、2026-10.19、10 月 12 日、12月10日、Excel 序列号
 */
export function parseFlexibleDate(raw: string, fallbackYear: number, fallbackDate?: string): string {
  const cleaned = raw.trim().replace(/\s+/g, '')
  if (!cleaned) {
    return fallbackDate || dayjs().format('YYYY-MM-DD')
  }

  // Excel serial date (e.g. 46000)
  if (/^\d{5}(\.\d+)?$/.test(cleaned)) {
    const serial = Number(cleaned)
    if (serial > 30000 && serial < 70000) {
      const base = dayjs('1899-12-30')
      const d = base.add(Math.floor(serial), 'day')
      if (d.isValid()) return d.format('YYYY-MM-DD')
    }
  }

  // Full date: YYYY[-./]M[-./]D
  const fullMatch = cleaned.match(/(20\d{2})[-./年](\d{1,2})[-./月](\d{1,2})日?/)
  if (fullMatch) {
    const y = Number(fullMatch[1])
    const m = Number(fullMatch[2])
    const d = Number(fullMatch[3])
    if (m >= 1 && m <= 12 && d >= 1 && d <= 31) {
      return `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`
    }
  }

  // Month/Day without year: 10月12日, 12/10, 11.27
  const mdCnMatch = cleaned.match(/^(\d{1,2})月(\d{1,2})日?$/)
  if (mdCnMatch) {
    const m = Number(mdCnMatch[1])
    const d = Number(mdCnMatch[2])
    if (m >= 1 && m <= 12 && d >= 1 && d <= 31) {
      return `${fallbackYear}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`
    }
  }

  const mdSepMatch = cleaned.match(/^(\d{1,2})[-./](\d{1,2})$/)
  if (mdSepMatch) {
    const m = Number(mdSepMatch[1])
    const d = Number(mdSepMatch[2])
    if (m >= 1 && m <= 12 && d >= 1 && d <= 31) {
      return `${fallbackYear}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`
    }
  }

  const parsed = dayjs(cleaned)
  if (parsed.isValid() && parsed.year() >= 2020 && parsed.year() <= 2035) {
    return parsed.format('YYYY-MM-DD')
  }

  return fallbackDate || dayjs().format('YYYY-MM-DD')
}

export function normalizeFeedbackStatus(raw: string): FeedbackStatus {
  const s = raw.trim().replace(/\s+/g, '')
  if (!s || s === '待确认' || s === '待评估' || s === '未确认') return 'PENDING'
  if (s.includes('已上线') || s.includes('已发布') || s === '发布') return 'RELEASED'
  if (s.includes('已完成') || s === '完成' || s.includes('待上线') || s.includes('待发布')) return 'COMPLETED'
  if (s.includes('处理中') || s.includes('开发中') || s.includes('进行中') || s.includes('联调')) return 'IN_PROGRESS'
  if (s.includes('已排期') || s.includes('排期')) return 'SCHEDULED'
  if (s.includes('已确认') || s === '确认') return 'CONFIRMED'
  if (s.includes('暂缓') || s.includes('延后') || s.includes('搁置')) return 'DEFERRED'
  if (s.includes('不处理') || s.includes('驳回') || s.includes('拒绝') || s.includes('关闭') || s.includes('取消')) {
    return 'REJECTED'
  }
  return 'PENDING'
}

export function normalizeFeedbackPriority(raw: string): WorkItemPriority {
  const p = raw.trim().toUpperCase()
  if (p === 'P0' || p === '高' || p.includes('紧急') || p.includes('高')) return 'P0'
  if (p === 'P2' || p === '低' || p.includes('低')) return 'P2'
  return 'P1'
}

export function normalizeFeedbackType(raw: string): FeedbackType {
  const t = raw.trim().toUpperCase()
  if (t.includes('缺陷') || t.includes('BUG')) return 'BUG'
  if (t.includes('优化') || t.includes('体验')) return 'OPT'
  if (t.includes('咨询') || t.includes('答疑') || t.includes('使用问题')) return 'CONSULT'
  return 'REQ'
}

export function buildFeedbackContentFingerprint(sectionName: string, content: string): string {
  const normalized = content.replace(/\s+/g, ' ').trim().slice(0, 80).toLowerCase()
  return `${sectionName.trim().toLowerCase()}::${normalized}`
}

function isReleaseSheetName(name: string): boolean {
  return /发布|上线|版本|release/i.test(name)
}

function findFeedbackHeaderIndexes(ws: ExcelJS.Worksheet): {
  headerRow: number
  cols: Record<string, number>
} | null {
  const maxScan = Math.min(5, ws.rowCount)
  for (let r = 1; r <= maxScan; r++) {
    const row = ws.getRow(r)
    const map: Record<string, number> = {}
    row.eachCell((cell, colNumber) => {
      const label = extractCellText(cell).replace(/\s+/g, '').toLowerCase()
      if (!label) return
      if (label === '模块' || label === '功能模块' || label === '所属功能' || label === '功能') {
        map.module = colNumber
      } else if (label === '提出人' || label === '反馈人' || label === '提交人' || label === '客户联系人') {
        map.reporter = colNumber
      } else if (
        label.includes('需求/问题') ||
        label.includes('问题描述') ||
        label.includes('需求描述') ||
        label.includes('反馈内容') ||
        label === '描述' ||
        label === '内容'
      ) {
        map.content = colNumber
      } else if (label.includes('提交日期') || label.includes('反馈日期') || label === '日期' || label === '时间') {
        map.reportedAt = colNumber
      } else if (label.includes('当前状态') || label === '状态' || label === '处理状态') {
        map.status = colNumber
      } else if (label === '优先级' || label === '紧急程度') {
        map.priority = colNumber
      } else if (label === '类型' || label === '反馈类型' || label === '问题类型') {
        map.type = colNumber
      } else if (label.includes('研发备注') || label.includes('内部备注') || label.includes('开发备注')) {
        map.internalNote = colNumber
      } else if (label === '备注' || label.includes('回复') || label.includes('说明') || label.includes('答复')) {
        if (!map.customerReply) map.customerReply = colNumber
      }
    })
    if (map.content) {
      return { headerRow: r, cols: map }
    }
  }
  return null
}

function findReleaseHeaderIndexes(ws: ExcelJS.Worksheet): {
  headerRow: number
  cols: Record<string, number>
} | null {
  const maxScan = Math.min(5, ws.rowCount)
  for (let r = 1; r <= maxScan; r++) {
    const row = ws.getRow(r)
    const map: Record<string, number> = {}
    row.eachCell((cell, colNumber) => {
      const label = extractCellText(cell).replace(/\s+/g, '').toLowerCase()
      if (!label) return
      if (label.includes('版本')) map.version = colNumber
      else if (label.includes('时间') || label.includes('日期')) map.releasedAt = colNumber
      else if (label.includes('内容') || label.includes('说明') || label.includes('摘要')) map.summary = colNumber
    })
    if (map.version || map.summary) {
      return { headerRow: r, cols: map }
    }
  }
  return null
}

export async function parseFeedbackExcelBuffer(
  buffer: Buffer,
  fileName: string,
  boardId: number
): Promise<FeedbackImportPreviewResponse> {
  const wb = new ExcelJS.Workbook()
  await wb.xlsx.load(buffer as unknown as ArrayBuffer)

  const [existingSections, existingItems, existingReleases] = await Promise.all([
    prisma.customerFeedbackSection.findMany({
      where: { boardId },
      select: { id: true, name: true }
    }),
    prisma.customerFeedbackItem.findMany({
      where: { boardId },
      select: {
        content: true,
        section: { select: { name: true } }
      }
    }),
    prisma.customerRelease.findMany({
      where: { boardId },
      select: { version: true }
    })
  ])

  const existingSectionNames = new Set(existingSections.map((s) => s.name))
  const existingFingerprints = new Set(
    existingItems.map((i) => buildFeedbackContentFingerprint(i.section?.name || '', i.content))
  )
  const existingVersions = new Set(existingReleases.map((r) => r.version.trim().toLowerCase()))

  const sectionCounts = new Map<string, number>()
  const parsedItems: FeedbackImportPreviewItemDTO[] = []
  const parsedReleases: FeedbackImportPreviewReleaseDTO[] = []
  const warnings: string[] = []
  const seenInUpload = new Set<string>()
  const defaultYear = dayjs().year()

  for (const ws of wb.worksheets) {
    const sheetName = ws.name.trim()
    if (!sheetName) continue

    if (isReleaseSheetName(sheetName)) {
      const relHeader = findReleaseHeaderIndexes(ws)
      if (!relHeader) continue
      const mergeLookup = buildMergeLookup(ws)
      for (let r = relHeader.headerRow + 1; r <= ws.rowCount; r++) {
        const version = relHeader.cols.version
          ? getExpandedCellText(ws, mergeLookup, r, relHeader.cols.version)
          : ''
        const summary = relHeader.cols.summary
          ? getExpandedCellText(ws, mergeLookup, r, relHeader.cols.summary)
          : ''
        const rawDate = relHeader.cols.releasedAt
          ? getExpandedCellText(ws, mergeLookup, r, relHeader.cols.releasedAt)
          : ''
        if (!version && !summary) continue
        const normalizedVersion = version || `V-${parsedReleases.length + 1}`
        const releasedAt = parseFlexibleDate(rawDate, defaultYear)
        parsedReleases.push({
          tempKey: `REL::${sheetName}::${r}`,
          version: normalizedVersion,
          releasedAt,
          summary: summary || normalizedVersion,
          isDuplicate: existingVersions.has(normalizedVersion.toLowerCase())
        })
      }
      continue
    }

    const fbHeader = findFeedbackHeaderIndexes(ws)
    if (!fbHeader) {
      warnings.push(`跳过工作表「${sheetName}」：未识别到「需求/问题描述」列`)
      continue
    }

    const mergeLookup = buildMergeLookup(ws)
    let lastModule = ''
    let lastReporter = ''
    let contextYear = defaultYear
    let lastValidDate = dayjs().format('YYYY-MM-DD')
    let countForSheet = 0

    for (let r = fbHeader.headerRow + 1; r <= ws.rowCount; r++) {
      const content = getExpandedCellText(ws, mergeLookup, r, fbHeader.cols.content)
      const rawModule = fbHeader.cols.module
        ? getExpandedCellText(ws, mergeLookup, r, fbHeader.cols.module)
        : ''
      const rawReporter = fbHeader.cols.reporter
        ? getExpandedCellText(ws, mergeLookup, r, fbHeader.cols.reporter)
        : ''

      if (!content) {
        if (rawModule) lastModule = rawModule
        if (rawReporter) lastReporter = rawReporter
        continue
      }

      // Only carry forward module/reporter if the sheet actually uses merged cells on those columns
      const hasMerges = mergeLookup.size > 0
      if (rawModule) lastModule = rawModule
      if (rawReporter) lastReporter = rawReporter

      const moduleName = rawModule || (hasMerges ? lastModule : '')
      const reporterName = rawReporter || (hasMerges ? lastReporter : '')

      const rawDate = fbHeader.cols.reportedAt
        ? getExpandedCellText(ws, mergeLookup, r, fbHeader.cols.reportedAt)
        : ''
      const yearHint = rawDate.match(/(20\d{2})/)
      if (yearHint) contextYear = Number(yearHint[1])
      const reportedAt = parseFlexibleDate(rawDate, contextYear, lastValidDate)
      if (rawDate) lastValidDate = reportedAt

      const rawStatus = fbHeader.cols.status
        ? getExpandedCellText(ws, mergeLookup, r, fbHeader.cols.status)
        : ''
      const rawPriority = fbHeader.cols.priority
        ? getExpandedCellText(ws, mergeLookup, r, fbHeader.cols.priority)
        : ''
      const rawType = fbHeader.cols.type
        ? getExpandedCellText(ws, mergeLookup, r, fbHeader.cols.type)
        : ''
      const customerReply = fbHeader.cols.customerReply
        ? getExpandedCellText(ws, mergeLookup, r, fbHeader.cols.customerReply) || null
        : null
      const internalNote = fbHeader.cols.internalNote
        ? getExpandedCellText(ws, mergeLookup, r, fbHeader.cols.internalNote) || null
        : null

      const fp = buildFeedbackContentFingerprint(sheetName, content)
      const isDuplicate = existingFingerprints.has(fp) || seenInUpload.has(fp)
      seenInUpload.add(fp)

      parsedItems.push({
        tempKey: `FB::${sheetName}::${r}`,
        sectionName: sheetName,
        moduleName,
        reporterName,
        content,
        reportedAt,
        type: normalizeFeedbackType(rawType),
        priority: normalizeFeedbackPriority(rawPriority),
        status: normalizeFeedbackStatus(rawStatus),
        customerReply,
        internalNote,
        isDuplicate
      })
      countForSheet++
    }

    if (countForSheet > 0) {
      sectionCounts.set(sheetName, (sectionCounts.get(sheetName) ?? 0) + countForSheet)
    }
  }

  const sections = Array.from(sectionCounts.entries()).map(([name, itemCount]) => ({
    name,
    exists: existingSectionNames.has(name),
    itemCount
  }))

  return {
    fileName,
    sections,
    items: parsedItems,
    releases: parsedReleases,
    stats: {
      totalItems: parsedItems.length,
      duplicateItems: parsedItems.filter((i) => i.isDuplicate).length,
      totalReleases: parsedReleases.length,
      duplicateReleases: parsedReleases.filter((r) => r.isDuplicate).length,
      newSectionCount: sections.filter((s) => !s.exists).length
    },
    warnings
  }
}

// ==================== Excel Exporter ====================

const HEADER_FILL: ExcelJS.Fill = {
  type: 'pattern',
  pattern: 'solid',
  fgColor: { argb: 'FF1E293B' }
}

const FEEDBACK_STATUS_ARGB: Record<FeedbackStatus, string> = {
  PENDING: 'FFFEF3C7',
  CONFIRMED: 'FFDBEAFE',
  SCHEDULED: 'FFE0E7FF',
  IN_PROGRESS: 'FFE0F2FE',
  COMPLETED: 'FFCCFBF1',
  RELEASED: 'FFDCFCE7',
  DEFERRED: 'FFF1F5F9',
  REJECTED: 'FFE2E8F0'
}

function formatRichCell(raw: string | null | undefined): string {
  const { text, images } = parseEmbeddedImages(raw)
  if (images.length === 0) return text
  const links = images.map((img, idx) => `[截图${idx + 1}] ${img.url}`).join('\n')
  return text ? `${text}\n${links}` : links
}

export async function buildFeedbackExcelExportBuffer(params: {
  boardName: string
  boardCode: string
  includeInternal: boolean
  items: Array<{
    seqNo: number
    sectionName: string | null
    moduleName: string
    reporterName: string
    reportedAt: string
    type: FeedbackType
    content: string
    priority: WorkItemPriority
    status: FeedbackStatus
    plannedReleaseHint: string | null
    customerReply: string | null
    internalNote: string | null
    releaseVersion: string | null
    linkedSummary?: string
  }>
  releases: Array<{
    version: string
    releasedAt: string
    summary: string
    itemCount: number
  }>
}): Promise<Buffer> {
  const wb = new ExcelJS.Workbook()
  wb.creator = 'GridFlow'
  wb.created = new Date()

  const ws = wb.addWorksheet('需求反馈跟进', {
    views: [{ state: 'frozen', ySplit: 1 }]
  })

  const columns: Partial<ExcelJS.Column>[] = [
    { header: '编号', key: 'code', width: 13 },
    { header: '专题/分类', key: 'section', width: 16 },
    { header: '模块', key: 'module', width: 14 },
    { header: '提出人', key: 'reporter', width: 12 },
    { header: '需求/问题描述', key: 'content', width: 52 },
    { header: '提交日期', key: 'reportedAt', width: 13 },
    { header: '类型', key: 'type', width: 9 },
    { header: '优先级', key: 'priority', width: 9 },
    { header: '当前状态', key: 'status', width: 12 },
    { header: '预计排期', key: 'plannedReleaseHint', width: 14 },
    { header: '上线版本', key: 'releaseVersion', width: 12 },
    { header: '备注/处理说明', key: 'customerReply', width: 28 }
  ]

  if (params.includeInternal) {
    columns.push(
      { header: '关联研发排期', key: 'linkedSummary', width: 24 },
      { header: '内部研发备注', key: 'internalNote', width: 28 }
    )
  }

  ws.columns = columns

  const headerRow = ws.getRow(1)
  headerRow.height = 26
  headerRow.eachCell((cell) => {
    cell.fill = HEADER_FILL
    cell.font = { name: 'Microsoft YaHei', size: 10, bold: true, color: { argb: 'FFFFFFFF' } }
    cell.alignment = { vertical: 'middle', horizontal: 'center' }
  })

  for (const item of params.items) {
    const row = ws.addRow({
      code: formatFeedbackDisplayCode(params.boardCode, item.seqNo),
      section: item.sectionName || '',
      module: item.moduleName || '',
      reporter: item.reporterName || '',
      content: formatRichCell(item.content),
      reportedAt: item.reportedAt,
      type: getFeedbackTypeMeta(item.type).label,
      priority: getFeedbackPriorityMeta(item.priority).shortLabel,
      status: getFeedbackStatusMeta(item.status).label,
      plannedReleaseHint: item.plannedReleaseHint || '',
      releaseVersion: item.releaseVersion || '',
      customerReply: formatRichCell(item.customerReply),
      ...(params.includeInternal
        ? {
            linkedSummary: item.linkedSummary || '',
            internalNote: formatRichCell(item.internalNote)
          }
        : {})
    })

    row.alignment = { vertical: 'middle', wrapText: true }
    row.eachCell((cell, colIdx) => {
      cell.font = { name: 'Microsoft YaHei', size: 10 }
      cell.border = {
        top: { style: 'thin', color: { argb: 'FFE2E8F0' } },
        bottom: { style: 'thin', color: { argb: 'FFE2E8F0' } },
        left: { style: 'thin', color: { argb: 'FFE2E8F0' } },
        right: { style: 'thin', color: { argb: 'FFE2E8F0' } }
      }
      if ([1, 6, 7, 8, 9, 11].includes(colIdx)) {
        cell.alignment = { vertical: 'middle', horizontal: 'center', wrapText: true }
      }
    })

    const statusCell = row.getCell(9)
    statusCell.fill = {
      type: 'pattern',
      pattern: 'solid',
      fgColor: { argb: FEEDBACK_STATUS_ARGB[item.status] || 'FFFFFFFF' }
    }
  }

  // Sheet 2: 版本发布记录
  const relWs = wb.addWorksheet('版本发布记录', {
    views: [{ state: 'frozen', ySplit: 1 }]
  })
  relWs.columns = [
    { header: '发布版本号', key: 'version', width: 16 },
    { header: '发布时间', key: 'releasedAt', width: 14 },
    { header: '包含需求数', key: 'itemCount', width: 12 },
    { header: '发布内容', key: 'summary', width: 64 }
  ]
  const relHead = relWs.getRow(1)
  relHead.height = 26
  relHead.eachCell((cell) => {
    cell.fill = HEADER_FILL
    cell.font = { name: 'Microsoft YaHei', size: 10, bold: true, color: { argb: 'FFFFFFFF' } }
    cell.alignment = { vertical: 'middle', horizontal: 'center' }
  })

  for (const rel of params.releases) {
    const row = relWs.addRow({
      version: rel.version,
      releasedAt: rel.releasedAt,
      itemCount: rel.itemCount,
      summary: rel.summary
    })
    row.alignment = { vertical: 'middle', wrapText: true }
    row.eachCell((cell, colIdx) => {
      cell.font = { name: 'Microsoft YaHei', size: 10 }
      cell.border = {
        top: { style: 'thin', color: { argb: 'FFE2E8F0' } },
        bottom: { style: 'thin', color: { argb: 'FFE2E8F0' } },
        left: { style: 'thin', color: { argb: 'FFE2E8F0' } },
        right: { style: 'thin', color: { argb: 'FFE2E8F0' } }
      }
      if ([1, 2, 3].includes(colIdx)) {
        cell.alignment = { vertical: 'middle', horizontal: 'center', wrapText: true }
      }
    })
  }

  const arrayBuffer = await wb.xlsx.writeBuffer()
  return Buffer.from(arrayBuffer)
}

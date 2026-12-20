import ExcelJS from 'exceljs'
import dayjs from 'dayjs'
import {
  isValidDateOnly,
  PRIORITY_LABEL_TO_ENUM,
  STATUS_LABEL_TO_ENUM,
  TYPE_LABEL_TO_ENUM,
  type WorkItemPriority,
  type WorkItemStatus,
  type WorkItemType
} from '@proj-manager/shared'
import { prisma } from '../../lib/prisma.js'
import { nameToFullPinyinUsername } from '../../lib/pinyin.js'

export interface ParsedExcelItem {
  tempKey: string
  code: string
  projectName: string
  moduleName: string
  type: WorkItemType
  description: string
  priority: WorkItemPriority
  ownerName: string | null
  sprintSheetKey: string | null
  status: WorkItemStatus
  dueDate: string | null
  remark: string | null
  isDuplicateCode: boolean
  sourceSheets: string[]
}

export interface ParsedSprintSheet {
  sheetKey: string
  suggestedName: string
  suggestedStartDate: string
  suggestedEndDate: string
  itemCount: number
}

export interface ExcelPreviewResult {
  fileName: string
  detectedMonth: string
  sprints: ParsedSprintSheet[]
  projects: Array<{ name: string; exists: boolean }>
  members: Array<{ realName: string; exists: boolean; suggestedUsername: string }>
  items: ParsedExcelItem[]
  stats: {
    totalItems: number
    duplicateCount: number
    newProjectCount: number
    newMemberCount: number
    scheduledCount: number
    unscheduledCount: number
  }
  warnings: string[]
}

function extractCellText(cell: ExcelJS.Cell | undefined): string {
  if (!cell) return ''
  let val: unknown = cell.value
  if (val === null || val === undefined) return ''

  if (typeof val === 'object') {
    const obj = val as Record<string, unknown>
    if ('formula' in obj) {
      // DingTalk-exported xlsx stores formula string results as shared-string numeric indices in exceljs;
      // treat numeric results on formula cells as unreliable for text/status/sprint labels.
      if (typeof obj.result === 'string') {
        val = obj.result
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
  if (typeof val === 'object' && 'error' in (val as Record<string, unknown>)) return ''

  return String(val).trim()
}

function cleanOwnerName(raw: string): string | null {
  const cleaned = raw.replace(/^[\s@＠]+/, '').replace(/\s+/g, ' ').trim()
  if (!cleaned || cleaned === '-' || cleaned === '无') return null
  return cleaned
}

function normalizeType(raw: string): WorkItemType {
  const t = raw.trim()
  if (TYPE_LABEL_TO_ENUM[t]) return TYPE_LABEL_TO_ENUM[t]
  if (t.includes('缺陷') || t.toUpperCase().includes('BUG')) return 'BUG'
  if (t.includes('调研')) return 'RESEARCH'
  if (t.includes('其他')) return 'OTHER'
  return 'REQ'
}

function normalizePriority(raw: string): WorkItemPriority {
  const p = raw.trim().toUpperCase()
  if (PRIORITY_LABEL_TO_ENUM[p]) return PRIORITY_LABEL_TO_ENUM[p]
  return 'P1'
}

function normalizeStatus(raw: string, hasSprint: boolean): WorkItemStatus {
  const s = raw.trim()
  if (STATUS_LABEL_TO_ENUM[s]) return STATUS_LABEL_TO_ENUM[s]
  return hasSprint ? 'NOT_STARTED' : 'UNSCHEDULED'
}

function buildMergeLookup(ws: ExcelJS.Worksheet): Map<string, string> {
  // Map each cell address in a merged range to its top-left master cell value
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

function detectMonthFromFilename(fileName: string): string {
  const match = fileName.match(/(20\d{2})[-_年.](\d{1,2})/)
  if (match) {
    return `${match[1]}-${match[2].padStart(2, '0')}`
  }
  return dayjs().format('YYYY-MM')
}

function suggestSprintDates(monthStr: string, sheetName: string): {
  suggestedName: string
  startDate: string
  endDate: string
} {
  const sprintMatch = sheetName.match(/sprint[-_\s]*(\d+)/i)
  const sprintNum = sprintMatch ? Number(sprintMatch[1]) : 1
  const monthStart = dayjs(`${monthStr}-01`)
  const validMonth = monthStart.isValid() ? monthStart : dayjs().startOf('month')
  const daysInMonth = validMonth.daysInMonth()

  const startDay = sprintNum === 1 ? 1 : 15
  const endDay = sprintNum === 1 ? Math.min(14, daysInMonth) : daysInMonth

  return {
    suggestedName: `${validMonth.format('YYYY-MM')} Sprint-${sprintNum}`,
    startDate: validMonth.date(startDay).format('YYYY-MM-DD'),
    endDate: validMonth.date(endDay).format('YYYY-MM-DD')
  }
}

function parseExcelDueDate(cell: ExcelJS.Cell | undefined, mergedText: string | undefined): string | null {
  const tryString = (raw: string): string | null => {
    const text = raw.trim()
    if (!text || text === '-' || text === '—' || text === '无') return null
    const full = text.match(/^(\d{4})[-/.年](\d{1,2})[-/.月](\d{1,2})/)
    if (full) {
      const candidate = `${full[1]}-${full[2].padStart(2, '0')}-${full[3].padStart(2, '0')}`
      return isValidDateOnly(candidate) ? candidate : null
    }
    return null
  }
  if (mergedText) {
    const parsedMerged = tryString(mergedText)
    if (parsedMerged) return parsedMerged
  }
  if (!cell) return null
  const val = cell.value
  if (val instanceof Date && !Number.isNaN(val.getTime())) {
    const candidate = val.toISOString().slice(0, 10)
    return isValidDateOnly(candidate) ? candidate : null
  }
  if (val && typeof val === 'object' && 'result' in val) {
    const res = val.result
    if (res instanceof Date && !Number.isNaN(res.getTime())) {
      const candidate = res.toISOString().slice(0, 10)
      return isValidDateOnly(candidate) ? candidate : null
    }
    if (typeof res === 'string') return tryString(res)
  }
  return tryString(extractCellText(cell))
}

function findHeaderIndexes(ws: ExcelJS.Worksheet): Record<string, number> {
  const headerRow = ws.getRow(1)
  const map: Record<string, number> = {}
  headerRow.eachCell((cell, colNumber) => {
    const label = extractCellText(cell).replace(/\s+/g, '').toLowerCase()
    if (label === '项目') map.project = colNumber
    else if (label === '功能' || label === '功能模块' || label === '模块') map.module = colNumber
    else if (label === 'id' || label === '编号') map.code = colNumber
    else if (label === '类型') map.type = colNumber
    else if (label.includes('详细描述') || label === '描述' || label === '需求描述') map.description = colNumber
    else if (label === '优先级') map.priority = colNumber
    else if (label === '负责人' || label === '经办人') map.owner = colNumber
    else if (label.includes('目标sprint') || label.includes('所属迭代') || label === '迭代') map.targetSprint = colNumber
    else if (label.includes('完成状态') || label === '状态') map.status = colNumber
    else if (
      label.includes('截止日期') ||
      label.includes('截止时间') ||
      label.includes('计划完成') ||
      label === 'deadline' ||
      label === 'duedate'
    ) {
      map.dueDate = colNumber
    } else if (label === '备注') map.remark = colNumber
  })
  return map
}

function toAsciiUsername(realName: string, index: number): string {
  return nameToFullPinyinUsername(realName, index)
}

export async function parseExcelBuffer(
  buffer: Buffer,
  fileName: string
): Promise<ExcelPreviewResult> {
  const workbook = new ExcelJS.Workbook()
  await workbook.xlsx.load(buffer as unknown as ArrayBuffer)

  const detectedMonth = detectMonthFromFilename(fileName)
  const warnings: string[] = []
  const itemsByKey = new Map<string, ParsedExcelItem>()
  const sprintSheetsMap = new Map<string, ParsedSprintSheet>()

  // Process Backlog sheets first, then Sprint sheets so sprint sheet owner/status enriches backlog rows
  const worksheets = workbook.worksheets
  const realSheetNames = new Set(worksheets.map((w) => w.name))
  const orderedSheets = [...worksheets].sort((a, b) => {
    const aIsBacklog = a.name.includes('待办') || a.name.toLowerCase().includes('backlog')
    const bIsBacklog = b.name.includes('待办') || b.name.toLowerCase().includes('backlog')
    if (aIsBacklog && !bIsBacklog) return -1
    if (!aIsBacklog && bIsBacklog) return 1
    return 0
  })

  for (const ws of orderedSheets) {
    const headers = findHeaderIndexes(ws)
    if (!headers.description && !headers.project) {
      warnings.push(`跳过工作表「${ws.name}」：未识别到标准列头（项目/详细描述）`)
      continue
    }

    const isBacklogSheet =
      ws.name.includes('待办') ||
      ws.name.toLowerCase().includes('backlog') ||
      (!headers.owner && Boolean(headers.priority))

    const isSprintSheet = !isBacklogSheet
    const mergeLookup = buildMergeLookup(ws)

    let lastProject = ''
    let lastModule = ''
    let sheetRowCount = 0

    for (let r = 2; r <= ws.rowCount; r++) {
      const desc = headers.description ? getExpandedCellText(ws, mergeLookup, r, headers.description) : ''
      const rawCode = headers.code ? getExpandedCellText(ws, mergeLookup, r, headers.code) : ''
      const rawProject = headers.project ? getExpandedCellText(ws, mergeLookup, r, headers.project) : ''
      const rawModule = headers.module ? getExpandedCellText(ws, mergeLookup, r, headers.module) : ''

      // Skip totally empty rows
      if (!desc && !rawCode) {
        if (rawProject) lastProject = rawProject
        if (rawModule) lastModule = rawModule
        continue
      }

      if (rawProject) {
        if (rawProject !== lastProject) lastModule = ''
        lastProject = rawProject
      }
      if (rawModule) {
        lastModule = rawModule
      }

      const projectName = lastProject || '未分类项目'
      const moduleName = lastModule || ''
      const type = normalizeType(headers.type ? getExpandedCellText(ws, mergeLookup, r, headers.type) : '需求')
      const priority = headers.priority
        ? normalizePriority(getExpandedCellText(ws, mergeLookup, r, headers.priority))
        : 'P1'
      const ownerName = headers.owner
        ? cleanOwnerName(getExpandedCellText(ws, mergeLookup, r, headers.owner))
        : null
      const rawStatus = headers.status ? getExpandedCellText(ws, mergeLookup, r, headers.status) : ''
      const rawTargetSprint = headers.targetSprint
        ? getExpandedCellText(ws, mergeLookup, r, headers.targetSprint)
        : ''
      const dueDate = headers.dueDate
        ? parseExcelDueDate(ws.getCell(r, headers.dueDate), mergeLookup.get(`${r}:${headers.dueDate}`))
        : null
      const remark = headers.remark ? getExpandedCellText(ws, mergeLookup, r, headers.remark) || null : null

      const key = rawCode || `ROW::${projectName}::${desc.slice(0, 80)}`
      const existing = itemsByKey.get(key)

      if (existing) {
        if (isSprintSheet) {
          existing.sprintSheetKey = ws.name
          if (ownerName) existing.ownerName = ownerName
          if (rawStatus) existing.status = normalizeStatus(rawStatus, true)
          if (dueDate) existing.dueDate = dueDate
          if (!existing.moduleName && moduleName) existing.moduleName = moduleName
        } else {
          if (headers.priority) existing.priority = priority
          if (dueDate && !existing.dueDate) existing.dueDate = dueDate
          if (remark && !existing.remark) existing.remark = remark
        }
        if (!existing.sourceSheets.includes(ws.name)) {
          existing.sourceSheets.push(ws.name)
        }
      } else {
        const inferredSprintKey = isSprintSheet
          ? ws.name
          : rawTargetSprint && rawTargetSprint !== '未排期' && realSheetNames.has(rawTargetSprint)
            ? rawTargetSprint
            : null

        itemsByKey.set(key, {
          tempKey: key,
          code: rawCode,
          projectName,
          moduleName,
          type,
          description: desc || rawCode,
          priority,
          ownerName,
          sprintSheetKey: inferredSprintKey,
          status: normalizeStatus(rawStatus, Boolean(inferredSprintKey)),
          dueDate,
          remark,
          isDuplicateCode: false,
          sourceSheets: [ws.name]
        })
      }

      sheetRowCount++
    }

    if (isSprintSheet) {
      const suggestion = suggestSprintDates(detectedMonth, ws.name)
      sprintSheetsMap.set(ws.name, {
        sheetKey: ws.name,
        suggestedName: suggestion.suggestedName,
        suggestedStartDate: suggestion.startDate,
        suggestedEndDate: suggestion.endDate,
        itemCount: sheetRowCount
      })
    }
  }

  const items = Array.from(itemsByKey.values())

  // Check existing projects, members, and duplicate codes against MySQL
  const [dbProjects, dbUsers, dbCodes] = await Promise.all([
    prisma.project.findMany({ select: { name: true } }),
    prisma.user.findMany({ select: { realName: true, username: true } }),
    prisma.workItem.findMany({
      where: { code: { in: items.map((i) => i.code).filter(Boolean) } },
      select: { code: true }
    })
  ])

  const existingProjectSet = new Set(dbProjects.map((p) => p.name))
  const existingUserNameSet = new Set(dbUsers.map((u) => u.realName))
  const existingCodeSet = new Set(dbCodes.map((c) => c.code))

  const projectNames = new Set<string>()
  const memberNames = new Set<string>()
  let duplicateCount = 0
  let scheduledCount = 0

  for (const item of items) {
    projectNames.add(item.projectName)
    if (item.ownerName) memberNames.add(item.ownerName)
    if (item.code && existingCodeSet.has(item.code)) {
      item.isDuplicateCode = true
      duplicateCount++
    }
    if (item.sprintSheetKey) {
      scheduledCount++
      if (!sprintSheetsMap.has(item.sprintSheetKey)) {
        const suggestion = suggestSprintDates(detectedMonth, item.sprintSheetKey)
        sprintSheetsMap.set(item.sprintSheetKey, {
          sheetKey: item.sprintSheetKey,
          suggestedName: suggestion.suggestedName,
          suggestedStartDate: suggestion.startDate,
          suggestedEndDate: suggestion.endDate,
          itemCount: 1
        })
      }
    }
  }

  const projects = Array.from(projectNames)
    .sort()
    .map((name) => ({ name, exists: existingProjectSet.has(name) }))

  let seq = dbUsers.length + 1
  const members = Array.from(memberNames)
    .sort()
    .map((realName) => ({
      realName,
      exists: existingUserNameSet.has(realName),
      suggestedUsername: toAsciiUsername(realName, seq++)
    }))

  const sprints = Array.from(sprintSheetsMap.values()).filter((s) => s.itemCount > 0)

  return {
    fileName,
    detectedMonth,
    sprints,
    projects,
    members,
    items,
    stats: {
      totalItems: items.length,
      duplicateCount,
      newProjectCount: projects.filter((p) => !p.exists).length,
      newMemberCount: members.filter((m) => !m.exists).length,
      scheduledCount,
      unscheduledCount: items.length - scheduledCount
    },
    warnings
  }
}

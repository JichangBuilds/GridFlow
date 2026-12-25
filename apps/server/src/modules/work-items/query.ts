import type { Prisma } from '@prisma/client'
import dayjs from 'dayjs'
import { z } from 'zod'
import {
  DONE_STATUSES,
  getLocalTodayDateOnly,
  WORK_ITEM_PRIORITY_LIST,
  WORK_ITEM_STATUS_LIST,
  WORK_ITEM_TYPE_LIST,
  type WorkItemPriority,
  type WorkItemStatus,
  type WorkItemType
} from '@proj-manager/shared'
import { HttpError } from '../../lib/errors.js'
import { toDbDateOnly } from './service.js'

const ALLOWED_TYPES = new Set<string>(WORK_ITEM_TYPE_LIST.map((x) => x.value))
const ALLOWED_PRIORITIES = new Set<string>(WORK_ITEM_PRIORITY_LIST.map((x) => x.value))
const ALLOWED_STATUSES = new Set<string>(WORK_ITEM_STATUS_LIST.map((x) => x.value))

/** 将 YYYY-MM 转为与 MySQL @db.Date（UTC 零点）精确对齐的起止 Date 边界 */
export function buildUtcDateRangeForMonth(month: string): { start: Date; end: Date } | null {
  const match = month.match(/^(\d{4})-(\d{2})$/)
  if (!match) return null
  const year = Number(match[1])
  const monthNum = Number(match[2])
  if (monthNum < 1 || monthNum > 12) return null
  return {
    start: new Date(Date.UTC(year, monthNum - 1, 1)),
    end: new Date(Date.UTC(year, monthNum, 0))
  }
}

/** 将 YYYY 转为与 MySQL @db.Date（UTC 零点）精确对齐的起止 Date 边界 */
export function buildUtcDateRangeForYear(yearStr: string): { start: Date; end: Date } | null {
  if (!/^\d{4}$/.test(yearStr)) return null
  const year = Number(yearStr)
  return {
    start: new Date(Date.UTC(year, 0, 1)),
    end: new Date(Date.UTC(year, 11, 31))
  }
}

function parseCsvEnumValues<T extends string>(
  raw: string | undefined,
  allowed: Set<string>,
  label: string
): T[] {
  const values = parseCsvStrings(raw)
  const invalid = values.filter((v) => !allowed.has(v))
  if (invalid.length > 0) {
    throw new HttpError(400, 'INVALID_QUERY_ENUM', `筛选参数「${label}」包含非法取值：${invalid.join(', ')}`)
  }
  return values as T[]
}

// GET 使用逗号分隔参数；汇报 POST 同时兼容原有数值、数组和布尔值。
const id = z.number().int().positive()
const csv = (entry: z.ZodTypeAny) => z.union([z.string(), z.array(entry).transform(values => values.join(','))])
const flag = z.union([z.boolean(), z.enum(['true', 'false'])]).transform(String)
export const workItemFilterSchema = z.object({
  sprintId: z.union([id, z.string().regex(/^(?:[1-9]\d*|unscheduled|scheduled|all)$/)]).transform(String),
  sprintIds: csv(z.union([id, z.literal('unscheduled')])),
  projectIds: csv(id),
  ownerIds: csv(z.union([id, z.literal('unassigned')])),
  moduleNames: csv(z.string()), moduleName: z.string(),
  types: csv(z.string()), priorities: csv(z.string()), statuses: csv(z.string()),
  keyword: z.string(), onlyCarriedOver: flag, onlyMine: flag,
  dueState: z.enum(['overdue', 'today', 'week', 'has_due', 'no_due', '']),
  backlogTab: z.enum(['all', 'unscheduled', 'active', 'done']),
  year: z.string(), month: z.string()
}).partial()
export type WorkItemQuery = z.infer<typeof workItemFilterSchema>

function parseCsvInts(raw?: string): number[] {
  if (!raw) return []
  return raw
    .split(',')
    .map((s) => Number(s.trim()))
    .filter((n) => Number.isInteger(n) && n > 0)
}

function parseCsvStrings(raw?: string): string[] {
  if (!raw) return []
  return raw
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
}

/** 只有符合标准编号形态的输入才走编号索引；历史自定义编号仍支持普通关键词搜索。 */
export function codeLookup(keyword: string): Prisma.WorkItemWhereInput | null {
  const code = keyword.trim().toUpperCase()
  if (/^(REQ|BUG|OTH)-\d{8}-\d{6}$/.test(code)) return { code }
  if (/^(REQ|BUG|OTH)-(?:\d{0,8}|\d{8}-\d{0,5})$/.test(code)) return { code: { startsWith: code } }
  return null
}

export function buildWorkItemWhere(q: WorkItemQuery, userId: number): Prisma.WorkItemWhereInput {
  const andConditions: Prisma.WorkItemWhereInput[] = []

  if (q.sprintId === 'unscheduled') {
    andConditions.push({ sprintId: null })
  } else if (q.sprintId === 'scheduled') {
    andConditions.push({ sprintId: { not: null } })
  } else if (q.sprintId && Number.isInteger(Number(q.sprintId))) {
    andConditions.push({ sprintId: Number(q.sprintId) })
  }

  if (q.sprintIds) {
    const tokens = parseCsvStrings(q.sprintIds)
    const includeUnscheduled = tokens.includes('unscheduled')
    const numericSprintIds = tokens
      .filter((t) => t !== 'unscheduled')
      .map(Number)
      .filter((n) => Number.isInteger(n) && n > 0)

    if (includeUnscheduled && numericSprintIds.length) {
      andConditions.push({ OR: [{ sprintId: null }, { sprintId: { in: numericSprintIds } }] })
    } else if (includeUnscheduled) {
      andConditions.push({ sprintId: null })
    } else if (numericSprintIds.length) {
      andConditions.push({ sprintId: { in: numericSprintIds } })
    }
  }

  if (q.backlogTab === 'unscheduled') {
    andConditions.push({ sprintId: null })
  } else if (q.backlogTab === 'active') {
    andConditions.push({ sprintId: { not: null }, status: { notIn: DONE_STATUSES } })
  } else if (q.backlogTab === 'done') {
    andConditions.push({ status: { in: DONE_STATUSES } })
  }

  const projectIds = parseCsvInts(q.projectIds)
  if (projectIds.length) andConditions.push({ projectId: { in: projectIds } })

  if (q.moduleNames) {
    const rawMods = parseCsvStrings(q.moduleNames)
    const includeEmpty = rawMods.includes('__empty__')
    const namedMods = rawMods.filter((m) => m !== '__empty__')
    if (includeEmpty && namedMods.length) {
      andConditions.push({ OR: [{ moduleName: '' }, { moduleName: { in: namedMods } }] })
    } else if (includeEmpty) {
      andConditions.push({ moduleName: '' })
    } else if (namedMods.length) {
      andConditions.push({ moduleName: { in: namedMods } })
    }
  } else if (q.moduleName?.trim()) {
    andConditions.push({ moduleName: { contains: q.moduleName.trim() } })
  }

  const types = parseCsvEnumValues<WorkItemType>(q.types, ALLOWED_TYPES, '类型')
  if (types.length) andConditions.push({ type: { in: types } })

  const priorities = parseCsvEnumValues<WorkItemPriority>(q.priorities, ALLOWED_PRIORITIES, '优先级')
  if (priorities.length) andConditions.push({ priority: { in: priorities } })

  if (q.onlyMine === 'true') {
    andConditions.push({ ownerId: userId })
  } else if (q.ownerIds) {
    const tokens = parseCsvStrings(q.ownerIds)
    const includeUnassigned = tokens.includes('unassigned')
    const numericOwnerIds = tokens
      .filter((t) => t !== 'unassigned')
      .map(Number)
      .filter((n) => Number.isInteger(n) && n > 0)

    if (includeUnassigned && numericOwnerIds.length) {
      andConditions.push({ OR: [{ ownerId: null }, { ownerId: { in: numericOwnerIds } }] })
    } else if (includeUnassigned) {
      andConditions.push({ ownerId: null })
    } else if (numericOwnerIds.length) {
      andConditions.push({ ownerId: { in: numericOwnerIds } })
    }
  }

  const statuses = parseCsvEnumValues<WorkItemStatus>(q.statuses, ALLOWED_STATUSES, '状态')
  if (statuses.length) {
    andConditions.push({ status: { in: statuses } })
  }

  if (q.onlyCarriedOver === 'true') {
    andConditions.push({ carryOverCount: { gt: 0 } })
  }

  if (q.dueState) {
    const todayStr = getLocalTodayDateOnly()
    const todayDate = toDbDateOnly(todayStr)!
    const weekEndDate = toDbDateOnly(dayjs(todayStr).add(7, 'day').format('YYYY-MM-DD'))!
    if (q.dueState === 'overdue') {
      andConditions.push({
        dueDate: { not: null, lt: todayDate },
        status: { notIn: DONE_STATUSES }
      })
    } else if (q.dueState === 'today') {
      andConditions.push({
        dueDate: todayDate,
        status: { notIn: DONE_STATUSES }
      })
    } else if (q.dueState === 'week') {
      andConditions.push({
        dueDate: { gte: todayDate, lte: weekEndDate },
        status: { notIn: DONE_STATUSES }
      })
    } else if (q.dueState === 'has_due') {
      andConditions.push({ dueDate: { not: null } })
    } else if (q.dueState === 'no_due') {
      andConditions.push({ dueDate: null })
    }
  }

  if (q.keyword?.trim()) {
    const kw = q.keyword.trim()
    // 列表和导出保留正文引用编号的包含搜索，显式「编号:」仅查编号。
    const code = kw.match(/^编号[:：]\s*(.+)$/)?.[1]
    const lookup = code ? codeLookup(code) : null
    andConditions.push(lookup ?? {
      OR: [
        { code: { contains: kw } },
        { description: { contains: kw } },
        { moduleName: { contains: kw } },
        { remark: { contains: kw } }
      ]
    })
  }

  const monthDateRange = q.month ? buildUtcDateRangeForMonth(q.month) : null
  const yearDateRange = !monthDateRange && q.year ? buildUtcDateRangeForYear(q.year) : null

  if (monthDateRange && q.month) {
    const createdStart = dayjs(`${q.month}-01`).startOf('month').toDate()
    const createdEnd = dayjs(`${q.month}-01`).endOf('month').toDate()
    const ymCompact = q.month.replace('-', '')
    andConditions.push({
      OR: [
        { sprint: { startDate: { gte: monthDateRange.start, lte: monthDateRange.end } } },
        {
          AND: [
            { sprintId: null },
            {
              OR: [
                { code: { contains: `-${ymCompact}` } },
                {
                  AND: [
                    { NOT: { code: { contains: '-20' } } },
                    { createdAt: { gte: createdStart, lte: createdEnd } }
                  ]
                }
              ]
            }
          ]
        }
      ]
    })
  } else if (yearDateRange && q.year) {
    const createdStart = dayjs(`${q.year}-01-01`).startOf('year').toDate()
    const createdEnd = dayjs(`${q.year}-12-31`).endOf('year').toDate()
    andConditions.push({
      OR: [
        { sprint: { startDate: { gte: yearDateRange.start, lte: yearDateRange.end } } },
        {
          AND: [
            { sprintId: null },
            {
              OR: [
                { code: { contains: `-${q.year}` } },
                {
                  AND: [
                    { NOT: { code: { contains: '-20' } } },
                    { createdAt: { gte: createdStart, lte: createdEnd } }
                  ]
                }
              ]
            }
          ]
        }
      ]
    })
  }

  return andConditions.length ? { AND: andConditions } : {}
}

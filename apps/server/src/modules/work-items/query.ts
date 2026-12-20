import type { Prisma } from '@prisma/client'
import dayjs from 'dayjs'
import { z } from 'zod'
import {
  DONE_STATUSES, getLocalTodayDateOnly, type WorkItemType, type WorkItemPriority, type WorkItemStatus
} from '@proj-manager/shared'
import { toDbDateOnly } from './service.js'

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
    andConditions.push({ sprintId: { not: null }, status: { notIn: ['COMPLETED', 'RELEASED'] } })
  } else if (q.backlogTab === 'done') {
    andConditions.push({ status: { in: ['COMPLETED', 'RELEASED'] } })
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

  const types = parseCsvStrings(q.types) as WorkItemType[]
  if (types.length) andConditions.push({ type: { in: types } })

  const priorities = parseCsvStrings(q.priorities) as WorkItemPriority[]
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

  const statuses = parseCsvStrings(q.statuses) as WorkItemStatus[]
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
    andConditions.push({
      OR: [
        { code: { contains: kw } },
        { description: { contains: kw } },
        { moduleName: { contains: kw } },
        { remark: { contains: kw } }
      ]
    })
  }

  if (q.month && /^\d{4}-\d{2}$/.test(q.month)) {
    const mStart = dayjs(`${q.month}-01`).startOf('month').toDate()
    const mEnd = dayjs(`${q.month}-01`).endOf('month').toDate()
    const ymCompact = q.month.replace('-', '')
    andConditions.push({
      OR: [
        { sprint: { startDate: { gte: mStart, lte: mEnd } } },
        {
          AND: [
            { sprintId: null },
            {
              OR: [
                { code: { contains: `-${ymCompact}` } },
                {
                  AND: [
                    { NOT: { code: { contains: '-20' } } },
                    { createdAt: { gte: mStart, lte: mEnd } }
                  ]
                }
              ]
            }
          ]
        }
      ]
    })
  } else if (q.year && /^\d{4}$/.test(q.year)) {
    const yStart = dayjs(`${q.year}-01-01`).startOf('year').toDate()
    const yEnd = dayjs(`${q.year}-12-31`).endOf('year').toDate()
    andConditions.push({
      OR: [
        { sprint: { startDate: { gte: yStart, lte: yEnd } } },
        {
          AND: [
            { sprintId: null },
            {
              OR: [
                { code: { contains: `-${q.year}` } },
                {
                  AND: [
                    { NOT: { code: { contains: '-20' } } },
                    { createdAt: { gte: yStart, lte: yEnd } }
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

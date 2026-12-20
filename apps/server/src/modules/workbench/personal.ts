import { Prisma } from '@prisma/client'
import dayjs from 'dayjs'
import { WORK_ITEM_INCLUDE } from '../../lib/formatters.js'

const openItems = Prisma.sql`
  FROM work_items w LEFT JOIN sprints s ON s.id = w.sprint_id
  WHERE w.status NOT IN ('COMPLETED', 'RELEASED')
    AND (w.sprint_id IS NULL OR s.status <> 'CLOSED')`

/** 统计不依赖卡片展示上限；按本地日期比较 DATE，避免数据库会话时区影响。 */
export async function personalOpenStats(db: Prisma.TransactionClient, userId: number, today: string) {
  const soon = dayjs(today).add(2, 'day').format('YYYY-MM-DD')
  const [owned, created] = await Promise.all([
    db.$queryRaw<Array<Record<string, bigint>>>(Prisma.sql`
      SELECT COUNT(*) AS total, COUNT(IF(w.priority = 'P0', 1, NULL)) AS p0,
        COUNT(IF(w.type = 'BUG', 1, NULL)) AS bugs,
        COUNT(IF(w.carry_over_count > 0, 1, NULL)) AS carried,
        COUNT(IF(w.due_date < ${today}, 1, NULL)) AS overdue,
        COUNT(IF(w.due_date BETWEEN ${today} AND ${soon}, 1, NULL)) AS soon
      ${openItems} AND w.owner_id = ${userId}`),
    db.$queryRaw<Array<{ total: bigint }>>(Prisma.sql`
      SELECT COUNT(*) AS total ${openItems} AND w.created_by_id = ${userId}`)
  ])
  const [row] = owned
  return {
    allOpenTotal: Number(row.total), p0Open: Number(row.p0), bugOpen: Number(row.bugs),
    carriedOverOpen: Number(row.carried), overdueOpen: Number(row.overdue),
    dueSoonOpen: Number(row.soon), createdOpen: Number(created[0].total)
  }
}

/** 与 sortMyWorkItems 的优先级一致，先在全部未完成任务中选出卡片，再加载关联详情。 */
export async function personalCards(
  db: Prisma.TransactionClient, userId: number, activeSprintId: number | null,
  today: string, kind: 'owned' | 'created'
) {
  const mine = kind === 'owned' ? Prisma.sql`w.owner_id` : Prisma.sql`w.created_by_id`
  const limit = kind === 'owned' ? 20 : 12
  const soon = dayjs(today).add(2, 'day').format('YYYY-MM-DD')
  const top = await db.$queryRaw<Array<{ id: number }>>(Prisma.sql`
    SELECT w.id ${openItems} AND ${mine} = ${userId}
    ORDER BY CASE WHEN w.sprint_id = ${activeSprintId} THEN 0 ELSE 1 END,
      CASE WHEN w.due_date < ${today} THEN 0 WHEN w.due_date = ${today} THEN 1
           WHEN w.due_date <= ${soon} THEN 2 ELSE 3 END,
      FIELD(w.priority, 'P0', 'P1', 'P2'), FIELD(w.type, 'BUG', 'REQ', 'RESEARCH', 'OTHER'),
      (w.carry_over_count > 0) DESC,
      FIELD(w.status, 'IN_PROGRESS', 'INTEGRATING', 'PENDING_RELEASE', 'NOT_STARTED', 'UNSCHEDULED'),
      w.updated_at DESC, w.id DESC LIMIT ${limit}`)
  if (!top.length) return []
  const rows = await db.workItem.findMany({
    where: {
      id: { in: top.map(row => row.id) },
      ...(kind === 'owned' ? { ownerId: userId } : { createdById: userId }),
      status: { notIn: ['COMPLETED', 'RELEASED'] },
      OR: [{ sprintId: null }, { sprint: { status: { not: 'CLOSED' } } }]
    },
    include: WORK_ITEM_INCLUDE
  })
  const byId = new Map(rows.map(row => [row.id, row]))
  return top.flatMap(({ id }) => byId.get(id) ?? [])
}

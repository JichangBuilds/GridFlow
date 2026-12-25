import type { Prisma } from '@prisma/client'
import { DONE_STATUSES, getLocalTodayDateOnly } from '@proj-manager/shared'
import dayjs from 'dayjs'
import { ADMIN_USER_SELECT, isAdminUserRecord } from '../../lib/rbac.js'
import { toDbDateOnly } from './service.js'

/** 聚合结果与列表使用相同的 where，不把整批工作项和关联对象拉回应用层。 */
export async function workItemSummary(db: Prisma.TransactionClient, where: Prisma.WorkItemWhereInput) {
  const today = getLocalTodayDateOnly()
  const start = toDbDateOnly(today)!
  const end = toDbDateOnly(dayjs(today).add(2, 'day').format('YYYY-MM-DD'))!
  const count = (filter: Prisma.WorkItemWhereInput) => db.workItem.count({ where: { AND: [where, filter] } })
  const [groups, carriedOver, overdue, dueSoon] = await Promise.all([
    db.workItem.groupBy({ by: ['projectId', 'ownerId', 'status'], where, _count: { _all: true } }),
    count({ carryOverCount: { gt: 0 } }),
    count({ status: { notIn: DONE_STATUSES }, dueDate: { lt: start } }),
    count({ status: { notIn: DONE_STATUSES }, dueDate: { gte: start, lte: end } })
  ])

  const projects = new Map<number, { total: number; done: number }>()
  const owners = new Map<number | null, { total: number; done: number }>()
  const counts = { total: 0, released: 0, pendingRelease: 0, inProgress: 0, notStarted: 0, unscheduled: 0 }
  for (const { projectId, ownerId, status, _count } of groups) {
    const n = _count._all
    counts.total += n
    if (status === 'RELEASED') counts.released += n
    else if (status === 'PENDING_RELEASE') counts.pendingRelease += n
    else if (status === 'IN_PROGRESS' || status === 'INTEGRATING') counts.inProgress += n
    else if (status === 'NOT_STARTED') counts.notStarted += n
    else if (status === 'UNSCHEDULED') counts.unscheduled += n
    const done = DONE_STATUSES.includes(status) ? n : 0
    const project = projects.get(projectId) ?? { total: 0, done: 0 }
    const owner = owners.get(ownerId) ?? { total: 0, done: 0 }
    project.total += n
    project.done += done
    owner.total += n
    owner.done += done
    projects.set(projectId, project)
    owners.set(ownerId, owner)
  }
  const ownerIds = [...owners.keys()].filter((id): id is number => id !== null)
  const [projectRows, ownerRows] = await Promise.all([
    projects.size ? db.project.findMany({
      where: { id: { in: [...projects.keys()] } }, select: { id: true, name: true, color: true }
    }) : [],
    ownerIds.length ? db.user.findMany({
      where: { id: { in: ownerIds } }, select: ADMIN_USER_SELECT
    }) : []
  ])
  const names = new Map(ownerRows.map(row => [row.id, row.realName]))
  const adminOwnerIds = new Set(ownerRows.filter(isAdminUserRecord).map(row => row.id))
  const rate = (n: number) => counts.total ? Math.round(n * 100 / counts.total) : 0
  return {
    ...counts, carriedOver, overdue, dueSoon,
    completionRate: rate(counts.released), releaseRate: rate(counts.released),
    byProject: projectRows.map(({ id, name, color }) => ({ projectId: id, name, color, ...projects.get(id)! }))
      .sort((a, b) => b.total - a.total || a.projectId - b.projectId),
    byOwner: [...owners]
      .filter(([ownerId]) => ownerId === null || !adminOwnerIds.has(ownerId))
      .map(([ownerId, stats]) => ({
        ownerId, name: (ownerId && names.get(ownerId)) || '未分配', ...stats
      }))
      .sort((a, b) => b.total - a.total || (a.ownerId ?? 0) - (b.ownerId ?? 0))
  }
}

/** 月份选项为全局范围。标准编号在 MySQL 去重，保留旧模板自定义编号的日期解析。 */
export async function workItemFacets(db: Prisma.TransactionClient) {
  const [sprints, backlog] = await Promise.all([
    db.sprint.findMany({ select: { startDate: true } }),
    db.$queryRaw<Array<{ monthKey: string | null; legacyCode: string | null; createdAt: Date | null }>>`
      SELECT DISTINCT
        IF(pos > 0, CONCAT(SUBSTR(code, pos + 1, 4), '-', SUBSTR(code, pos + 5, 2)), NULL) AS monthKey,
        IF(pos = 0, code, NULL) AS legacyCode,
        IF(pos = 0, created_at, NULL) AS createdAt
      FROM (SELECT code, created_at,
        IF(SUBSTRING(code, LOCATE('-20', code), 10) REGEXP '^-20[0-9]{6}-$', LOCATE('-20', code), 0) AS pos
        FROM work_items WHERE sprint_id IS NULL) AS backlog`
  ])
  const values = new Set(sprints.map(s => dayjs(s.startDate).format('YYYY-MM')))
  for (const row of backlog) {
    const m = row.legacyCode?.match(/-(20\d{2})(\d{2})\d{2}-/)
    values.add(row.monthKey ?? (m ? `${m[1]}-${m[2]}` : dayjs(row.createdAt).format('YYYY-MM')))
  }
  const months = [...values].sort().reverse()
  return { months, years: [...new Set(months.map(m => m.slice(0, 4)))] }
}

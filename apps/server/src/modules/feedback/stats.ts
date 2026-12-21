import type { Prisma } from '@prisma/client'
import type { CustomerFeedbackBoardStatsDTO, FeedbackStatus } from '@proj-manager/shared'

export function computeStats(
  rows: Array<{ status: FeedbackStatus; linkCount?: number; count?: number; unlinked?: number }>
): CustomerFeedbackBoardStatsDTO {
  const stats: CustomerFeedbackBoardStatsDTO = {
    total: 0,
    pending: 0,
    confirmed: 0,
    confirmedUnlinked: 0,
    scheduled: 0,
    inProgress: 0,
    completed: 0,
    released: 0,
    deferred: 0,
    rejected: 0,
    resolutionRate: 0
  }

  for (const r of rows) {
    const n = r.count ?? 1
    stats.total += n
    switch (r.status) {
      case 'PENDING':
        stats.pending += n
        break
      case 'CONFIRMED':
        stats.confirmed += n
        stats.confirmedUnlinked += r.unlinked ?? (r.linkCount === 0 ? n : 0)
        break
      case 'SCHEDULED':
        stats.scheduled += n
        break
      case 'IN_PROGRESS':
        stats.inProgress += n
        break
      case 'COMPLETED':
        stats.completed += n
        break
      case 'RELEASED':
        stats.released += n
        break
      case 'DEFERRED':
        stats.deferred += n
        break
      case 'REJECTED':
        stats.rejected += n
        break
    }
  }

  const effectiveDenominator = stats.total - stats.rejected
  const resolved = stats.released + stats.completed
  stats.resolutionRate =
    effectiveDenominator > 0 ? Math.round((resolved / effectiveDenominator) * 100) : 0

  return stats
}

export async function feedbackSummary(db: Prisma.TransactionClient, where: Prisma.CustomerFeedbackItemWhereInput) {
  const [groups, unlinked] = await Promise.all([
    db.customerFeedbackItem.groupBy({ by: ['status'], where, _count: { _all: true } }),
    db.customerFeedbackItem.count({ where: { AND: [where, { status: 'CONFIRMED', workItemLinks: { none: {} } }] } })
  ])
  return computeStats(groups.map(row => ({ status: row.status, count: row._count._all, unlinked })))
}

export async function activeFeedbackCounts(db: Prisma.TransactionClient) {
  const [totalBoards, groups] = await Promise.all([
    db.customerFeedbackBoard.count({ where: { isArchived: false } }),
    db.customerFeedbackItem.groupBy({
      by: ['status', 'source'], _count: { _all: true },
      where: { board: { isArchived: false }, status: { in: ['PENDING', 'CONFIRMED', 'SCHEDULED', 'IN_PROGRESS'] } }
    })
  ])
  // 侧栏、工作台的历史字段 confirmedUnlinkedCount 对应待排期页签（全部已确认）。
  const counts = { totalBoards, pendingCount: 0, confirmedUnlinkedCount: 0, inProgressCount: 0, publicFormPendingCount: 0 }
  for (const { status, source, _count } of groups) {
    if (status === 'PENDING') {
      counts.pendingCount += _count._all
      if (source === 'PUBLIC_FORM') counts.publicFormPendingCount += _count._all
    } else if (status === 'CONFIRMED') counts.confirmedUnlinkedCount += _count._all
    else counts.inProgressCount += _count._all
  }
  return counts
}

export async function boardStats(db: Prisma.TransactionClient, includeArchived: boolean) {
  const where = includeArchived ? {} : { board: { isArchived: false } }
  const [groups, unlinked] = await Promise.all([
    db.customerFeedbackItem.groupBy({ by: ['boardId', 'sectionId', 'status'], where, _count: { _all: true } }),
    db.customerFeedbackItem.groupBy({
      by: ['boardId', 'sectionId'], _count: { _all: true },
      where: { ...where, status: 'CONFIRMED', workItemLinks: { none: {} } }
    })
  ])
  const unlinkedCounts = new Map(unlinked.map(row => [`${row.boardId}:${row.sectionId}`, row._count._all]))
  const itemsByBoard = new Map<number, Array<{ status: FeedbackStatus; count: number; unlinked: number }>>()
  const sectionCounts = new Map<number, { total: number; pending: number }>()
  for (const { boardId, sectionId, status, _count } of groups) {
    const items = itemsByBoard.get(boardId) ?? []
    items.push({ status, count: _count._all, unlinked: unlinkedCounts.get(`${boardId}:${sectionId}`) ?? 0 })
    itemsByBoard.set(boardId, items)
    if (sectionId !== null) {
      const sc = sectionCounts.get(sectionId) ?? { total: 0, pending: 0 }
      sc.total += _count._all
      if (status === 'PENDING') sc.pending += _count._all
      sectionCounts.set(sectionId, sc)
    }
  }
  return { itemsByBoard, sectionCounts }
}

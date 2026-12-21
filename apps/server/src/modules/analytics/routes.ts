import type { FastifyInstance } from 'fastify'
import { WORK_ITEM_STATUS_LIST, type WorkItemStatus } from '@proj-manager/shared'
import { prisma as defaultPrisma } from '../../lib/prisma.js'
import { formatDateOnly } from '../../lib/formatters.js'
import type { Prisma } from '@prisma/client'

export async function analyticsRoutes(app: FastifyInstance, prisma = defaultPrisma) {
  app.get('/api/analytics/overview', { preHandler: [app.requirePermission('project:analytics:view')] }, async (request) => {
    const q = request.query as { sprintId?: string }
    const where: Prisma.WorkItemWhereInput = {}
    let selectedSprintId: number | null = null

    if (q.sprintId && q.sprintId !== 'all' && Number.isInteger(Number(q.sprintId))) {
      selectedSprintId = Number(q.sprintId)
      where.sprintId = selectedSprintId
    }

    const [groups, carriedOver] = await Promise.all([
      prisma.workItem.groupBy({ by: ['projectId', 'ownerId', 'status'], where, _count: { _all: true } }),
      prisma.workItem.count({ where: { ...where, carryOverCount: { gt: 0 } } })
    ])
    const projectIds = [...new Set(groups.map(g => g.projectId))]
    const ownerIds = [...new Set(groups.flatMap(g => g.ownerId === null ? [] : [g.ownerId]))]
    const [projects, owners] = await Promise.all([
      prisma.project.findMany({ where: { id: { in: projectIds } }, select: { id: true, name: true, color: true, sortOrder: true } }),
      prisma.user.findMany({ where: { id: { in: ownerIds } }, select: { id: true, realName: true } })
    ])
    const projectById = new Map(projects.map(p => [p.id, p]))
    const ownerById = new Map(owners.map(u => [u.id, u.realName]))
    const statusCounts = new Map<WorkItemStatus, number>()
    let total = 0
    for (const { status, _count } of groups) {
      total += _count._all
      statusCounts.set(status, (statusCounts.get(status) ?? 0) + _count._all)
    }
    const count = (status: WorkItemStatus) => statusCounts.get(status) ?? 0
    const released = count('RELEASED'), completed = count('COMPLETED')
    const pendingRelease = count('PENDING_RELEASE')
    const inProgress = count('IN_PROGRESS') + count('INTEGRATING')
    const notStarted = count('NOT_STARTED') + count('UNSCHEDULED')
    const completionRate = total > 0 ? Math.round(((released + completed) / total) * 100) : 0
    const releaseRate = total > 0 ? Math.round((released / total) * 100) : 0

    const statusDistribution = WORK_ITEM_STATUS_LIST.map((m) => ({
      status: m.value,
      label: m.label,
      color: m.dotColor,
      count: statusCounts.get(m.value) ?? 0
    })).filter((s) => s.count > 0)

    // Project progress
    const projectMap = new Map<
      number,
      {
        projectId: number
        projectName: string
        color: string
        sortOrder: number
        total: number
        done: number
        released: number
        inProgress: number
        pending: number
      }
    >()
    for (const i of groups) {
      const n = i._count._all
      if (!projectMap.has(i.projectId)) {
        const project = projectById.get(i.projectId)
        if (!project) continue
        projectMap.set(i.projectId, {
          projectId: i.projectId,
          projectName: project.name,
          color: project.color,
          sortOrder: project.sortOrder,
          total: 0,
          done: 0,
          released: 0,
          inProgress: 0,
          pending: 0
        })
      }
      const p = projectMap.get(i.projectId)!
      p.total += n
      if (i.status === 'RELEASED') {
        p.released += n
        p.done += n
      } else if (i.status === 'COMPLETED') {
        p.done += n
      } else if (i.status === 'IN_PROGRESS' || i.status === 'INTEGRATING') {
        p.inProgress += n
      } else {
        p.pending += n
      }
    }
    const projectBreakdown = Array.from(projectMap.values()).sort(
      (a, b) => b.total - a.total || a.sortOrder - b.sortOrder
    )

    // Member workload
    const memberMap = new Map<
      string,
      {
        ownerId: number | null
        ownerName: string
        total: number
        released: number
        completed: number
        pendingRelease: number
        inProgress: number
        notStarted: number
      }
    >()
    for (const i of groups) {
      const n = i._count._all
      const key = i.ownerId ? String(i.ownerId) : 'unassigned'
      if (!memberMap.has(key)) {
        memberMap.set(key, {
          ownerId: i.ownerId,
          ownerName: (i.ownerId && ownerById.get(i.ownerId)) || '未分配',
          total: 0,
          released: 0,
          completed: 0,
          pendingRelease: 0,
          inProgress: 0,
          notStarted: 0
        })
      }
      const m = memberMap.get(key)!
      m.total += n
      if (i.status === 'RELEASED') m.released += n
      else if (i.status === 'COMPLETED') m.completed += n
      else if (i.status === 'PENDING_RELEASE') m.pendingRelease += n
      else if (i.status === 'IN_PROGRESS' || i.status === 'INTEGRATING') m.inProgress += n
      else m.notStarted += n
    }
    const memberWorkload = Array.from(memberMap.values()).sort((a, b) => b.total - a.total)

    // Multi-sprint velocity trend (last 6 sprints ascending)
    const recentSprints = await prisma.sprint.findMany({
      orderBy: [{ startDate: 'desc' }, { id: 'desc' }],
      select: { id: true, name: true, startDate: true, endDate: true },
      take: 6
    })
    const sprintIds = recentSprints.map((s) => s.id)
    const [sprintItemCounts, sprintCarryCounts] = await Promise.all([
      prisma.workItem.groupBy({
        by: ['sprintId', 'status'],
        where: { sprintId: { in: sprintIds } },
        _count: { _all: true }
      }),
      prisma.sprintCarryOverRecord.groupBy({
        by: ['fromSprintId'],
        where: { fromSprintId: { in: sprintIds } },
        _count: { _all: true }
      })
    ])

    const carryOutMap = new Map(sprintCarryCounts.map((c) => [c.fromSprintId, c._count._all]))
    const sprintTrend = recentSprints.reverse().map((s) => {
      const rows = sprintItemCounts.filter((r) => r.sprintId === s.id)
      const currentTotal = rows.reduce((sum, r) => sum + r._count._all, 0)
      const carriedOut = carryOutMap.get(s.id) ?? 0
      const done = rows
        .filter((r) => r.status === 'COMPLETED' || r.status === 'RELEASED')
        .reduce((sum, r) => sum + r._count._all, 0)
      const rel = rows
        .filter((r) => r.status === 'RELEASED')
        .reduce((sum, r) => sum + r._count._all, 0)

      return {
        sprintId: s.id,
        sprintName: s.name,
        period: `${formatDateOnly(s.startDate)} ~ ${formatDateOnly(s.endDate)}`,
        planned: currentTotal + carriedOut,
        done,
        released: rel,
        carriedOut
      }
    })

    return {
      selectedSprintId,
      kpi: {
        total,
        released,
        completed,
        pendingRelease,
        inProgress,
        notStarted,
        carriedOver,
        completionRate,
        releaseRate
      },
      statusDistribution,
      projectBreakdown,
      memberWorkload,
      sprintTrend
    }
  })
}

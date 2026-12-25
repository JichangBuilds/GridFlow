import type {
  PerformanceSelfReviewStatus,
  Prisma,
  PrismaClient,
  WorkItemPriority,
  WorkItemStatus,
  WorkItemType
} from '@prisma/client'
import dayjs from 'dayjs'
import {
  computeMemberAvgScore,
  computeMemberRankingsAndRules,
  computeWeightedTaskScore,
  DEFAULT_SELF_WEIGHT,
  DONE_STATUSES,
  getWorkItemDueMeta,
  normalizeSelfWeight,
  PERFORMANCE_SCORE_MAX,
  roundPerformanceScore,
  suggestReferenceScoreForTask,
  validatePerformanceCycleForFinalize,
  type PerformanceCycleDetailDTO,
  type PerformanceCycleListItemDTO,
  type PerformanceCyclePatchDTO,
  type PerformanceCyclePreviewDTO,
  type PerformanceCycleSprintDTO,
  type PerformanceGrade,
  type PerformanceMemberReviewDTO,
  type PerformanceMemberReviewSummaryDTO,
  type PerformanceSelfCycleItemDTO,
  type PerformanceSelfPatchDTO,
  type PerformanceSelfResponseDTO,
  type PerformanceTaskScoreDTO,
  type PerformanceTaskScorePatchDTO,
  type PerformanceTrendsDTO,
  type SprintStatus
} from '@proj-manager/shared'
import { formatDateOnly } from '../../lib/formatters.js'
import { HttpError } from '../../lib/errors.js'
import { lockPerformanceCycle } from './locks.js'

type DbClient = PrismaClient | Prisma.TransactionClient

interface CollectedTaskSnapshot {
  workItemId: number
  ownerId: number
  workItemCode: string
  projectName: string
  projectColor: string
  moduleName: string
  workItemType: WorkItemType
  priority: WorkItemPriority
  description: string
  sprintId: number
  sprintName: string
  statusSnapshot: WorkItemStatus
  dueDateSnapshot: Date | null
  completedAtSnapshot: Date | null
  carryOverCountSnapshot: number
  isCarriedOutOfCycle: boolean
}

function toNumberOrNull(v: Prisma.Decimal | number | null | undefined): number | null {
  if (v === null || v === undefined) return null
  const n = Number(v)
  return Number.isFinite(n) ? n : null
}

function toNumberZero(v: Prisma.Decimal | number | null | undefined): number {
  const n = toNumberOrNull(v)
  return n === null ? 0 : n
}

export function formatMonthTitle(month: string): string {
  const m = /^(\d{4})-(\d{2})$/.exec(month)
  if (!m) return `${month} 研发团队绩效考核`
  return `${m[1]}年${Number(m[2])}月研发团队绩效考核`
}

/**
 * 智能推荐某自然月对应的双周迭代：
 * 1. 迭代名称以 `YYYY-MM` 开头直接匹配；
 * 2. 或迭代有超过一半天数落在该月份内；
 * 按开始日期升序返回。
 */
export function recommendSprintIdsForMonth(
  sprints: ReadonlyArray<{ id: number; name: string; startDate: Date | string; endDate: Date | string }>,
  month: string
): number[] {
  const monthStart = dayjs(`${month}-01`)
  if (!monthStart.isValid()) return []
  const monthEnd = monthStart.endOf('month')

  const matched: Array<{ id: number; startStr: string }> = []

  for (const s of sprints) {
    const startStr = typeof s.startDate === 'string' ? s.startDate : formatDateOnly(s.startDate)
    const endStr = typeof s.endDate === 'string' ? s.endDate : formatDateOnly(s.endDate)
    const sStart = dayjs(startStr)
    const sEnd = dayjs(endStr)
    if (!sStart.isValid() || !sEnd.isValid()) continue

    const nameMatch = s.name.trim().startsWith(month)
    if (nameMatch) {
      matched.push({ id: s.id, startStr })
      continue
    }

    const overlapStart = sStart.isAfter(monthStart) ? sStart : monthStart
    const overlapEnd = sEnd.isBefore(monthEnd) ? sEnd : monthEnd
    const overlapDays = overlapEnd.diff(overlapStart, 'day') + 1
    if (overlapDays <= 0) continue

    const totalDays = Math.max(1, sEnd.diff(sStart, 'day') + 1)
    if (overlapDays * 2 >= totalDays) {
      matched.push({ id: s.id, startStr })
    }
  }

  return matched.sort((a, b) => a.startStr.localeCompare(b.startStr) || a.id - b.id).map((m) => m.id)
}

/**
 * 汇总所选迭代的全部考核任务快照（含跨月结转出本周期的未完成任务，月内结转不重复计数）
 */
export async function collectCycleTaskSnapshots(
  db: DbClient,
  sprintIds: number[]
): Promise<{
  tasks: CollectedTaskSnapshot[]
  unassignedCount: number
  taskCountByUser: Map<number, number>
}> {
  if (sprintIds.length === 0) {
    return { tasks: [], unassignedCount: 0, taskCountByUser: new Map() }
  }

  const sprintIdSet = new Set(sprintIds)

  const [inSprintItems, carryOutRecords] = await Promise.all([
    db.workItem.findMany({
      where: { sprintId: { in: sprintIds } },
      include: {
        project: { select: { name: true, color: true } },
        sprint: { select: { id: true, name: true } }
      },
      orderBy: [{ sprintId: 'asc' }, { project: { sortOrder: 'asc' } }, { sortOrder: 'asc' }, { id: 'asc' }]
    }),
    db.sprintCarryOverRecord.findMany({
      where: {
        fromSprintId: { in: sprintIds },
        toSprintId: { notIn: sprintIds }
      },
      include: {
        fromSprint: { select: { id: true, name: true } },
        workItem: {
          include: {
            project: { select: { name: true, color: true } }
          }
        }
      },
      orderBy: [{ carriedAt: 'desc' }, { id: 'desc' }]
    })
  ])

  const seenWorkItemIds = new Set<number>()
  const tasks: CollectedTaskSnapshot[] = []
  const taskCountByUser = new Map<number, number>()
  let unassignedCount = 0

  for (const item of inSprintItems) {
    seenWorkItemIds.add(item.id)
    if (!item.ownerId) {
      unassignedCount++
      continue
    }
    taskCountByUser.set(item.ownerId, (taskCountByUser.get(item.ownerId) ?? 0) + 1)
    tasks.push({
      workItemId: item.id,
      ownerId: item.ownerId,
      workItemCode: item.code,
      projectName: item.project.name,
      projectColor: item.project.color,
      moduleName: item.moduleName,
      workItemType: item.type,
      priority: item.priority,
      description: item.description,
      sprintId: item.sprint?.id ?? item.sprintId!,
      sprintName: item.sprint?.name ?? '',
      statusSnapshot: item.status,
      dueDateSnapshot: item.dueDate,
      completedAtSnapshot: item.completedAt,
      carryOverCountSnapshot: item.carryOverCount,
      isCarriedOutOfCycle: false
    })
  }

  for (const rec of carryOutRecords) {
    const item = rec.workItem
    if (!item) continue
    if (seenWorkItemIds.has(item.id)) continue
    if (item.sprintId && sprintIdSet.has(item.sprintId)) continue
    seenWorkItemIds.add(item.id)

    if (!item.ownerId) {
      unassignedCount++
      continue
    }
    taskCountByUser.set(item.ownerId, (taskCountByUser.get(item.ownerId) ?? 0) + 1)
    tasks.push({
      workItemId: item.id,
      ownerId: item.ownerId,
      workItemCode: item.code,
      projectName: item.project.name,
      projectColor: item.project.color,
      moduleName: item.moduleName,
      workItemType: item.type,
      priority: item.priority,
      description: item.description,
      sprintId: rec.fromSprintId,
      sprintName: rec.fromSprint.name,
      statusSnapshot: rec.statusAtCarry,
      dueDateSnapshot: item.dueDate,
      completedAtSnapshot: null,
      carryOverCountSnapshot: Math.max(1, item.carryOverCount),
      isCarriedOutOfCycle: true
    })
  }

  return { tasks, unassignedCount, taskCountByUser }
}

/**
 * 新建 / 调整月度考核时的向导预览（仅列对应月份迭代、仅列非管理角色研发成员）
 */
export async function previewCycleSetup(
  db: DbClient,
  month: string,
  requestedSprintIds?: number[] | null,
  cycleIdForEdit?: number
): Promise<PerformanceCyclePreviewDTO> {
  const [existingCycle, editingCycle, allSprints, allUsers, lastCycle] = await Promise.all([
    db.performanceCycle.findUnique({ where: { month }, select: { id: true } }),
    cycleIdForEdit
      ? db.performanceCycle.findUnique({
          where: { id: cycleIdForEdit },
          include: {
            sprints: { select: { sprintId: true } },
            memberReviews: { select: { userId: true } }
          }
        })
      : Promise.resolve(null),
    db.sprint.findMany({
      orderBy: [{ startDate: 'asc' }, { id: 'asc' }]
    }),
    db.user.findMany({
      where: { isActive: true },
      include: {
        userRoles: {
          include: {
            role: { select: { name: true, isSuperAdmin: true, sortOrder: true } }
          }
        }
      },
      orderBy: [{ id: 'asc' }]
    }),
    db.performanceCycle.findFirst({
      orderBy: [{ month: 'desc' }, { id: 'desc' }],
      include: {
        memberReviews: { select: { userId: true } }
      }
    })
  ])

  const recommendedSprintIds = recommendSprintIdsForMonth(allSprints, month)
  const recommendedSprintSet = new Set(recommendedSprintIds)
  const editingSprintSet = new Set(
    (editingCycle?.sprints ?? [])
      .map((s) => s.sprintId)
      .filter((id): id is number => typeof id === 'number')
  )

  const monthSprints = allSprints.filter(
    (s) => recommendedSprintSet.has(s.id) || editingSprintSet.has(s.id)
  )
  const monthSprintIds = monthSprints.map((s) => s.id)

  const [workItemGroups, carryOutGroups] =
    monthSprintIds.length > 0
      ? await Promise.all([
          db.workItem.groupBy({
            by: ['sprintId'],
            where: { sprintId: { in: monthSprintIds } },
            _count: { _all: true }
          }),
          db.sprintCarryOverRecord.groupBy({
            by: ['fromSprintId'],
            where: { fromSprintId: { in: monthSprintIds } },
            _count: { _all: true }
          })
        ])
      : [[], []]

  const itemCountBySprint = new Map<number, number>()
  for (const g of workItemGroups) {
    if (g.sprintId) itemCountBySprint.set(g.sprintId, g._count._all)
  }
  const carryOutBySprint = new Map<number, number>()
  for (const g of carryOutGroups) {
    carryOutBySprint.set(g.fromSprintId, g._count._all)
  }

  const validSprintIdSet = new Set(monthSprintIds)
  const selectedSprintIds =
    requestedSprintIds !== undefined && requestedSprintIds !== null
      ? [...new Set(requestedSprintIds)].filter((id) => validSprintIdSet.has(id))
      : recommendedSprintIds

  const collected = await collectCycleTaskSnapshots(db, selectedSprintIds)
  const lastCycleUserIds = new Set(lastCycle?.memberReviews.map((m) => m.userId) ?? [])
  const editingMemberSet = new Set((editingCycle?.memberReviews ?? []).map((m) => m.userId))

  const nonAdminUsers = allUsers.filter((u) => {
    const isAdmin = u.role === 'ADMIN' || u.userRoles.some((ur) => ur.role.isSuperAdmin)
    return !isAdmin || editingMemberSet.has(u.id)
  })

  const members = nonAdminUsers.map((u) => {
    const isSuperAdmin = u.role === 'ADMIN' || u.userRoles.some((ur) => ur.role.isSuperAdmin)
    const roleNames = u.userRoles
      .sort((a, b) => a.role.sortOrder - b.role.sortOrder)
      .map((ur) => ur.role.name)
    const taskCountInSprints = collected.taskCountByUser.get(u.id) ?? 0
    const recommended =
      taskCountInSprints > 0 || (lastCycleUserIds.size > 0 && lastCycleUserIds.has(u.id))
    return {
      id: u.id,
      username: u.username,
      realName: u.realName,
      isSuperAdmin,
      roleNames,
      taskCountInSprints,
      recommended
    }
  })

  const selectedSprintSet = new Set(selectedSprintIds)
  const unclosedSelectedSprints = monthSprints
    .filter((s) => selectedSprintSet.has(s.id) && s.status !== 'CLOSED')
    .map((s) => s.name)

  return {
    month,
    suggestedTitle: formatMonthTitle(month),
    existingCycleId: existingCycle?.id ?? null,
    sprints: monthSprints.map((s) => ({
      id: s.id,
      name: s.name,
      startDate: formatDateOnly(s.startDate),
      endDate: formatDateOnly(s.endDate),
      status: s.status,
      workItemCount: itemCountBySprint.get(s.id) ?? 0,
      carriedOutCount: carryOutBySprint.get(s.id) ?? 0,
      recommended: recommendedSprintSet.has(s.id)
    })),
    selectedSprintIds,
    members,
    unassignedTaskCount: collected.unassignedCount,
    unclosedSelectedSprints
  }
}

/**
 * 轻量统计所选迭代（含跨月结转出）中未指派负责人的需求数，避免拉取完整富文本快照
 */
export async function countUnassignedWorkItems(
  db: DbClient,
  sprintIds: number[]
): Promise<number> {
  if (sprintIds.length === 0) return 0
  const sprintIdSet = new Set(sprintIds)
  const [inSprintUnassigned, carryOutUnassigned] = await Promise.all([
    db.workItem.count({
      where: { sprintId: { in: sprintIds }, ownerId: null }
    }),
    db.sprintCarryOverRecord.findMany({
      where: {
        fromSprintId: { in: sprintIds },
        toSprintId: { notIn: sprintIds },
        workItem: { ownerId: null }
      },
      select: {
        workItemId: true,
        workItem: { select: { sprintId: true } }
      }
    })
  ])

  const extraIds = new Set<number>()
  for (const rec of carryOutUnassigned) {
    if (rec.workItem?.sprintId && sprintIdSet.has(rec.workItem.sprintId)) continue
    extraIds.add(rec.workItemId)
  }
  return inSprintUnassigned + extraIds.size
}

/**
 * 重算周期内任务的加权最终分（默认 40% 自评 + 60% 管理），
 * 以及成员的自评均分、管理均分、最终均分、按期率、排名与合法定级边界。
 * - 支持传入 `memberReviewIds` 仅扫描受影响成员的任务细项，避免单条打分扫描全周期富文本；
 * - 按分值分组合并 updateMany，且仅对发生变化的成员行执行并行 UPDATE；
 * - 返回最终分发生变更的任务 ID 列表，便于轻量补丁接口按需回传。
 */
export async function recomputeCycleStats(
  tx: DbClient,
  cycleId: number,
  options?: { memberReviewIds?: number[] }
): Promise<number[]> {
  // 锁定周期行，确保多人并发打分时的均分与排名/等第重算严格串行化
  const lockedCycle = await lockPerformanceCycle(tx, cycleId)
  if (!lockedCycle) return []

  const [cycle, memberReviews] = await Promise.all([
    tx.performanceCycle.findUnique({
      where: { id: cycleId },
      select: { selfReviewEnabled: true, selfWeight: true }
    }),
    tx.performanceMemberReview.findMany({
      where: { cycleId },
      select: {
        id: true,
        userId: true,
        userRealNameSnapshot: true,
        taskCount: true,
        excludedTaskCount: true,
        scoredTaskCount: true,
        selfReviewStatus: true,
        selfScoredTaskCount: true,
        selfAvgScore: true,
        managerScoredTaskCount: true,
        managerAvgScore: true,
        doneTaskCount: true,
        onTimeTaskCount: true,
        carriedOutCount: true,
        totalScore: true,
        avgScore: true,
        rankNo: true,
        isHighest: true,
        isLowest: true,
        suggestedGrade: true,
        finalGrade: true
      },
      orderBy: [{ id: 'asc' }]
    })
  ])
  if (!cycle || memberReviews.length === 0) return []

  const selfWeight = normalizeSelfWeight(toNumberOrNull(cycle.selfWeight) ?? DEFAULT_SELF_WEIGHT)
  const targetMemberIds =
    options?.memberReviewIds && options.memberReviewIds.length > 0
      ? new Set(options.memberReviewIds)
      : new Set(memberReviews.map((m) => m.id))

  const scopedTaskScores = await tx.performanceTaskScore.findMany({
    where: {
      cycleId,
      memberReviewId: { in: [...targetMemberIds] }
    },
    select: {
      id: true,
      memberReviewId: true,
      isExcluded: true,
      isCarriedOutOfCycle: true,
      statusSnapshot: true,
      dueDateSnapshot: true,
      completedAtSnapshot: true,
      selfScore: true,
      managerScore: true,
      score: true
    }
  })

  const tasksByMember = new Map<number, typeof scopedTaskScores>()
  for (const t of scopedTaskScores) {
    const list = tasksByMember.get(t.memberReviewId)
    if (list) list.push(t)
    else tasksByMember.set(t.memberReviewId, [t])
  }

  const taskScoreUpdates: Array<{ id: number; score: number | null }> = []

  const computedMetrics = memberReviews.map((mr) => {
    if (!targetMemberIds.has(mr.id)) {
      return {
        mr,
        taskCount: mr.taskCount,
        excludedTaskCount: mr.excludedTaskCount,
        scoredTaskCount: mr.scoredTaskCount,
        selfScoredTaskCount: mr.selfScoredTaskCount,
        selfAvgScore: toNumberOrNull(mr.selfAvgScore),
        managerScoredTaskCount: mr.managerScoredTaskCount,
        managerAvgScore: toNumberOrNull(mr.managerAvgScore),
        doneTaskCount: mr.doneTaskCount,
        onTimeTaskCount: mr.onTimeTaskCount,
        carriedOutCount: mr.carriedOutCount,
        totalScore: toNumberZero(mr.totalScore),
        avgScore: toNumberOrNull(mr.avgScore)
      }
    }

    const tasks = tasksByMember.get(mr.id) ?? []
    let taskCount = 0
    let excludedTaskCount = 0
    let scoredTaskCount = 0
    let selfScoredTaskCount = 0
    let managerScoredTaskCount = 0
    let doneTaskCount = 0
    let onTimeTaskCount = 0
    let carriedOutCount = 0
    let selfTotal = 0
    let managerTotal = 0
    let totalScore = 0

    for (const t of tasks) {
      if (t.isExcluded) {
        excludedTaskCount++
        continue
      }
      taskCount++
      if (t.isCarriedOutOfCycle) {
        carriedOutCount++
      } else if (DONE_STATUSES.includes(t.statusSnapshot)) {
        doneTaskCount++
        const dueMeta = getWorkItemDueMeta({
          dueDate: t.dueDateSnapshot ? formatDateOnly(t.dueDateSnapshot) : null,
          completedAt: t.completedAtSnapshot ? t.completedAtSnapshot.toISOString() : null,
          status: t.statusSnapshot
        })
        if (dueMeta.state !== 'DONE_LATE') {
          onTimeTaskCount++
        }
      }

      const selfSc = toNumberOrNull(t.selfScore)
      const mgrSc = toNumberOrNull(t.managerScore)
      const nextFinal = computeWeightedTaskScore({
        selfReviewEnabled: cycle.selfReviewEnabled,
        selfReviewStatus: mr.selfReviewStatus,
        selfWeight,
        selfScore: selfSc,
        managerScore: mgrSc
      })

      const currentFinal = toNumberOrNull(t.score)
      if (nextFinal !== currentFinal) {
        taskScoreUpdates.push({ id: t.id, score: nextFinal })
      }

      if (selfSc !== null) {
        selfScoredTaskCount++
        selfTotal += selfSc
      }
      if (mgrSc !== null) {
        managerScoredTaskCount++
        managerTotal += mgrSc
      }
      if (nextFinal !== null) {
        scoredTaskCount++
        totalScore += nextFinal
      }
    }

    const roundedTotal = roundPerformanceScore(totalScore, 2)
    const selfAvgScore =
      selfScoredTaskCount > 0 ? roundPerformanceScore(selfTotal / selfScoredTaskCount, 2) : null
    const managerAvgScore =
      managerScoredTaskCount > 0
        ? roundPerformanceScore(managerTotal / managerScoredTaskCount, 2)
        : null
    const avgScore = taskCount > 0 ? computeMemberAvgScore(roundedTotal, scoredTaskCount) : null

    return {
      mr,
      taskCount,
      excludedTaskCount,
      scoredTaskCount,
      selfScoredTaskCount,
      selfAvgScore,
      managerScoredTaskCount,
      managerAvgScore,
      doneTaskCount,
      onTimeTaskCount,
      carriedOutCount,
      totalScore: roundedTotal,
      avgScore
    }
  })

  if (taskScoreUpdates.length > 0) {
    const idsByScore = new Map<string, { score: number | null; ids: number[] }>()
    for (const u of taskScoreUpdates) {
      const key = u.score === null ? 'null' : String(u.score)
      const bucket = idsByScore.get(key)
      if (bucket) bucket.ids.push(u.id)
      else idsByScore.set(key, { score: u.score, ids: [u.id] })
    }
    await Promise.all(
      Array.from(idsByScore.values()).map((b) =>
        tx.performanceTaskScore.updateMany({
          where: { id: { in: b.ids } },
          data: { score: b.score }
        })
      )
    )
  }

  const ruleMap = computeMemberRankingsAndRules(
    computedMetrics.map((m) => ({
      id: m.mr.id,
      userId: m.mr.userId,
      userName: m.mr.userRealNameSnapshot,
      taskCount: m.taskCount,
      scoredTaskCount: m.scoredTaskCount,
      avgScore: m.avgScore,
      finalGrade: m.mr.finalGrade,
      selfReviewStatus: m.mr.selfReviewStatus,
      selfScoredTaskCount: m.selfScoredTaskCount,
      managerScoredTaskCount: m.managerScoredTaskCount
    }))
  )

  const changedMemberUpdates = computedMetrics.filter((m) => {
    const rule = ruleMap.get(m.mr.id)!
    return (
      m.mr.taskCount !== m.taskCount ||
      m.mr.excludedTaskCount !== m.excludedTaskCount ||
      m.mr.scoredTaskCount !== m.scoredTaskCount ||
      m.mr.selfScoredTaskCount !== m.selfScoredTaskCount ||
      toNumberOrNull(m.mr.selfAvgScore) !== m.selfAvgScore ||
      m.mr.managerScoredTaskCount !== m.managerScoredTaskCount ||
      toNumberOrNull(m.mr.managerAvgScore) !== m.managerAvgScore ||
      m.mr.doneTaskCount !== m.doneTaskCount ||
      m.mr.onTimeTaskCount !== m.onTimeTaskCount ||
      m.mr.carriedOutCount !== m.carriedOutCount ||
      toNumberZero(m.mr.totalScore) !== m.totalScore ||
      toNumberOrNull(m.mr.avgScore) !== m.avgScore ||
      m.mr.rankNo !== rule.rankNo ||
      m.mr.isHighest !== rule.isHighest ||
      m.mr.isLowest !== rule.isLowest ||
      m.mr.suggestedGrade !== rule.suggestedGrade ||
      m.mr.finalGrade !== rule.resolvedGrade
    )
  })

  if (changedMemberUpdates.length > 0) {
    await Promise.all(
      changedMemberUpdates.map((m) => {
        const rule = ruleMap.get(m.mr.id)!
        return tx.performanceMemberReview.update({
          where: { id: m.mr.id },
          data: {
            taskCount: m.taskCount,
            excludedTaskCount: m.excludedTaskCount,
            scoredTaskCount: m.scoredTaskCount,
            selfScoredTaskCount: m.selfScoredTaskCount,
            selfAvgScore: m.selfAvgScore,
            managerScoredTaskCount: m.managerScoredTaskCount,
            managerAvgScore: m.managerAvgScore,
            doneTaskCount: m.doneTaskCount,
            onTimeTaskCount: m.onTimeTaskCount,
            carriedOutCount: m.carriedOutCount,
            totalScore: m.totalScore,
            avgScore: m.avgScore,
            rankNo: rule.rankNo,
            isHighest: rule.isHighest,
            isLowest: rule.isLowest,
            suggestedGrade: rule.suggestedGrade,
            finalGrade: rule.resolvedGrade
          }
        })
      })
    )
  }

  return taskScoreUpdates.map((u) => u.id)
}

/**
 * 同步考核周期的迭代绑定、参评成员及任务快照（仅草稿态允许；保留所有已录入的自评/复评分与评语）
 */
export async function syncCycleSnapshot(
  tx: DbClient,
  cycleId: number,
  options?: {
    sprintIds?: number[]
    memberUserIds?: number[]
  }
): Promise<{ addedTasks: number; updatedTasks: number; removedTasks: number }> {
  const lockedCycle = await lockPerformanceCycle(tx, cycleId)
  if (!lockedCycle) throw new HttpError(404, 'CYCLE_NOT_FOUND', '考核周期不存在')
  if (lockedCycle.status === 'FINALIZED') {
    throw new HttpError(409, 'CYCLE_FINALIZED', '该月绩效考核已定稿归档，请先解封后再同步或修改')
  }

  const cycle = await tx.performanceCycle.findUnique({
    where: { id: cycleId },
    include: {
      sprints: { orderBy: [{ sortOrder: 'asc' }, { id: 'asc' }] },
      memberReviews: true
    }
  })
  if (!cycle) throw new HttpError(404, 'CYCLE_NOT_FOUND', '考核周期不存在')

  let activeSprintIds: number[]
  if (options?.sprintIds !== undefined) {
    const uniqueSprintIds = [...new Set(options.sprintIds)]
    if (uniqueSprintIds.length === 0) {
      throw new HttpError(400, 'EMPTY_SPRINTS', '请至少关联 1 个双周迭代')
    }
    const sprints = await tx.sprint.findMany({
      where: { id: { in: uniqueSprintIds } },
      orderBy: [{ startDate: 'asc' }, { id: 'asc' }]
    })
    if (sprints.length !== uniqueSprintIds.length) {
      throw new HttpError(400, 'INVALID_SPRINTS', '包含不存在的双周迭代')
    }
    await tx.performanceCycleSprint.deleteMany({ where: { cycleId } })
    await tx.performanceCycleSprint.createMany({
      data: sprints.map((s, idx) => ({
        cycleId,
        sprintId: s.id,
        sprintNameSnapshot: s.name,
        startDateSnapshot: s.startDate,
        endDateSnapshot: s.endDate,
        sortOrder: idx
      }))
    })
    activeSprintIds = sprints.map((s) => s.id)
  } else {
    activeSprintIds = cycle.sprints
      .map((s) => s.sprintId)
      .filter((id): id is number => typeof id === 'number')
    if (activeSprintIds.length > 0) {
      const freshSprints = await tx.sprint.findMany({
        where: { id: { in: activeSprintIds } }
      })
      const freshById = new Map(freshSprints.map((s) => [s.id, s]))
      for (const link of cycle.sprints) {
        const fresh = link.sprintId ? freshById.get(link.sprintId) : null
        if (fresh) {
          await tx.performanceCycleSprint.update({
            where: { id: link.id },
            data: {
              sprintNameSnapshot: fresh.name,
              startDateSnapshot: fresh.startDate,
              endDateSnapshot: fresh.endDate
            }
          })
        }
      }
    }
  }

  let memberUserIds: number[]
  if (options?.memberUserIds !== undefined) {
    memberUserIds = [...new Set(options.memberUserIds)]
    if (memberUserIds.length === 0) {
      throw new HttpError(400, 'EMPTY_MEMBERS', '请至少选择 1 位参评研发成员')
    }
    const users = await tx.user.findMany({
      where: { id: { in: memberUserIds } },
      select: { id: true, realName: true }
    })
    if (users.length !== memberUserIds.length) {
      throw new HttpError(400, 'INVALID_MEMBERS', '包含不存在的团队成员')
    }
    const existingByUser = new Map(cycle.memberReviews.map((m) => [m.userId, m]))
    const nextUserSet = new Set(memberUserIds)

    const toRemoveIds = cycle.memberReviews
      .filter((m) => !nextUserSet.has(m.userId))
      .map((m) => m.id)
    if (toRemoveIds.length > 0) {
      await tx.performanceMemberReview.deleteMany({
        where: { id: { in: toRemoveIds } }
      })
    }

    const defaultSelfStatus: PerformanceSelfReviewStatus = cycle.selfReviewEnabled
      ? 'PENDING'
      : 'SKIPPED'

    for (const u of users) {
      const existing = existingByUser.get(u.id)
      if (!existing) {
        await tx.performanceMemberReview.create({
          data: {
            cycleId,
            userId: u.id,
            userRealNameSnapshot: u.realName,
            selfReviewStatus: defaultSelfStatus,
            suggestedGrade: 'B',
            finalGrade: 'B'
          }
        })
      } else if (existing.userRealNameSnapshot !== u.realName) {
        await tx.performanceMemberReview.update({
          where: { id: existing.id },
          data: { userRealNameSnapshot: u.realName }
        })
      }
    }
  } else {
    memberUserIds = cycle.memberReviews.map((m) => m.userId)
  }

  const activeReviews = await tx.performanceMemberReview.findMany({
    where: { cycleId }
  })
  const reviewByUserId = new Map(activeReviews.map((r) => [r.userId, r]))

  const { tasks } = await collectCycleTaskSnapshots(tx, activeSprintIds)
  const existingTaskScores = await tx.performanceTaskScore.findMany({
    where: { cycleId }
  })
  const existingByWorkItemId = new Map(
    existingTaskScores
      .filter((t) => t.workItemId !== null)
      .map((t) => [t.workItemId!, t])
  )

  const seenWorkItemIds = new Set<number>()
  let addedTasks = 0
  let updatedTasks = 0
  let removedTasks = 0

  for (const snap of tasks) {
    const targetReview = reviewByUserId.get(snap.ownerId)
    if (!targetReview) continue
    seenWorkItemIds.add(snap.workItemId)

    const existing = existingByWorkItemId.get(snap.workItemId)
    if (!existing) {
      await tx.performanceTaskScore.create({
        data: {
          cycleId,
          memberReviewId: targetReview.id,
          userId: snap.ownerId,
          workItemId: snap.workItemId,
          workItemCode: snap.workItemCode,
          projectName: snap.projectName,
          projectColor: snap.projectColor,
          moduleName: snap.moduleName,
          workItemType: snap.workItemType,
          priority: snap.priority,
          description: snap.description,
          sprintId: snap.sprintId,
          sprintName: snap.sprintName,
          statusSnapshot: snap.statusSnapshot,
          dueDateSnapshot: snap.dueDateSnapshot,
          completedAtSnapshot: snap.completedAtSnapshot,
          carryOverCountSnapshot: snap.carryOverCountSnapshot,
          isCarriedOutOfCycle: snap.isCarriedOutOfCycle
        }
      })
      addedTasks++
    } else {
      const hasAnyScore =
        existing.score !== null || existing.selfScore !== null || existing.managerScore !== null
      const shouldMoveOwner = existing.userId !== snap.ownerId && !hasAnyScore
      await tx.performanceTaskScore.update({
        where: { id: existing.id },
        data: {
          ...(shouldMoveOwner
            ? { memberReviewId: targetReview.id, userId: snap.ownerId }
            : {}),
          workItemCode: snap.workItemCode,
          projectName: snap.projectName,
          projectColor: snap.projectColor,
          moduleName: snap.moduleName,
          workItemType: snap.workItemType,
          priority: snap.priority,
          description: snap.description,
          sprintId: snap.sprintId,
          sprintName: snap.sprintName,
          statusSnapshot: snap.statusSnapshot,
          dueDateSnapshot: snap.dueDateSnapshot,
          completedAtSnapshot: snap.completedAtSnapshot,
          carryOverCountSnapshot: snap.carryOverCountSnapshot,
          isCarriedOutOfCycle: snap.isCarriedOutOfCycle
        }
      })
      updatedTasks++
    }
  }

  const staleUnscoredIds = existingTaskScores
    .filter(
      (t) =>
        t.workItemId !== null &&
        !seenWorkItemIds.has(t.workItemId) &&
        t.score === null &&
        t.selfScore === null &&
        t.managerScore === null &&
        !t.comment &&
        !t.selfComment &&
        !t.isExcluded
    )
    .map((t) => t.id)

  if (staleUnscoredIds.length > 0) {
    await tx.performanceTaskScore.deleteMany({
      where: { id: { in: staleUnscoredIds } }
    })
    removedTasks = staleUnscoredIds.length
  }

  await recomputeCycleStats(tx, cycleId)
  return { addedTasks, updatedTasks, removedTasks }
}

/**
 * 为管理端未复评任务一键预填 10 分制参考基准分（仅作用于 managerScore === null && !isExcluded）
 */
export async function fillReferenceScores(
  tx: DbClient,
  cycleId: number,
  operatorId: number,
  memberReviewId?: number
): Promise<{ filledCount: number; updatedTaskIds: number[] }> {
  const cycle = await lockPerformanceCycle(tx, cycleId)
  if (!cycle) throw new HttpError(404, 'CYCLE_NOT_FOUND', '考核周期不存在')
  if (cycle.status === 'FINALIZED') {
    throw new HttpError(409, 'CYCLE_FINALIZED', '已定稿归档的周期不可修改打分')
  }

  const targets = await tx.performanceTaskScore.findMany({
    where: {
      cycleId,
      ...(memberReviewId ? { memberReviewId } : {}),
      isExcluded: false,
      managerScore: null
    },
    select: {
      id: true,
      statusSnapshot: true,
      dueDateSnapshot: true,
      completedAtSnapshot: true,
      carryOverCountSnapshot: true,
      isCarriedOutOfCycle: true
    }
  })

  if (targets.length === 0) {
    return { filledCount: 0, updatedTaskIds: [] }
  }

  const now = new Date()
  const idsByScore = new Map<number, number[]>()
  for (const t of targets) {
    const suggested = suggestReferenceScoreForTask({
      statusSnapshot: t.statusSnapshot,
      dueDateSnapshot: t.dueDateSnapshot ? formatDateOnly(t.dueDateSnapshot) : null,
      completedAtSnapshot: t.completedAtSnapshot ? t.completedAtSnapshot.toISOString() : null,
      carryOverCountSnapshot: t.carryOverCountSnapshot,
      isCarriedOutOfCycle: t.isCarriedOutOfCycle
    })
    const list = idsByScore.get(suggested)
    if (list) list.push(t.id)
    else idsByScore.set(suggested, [t.id])
  }

  await Promise.all(
    Array.from(idsByScore.entries()).map(([suggested, ids]) =>
      tx.performanceTaskScore.updateMany({
        where: { id: { in: ids } },
        data: {
          managerScore: suggested,
          scoredById: operatorId,
          scoredAt: now
        }
      })
    )
  )

  await recomputeCycleStats(
    tx,
    cycleId,
    memberReviewId ? { memberReviewIds: [memberReviewId] } : undefined
  )

  return { filledCount: targets.length, updatedTaskIds: targets.map((t) => t.id) }
}

function formatCycleSprint(s: {
  id: number
  sprintId: number | null
  sprintNameSnapshot: string
  startDateSnapshot: Date
  endDateSnapshot: Date
  sprint?: { status: SprintStatus } | null
}): PerformanceCycleSprintDTO {
  return {
    id: s.id,
    sprintId: s.sprintId,
    sprintName: s.sprintNameSnapshot,
    startDate: formatDateOnly(s.startDateSnapshot),
    endDate: formatDateOnly(s.endDateSnapshot),
    currentStatus: s.sprint?.status ?? null
  }
}

function formatTaskScore(
  t: {
    id: number
    cycleId: number
    memberReviewId: number
    userId: number
    workItemId: number | null
    workItemCode: string
    projectName: string
    projectColor: string
    moduleName: string
    workItemType: WorkItemType
    priority: WorkItemPriority
    description: string
    sprintId: number | null
    sprintName: string
    statusSnapshot: WorkItemStatus
    dueDateSnapshot: Date | null
    completedAtSnapshot: Date | null
    carryOverCountSnapshot: number
    isCarriedOutOfCycle: boolean
    selfScore: Prisma.Decimal | null
    selfComment: string | null
    selfScoredAt: Date | null
    managerScore: Prisma.Decimal | null
    score: Prisma.Decimal | null
    weight: Prisma.Decimal
    comment: string | null
    isExcluded: boolean
    excludeReason: string | null
    scoredById: number | null
    scoredBy?: { realName: string } | null
    scoredAt: Date | null
    updatedAt: Date
  },
  maskManagerFields = false
): PerformanceTaskScoreDTO {
  return {
    id: t.id,
    cycleId: t.cycleId,
    memberReviewId: t.memberReviewId,
    userId: t.userId,
    workItemId: t.workItemId,
    workItemCode: t.workItemCode,
    projectName: t.projectName,
    projectColor: t.projectColor,
    moduleName: t.moduleName,
    workItemType: t.workItemType,
    priority: t.priority,
    description: t.description,
    sprintId: t.sprintId,
    sprintName: t.sprintName,
    statusSnapshot: t.statusSnapshot,
    dueDateSnapshot: t.dueDateSnapshot ? formatDateOnly(t.dueDateSnapshot) : null,
    completedAtSnapshot: t.completedAtSnapshot ? t.completedAtSnapshot.toISOString() : null,
    carryOverCountSnapshot: t.carryOverCountSnapshot,
    isCarriedOutOfCycle: t.isCarriedOutOfCycle,
    selfScore: toNumberOrNull(t.selfScore),
    selfComment: t.selfComment,
    selfScoredAt: t.selfScoredAt ? t.selfScoredAt.toISOString() : null,
    managerScore: maskManagerFields ? null : toNumberOrNull(t.managerScore),
    score: maskManagerFields ? null : toNumberOrNull(t.score),
    weight: toNumberZero(t.weight) || 1,
    comment: maskManagerFields ? null : t.comment,
    isExcluded: t.isExcluded,
    excludeReason: t.excludeReason,
    scoredById: maskManagerFields ? null : t.scoredById,
    scoredByName: maskManagerFields ? null : (t.scoredBy?.realName ?? null),
    scoredAt: maskManagerFields ? null : (t.scoredAt ? t.scoredAt.toISOString() : null),
    updatedAt: t.updatedAt.toISOString()
  }
}

const PRIORITY_ORDER: Record<WorkItemPriority, number> = { P0: 0, P1: 1, P2: 2 }

function buildCycleSummaryMetrics(
  memberReviews: ReadonlyArray<{
    taskCount: number
    scoredTaskCount: number
    avgScore: Prisma.Decimal | number | null
    finalGrade: PerformanceGrade | null
    selfReviewStatus: PerformanceSelfReviewStatus
  }>
) {
  let taskCount = 0
  let scoredTaskCount = 0
  let selfSubmittedCount = 0
  let selfSkippedCount = 0
  let avgSum = 0
  let avgDenom = 0
  const gradeCounts = { A: 0, B: 0, C: 0, ungraded: 0 }

  for (const m of memberReviews) {
    taskCount += m.taskCount
    scoredTaskCount += m.scoredTaskCount
    if (m.selfReviewStatus === 'SUBMITTED') selfSubmittedCount++
    else if (m.selfReviewStatus === 'SKIPPED') selfSkippedCount++

    const avg = toNumberOrNull(m.avgScore)
    if (avg !== null && m.taskCount > 0) {
      avgSum += avg
      avgDenom++
    }
    if (m.finalGrade === 'A') gradeCounts.A++
    else if (m.finalGrade === 'B') gradeCounts.B++
    else if (m.finalGrade === 'C') gradeCounts.C++
    else gradeCounts.ungraded++
  }

  return {
    memberCount: memberReviews.length,
    selfSubmittedCount,
    selfSkippedCount,
    taskCount,
    scoredTaskCount,
    teamAvgScore: avgDenom > 0 ? roundPerformanceScore(avgSum / avgDenom, 2) : null,
    gradeCounts
  }
}

export async function listPerformanceCycles(db: DbClient): Promise<PerformanceCycleListItemDTO[]> {
  const cycles = await db.performanceCycle.findMany({
    include: {
      createdBy: { select: { realName: true } },
      finalizedBy: { select: { realName: true } },
      sprints: {
        include: { sprint: { select: { status: true } } },
        orderBy: [{ sortOrder: 'asc' }, { id: 'asc' }]
      },
      memberReviews: {
        select: {
          taskCount: true,
          scoredTaskCount: true,
          avgScore: true,
          finalGrade: true,
          selfReviewStatus: true
        }
      }
    },
    orderBy: [{ month: 'desc' }, { id: 'desc' }]
  })

  return cycles.map((c) => {
    const metrics = buildCycleSummaryMetrics(c.memberReviews)
    const selfWeight = normalizeSelfWeight(toNumberOrNull(c.selfWeight) ?? DEFAULT_SELF_WEIGHT)
    return {
      id: c.id,
      month: c.month,
      title: c.title,
      status: c.status,
      scoreMax: c.scoreMax || PERFORMANCE_SCORE_MAX,
      selfReviewEnabled: c.selfReviewEnabled,
      selfReviewDeadline: c.selfReviewDeadline ? formatDateOnly(c.selfReviewDeadline) : null,
      selfWeight,
      managerWeight: roundPerformanceScore(1 - selfWeight, 2),
      allowSelfView: c.allowSelfView,
      remark: c.remark,
      sprints: c.sprints.map(formatCycleSprint),
      ...metrics,
      createdByName: c.createdBy?.realName ?? null,
      finalizedByName: c.finalizedBy?.realName ?? null,
      finalizedAt: c.finalizedAt ? c.finalizedAt.toISOString() : null,
      createdAt: c.createdAt.toISOString(),
      updatedAt: c.updatedAt.toISOString()
    }
  })
}

export async function getPerformanceCycleDetail(
  db: DbClient,
  cycleId: number
): Promise<PerformanceCycleDetailDTO> {
  const cycle = await db.performanceCycle.findUnique({
    where: { id: cycleId },
    include: {
      createdBy: { select: { realName: true } },
      finalizedBy: { select: { realName: true } },
      sprints: {
        include: { sprint: { select: { status: true } } },
        orderBy: [{ sortOrder: 'asc' }, { id: 'asc' }]
      },
      memberReviews: {
        include: {
          user: { select: { username: true, realName: true, isActive: true } },
          gradedBy: { select: { realName: true } },
          taskScores: {
            include: {
              scoredBy: { select: { realName: true } }
            },
            orderBy: [{ id: 'asc' }]
          }
        },
        orderBy: [{ id: 'asc' }]
      }
    }
  })

  if (!cycle) throw new HttpError(404, 'CYCLE_NOT_FOUND', '考核周期不存在')

  const rankInputs = cycle.memberReviews.map((m) => ({
    id: m.id,
    userId: m.userId,
    userName: m.user?.realName || m.userRealNameSnapshot,
    taskCount: m.taskCount,
    scoredTaskCount: m.scoredTaskCount,
    avgScore: toNumberOrNull(m.avgScore),
    finalGrade: m.finalGrade,
    selfReviewStatus: m.selfReviewStatus,
    selfScoredTaskCount: m.selfScoredTaskCount,
    managerScoredTaskCount: m.managerScoredTaskCount
  }))
  const ruleMap = computeMemberRankingsAndRules(rankInputs)
  const validation = validatePerformanceCycleForFinalize(rankInputs, {
    selfReviewEnabled: cycle.selfReviewEnabled
  })

  const sprintOrderMap = new Map<number, number>()
  cycle.sprints.forEach((s, idx) => {
    if (s.sprintId) sprintOrderMap.set(s.sprintId, idx)
  })

  const members: PerformanceMemberReviewDTO[] = cycle.memberReviews
    .map((m) => {
      const rule = ruleMap.get(m.id)!
      const sortedTasks = [...m.taskScores]
        .sort((a, b) => {
          if (a.isExcluded !== b.isExcluded) return a.isExcluded ? 1 : -1
          const sa = a.sprintId ? (sprintOrderMap.get(a.sprintId) ?? 999) : 999
          const sb = b.sprintId ? (sprintOrderMap.get(b.sprintId) ?? 999) : 999
          if (sa !== sb) return sa - sb
          if (a.isCarriedOutOfCycle !== b.isCarriedOutOfCycle) return a.isCarriedOutOfCycle ? -1 : 1
          const pa = PRIORITY_ORDER[a.priority] ?? 9
          const pb = PRIORITY_ORDER[b.priority] ?? 9
          if (pa !== pb) return pa - pb
          return a.id - b.id
        })
        .map((t) => formatTaskScore(t, false))

      return {
        id: m.id,
        cycleId: m.cycleId,
        userId: m.userId,
        userName: m.user?.realName || m.userRealNameSnapshot,
        username: m.user?.username ?? null,
        isActive: m.user?.isActive ?? true,
        taskCount: m.taskCount,
        excludedTaskCount: m.excludedTaskCount,
        scoredTaskCount: m.scoredTaskCount,
        selfReviewStatus: m.selfReviewStatus,
        selfScoredTaskCount: m.selfScoredTaskCount,
        selfAvgScore: toNumberOrNull(m.selfAvgScore),
        selfSubmittedAt: m.selfSubmittedAt ? m.selfSubmittedAt.toISOString() : null,
        selfSummary: m.selfSummary,
        managerScoredTaskCount: m.managerScoredTaskCount,
        managerAvgScore: toNumberOrNull(m.managerAvgScore),
        doneTaskCount: m.doneTaskCount,
        onTimeTaskCount: m.onTimeTaskCount,
        carriedOutCount: m.carriedOutCount,
        totalScore: toNumberZero(m.totalScore),
        avgScore: toNumberOrNull(m.avgScore),
        rankNo: rule.rankNo,
        isHighest: rule.isHighest,
        isLowest: rule.isLowest,
        isTiedHighest: rule.isTiedHighest,
        isTiedLowest: rule.isTiedLowest,
        suggestedGrade: rule.suggestedGrade,
        finalGrade: m.finalGrade ?? rule.resolvedGrade,
        allowedGrades: rule.allowedGrades,
        ruleHint: rule.ruleHint,
        behaviorComment: m.behaviorComment,
        gradedById: m.gradedById,
        gradedByName: m.gradedBy?.realName ?? null,
        gradedAt: m.gradedAt ? m.gradedAt.toISOString() : null,
        tasks: sortedTasks
      }
    })
    .sort((a, b) => {
      if (a.rankNo !== null && b.rankNo !== null) {
        if (a.rankNo !== b.rankNo) return a.rankNo - b.rankNo
      } else if (a.rankNo !== null) {
        return -1
      } else if (b.rankNo !== null) {
        return 1
      }
      if (a.avgScore !== null && b.avgScore !== null && a.avgScore !== b.avgScore) {
        return b.avgScore - a.avgScore
      }
      return a.userName.localeCompare(b.userName, 'zh-CN')
    })

  let unassignedTaskCount = 0
  if (cycle.status === 'DRAFT') {
    const sprintIds = cycle.sprints
      .map((s) => s.sprintId)
      .filter((id): id is number => typeof id === 'number')
    if (sprintIds.length > 0) {
      unassignedTaskCount = await countUnassignedWorkItems(db, sprintIds)
    }
  }

  const metrics = buildCycleSummaryMetrics(cycle.memberReviews)
  const selfWeight = normalizeSelfWeight(toNumberOrNull(cycle.selfWeight) ?? DEFAULT_SELF_WEIGHT)

  return {
    id: cycle.id,
    month: cycle.month,
    title: cycle.title,
    status: cycle.status,
    scoreMax: cycle.scoreMax || PERFORMANCE_SCORE_MAX,
    selfReviewEnabled: cycle.selfReviewEnabled,
    selfReviewDeadline: cycle.selfReviewDeadline ? formatDateOnly(cycle.selfReviewDeadline) : null,
    selfWeight,
    managerWeight: roundPerformanceScore(1 - selfWeight, 2),
    allowSelfView: cycle.allowSelfView,
    remark: cycle.remark,
    sprints: cycle.sprints.map(formatCycleSprint),
    ...metrics,
    createdByName: cycle.createdBy?.realName ?? null,
    finalizedByName: cycle.finalizedBy?.realName ?? null,
    finalizedAt: cycle.finalizedAt ? cycle.finalizedAt.toISOString() : null,
    createdAt: cycle.createdAt.toISOString(),
    updatedAt: cycle.updatedAt.toISOString(),
    members,
    unassignedTaskCount,
    validation
  }
}

/**
 * 管理端高频打分/评语/定级后的增量补丁查询（不查全周期任务快照与未指派需求，回包仅 ~2KB）
 */
export async function getPerformanceCyclePatch(
  db: DbClient,
  cycleId: number,
  updatedTaskIds: number[] = []
): Promise<PerformanceCyclePatchDTO> {
  const uniqueTaskIds = [...new Set(updatedTaskIds)]
  const [cycle, rawUpdatedTasks] = await Promise.all([
    db.performanceCycle.findUnique({
      where: { id: cycleId },
      select: {
        id: true,
        selfReviewEnabled: true,
        updatedAt: true,
        memberReviews: {
          include: {
            user: { select: { username: true, realName: true, isActive: true } },
            gradedBy: { select: { realName: true } }
          },
          orderBy: [{ id: 'asc' }]
        }
      }
    }),
    uniqueTaskIds.length > 0
      ? db.performanceTaskScore.findMany({
          where: { cycleId, id: { in: uniqueTaskIds } },
          select: {
            id: true,
            memberReviewId: true,
            selfScore: true,
            selfComment: true,
            selfScoredAt: true,
            managerScore: true,
            score: true,
            comment: true,
            isExcluded: true,
            excludeReason: true,
            scoredById: true,
            scoredBy: { select: { realName: true } },
            scoredAt: true,
            updatedAt: true
          }
        })
      : Promise.resolve([])
  ])

  if (!cycle) throw new HttpError(404, 'CYCLE_NOT_FOUND', '考核周期不存在')

  const rankInputs = cycle.memberReviews.map((m) => ({
    id: m.id,
    userId: m.userId,
    userName: m.user?.realName || m.userRealNameSnapshot,
    taskCount: m.taskCount,
    scoredTaskCount: m.scoredTaskCount,
    avgScore: toNumberOrNull(m.avgScore),
    finalGrade: m.finalGrade,
    selfReviewStatus: m.selfReviewStatus,
    selfScoredTaskCount: m.selfScoredTaskCount,
    managerScoredTaskCount: m.managerScoredTaskCount
  }))
  const ruleMap = computeMemberRankingsAndRules(rankInputs)
  const validation = validatePerformanceCycleForFinalize(rankInputs, {
    selfReviewEnabled: cycle.selfReviewEnabled
  })

  const members: PerformanceMemberReviewSummaryDTO[] = cycle.memberReviews
    .map((m) => {
      const rule = ruleMap.get(m.id)!
      return {
        id: m.id,
        cycleId: m.cycleId,
        userId: m.userId,
        userName: m.user?.realName || m.userRealNameSnapshot,
        username: m.user?.username ?? null,
        isActive: m.user?.isActive ?? true,
        taskCount: m.taskCount,
        excludedTaskCount: m.excludedTaskCount,
        scoredTaskCount: m.scoredTaskCount,
        selfReviewStatus: m.selfReviewStatus,
        selfScoredTaskCount: m.selfScoredTaskCount,
        selfAvgScore: toNumberOrNull(m.selfAvgScore),
        selfSubmittedAt: m.selfSubmittedAt ? m.selfSubmittedAt.toISOString() : null,
        selfSummary: m.selfSummary,
        managerScoredTaskCount: m.managerScoredTaskCount,
        managerAvgScore: toNumberOrNull(m.managerAvgScore),
        doneTaskCount: m.doneTaskCount,
        onTimeTaskCount: m.onTimeTaskCount,
        carriedOutCount: m.carriedOutCount,
        totalScore: toNumberZero(m.totalScore),
        avgScore: toNumberOrNull(m.avgScore),
        rankNo: rule.rankNo,
        isHighest: rule.isHighest,
        isLowest: rule.isLowest,
        isTiedHighest: rule.isTiedHighest,
        isTiedLowest: rule.isTiedLowest,
        suggestedGrade: rule.suggestedGrade,
        finalGrade: m.finalGrade ?? rule.resolvedGrade,
        allowedGrades: rule.allowedGrades,
        ruleHint: rule.ruleHint,
        behaviorComment: m.behaviorComment,
        gradedById: m.gradedById,
        gradedByName: m.gradedBy?.realName ?? null,
        gradedAt: m.gradedAt ? m.gradedAt.toISOString() : null
      }
    })
    .sort((a, b) => {
      if (a.rankNo !== null && b.rankNo !== null) {
        if (a.rankNo !== b.rankNo) return a.rankNo - b.rankNo
      } else if (a.rankNo !== null) {
        return -1
      } else if (b.rankNo !== null) {
        return 1
      }
      if (a.avgScore !== null && b.avgScore !== null && a.avgScore !== b.avgScore) {
        return b.avgScore - a.avgScore
      }
      return a.userName.localeCompare(b.userName, 'zh-CN')
    })

  const updatedTasks: PerformanceTaskScorePatchDTO[] = rawUpdatedTasks.map((t) => ({
    id: t.id,
    memberReviewId: t.memberReviewId,
    selfScore: toNumberOrNull(t.selfScore),
    selfComment: t.selfComment,
    selfScoredAt: t.selfScoredAt ? t.selfScoredAt.toISOString() : null,
    managerScore: toNumberOrNull(t.managerScore),
    score: toNumberOrNull(t.score),
    comment: t.comment,
    isExcluded: t.isExcluded,
    excludeReason: t.excludeReason,
    scoredById: t.scoredById,
    scoredByName: t.scoredBy?.realName ?? null,
    scoredAt: t.scoredAt ? t.scoredAt.toISOString() : null,
    updatedAt: t.updatedAt.toISOString()
  }))

  const metrics = buildCycleSummaryMetrics(cycle.memberReviews)
  return {
    cycleId: cycle.id,
    taskCount: metrics.taskCount,
    scoredTaskCount: metrics.scoredTaskCount,
    selfSubmittedCount: metrics.selfSubmittedCount,
    selfSkippedCount: metrics.selfSkippedCount,
    teamAvgScore: metrics.teamAvgScore,
    gradeCounts: metrics.gradeCounts,
    updatedAt: cycle.updatedAt.toISOString(),
    validation,
    members,
    updatedTasks
  }
}

/**
 * 员工自评高频打分/说明/总结后的增量补丁查询（严格锁定本人且绝不查询管理复评字段）
 */
export async function getSelfPerformancePatch(
  db: DbClient,
  cycleId: number,
  userId: number,
  updatedTaskIds: number[] = []
): Promise<PerformanceSelfPatchDTO> {
  const uniqueTaskIds = [...new Set(updatedTaskIds)]
  const [review, rawUpdatedTasks] = await Promise.all([
    db.performanceMemberReview.findUnique({
      where: { cycleId_userId: { cycleId, userId } },
      select: {
        id: true,
        taskCount: true,
        excludedTaskCount: true,
        selfReviewStatus: true,
        selfScoredTaskCount: true,
        selfAvgScore: true,
        selfSubmittedAt: true,
        selfSummary: true
      }
    }),
    uniqueTaskIds.length > 0
      ? db.performanceTaskScore.findMany({
          where: { cycleId, userId, id: { in: uniqueTaskIds } },
          select: {
            id: true,
            selfScore: true,
            selfComment: true,
            selfScoredAt: true,
            updatedAt: true
          }
        })
      : Promise.resolve([])
  ])

  if (!review) throw new HttpError(404, 'MEMBER_REVIEW_NOT_FOUND', '您未参与该月绩效考核')

  return {
    cycleId,
    review: {
      id: review.id,
      taskCount: review.taskCount,
      excludedTaskCount: review.excludedTaskCount,
      selfReviewStatus: review.selfReviewStatus,
      selfScoredTaskCount: review.selfScoredTaskCount,
      selfAvgScore: toNumberOrNull(review.selfAvgScore),
      selfSubmittedAt: review.selfSubmittedAt ? review.selfSubmittedAt.toISOString() : null,
      selfSummary: review.selfSummary
    },
    updatedTasks: rawUpdatedTasks.map((t) => ({
      id: t.id,
      selfScore: toNumberOrNull(t.selfScore),
      selfComment: t.selfComment,
      selfScoredAt: t.selfScoredAt ? t.selfScoredAt.toISOString() : null,
      updatedAt: t.updatedAt.toISOString()
    }))
  }
}

/**
 * 普通研发本人视角查询：
 * 1. 包含两类本人记录：
 *    - 待自评/已提交自评的草稿周期（DRAFT 且 selfReviewEnabled = true）：严格屏蔽管理复评分、评语、最终均分与等级；
 *    - 已定稿开放查看的历史周期（FINALIZED 且 allowSelfView = true）：展示完整双评对比凭据；
 * 2. 绝不返回任何其他同事的数据、团队排名或人数分布。
 */
export async function getSelfPerformance(
  db: DbClient,
  userId: number
): Promise<PerformanceSelfResponseDTO> {
  const reviews = await db.performanceMemberReview.findMany({
    where: {
      userId,
      cycle: {
        OR: [
          { status: 'DRAFT', selfReviewEnabled: true },
          { status: 'FINALIZED', allowSelfView: true }
        ]
      }
    },
    include: {
      cycle: {
        include: {
          sprints: {
            include: { sprint: { select: { status: true } } },
            orderBy: [{ sortOrder: 'asc' }, { id: 'asc' }]
          }
        }
      },
      taskScores: {
        include: {
          scoredBy: { select: { realName: true } }
        },
        orderBy: [{ isExcluded: 'asc' }, { sprintId: 'asc' }, { id: 'asc' }]
      }
    },
    orderBy: [{ cycle: { month: 'desc' } }, { id: 'desc' }]
  })

  const items: PerformanceSelfCycleItemDTO[] = reviews.map((r) => {
    const revealResult = r.cycle.status === 'FINALIZED' && r.cycle.allowSelfView
    const selfWeight = normalizeSelfWeight(toNumberOrNull(r.cycle.selfWeight) ?? DEFAULT_SELF_WEIGHT)
    return {
      cycleId: r.cycleId,
      month: r.cycle.month,
      title: r.cycle.title,
      status: r.cycle.status,
      scoreMax: r.cycle.scoreMax || PERFORMANCE_SCORE_MAX,
      selfReviewEnabled: r.cycle.selfReviewEnabled,
      selfReviewDeadline: r.cycle.selfReviewDeadline ? formatDateOnly(r.cycle.selfReviewDeadline) : null,
      selfWeight,
      managerWeight: roundPerformanceScore(1 - selfWeight, 2),
      allowSelfView: r.cycle.allowSelfView,
      sprints: r.cycle.sprints.map(formatCycleSprint),
      finalizedAt: r.cycle.finalizedAt ? r.cycle.finalizedAt.toISOString() : null,
      review: {
        id: r.id,
        taskCount: r.taskCount,
        excludedTaskCount: r.excludedTaskCount,
        selfReviewStatus: r.selfReviewStatus,
        selfScoredTaskCount: r.selfScoredTaskCount,
        selfAvgScore: toNumberOrNull(r.selfAvgScore),
        selfSubmittedAt: r.selfSubmittedAt ? r.selfSubmittedAt.toISOString() : null,
        selfSummary: r.selfSummary,
        managerAvgScore: revealResult ? toNumberOrNull(r.managerAvgScore) : null,
        doneTaskCount: r.doneTaskCount,
        onTimeTaskCount: r.onTimeTaskCount,
        carriedOutCount: r.carriedOutCount,
        totalScore: revealResult ? toNumberZero(r.totalScore) : null,
        avgScore: revealResult ? toNumberOrNull(r.avgScore) : null,
        finalGrade: revealResult ? r.finalGrade : null,
        behaviorComment: revealResult ? r.behaviorComment : null,
        tasks: r.taskScores.map((t) => formatTaskScore(t, !revealResult))
      }
    }
  })

  const trend = [...items]
    .filter((i) => i.status === 'FINALIZED' && i.allowSelfView)
    .reverse()
    .slice(-12)
    .map((item) => ({
      month: item.month,
      title: item.title,
      avgScore: item.review.avgScore,
      selfAvgScore: item.review.selfAvgScore,
      managerAvgScore: item.review.managerAvgScore,
      finalGrade: item.review.finalGrade,
      taskCount: item.review.taskCount,
      doneTaskCount: item.review.doneTaskCount
    }))

  return { items, trend }
}

/**
 * 管理层历史绩效趋势（近 12 个月团队均分与个人月度得分矩阵）
 */
export async function getPerformanceTrends(db: DbClient): Promise<PerformanceTrendsDTO> {
  const recentCycles = await db.performanceCycle.findMany({
    include: {
      memberReviews: {
        include: {
          user: { select: { realName: true } }
        }
      }
    },
    orderBy: [{ month: 'desc' }, { id: 'desc' }],
    take: 12
  })

  const ordered = [...recentCycles].reverse()
  const memberMap = new Map<
    number,
    {
      userId: number
      userName: string
      records: Record<
        string,
        {
          avgScore: number | null
          selfAvgScore: number | null
          managerAvgScore: number | null
          finalGrade: PerformanceGrade | null
          rankNo: number | null
          taskCount: number
        }
      >
    }
  >()

  const months = ordered.map((c) => {
    const metrics = buildCycleSummaryMetrics(c.memberReviews)
    for (const m of c.memberReviews) {
      const displayName = m.user?.realName || m.userRealNameSnapshot
      if (!memberMap.has(m.userId)) {
        memberMap.set(m.userId, {
          userId: m.userId,
          userName: displayName,
          records: {}
        })
      }
      const entry = memberMap.get(m.userId)!
      entry.userName = displayName
      entry.records[c.month] = {
        avgScore: toNumberOrNull(m.avgScore),
        selfAvgScore: toNumberOrNull(m.selfAvgScore),
        managerAvgScore: toNumberOrNull(m.managerAvgScore),
        finalGrade: m.finalGrade,
        rankNo: m.rankNo,
        taskCount: m.taskCount
      }
    }
    return {
      cycleId: c.id,
      month: c.month,
      title: c.title,
      status: c.status,
      teamAvgScore: metrics.teamAvgScore,
      memberCount: metrics.memberCount,
      gradeCounts: {
        A: metrics.gradeCounts.A,
        B: metrics.gradeCounts.B,
        C: metrics.gradeCounts.C
      }
    }
  })

  const members = Array.from(memberMap.values()).sort((a, b) =>
    a.userName.localeCompare(b.userName, 'zh-CN')
  )

  return { months, members }
}

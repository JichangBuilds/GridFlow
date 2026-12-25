import { Prisma, type WorkItem } from '@prisma/client'
import {
  canCreateWorkItemForOwner,
  canManageAllWorkItems,
  canReturnWorkItemToFeedback,
  DONE_STATUSES,
  formatFeedbackDisplayCode,
  formatRichTextSummary,
  isWorkItemInClosedSprint,
  type ReturnWorkItemsToFeedbackResult,
  type WorkItemStatus
} from '@proj-manager/shared'
import type { JwtPayload } from '../../plugins/auth.js'
import { allocateWorkItemCodes } from '../../lib/code-gen.js'
import { HttpError } from '../../lib/errors.js'
import { WORK_ITEM_INCLUDE } from '../../lib/formatters.js'
import { lockSprints } from '../sprints/locks.js'
import { feedbackIdsForWorkItems, syncFeedbackByIds } from '../feedback/sync.js'

type Draft = Pick<Prisma.WorkItemUncheckedCreateInput,
  'projectId' | 'moduleName' | 'description' | 'priority' | 'ownerId' | 'sprintId' | 'remark' | 'status'
> & {
  type: NonNullable<Prisma.WorkItemUncheckedCreateInput['type']>
  dueDate?: string | Date | null
}

/** 将 YYYY-MM-DD 安全转为 UTC 零点 Date，用于 Prisma @db.Date 写入 */
export function toDbDateOnly(raw: string | Date | null | undefined): Date | null {
  if (raw === null || raw === undefined || raw === '') return null
  if (raw instanceof Date) {
    return Number.isNaN(raw.getTime()) ? null : raw
  }
  const trimmed = raw.trim().slice(0, 10)
  if (!/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) return null
  return new Date(`${trimmed}T00:00:00.000Z`)
}

/** 根据状态流转计算需要写入的 completedAt / releasedAt 变更（无变更返回空对象） */
export function computeLifecycleTimestampPatch(
  prevStatus: WorkItemStatus | null,
  nextStatus: WorkItemStatus,
  prevCompletedAt: Date | null,
  prevReleasedAt: Date | null,
  now = new Date()
): { completedAt?: Date | null; releasedAt?: Date | null } {
  const wasDone = prevStatus ? DONE_STATUSES.includes(prevStatus) : false
  const isDone = DONE_STATUSES.includes(nextStatus)
  const patch: { completedAt?: Date | null; releasedAt?: Date | null } = {}

  if (isDone && !wasDone && !prevCompletedAt) {
    patch.completedAt = now
  } else if (isDone && !prevCompletedAt && prevStatus === null) {
    patch.completedAt = now
  } else if (!isDone && wasDone) {
    patch.completedAt = null
  }

  if (nextStatus === 'RELEASED' && !prevReleasedAt) {
    patch.releasedAt = now
  } else if (nextStatus !== 'RELEASED' && prevStatus === 'RELEASED' && prevReleasedAt !== null) {
    patch.releasedAt = null
  }
  return patch
}

export type LockedWorkItemRow = Pick<
  WorkItem,
  'id' | 'ownerId' | 'createdById' | 'sprintId' | 'status' | 'completedAt' | 'releasedAt'
>

/** 按 ID 升序加 InnoDB 行锁并执行当前读，消除 REPEATABLE READ 快照导致的归档/权属竞态 */
export async function lockWorkItemRows(
  tx: Prisma.TransactionClient,
  ids: number[]
): Promise<LockedWorkItemRow[]> {
  const uniqueIds = [...new Set(ids)].filter((n) => Number.isInteger(n) && n > 0).sort((a, b) => a - b)
  if (uniqueIds.length === 0) return []
  return tx.$queryRaw<LockedWorkItemRow[]>`
    SELECT id, owner_id AS ownerId, created_by_id AS createdById, sprint_id AS sprintId,
           status, completed_at AS completedAt, released_at AS releasedAt
    FROM work_items WHERE id IN (${Prisma.join(uniqueIds)}) ORDER BY id FOR UPDATE`
}

export async function projectSortAllocator(tx: Prisma.TransactionClient, projectIds: number[]) {
  const maxima = await tx.workItem.groupBy({
    by: ['projectId'], where: { projectId: { in: [...new Set(projectIds)] } }, _max: { sortOrder: true }
  })
  const last = new Map(maxima.map(row => [row.projectId, row._max.sortOrder ?? 0]))
  return (projectId: number) => {
    const next = (last.get(projectId) ?? 0) + 10
    last.set(projectId, next)
    return next
  }
}

export async function createWorkItems(
  tx: Prisma.TransactionClient, drafts: Draft[], user: JwtPayload, action: 'CREATE' | 'BATCH_CREATE'
) {
  const manageAll = canManageAllWorkItems(user)
  if (drafts.some(row => !canCreateWorkItemForOwner(user, row.ownerId))) {
    throw new HttpError(403, 'INVALID_OWNER', '当前账号无「全局需求管理」权限，负责人仅可设为本人或留空')
  }
  const sprintIds = [...new Set(drafts.flatMap(row => row.sprintId ? [row.sprintId] : []))]
  if (sprintIds.length) {
    const sprints = await lockSprints(tx, sprintIds)
    if (sprints.length !== sprintIds.length) throw new HttpError(404, 'SPRINT_NOT_FOUND', '目标迭代不存在')
    const closed = sprints.find(s => s.status === 'CLOSED')
    if (!manageAll && closed) throw new HttpError(403, 'SPRINT_CLOSED', '迭代「' + closed.name + '」已归档，不可新增需求')
  }
  const codes = await allocateWorkItemCodes(tx, drafts.map(row => row.type))
  const nextSort = await projectSortAllocator(tx, drafts.map(row => row.projectId))
  const now = new Date()
  await tx.workItem.createMany({
    data: drafts.map((row, index) => {
      const status = row.status ?? (row.sprintId ? 'NOT_STARTED' : 'UNSCHEDULED')
      const lifecycle = computeLifecycleTimestampPatch(null, status, null, null, now)
      return {
        ...row,
        dueDate: toDbDateOnly(row.dueDate),
        code: codes[index],
        ownerId: !manageAll && row.ownerId === undefined ? user.id : (row.ownerId ?? null),
        status,
        completedAt: lifecycle.completedAt ?? null,
        releasedAt: lifecycle.releasedAt ?? null,
        remark: row.remark || null,
        sortOrder: nextSort(row.projectId),
        createdById: user.id
      }
    })
  })
  const rows = await tx.workItem.findMany({ where: { code: { in: codes } }, include: WORK_ITEM_INCLUDE })
  const byCode = new Map(rows.map(item => [item.code, item]))
  const created = codes.map(code => byCode.get(code)!)
  await tx.workItemLog.createMany({
    data: created.map(item => ({
      workItemId: item.id, operatorId: user.id, action,
      newValue: (action === 'CREATE' ? `${item.project.name} / ${item.moduleName || '未分组'} - ` : '') +
        formatRichTextSummary(item.description, 120)
    }))
  })
  return created
}

export async function deleteWorkItems(tx: Prisma.TransactionClient, ids: number[], user: JwtPayload) {
  // 外键会级联移除关联，必须在删除前保留受影响的反馈 ID。
  const feedbackIds = await feedbackIdsForWorkItems(tx, ids)
  const result = await tx.workItem.deleteMany({ where: { id: { in: ids } } })
  await syncFeedbackByIds(tx, feedbackIds, user.id, user.realName)
  return result
}

/**
 * 将已关联客户反馈的研发需求退回客户反馈池：
 * - 由客户反馈直接转入生成的需求（含 CREATE_FROM_FEEDBACK 日志）：移除研发需求单（级联解绑）并同步反馈回到「已确认待排期」；
 * - 标准研发需求后置关联客户反馈（无 CREATE_FROM_FEEDBACK 日志）：保留原研发需求，仅解除客户反馈关联并同步反馈状态。
 */
export async function returnWorkItemsToFeedback(
  tx: Prisma.TransactionClient,
  rawIds: number[],
  user: JwtPayload
): Promise<ReturnWorkItemsToFeedbackResult> {
  const uniqueIds = [...new Set(rawIds)]
  if (uniqueIds.length === 0) {
    throw new HttpError(400, 'EMPTY_IDS', '请选择要退回客户反馈池的需求')
  }

  const manageAll = canManageAllWorkItems(user)

  const preItems = await tx.workItem.findMany({
    where: { id: { in: uniqueIds } },
    select: { id: true, sprintId: true }
  })
  if (preItems.length === 0) {
    throw new HttpError(404, 'NOT_FOUND', '所选需求不存在或已被移除，请刷新后重试')
  }

  const sourceSprintIds = [
    ...new Set(preItems.map((i) => i.sprintId).filter((id): id is number => typeof id === 'number' && id > 0))
  ]
  const lockedSprints = sourceSprintIds.length > 0 ? await lockSprints(tx, sourceSprintIds) : []
  const sprintById = new Map(lockedSprints.map((s) => [s.id, s]))

  const lockedRows = await lockWorkItemRows(tx, uniqueIds)
  if (lockedRows.length === 0) {
    throw new HttpError(404, 'NOT_FOUND', '所选需求不存在或已被移除，请刷新后重试')
  }
  const lockedById = new Map(lockedRows.map((row) => [row.id, row]))
  if (lockedRows.some((row) => row.sprintId !== null && !sprintById.has(row.sprintId))) {
    throw new HttpError(409, 'SPRINT_CHANGED', '需求排期已变更，请刷新后重试')
  }

  const rawItems = await tx.workItem.findMany({
    where: { id: { in: lockedRows.map((r) => r.id) } },
    select: {
      id: true,
      code: true,
      status: true,
      ownerId: true,
      createdById: true,
      sprintId: true,
      sprint: { select: { id: true, name: true, status: true } },
      feedbackLinks: {
        select: {
          feedbackId: true,
          feedback: {
            select: {
              id: true,
              seqNo: true,
              board: { select: { name: true, code: true } }
            }
          }
        }
      },
      logs: {
        where: { action: 'CREATE_FROM_FEEDBACK' },
        select: { id: true }
      }
    }
  })
  const items = rawItems.map((it) => {
    const locked = lockedById.get(it.id)
    if (!locked) return it
    return {
      ...it,
      ownerId: locked.ownerId,
      createdById: locked.createdById,
      sprintId: locked.sprintId,
      status: locked.status
    }
  })

  if (items.length === 0) {
    throw new HttpError(404, 'NOT_FOUND', '所选需求不存在或已被移除，请刷新后重试')
  }

  const linkedItems = items.filter((item) => item.feedbackLinks.length > 0)
  if (linkedItems.length === 0) {
    throw new HttpError(400, 'NO_FEEDBACK_LINK', '所选需求均未关联客户反馈，无法退回客户反馈池')
  }

  const releasedItems = linkedItems.filter((item) => item.status === 'RELEASED')
  if (releasedItems.length > 0) {
    throw new HttpError(
      400,
      'ITEM_RELEASED',
      releasedItems.length === 1
        ? `需求「${releasedItems[0].code}」已上线，不可退回客户反馈池`
        : `所选需求中有 ${releasedItems.length} 条已上线，不可退回客户反馈池`
    )
  }

  if (!manageAll) {
    const withStatus = linkedItems.map((item) => ({
      ownerId: item.ownerId,
      createdById: item.createdById,
      status: item.status,
      feedbackLinkCount: item.feedbackLinks.length,
      sprintStatus: item.sprintId ? (sprintById.get(item.sprintId)?.status ?? item.sprint?.status ?? null) : null
    }))
    const inClosed = withStatus.filter((i) => isWorkItemInClosedSprint(i))
    if (inClosed.length > 0) {
      throw new HttpError(
        403,
        'SPRINT_CLOSED',
        `所选需求中有 ${inClosed.length} 条位于已归档迭代，无「全局需求管理」权限不可退回客户反馈池`
      )
    }
    const forbidden = withStatus.filter((i) => !canReturnWorkItemToFeedback(i, user))
    if (forbidden.length > 0) {
      throw new HttpError(
        403,
        'FORBIDDEN',
        `所选需求中有 ${forbidden.length} 条无权退回客户反馈池（需具备「全局需求管理」「转入研发」或本人创建权限）`
      )
    }
  }

  const deleteWorkItemIds: number[] = []
  const unlinkOnlyWorkItemIds: number[] = []
  const affectedFeedbackIdSet = new Set<number>()
  const feedbackLogs: Prisma.CustomerFeedbackLogCreateManyInput[] = []
  const workItemLogs: Prisma.WorkItemLogCreateManyInput[] = []

  for (const item of linkedItems) {
    const createdFromFeedback = item.logs.length > 0
    const sourceLabel = item.sprint ? `${item.sprint.name} · ${item.code}` : `产品待办 · ${item.code}`

    if (createdFromFeedback) {
      deleteWorkItemIds.push(item.id)
      for (const link of item.feedbackLinks) {
        affectedFeedbackIdSet.add(link.feedbackId)
        feedbackLogs.push({
          feedbackId: link.feedbackId,
          operatorId: user.id,
          operatorLabel: user.realName,
          action: 'RETURN_TO_FEEDBACK_POOL',
          fieldName: '退回客户反馈池',
          oldValue: sourceLabel,
          newValue: '移出研发排期，退回客户反馈池待重新排期'
        })
      }
    } else {
      unlinkOnlyWorkItemIds.push(item.id)
      const fbSummary = item.feedbackLinks
        .map((l) => `${l.feedback.board.name} ${formatFeedbackDisplayCode(l.feedback.board.code, l.feedback.seqNo)}`)
        .join('、')
      workItemLogs.push({
        workItemId: item.id,
        operatorId: user.id,
        action: 'UNLINK_FEEDBACK',
        fieldName: '关联客户反馈',
        oldValue: fbSummary,
        newValue: '已解除关联并退回客户反馈池'
      })
      for (const link of item.feedbackLinks) {
        affectedFeedbackIdSet.add(link.feedbackId)
        feedbackLogs.push({
          feedbackId: link.feedbackId,
          operatorId: user.id,
          operatorLabel: user.realName,
          action: 'RETURN_TO_FEEDBACK_POOL',
          fieldName: '退回客户反馈池',
          oldValue: sourceLabel,
          newValue: '已解除与标准研发需求的关联，退回客户反馈池待重新排期'
        })
      }
    }
  }

  if (deleteWorkItemIds.length > 0) {
    await tx.workItem.deleteMany({ where: { id: { in: deleteWorkItemIds } } })
  }

  if (unlinkOnlyWorkItemIds.length > 0) {
    await tx.feedbackWorkItemLink.deleteMany({
      where: { workItemId: { in: unlinkOnlyWorkItemIds } }
    })
    if (workItemLogs.length > 0) {
      await tx.workItemLog.createMany({ data: workItemLogs })
    }
  }

  if (feedbackLogs.length > 0) {
    await tx.customerFeedbackLog.createMany({ data: feedbackLogs })
  }

  const affectedFeedbackIds = Array.from(affectedFeedbackIdSet).sort((a, b) => a - b)
  await syncFeedbackByIds(tx, affectedFeedbackIds, user.id, user.realName, '退回客户反馈池')

  return {
    returnedCount: linkedItems.length,
    deletedWorkItemIds: deleteWorkItemIds,
    unlinkedWorkItemIds: unlinkOnlyWorkItemIds,
    affectedFeedbackIds,
    skippedCount: items.length - linkedItems.length
  }
}

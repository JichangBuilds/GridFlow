import type { Prisma } from '@prisma/client'
import { canCreateWorkItemForOwner, canManageAllWorkItems, formatRichTextSummary } from '@proj-manager/shared'
import type { JwtPayload } from '../../plugins/auth.js'
import { allocateWorkItemCodes } from '../../lib/code-gen.js'
import { HttpError } from '../../lib/errors.js'
import { WORK_ITEM_INCLUDE } from '../../lib/formatters.js'
import { lockSprints } from '../sprints/locks.js'
import { feedbackIdsForWorkItems, syncFeedbackByIds } from '../feedback/sync.js'

type Draft = Pick<Prisma.WorkItemUncheckedCreateInput,
  'projectId' | 'moduleName' | 'description' | 'priority' | 'ownerId' | 'sprintId' | 'remark' | 'status'
> & { type: NonNullable<Prisma.WorkItemUncheckedCreateInput['type']> }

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
  await tx.workItem.createMany({
    data: drafts.map((row, index) => ({
      ...row,
      code: codes[index],
      ownerId: !manageAll && row.ownerId === undefined ? user.id : (row.ownerId ?? null),
      status: row.status ?? (row.sprintId ? 'NOT_STARTED' : 'UNSCHEDULED'),
      remark: row.remark || null,
      sortOrder: nextSort(row.projectId),
      createdById: user.id
    }))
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

import type { FastifyInstance } from 'fastify'
import { workItemFacets, workItemSummary } from './summary.js'
import { z } from 'zod'
import {
  canAssignWorkItemOwner,
  canDeleteWorkItem,
  canEditWorkItem,
  canManageAllWorkItems,
  formatRichTextSummary,
  getPriorityMeta,
  getStatusMeta,
  getTypeMeta,
  isValidDateOnly,
  isWorkItemInClosedSprint,
  WORK_ITEM_READ_PERMISSIONS,
  type WorkItemStatus
} from '@proj-manager/shared'
import { prisma as defaultPrisma } from '../../lib/prisma.js'
import { HttpError } from '../../lib/errors.js'
import {
  computeLifecycleTimestampPatch,
  createWorkItems,
  deleteWorkItems,
  returnWorkItemsToFeedback,
  toDbDateOnly
} from './service.js'
import { formatDateOnly, formatWorkItem, WORK_ITEM_INCLUDE } from '../../lib/formatters.js'
import { syncFeedbackStatusesByWorkItems } from '../feedback/sync.js'
import { lockSprints } from '../sprints/locks.js'
import { Prisma, type WorkItem } from '@prisma/client'
import { buildWorkItemWhere, codeLookup, workItemFilterSchema } from './query.js'

const dueDateSchema = z
  .string()
  .trim()
  .refine((v) => isValidDateOnly(v), '截止日期格式应为 YYYY-MM-DD')
  .nullable()
  .optional()

const typeEnum = z.enum(['REQ', 'BUG', 'RESEARCH', 'OTHER'])
const priorityEnum = z.enum(['P0', 'P1', 'P2'])
const statusEnum = z.enum([
  'UNSCHEDULED',
  'NOT_STARTED',
  'IN_PROGRESS',
  'INTEGRATING',
  'COMPLETED',
  'PENDING_RELEASE',
  'RELEASED'
])

const createWorkItemSchema = z.object({
  projectId: z.number().int().positive('请选择项目'),
  moduleName: z.string().trim().max(100).default(''),
  type: typeEnum.default('REQ'),
  description: z.string().trim().min(1, '请输入详细描述'),
  priority: priorityEnum.default('P1'),
  ownerId: z.number().int().positive().nullable().optional(),
  sprintId: z.number().int().positive().nullable().optional(),
  status: statusEnum.optional(),
  dueDate: dueDateSchema,
  remark: z.string().trim().nullable().optional()
})

const batchCreateSchema = z.object({
  items: z.array(createWorkItemSchema).min(1, '至少添加一条需求').max(200, '单次最多批量创建 200 条')
})

const updateWorkItemSchema = z.object({
  projectId: z.number().int().positive().optional(),
  moduleName: z.string().trim().max(100).optional(),
  type: typeEnum.optional(),
  description: z.string().trim().min(1, '详细描述不能为空').optional(),
  priority: priorityEnum.optional(),
  ownerId: z.number().int().positive().nullable().optional(),
  sprintId: z.number().int().positive().nullable().optional(),
  status: statusEnum.optional(),
  dueDate: dueDateSchema,
  remark: z.string().trim().nullable().optional(),
  sortOrder: z.number().int().optional()
})

const batchUpdateSchema = z.object({
  ids: z.array(z.number().int().positive()).min(1, '请选择要修改的需求'),
  data: z.object({
    projectId: z.number().int().positive().optional(),
    priority: priorityEnum.optional(),
    ownerId: z.number().int().positive().nullable().optional(),
    sprintId: z.number().int().positive().nullable().optional(),
    status: statusEnum.optional(),
    dueDate: dueDateSchema
  })
})

const batchDeleteSchema = z.object({
  ids: z.array(z.number().int().positive()).min(1, '请选择要删除的需求')
})

const returnToFeedbackSchema = z.object({
  ids: z.array(z.number().int().positive()).min(1, '请选择要退回客户反馈池的需求')
})

const reorderSchema = z.object({
  items: z.array(
    z.object({
      id: z.number().int().positive(),
      sortOrder: z.number().int()
    })
  )
})

async function lockAndCheckSprints(
  tx: Prisma.TransactionClient,
  options: {
    sourceSprintIds: Array<number | null | undefined>
    targetSprintId?: number | null
    manageAll: boolean
    sourceClosedMessage: (closedCount: number) => string
    targetActionLabel?: string
  }
) {
  const sourceIds = [...new Set(options.sourceSprintIds.filter((id): id is number => typeof id === 'number' && id > 0))]
  const allIds = options.targetSprintId ? [...new Set([...sourceIds, options.targetSprintId])] : sourceIds
  if (allIds.length === 0) return new Map<number, { id: number; name: string; status: 'PLANNED' | 'ACTIVE' | 'CLOSED' }>()

  const locked = await lockSprints(tx, allIds)
  const byId = new Map(locked.map((s) => [s.id, s]))

  if (options.targetSprintId) {
    const target = byId.get(options.targetSprintId)
    if (!target) {
      throw new HttpError(404, 'SPRINT_NOT_FOUND', '目标迭代不存在')
    }
    if (!options.manageAll && target.status === 'CLOSED') {
      throw new HttpError(
        403,
        'SPRINT_CLOSED',
        `迭代「${target.name}」已归档，无「全局需求管理」权限不可${options.targetActionLabel || '将需求排入该迭代'}`
      )
    }
  }

  if (!options.manageAll && sourceIds.length > 0) {
    const closedCount = options.sourceSprintIds.filter((id) => id && byId.get(id)?.status === 'CLOSED').length
    if (closedCount > 0) {
      throw new HttpError(403, 'SPRINT_CLOSED', options.sourceClosedMessage(closedCount))
    }
  }

  return byId
}

async function lockBatchRows(tx: Prisma.TransactionClient, ids: number[]) {
  return tx.$queryRaw<Array<Pick<WorkItem, 'id' | 'ownerId' | 'createdById' | 'sprintId' | 'status' | 'completedAt' | 'releasedAt'>>>`
    SELECT id, owner_id AS ownerId, created_by_id AS createdById, sprint_id AS sprintId,
           status, completed_at AS completedAt, released_at AS releasedAt
    FROM work_items WHERE id IN (${Prisma.join(ids)}) ORDER BY id FOR UPDATE`
}

export async function workItemRoutes(app: FastifyInstance, prisma = defaultPrisma) {
  const canReadWorkItems = {
    preHandler: [app.requireAnyPermission(WORK_ITEM_READ_PERMISSIONS, '需求查看')]
  }
  const canWriteWorkItems = {
    preHandler: [app.requireAnyPermission(['work_item:write', 'work_item:manage_all'], '维护需求')]
  }

  app.get('/api/work-items', canReadWorkItems, async (request) => {
    const q = request.query as {
      page?: string
      pageSize?: string
      sortBy?: string
      sortDir?: string
      includeSummary?: string
      includeFacets?: string
      quickSearch?: string
    }

    const filters = workItemFilterSchema.parse(q)
    const where = buildWorkItemWhere(filters, request.user.id)
    if (q.quickSearch === 'true' && filters.keyword?.trim()) {
      // 全局跳转只展示六条；优先精确或前缀定位编号，未命中再查正文。
      const byCode = codeLookup(filters.keyword)
      const options = { include: WORK_ITEM_INCLUDE, take: 6 }
      if (byCode) {
        const scope = buildWorkItemWhere({ ...filters, keyword: undefined }, request.user.id)
        const hits = await prisma.workItem.findMany({ ...options, where: { AND: [scope, byCode] }, orderBy: { code: 'asc' } })
        if (hits.length) return { items: hits.map(formatWorkItem) }
      }
      const matches = await prisma.workItem.findMany({
        ...options, where, orderBy: [{ project: { sortOrder: 'asc' } }, { sortOrder: 'asc' }, { id: 'asc' }]
      })
      return { items: matches.map(formatWorkItem) }
    }

    const dir: Prisma.SortOrder = q.sortDir === 'asc' ? 'asc' : 'desc'
    let orderBy: Prisma.WorkItemOrderByWithRelationInput[] = [
      { project: { sortOrder: 'asc' } },
      { sortOrder: 'asc' },
      { id: 'asc' }
    ]
    switch (q.sortBy) {
      case 'dueDate':
        // Prisma 在 MySQL 上生成 due_date IS NULL, due_date ASC/DESC，后续字段保证跨页稳定。
        orderBy = [{ dueDate: { sort: dir, nulls: 'last' } }, ...orderBy]
        break
      case 'code':
        orderBy = [{ code: dir }, { id: dir }]
        break
      case 'priority':
        orderBy = [{ priority: dir }, { id: 'desc' }]
        break
      case 'status':
        orderBy = [{ status: dir }, { id: 'desc' }]
        break
      case 'project':
        orderBy = [{ project: { sortOrder: dir } }, { moduleName: 'asc' }, { id: 'desc' }]
        break
      case 'sprint':
        orderBy = [{ sprint: { startDate: dir } }, { project: { sortOrder: 'asc' } }, { id: 'desc' }]
        break
      case 'updatedAt':
        orderBy = [{ updatedAt: dir }, { id: dir }]
        break
      case 'createdAt':
        orderBy = [{ createdAt: dir }, { id: dir }]
        break
    }

    const usePagination = q.page !== undefined || q.pageSize !== undefined || q.includeSummary === 'true'

    if (!usePagination) {
      const items = await prisma.workItem.findMany({
        where,
        include: WORK_ITEM_INCLUDE,
        orderBy
      })
      return { items: items.map(formatWorkItem) }
    }

    const page = Math.max(1, Number(q.page) || 1)
    const pageSize = Math.min(200, Math.max(10, Number(q.pageSize) || 50))

    const [items, stats, facets] = await Promise.all([
      prisma.workItem.findMany({
        where, include: WORK_ITEM_INCLUDE, orderBy,
        skip: (page - 1) * pageSize, take: pageSize
      }),
      q.includeSummary === 'false' ? prisma.workItem.count({ where }) : workItemSummary(prisma, where),
      q.includeFacets === 'false' ? undefined : workItemFacets(prisma)
    ])
    const total = typeof stats === 'number' ? stats : stats.total
    return {
      items: items.map(formatWorkItem),
      pagination: {
        page,
        pageSize,
        total,
        totalPages: Math.max(1, Math.ceil(total / pageSize))
      },
      summary: typeof stats === 'number' ? undefined : stats,
      facets
    }
  })

  app.get('/api/work-items/:id', canReadWorkItems, async (request, reply) => {
    const id = Number((request.params as { id: string }).id)
    if (!Number.isInteger(id)) return reply.code(400).send({ message: '无效需求 ID' })
    const item = await prisma.workItem.findUnique({
      where: { id },
      include: WORK_ITEM_INCLUDE
    })
    if (!item) return reply.code(404).send({ message: '需求不存在' })
    return { item: formatWorkItem(item) }
  })

  app.post('/api/work-items', canWriteWorkItems, async (request, reply) => {
    const parsed = createWorkItemSchema.safeParse(request.body)
    if (!parsed.success) {
      return reply.code(400).send({ message: parsed.error.issues[0]?.message || '参数有误' })
    }

    const [item] = await prisma.$transaction(tx => createWorkItems(tx, [parsed.data], request.user, 'CREATE'))
    return reply.code(201).send({ item: formatWorkItem(item) })
  })

  app.post(
    '/api/work-items/batch-create',
    canWriteWorkItems,
    async (request, reply) => {
      const parsed = batchCreateSchema.safeParse(request.body)
      if (!parsed.success) {
        return reply.code(400).send({ message: parsed.error.issues[0]?.message || '参数有误' })
      }

      const rows = await prisma.$transaction(tx => createWorkItems(tx, parsed.data.items, request.user, 'BATCH_CREATE'))
      const createdItems = rows.map(formatWorkItem)
      return reply.code(201).send({ items: createdItems, count: createdItems.length })
    }
  )

  app.patch('/api/work-items/:id', canWriteWorkItems, async (request, reply) => {
    const id = Number((request.params as { id: string }).id)
    if (!Number.isInteger(id)) return reply.code(400).send({ message: '无效需求 ID' })

    const parsed = updateWorkItemSchema.safeParse(request.body)
    if (!parsed.success) {
      return reply.code(400).send({ message: parsed.error.issues[0]?.message || '参数有误' })
    }

    const manageAll = canManageAllWorkItems(request.user)

    const updated = await prisma.$transaction(async (tx) => {
      const preRead = await tx.workItem.findUnique({
        where: { id },
        select: { id: true, sprintId: true }
      })
      if (!preRead) throw new HttpError(404, 'NOT_FOUND', '需求不存在')

      const lockedSprints = await lockAndCheckSprints(tx, {
        sourceSprintIds: [preRead.sprintId],
        targetSprintId: parsed.data.sprintId ?? null,
        manageAll,
        sourceClosedMessage: () => '该需求所在迭代已归档，无「全局需求管理」权限不可修改',
        targetActionLabel: '将需求排入该迭代'
      })

      const existing = await tx.workItem.findUnique({
        where: { id },
        include: WORK_ITEM_INCLUDE
      })
      if (!existing) throw new HttpError(404, 'NOT_FOUND', '需求不存在')

      const effectiveSprintStatus = existing.sprintId
        ? (lockedSprints.get(existing.sprintId)?.status ?? existing.sprint?.status ?? null)
        : null
      const permTarget = {
        ownerId: existing.ownerId,
        createdById: existing.createdById,
        sprintStatus: effectiveSprintStatus
      }
      const patch = { ...parsed.data }

      if (!manageAll) {
        if (isWorkItemInClosedSprint(permTarget)) {
          throw new HttpError(403, 'SPRINT_CLOSED', '该需求所在迭代已归档，无「全局需求管理」权限不可修改')
        }
        if (!canEditWorkItem(permTarget, request.user)) {
          throw new HttpError(403, 'FORBIDDEN', '当前仅可修改自己负责（或本人创建且未分配）的需求')
        }
        if (
          patch.ownerId !== undefined &&
          !canAssignWorkItemOwner(permTarget, request.user, patch.ownerId)
        ) {
          throw new HttpError(
            403,
            'FORBIDDEN',
            patch.ownerId === null
              ? '他人指派的需求不可自行取消负责人，如需调整请联系管理者'
              : '当前账号无「全局需求管理」权限，不可将需求转派给他人'
          )
        }
      }

      // Smart sprint <-> status linkage when status isn't explicitly overridden
      if (patch.sprintId !== undefined && patch.status === undefined) {
        if (patch.sprintId !== null && existing.status === 'UNSCHEDULED') {
          patch.status = 'NOT_STARTED'
        } else if (patch.sprintId === null && existing.status === 'NOT_STARTED') {
          patch.status = 'UNSCHEDULED'
        }
      }

      const updateData: Prisma.WorkItemUncheckedUpdateInput = {
        ...patch,
        ...(patch.dueDate !== undefined ? { dueDate: toDbDateOnly(patch.dueDate) } : {})
      }

      if (patch.status !== undefined) {
        const lifecycle = computeLifecycleTimestampPatch(
          existing.status,
          patch.status,
          existing.completedAt,
          existing.releasedAt
        )
        Object.assign(updateData, lifecycle)
      }

      const next = await tx.workItem.update({
        where: { id },
        data: updateData,
        include: WORK_ITEM_INCLUDE
      })

      const logs: Prisma.WorkItemLogCreateManyInput[] = []
      const pushLog = (action: string, fieldName: string, oldVal: string | null, newVal: string | null) => {
        if ((oldVal ?? '') === (newVal ?? '')) return
        logs.push({
          workItemId: id,
          operatorId: request.user.id,
          action,
          fieldName,
          oldValue: oldVal,
          newValue: newVal
        })
      }

      if (patch.status !== undefined) {
        pushLog(
          'UPDATE_STATUS',
          '状态',
          getStatusMeta(existing.status).label,
          getStatusMeta(next.status).label
        )
      }
      if (patch.ownerId !== undefined) {
        pushLog('ASSIGN', '负责人', existing.owner?.realName || '未分配', next.owner?.realName || '未分配')
      }
      if (patch.sprintId !== undefined) {
        pushLog('SCHEDULE', '所属迭代', existing.sprint?.name || '未排期', next.sprint?.name || '未排期')
      }
      if (patch.dueDate !== undefined) {
        pushLog(
          'UPDATE',
          '截止日期',
          existing.dueDate ? formatDateOnly(existing.dueDate) : '未设置',
          next.dueDate ? formatDateOnly(next.dueDate) : '未设置'
        )
      }
      if (patch.priority !== undefined) {
        pushLog(
          'UPDATE',
          '优先级',
          getPriorityMeta(existing.priority).label,
          getPriorityMeta(next.priority).label
        )
      }
      if (patch.type !== undefined) {
        pushLog('UPDATE', '类型', getTypeMeta(existing.type).label, getTypeMeta(next.type).label)
      }
      if (patch.projectId !== undefined) {
        pushLog('UPDATE', '项目', existing.project.name, next.project.name)
      }
      if (patch.moduleName !== undefined) {
        pushLog('UPDATE', '功能模块', existing.moduleName || '-', next.moduleName || '-')
      }
      if (patch.description !== undefined) {
        pushLog(
          'UPDATE',
          '详细描述',
          formatRichTextSummary(existing.description, 120),
          formatRichTextSummary(next.description, 120)
        )
      }
      if (patch.remark !== undefined) {
        pushLog(
          'UPDATE',
          '备注',
          formatRichTextSummary(existing.remark, 120) || '-',
          formatRichTextSummary(next.remark, 120) || '-'
        )
      }

      if (logs.length > 0) {
        await tx.workItemLog.createMany({ data: logs })
      }

      if (patch.status !== undefined || patch.sprintId !== undefined) {
        const changed = await syncFeedbackStatusesByWorkItems(tx, [id], request.user.id, request.user.realName)
        if (changed) return tx.workItem.findUniqueOrThrow({ where: { id }, include: WORK_ITEM_INCLUDE })
      }

      return next
    })

    return { item: formatWorkItem(updated) }
  })

  app.post(
    '/api/work-items/batch-update',
    canWriteWorkItems,
    async (request, reply) => {
      const parsed = batchUpdateSchema.safeParse(request.body)
      if (!parsed.success) {
        return reply.code(400).send({ message: parsed.error.issues[0]?.message || '参数有误' })
      }

      const { ids, data } = parsed.data
      const manageAll = canManageAllWorkItems(request.user)

      const updated = await prisma.$transaction(async (tx) => {
        const preItems = await tx.workItem.findMany({
          where: { id: { in: ids } },
          select: { id: true, sprintId: true }
        })

        const lockedSprints = await lockAndCheckSprints(tx, {
          sourceSprintIds: preItems.map((i) => i.sprintId),
          targetSprintId: data.sprintId ?? null,
          manageAll,
          sourceClosedMessage: (n) => `所选需求中有 ${n} 条位于已归档迭代，无「全局需求管理」权限不可批量修改`,
          targetActionLabel: '将需求批量排入该迭代'
        })

        const existingItems = await lockBatchRows(tx, ids)
        if (existingItems.some(i => i.sprintId !== null && !lockedSprints.has(i.sprintId))) {
          throw new HttpError(409, 'SPRINT_CHANGED', '需求排期已变更，请刷新后重试')
        }

        if (!manageAll) {
          const withStatus = existingItems.map((i) => ({
            ownerId: i.ownerId,
            createdById: i.createdById,
            sprintStatus: i.sprintId ? (lockedSprints.get(i.sprintId)?.status ?? null) : null
          }))
          const inClosed = withStatus.filter((i) => isWorkItemInClosedSprint(i))
          if (inClosed.length > 0) {
            throw new HttpError(
              403,
              'SPRINT_CLOSED',
              `所选需求中有 ${inClosed.length} 条位于已归档迭代，无「全局需求管理」权限不可批量修改`
            )
          }

          const forbidden = withStatus.filter((i) => !canEditWorkItem(i, request.user))
          if (forbidden.length > 0) {
            throw new HttpError(
              403,
              'FORBIDDEN',
              `所选需求中有 ${forbidden.length} 条非本人负责（或本人创建且未分配），无权批量修改`
            )
          }

          if (data.ownerId !== undefined) {
            const forbiddenOwner = withStatus.filter(
              (i) => !canAssignWorkItemOwner(i, request.user, data.ownerId!)
            )
            if (forbiddenOwner.length > 0) {
              throw new HttpError(
                403,
                'FORBIDDEN',
                data.ownerId === null
                  ? '所选需求包含他人指派项，不可批量取消负责人'
                  : '当前账号无「全局需求管理」权限，不可批量将需求指派给他人'
              )
            }
          }
        }

        if (!existingItems.length) return []
        const now = new Date()
        const groups = new Map<string, { ids: number[]; patch: Prisma.WorkItemUncheckedUpdateManyInput }>()
        for (const item of existingItems) {
          const itemPatch: Prisma.WorkItemUncheckedUpdateManyInput = {
            ...data,
            ...(data.dueDate !== undefined ? { dueDate: toDbDateOnly(data.dueDate) } : {})
          }
          if (data.sprintId !== undefined && data.status === undefined) {
            if (data.sprintId !== null && item.status === 'UNSCHEDULED') {
              itemPatch.status = 'NOT_STARTED'
            } else if (data.sprintId === null && item.status === 'NOT_STARTED') {
              itemPatch.status = 'UNSCHEDULED'
            }
          }
          if (itemPatch.status !== undefined && typeof itemPatch.status === 'string') {
            const lifecycle = computeLifecycleTimestampPatch(
              item.status,
              itemPatch.status as WorkItemStatus,
              item.completedAt,
              item.releasedAt, now
            )
            Object.assign(itemPatch, lifecycle)
          }

          const key = JSON.stringify(itemPatch)
          const group = groups.get(key) ?? { ids: [], patch: itemPatch }
          group.ids.push(item.id)
          groups.set(key, group)
        }
        for (const group of groups.values()) {
          await tx.workItem.updateMany({ where: { id: { in: group.ids } }, data: group.patch })
        }
        const changedIds = existingItems.map(row => row.id)
        const fieldName = Object.keys(data).join(',')
        const newValue = JSON.stringify(data)
        await tx.workItemLog.createMany({ data: changedIds.map(workItemId => ({
          workItemId, operatorId: request.user.id, action: 'BATCH_UPDATE', fieldName, newValue
        })) })
        if (data.status !== undefined || data.sprintId !== undefined) {
          await syncFeedbackStatusesByWorkItems(tx, changedIds, request.user.id, request.user.realName)
        }
        const refreshed = await tx.workItem.findMany({
          where: { id: { in: changedIds } }, include: WORK_ITEM_INCLUDE, orderBy: { id: 'asc' }
        })
        return refreshed.map(formatWorkItem)
      })

      return { items: updated, count: updated.length }
    }
  )

  app.post('/api/work-items/reorder', canWriteWorkItems, async (request, reply) => {
    const parsed = reorderSchema.safeParse(request.body)
    if (!parsed.success) {
      return reply.code(400).send({ message: '排序参数有误' })
    }

    const manageAll = canManageAllWorkItems(request.user)
    await prisma.$transaction(async (tx) => {
      const orders = new Map(parsed.data.items.map(it => [it.id, it.sortOrder]))
      const ids = [...orders.keys()].sort((a, b) => a - b)
      if (!ids.length) return
      let lockedSprints = new Map<number, { status: 'PLANNED' | 'ACTIVE' | 'CLOSED' }>()
      if (!manageAll) {
        const preItems = await tx.workItem.findMany({
          where: { id: { in: ids } },
          select: { id: true, sprintId: true }
        })
        lockedSprints = await lockAndCheckSprints(tx, {
          sourceSprintIds: preItems.map((i) => i.sprintId),
          manageAll,
          sourceClosedMessage: () => '包含已归档迭代的需求，无权调整排序'
        })
      }
      const targetItems = await lockBatchRows(tx, ids)
      if (targetItems.length !== ids.length) throw new HttpError(404, 'ITEM_NOT_FOUND', '部分需求已不存在，请刷新后重试')
      if (!manageAll) {
        if (targetItems.some(i => i.sprintId !== null && !lockedSprints.has(i.sprintId))) {
          throw new HttpError(409, 'SPRINT_CHANGED', '需求排期已变更，请刷新后重试')
        }
        const withStatus = targetItems.map((i) => ({
          ownerId: i.ownerId,
          createdById: i.createdById,
          sprintStatus: i.sprintId ? (lockedSprints.get(i.sprintId)?.status ?? null) : null
        }))
        if (withStatus.some((i) => isWorkItemInClosedSprint(i))) {
          throw new HttpError(403, 'SPRINT_CLOSED', '包含已归档迭代的需求，无权调整排序')
        }
        if (withStatus.some((i) => !canEditWorkItem(i, request.user))) {
          throw new HttpError(403, 'FORBIDDEN', '包含非本人负责的需求，无权调整排序')
        }
      }

      const now = new Date()
      for (let start = 0; start < ids.length; start += 300) {
        const batch = ids.slice(start, start + 300)
        const cases = batch.map(id => Prisma.sql`WHEN ${id} THEN ${orders.get(id)!}`)
        await tx.$executeRaw`UPDATE work_items SET sort_order = CASE id ${Prisma.join(cases, ' ')} END,
          updated_at = ${now} WHERE id IN (${Prisma.join(batch)})`
      }
    })
    return { message: '排序已保存' }
  })

  app.delete('/api/work-items/:id', canWriteWorkItems, async (request, reply) => {
    const id = Number((request.params as { id: string }).id)
    if (!Number.isInteger(id)) return reply.code(400).send({ message: '无效需求 ID' })

    const manageAll = canManageAllWorkItems(request.user)
    await prisma.$transaction(async (tx) => {
      const preRead = await tx.workItem.findUnique({
        where: { id },
        select: { id: true, sprintId: true }
      })
      if (!preRead) throw new HttpError(404, 'NOT_FOUND', '需求不存在')

      const lockedSprints = await lockAndCheckSprints(tx, {
        sourceSprintIds: [preRead.sprintId],
        manageAll,
        sourceClosedMessage: () => '该需求所在迭代已归档，无「全局需求管理」权限不可删除'
      })

      const item = await tx.workItem.findUnique({
        where: { id },
        select: {
          id: true,
          ownerId: true,
          createdById: true,
          sprintId: true,
          sprint: { select: { status: true } }
        }
      })
      if (!item) throw new HttpError(404, 'NOT_FOUND', '需求不存在')

      if (!manageAll) {
        const permTarget = {
          ownerId: item.ownerId,
          createdById: item.createdById,
          sprintStatus: item.sprintId ? (lockedSprints.get(item.sprintId)?.status ?? item.sprint?.status ?? null) : null
        }
        if (isWorkItemInClosedSprint(permTarget)) {
          throw new HttpError(403, 'SPRINT_CLOSED', '该需求所在迭代已归档，无「全局需求管理」权限不可删除')
        }
        if (!canDeleteWorkItem(permTarget, request.user)) {
          throw new HttpError(
            403,
            'FORBIDDEN',
            '当前仅可删除本人创建且未指派给他人的需求，其他需求请联系管理者'
          )
        }
      }

      await deleteWorkItems(tx, [id], request.user)
    })
    return { message: '需求已删除' }
  })

  app.post(
    '/api/work-items/batch-delete',
    canWriteWorkItems,
    async (request, reply) => {
      const parsed = batchDeleteSchema.safeParse(request.body)
      if (!parsed.success) {
        return reply.code(400).send({ message: parsed.error.issues[0]?.message || '参数有误' })
      }

      const manageAll = canManageAllWorkItems(request.user)
      const res = await prisma.$transaction(async (tx) => {
        const preItems = await tx.workItem.findMany({
          where: { id: { in: parsed.data.ids } },
          select: { id: true, sprintId: true }
        })
        const lockedSprints = await lockAndCheckSprints(tx, {
          sourceSprintIds: preItems.map((i) => i.sprintId),
          manageAll,
          sourceClosedMessage: (n) => `所选需求中有 ${n} 条位于已归档迭代，无权批量删除`
        })

        const items = await tx.workItem.findMany({
          where: { id: { in: parsed.data.ids } },
          select: {
            id: true,
            ownerId: true,
            createdById: true,
            sprintId: true,
            sprint: { select: { status: true } }
          }
        })
        if (!manageAll) {
          const withStatus = items.map((i) => ({
            ownerId: i.ownerId,
            createdById: i.createdById,
            sprintStatus: i.sprintId ? (lockedSprints.get(i.sprintId)?.status ?? i.sprint?.status ?? null) : null
          }))
          const inClosed = withStatus.filter((i) => isWorkItemInClosedSprint(i))
          if (inClosed.length > 0) {
            throw new HttpError(
              403,
              'SPRINT_CLOSED',
              `所选需求中有 ${inClosed.length} 条位于已归档迭代，无权批量删除`
            )
          }
          const forbidden = withStatus.filter((i) => !canDeleteWorkItem(i, request.user))
          if (forbidden.length > 0) {
            throw new HttpError(
              403,
              'FORBIDDEN',
              `所选需求中有 ${forbidden.length} 条非本人创建或已指派给他人，无权批量删除`
            )
          }
        }

        return deleteWorkItems(tx, items.map(item => item.id), request.user)
      })
      return { deletedCount: res.count }
    }
  )

  app.post(
    '/api/work-items/return-to-feedback',
    canWriteWorkItems,
    async (request, reply) => {
      const parsed = returnToFeedbackSchema.safeParse(request.body)
      if (!parsed.success) {
        return reply.code(400).send({ message: parsed.error.issues[0]?.message || '参数有误' })
      }

      const result = await prisma.$transaction((tx) =>
        returnWorkItemsToFeedback(tx, parsed.data.ids, request.user)
      )
      return result
    }
  )

  app.get('/api/work-items/:id/logs', canReadWorkItems, async (request, reply) => {
    const id = Number((request.params as { id: string }).id)
    if (!Number.isInteger(id)) return reply.code(400).send({ message: '无效需求 ID' })

    const [logs, carryOvers] = await Promise.all([
      prisma.workItemLog.findMany({
        where: { workItemId: id },
        include: { operator: { select: { realName: true } } },
        orderBy: { createdAt: 'desc' },
        take: 100
      }),
      prisma.sprintCarryOverRecord.findMany({
        where: { workItemId: id },
        include: {
          fromSprint: { select: { name: true } },
          toSprint: { select: { name: true } },
          operator: { select: { realName: true } }
        },
        orderBy: { carriedAt: 'desc' }
      })
    ])

    return {
      logs: logs.map((l) => ({
        id: l.id,
        workItemId: l.workItemId,
        operatorId: l.operatorId,
        operatorName: l.operator?.realName || '系统',
        action: l.action,
        fieldName: l.fieldName,
        oldValue: l.oldValue,
        newValue: l.newValue,
        createdAt: l.createdAt.toISOString()
      })),
      carryOvers: carryOvers.map((c) => ({
        id: c.id,
        fromSprintName: c.fromSprint.name,
        toSprintName: c.toSprint.name,
        statusAtCarry: c.statusAtCarry,
        operatorName: c.operator?.realName || '系统',
        carriedAt: c.carriedAt.toISOString()
      }))
    }
  })
}

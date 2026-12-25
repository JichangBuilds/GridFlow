import dayjs from 'dayjs'
import type { Prisma } from '@prisma/client'
import {
  formatFeedbackDisplayCode,
  formatRichTextSummary,
  type PermissionCode,
  type RoleSummaryDTO
} from '@proj-manager/shared'
import { extractRoleSummaries, isAdminUserRecord } from './rbac.js'

export function formatDateOnly(d: Date | string | null | undefined): string {
  if (!d) return ''
  if (typeof d === 'string') {
    const trimmed = d.trim()
    if (/^\d{4}-\d{2}-\d{2}/.test(trimmed)) return trimmed.slice(0, 10)
    return dayjs(trimmed).format('YYYY-MM-DD')
  }
  return d.toISOString().slice(0, 10)
}

export function formatYunxiaoBinding(
  b:
    | {
        orgId: string
        orgName: string | null
        yunxiaoUserId: string | null
        yunxiaoUsername: string | null
        yunxiaoName: string | null
        yunxiaoEmail: string | null
        tokenMask: string
        lastVerifiedAt: Date | null
        updatedAt: Date
      }
    | null
    | undefined
) {
  if (!b) return null
  return {
    orgId: b.orgId,
    orgName: b.orgName,
    yunxiaoUserId: b.yunxiaoUserId,
    yunxiaoUsername: b.yunxiaoUsername,
    yunxiaoName: b.yunxiaoName,
    yunxiaoEmail: b.yunxiaoEmail,
    tokenMask: b.tokenMask,
    lastVerifiedAt: b.lastVerifiedAt ? b.lastVerifiedAt.toISOString() : null,
    updatedAt: b.updatedAt.toISOString()
  }
}

export function formatUser(
  u: {
    id: number
    username: string
    realName: string
    role: string
    isActive: boolean
    createdAt: Date
    userRoles?: Array<{
      role: RoleSummaryDTO & { sortOrder?: number }
    }> | null
    yunxiaoBinding?: {
      orgId: string
      orgName: string | null
      yunxiaoUserId: string | null
      yunxiaoUsername: string | null
      yunxiaoName: string | null
      yunxiaoEmail: string | null
      tokenMask: string
      lastVerifiedAt: Date | null
      updatedAt: Date
    } | null
  },
  extra?: {
    roles?: RoleSummaryDTO[]
    isSuperAdmin?: boolean
    permissions?: PermissionCode[]
  }
) {
  const roles = extra?.roles ?? extractRoleSummaries(u.userRoles)
  const isSuperAdmin = extra?.isSuperAdmin ?? (roles.length > 0 ? roles.some((r) => r.isSuperAdmin) : u.role === 'ADMIN')
  return {
    id: u.id,
    username: u.username,
    realName: u.realName,
    role: (isSuperAdmin ? 'ADMIN' : 'MEMBER') as 'ADMIN' | 'MEMBER',
    roles,
    isSuperAdmin,
    ...(extra?.permissions ? { permissions: extra.permissions } : {}),
    isActive: u.isActive,
    createdAt: u.createdAt.toISOString(),
    yunxiaoBinding: formatYunxiaoBinding(u.yunxiaoBinding)
  }
}

export const WORK_ITEM_INCLUDE = {
  project: { select: { id: true, name: true, color: true, category: true } },
  owner: {
    select: {
      id: true,
      realName: true,
      username: true,
      role: true,
      userRoles: {
        select: {
          role: { select: { isSuperAdmin: true } }
        }
      }
    }
  },
  sprint: { select: { id: true, name: true, status: true, endDate: true } },
  feedbackLinks: {
    select: {
      feedback: {
        select: {
          id: true,
          boardId: true,
          seqNo: true,
          reporterName: true,
          status: true,
          content: true,
          board: {
            select: { name: true, code: true, color: true }
          }
        }
      }
    }
  },
  logs: {
    where: { action: 'CREATE_FROM_FEEDBACK' },
    select: { id: true }
  }
} satisfies Prisma.WorkItemInclude

export type WorkItemWithRelations = Prisma.WorkItemGetPayload<{
  include: typeof WORK_ITEM_INCLUDE
}>

export function formatWorkItem(item: WorkItemWithRelations) {
  const feedbackRefs = (item.feedbackLinks ?? []).map((link) => {
    const fb = link.feedback
    return {
      id: fb.id,
      boardId: fb.boardId,
      boardName: fb.board.name,
      boardCode: fb.board.code,
      boardColor: fb.board.color,
      seqNo: fb.seqNo,
      displayCode: formatFeedbackDisplayCode(fb.board.code, fb.seqNo),
      reporterName: fb.reporterName,
      status: fb.status,
      contentSummary: formatRichTextSummary(fb.content, 80)
    }
  })

  return {
    id: item.id,
    code: item.code,
    projectId: item.projectId,
    project: item.project,
    moduleName: item.moduleName,
    type: item.type,
    description: item.description,
    priority: item.priority,
    ownerId: item.ownerId,
    owner: item.owner
      ? {
          id: item.owner.id,
          realName: item.owner.realName,
          username: item.owner.username,
          role: (isAdminUserRecord(item.owner) ? 'ADMIN' : 'MEMBER') as 'ADMIN' | 'MEMBER',
          isSuperAdmin: isAdminUserRecord(item.owner)
        }
      : null,
    sprintId: item.sprintId,
    sprint: item.sprint
      ? {
          id: item.sprint.id,
          name: item.sprint.name,
          status: item.sprint.status,
          endDate: formatDateOnly(item.sprint.endDate)
        }
      : null,
    status: item.status,
    carryOverCount: item.carryOverCount,
    dueDate: item.dueDate ? formatDateOnly(item.dueDate) : null,
    completedAt: item.completedAt ? item.completedAt.toISOString() : null,
    remark: item.remark,
    sortOrder: item.sortOrder,
    releaseVersion: item.releaseVersion,
    releasedAt: item.releasedAt ? item.releasedAt.toISOString() : null,
    createdById: item.createdById,
    createdAt: item.createdAt.toISOString(),
    updatedAt: item.updatedAt.toISOString(),
    ...(feedbackRefs.length > 0 ? { feedbackRefs } : {}),
    ...((item.logs?.length ?? 0) > 0 ? { createdFromFeedback: true } : {})
  }
}

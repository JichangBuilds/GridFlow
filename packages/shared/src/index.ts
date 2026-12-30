import {
  hasPermission,
  type PermissionCode,
  type RoleSummaryDTO
} from './permissions.js'

export type UserRole = 'ADMIN' | 'MEMBER'

export type ProjectCategory = 'PRODUCT' | 'CUSTOMER'

export type SprintStatus = 'PLANNED' | 'ACTIVE' | 'CLOSED'

export type WorkItemType = 'REQ' | 'BUG' | 'RESEARCH' | 'OTHER'

export type WorkItemPriority = 'P0' | 'P1' | 'P2'

export type WorkItemStatus =
  | 'UNSCHEDULED'
  | 'NOT_STARTED'
  | 'IN_PROGRESS'
  | 'INTEGRATING'
  | 'PENDING_RELEASE'
  | 'RELEASED'

export interface EnumMeta<T extends string> {
  value: T
  label: string
  color: string
  bgColor: string
  borderColor: string
  dotColor: string
}

export const WORK_ITEM_TYPE_LIST: EnumMeta<WorkItemType>[] = [
  {
    value: 'REQ',
    label: '需求',
    color: '#1d4ed8',
    bgColor: '#eff6ff',
    borderColor: '#bfdbfe',
    dotColor: '#2563eb'
  },
  {
    value: 'BUG',
    label: '缺陷',
    color: '#b91c1c',
    bgColor: '#fef2f2',
    borderColor: '#fecaca',
    dotColor: '#dc2626'
  },
  {
    value: 'RESEARCH',
    label: '调研',
    color: '#6d28d9',
    bgColor: '#f5f3ff',
    borderColor: '#ddd6fe',
    dotColor: '#7c3aed'
  },
  {
    value: 'OTHER',
    label: '其他',
    color: '#475569',
    bgColor: '#f8fafc',
    borderColor: '#cbd5e1',
    dotColor: '#64748b'
  }
]

export const WORK_ITEM_PRIORITY_LIST: EnumMeta<WorkItemPriority>[] = [
  {
    value: 'P0',
    label: 'P0',
    color: '#b91c1c',
    bgColor: '#fef2f2',
    borderColor: '#fca5a5',
    dotColor: '#dc2626'
  },
  {
    value: 'P1',
    label: 'P1',
    color: '#c2410c',
    bgColor: '#fff7ed',
    borderColor: '#fdba74',
    dotColor: '#ea580c'
  },
  {
    value: 'P2',
    label: 'P2',
    color: '#0369a1',
    bgColor: '#f0f9ff',
    borderColor: '#bae6fd',
    dotColor: '#0284c7'
  }
]

export const WORK_ITEM_STATUS_LIST: EnumMeta<WorkItemStatus>[] = [
  {
    value: 'UNSCHEDULED',
    label: '未排期',
    color: '#475569',
    bgColor: '#f1f5f9',
    borderColor: '#cbd5e1',
    dotColor: '#94a3b8'
  },
  {
    value: 'NOT_STARTED',
    label: '未开始',
    color: '#334155',
    bgColor: '#f8fafc',
    borderColor: '#cbd5e1',
    dotColor: '#64748b'
  },
  {
    value: 'IN_PROGRESS',
    label: '开发中',
    color: '#1d4ed8',
    bgColor: '#eff6ff',
    borderColor: '#93c5fd',
    dotColor: '#2563eb'
  },
  {
    value: 'INTEGRATING',
    label: '联调中',
    color: '#6d28d9',
    bgColor: '#f5f3ff',
    borderColor: '#c4b5fd',
    dotColor: '#7c3aed'
  },
  {
    value: 'PENDING_RELEASE',
    label: '待上线',
    color: '#b45309',
    bgColor: '#fffbeb',
    borderColor: '#fcd34d',
    dotColor: '#d97706'
  },
  {
    value: 'RELEASED',
    label: '已上线',
    color: '#15803d',
    bgColor: '#f0fdf4',
    borderColor: '#86efac',
    dotColor: '#16a34a'
  }
]

export const SPRINT_STATUS_LIST: EnumMeta<SprintStatus>[] = [
  {
    value: 'PLANNED',
    label: '规划中',
    color: '#475569',
    bgColor: '#f1f5f9',
    borderColor: '#cbd5e1',
    dotColor: '#64748b'
  },
  {
    value: 'ACTIVE',
    label: '进行中',
    color: '#1d4ed8',
    bgColor: '#eff6ff',
    borderColor: '#93c5fd',
    dotColor: '#2563eb'
  },
  {
    value: 'CLOSED',
    label: '已归档',
    color: '#15803d',
    bgColor: '#f0fdf4',
    borderColor: '#86efac',
    dotColor: '#16a34a'
  }
]

export const KANBAN_STATUS_ORDER: WorkItemStatus[] = [
  'NOT_STARTED',
  'IN_PROGRESS',
  'INTEGRATING',
  'PENDING_RELEASE',
  'RELEASED'
]

export const UNFINISHED_STATUSES: WorkItemStatus[] = [
  'UNSCHEDULED',
  'NOT_STARTED',
  'IN_PROGRESS',
  'INTEGRATING',
  'PENDING_RELEASE'
]

export const DONE_STATUSES: WorkItemStatus[] = ['RELEASED']

export type WorkItemDueState =
  | 'NONE'
  | 'OVERDUE'
  | 'TODAY'
  | 'SOON'
  | 'NORMAL'
  | 'DONE'
  | 'DONE_ON_TIME'
  | 'DONE_LATE'

export type WorkItemDueFilter = 'overdue' | 'today' | 'week' | 'has_due' | 'no_due'

export type CarryOverDueDateStrategy = 'keep' | 'sync_target_end' | 'clear'

export const WORK_ITEM_DUE_FILTER_LIST: Array<{ value: WorkItemDueFilter; label: string }> = [
  { value: 'overdue', label: '已逾期' },
  { value: 'today', label: '今日截止' },
  { value: 'week', label: '7 天内到期' },
  { value: 'has_due', label: '已设截止日' },
  { value: 'no_due', label: '未设截止日' }
]

export interface WorkItemDueMeta {
  state: WorkItemDueState
  source: 'EXPLICIT' | 'SPRINT_END' | 'NONE'
  date: string | null
  daysLeft: number | null
  label: string
  shortLabel: string
  tooltip: string
  color: string
  bgColor: string
  borderColor: string
  dotColor: string
  isSolid: boolean
  isMuted: boolean
  isOverdue: boolean
  isDueSoon: boolean
}

export function isValidDateOnly(raw: string | null | undefined): raw is string {
  if (!raw || typeof raw !== 'string') return false
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(raw.trim())
  if (!m) return false
  const y = Number(m[1])
  const mo = Number(m[2])
  const d = Number(m[3])
  const dt = new Date(Date.UTC(y, mo - 1, d))
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === mo - 1 && dt.getUTCDate() === d
}

export function normalizeDateOnlyInput(raw: string | null | undefined): string | null {
  if (!raw) return null
  const trimmed = raw.trim().slice(0, 10)
  return isValidDateOnly(trimmed) ? trimmed : null
}

export function getLocalTodayDateOnly(now = new Date()): string {
  const y = now.getFullYear()
  const m = String(now.getMonth() + 1).padStart(2, '0')
  const d = String(now.getDate()).padStart(2, '0')
  return `${y}-${m}-${d}`
}

export function toLocalDateOnly(isoOrDate: string | Date | null | undefined): string | null {
  if (!isoOrDate) return null
  if (typeof isoOrDate === 'string') {
    const trimmed = isoOrDate.trim()
    if (isValidDateOnly(trimmed)) return trimmed
    const parsed = new Date(trimmed)
    return Number.isNaN(parsed.getTime()) ? null : getLocalTodayDateOnly(parsed)
  }
  return Number.isNaN(isoOrDate.getTime()) ? null : getLocalTodayDateOnly(isoOrDate)
}

/** 计算 toDate - fromDate 的整数天数差（基于 UTC 零点，消除夏令时与本地时区偏差） */
export function diffDateOnlyDays(fromDate: string, toDate: string): number {
  const [fy, fm, fd] = fromDate.split('-').map(Number)
  const [ty, tm, td] = toDate.split('-').map(Number)
  const fromUtc = Date.UTC(fy, fm - 1, fd)
  const toUtc = Date.UTC(ty, tm - 1, td)
  return Math.round((toUtc - fromUtc) / 86_400_000)
}

export function formatShortDateOnly(dateStr: string): string {
  return dateStr.length === 10 ? dateStr.slice(5) : dateStr
}

export function getWorkItemDueMeta(
  item: {
    dueDate?: string | null
    completedAt?: string | null
    status: WorkItemStatus
    sprint?: { status?: SprintStatus; endDate?: string | null } | null
  },
  todayStr?: string
): WorkItemDueMeta {
  const today = isValidDateOnly(todayStr) ? todayStr : getLocalTodayDateOnly()
  const due = normalizeDateOnlyInput(item.dueDate)
  const isDone = DONE_STATUSES.includes(item.status)
  const sprintEnd = normalizeDateOnlyInput(item.sprint?.endDate)
  const isOpenSprint = Boolean(item.sprint && item.sprint.status !== 'CLOSED')

  if (isDone) {
    if (!due) {
      return {
        state: 'NONE',
        source: 'NONE',
        date: null,
        daysLeft: null,
        label: '—',
        shortLabel: '—',
        tooltip: sprintEnd ? `已上线（未单独设定截止日，所属迭代结束于 ${sprintEnd}）` : '已上线',
        color: '#94a3b8',
        bgColor: 'transparent',
        borderColor: 'transparent',
        dotColor: '#cbd5e1',
        isSolid: false,
        isMuted: true,
        isOverdue: false,
        isDueSoon: false
      }
    }
    const completedDate = toLocalDateOnly(item.completedAt)
    const shortDue = formatShortDateOnly(due)
    if (!completedDate) {
      return {
        state: 'DONE',
        source: 'EXPLICIT',
        date: due,
        daysLeft: null,
        label: shortDue,
        shortLabel: shortDue,
        tooltip: `已上线（计划截止 ${due}）`,
        color: '#64748b',
        bgColor: '#f8fafc',
        borderColor: '#e2e8f0',
        dotColor: '#94a3b8',
        isSolid: false,
        isMuted: true,
        isOverdue: false,
        isDueSoon: false
      }
    }
    const delta = diffDateOnlyDays(due, completedDate)
    if (delta > 0) {
      return {
        state: 'DONE_LATE',
        source: 'EXPLICIT',
        date: due,
        daysLeft: -delta,
        label: `晚 ${delta} 天完成`,
        shortLabel: `晚${delta}天`,
        tooltip: `计划截止 ${due}，实际完成 ${completedDate}（晚 ${delta} 天）`,
        color: '#b45309',
        bgColor: '#fffbeb',
        borderColor: '#fde68a',
        dotColor: '#d97706',
        isSolid: false,
        isMuted: false,
        isOverdue: false,
        isDueSoon: false
      }
    }
    return {
      state: 'DONE_ON_TIME',
      source: 'EXPLICIT',
      date: due,
      daysLeft: Math.abs(delta),
      label: '按期完成',
      shortLabel: shortDue,
      tooltip: `计划截止 ${due}，实际完成 ${completedDate}（按期）`,
      color: '#15803d',
      bgColor: '#f0fdf4',
      borderColor: '#bbf7d0',
      dotColor: '#16a34a',
      isSolid: false,
      isMuted: false,
      isOverdue: false,
      isDueSoon: false
    }
  }

  if (!due) {
    return {
      state: 'NONE',
      source: isOpenSprint && sprintEnd ? 'SPRINT_END' : 'NONE',
      date: isOpenSprint && sprintEnd ? sprintEnd : null,
      daysLeft: null,
      label: '—',
      shortLabel: '—',
      tooltip:
        isOpenSprint && sprintEnd
          ? `未单独设置截止日，默认随迭代结束（${sprintEnd}）`
          : '未设置截止日期',
      color: '#94a3b8',
      bgColor: 'transparent',
      borderColor: 'transparent',
      dotColor: '#cbd5e1',
      isSolid: false,
      isMuted: true,
      isOverdue: false,
      isDueSoon: false
    }
  }

  const daysLeft = diffDateOnlyDays(today, due)
  const shortDue = formatShortDateOnly(due)
  const beyondSprintTip =
    isOpenSprint && sprintEnd && due > sprintEnd
      ? `（晚于所属迭代结束日 ${sprintEnd}）`
      : ''

  if (daysLeft < 0) {
    const overdueDays = Math.abs(daysLeft)
    return {
      state: 'OVERDUE',
      source: 'EXPLICIT',
      date: due,
      daysLeft,
      label: `逾期 ${overdueDays} 天`,
      shortLabel: `逾${overdueDays}天`,
      tooltip: `计划截止 ${due}，已逾期 ${overdueDays} 天${beyondSprintTip}`,
      color: '#ffffff',
      bgColor: '#b91c1c',
      borderColor: '#991b1b',
      dotColor: '#fee2e2',
      isSolid: true,
      isMuted: false,
      isOverdue: true,
      isDueSoon: false
    }
  }

  if (daysLeft === 0) {
    return {
      state: 'TODAY',
      source: 'EXPLICIT',
      date: due,
      daysLeft: 0,
      label: '今日截止',
      shortLabel: '今日',
      tooltip: `计划今日（${due}）截止${beyondSprintTip}`,
      color: '#c2410c',
      bgColor: '#fff7ed',
      borderColor: '#fdba74',
      dotColor: '#ea580c',
      isSolid: false,
      isMuted: false,
      isOverdue: false,
      isDueSoon: true
    }
  }

  if (daysLeft <= 2) {
    return {
      state: 'SOON',
      source: 'EXPLICIT',
      date: due,
      daysLeft,
      label: `剩 ${daysLeft} 天`,
      shortLabel: `剩${daysLeft}天`,
      tooltip: `计划截止 ${due}，剩余 ${daysLeft} 天${beyondSprintTip}`,
      color: '#c2410c',
      bgColor: '#fff7ed',
      borderColor: '#fdba74',
      dotColor: '#ea580c',
      isSolid: false,
      isMuted: false,
      isOverdue: false,
      isDueSoon: true
    }
  }

  if (daysLeft <= 5) {
    return {
      state: 'SOON',
      source: 'EXPLICIT',
      date: due,
      daysLeft,
      label: `剩 ${daysLeft} 天`,
      shortLabel: shortDue,
      tooltip: `计划截止 ${due}，剩余 ${daysLeft} 天${beyondSprintTip}`,
      color: '#b45309',
      bgColor: '#fffbeb',
      borderColor: '#fde68a',
      dotColor: '#d97706',
      isSolid: false,
      isMuted: false,
      isOverdue: false,
      isDueSoon: false
    }
  }

  return {
    state: 'NORMAL',
    source: 'EXPLICIT',
    date: due,
    daysLeft,
    label: shortDue,
    shortLabel: shortDue,
    tooltip: `计划截止 ${due}（剩余 ${daysLeft} 天）${beyondSprintTip}`,
    color: '#475569',
    bgColor: '#f8fafc',
    borderColor: '#cbd5e1',
    dotColor: '#64748b',
    isSolid: false,
    isMuted: false,
    isOverdue: false,
    isDueSoon: false
  }
}

export function isWorkItemOverdue(
  item: { dueDate?: string | null; status: WorkItemStatus },
  todayStr?: string
): boolean {
  const due = normalizeDateOnlyInput(item.dueDate)
  if (!due || DONE_STATUSES.includes(item.status)) return false
  const today = isValidDateOnly(todayStr) ? todayStr : getLocalTodayDateOnly()
  return due < today
}

export function isWorkItemDueSoon(
  item: { dueDate?: string | null; status: WorkItemStatus },
  daysThreshold = 2,
  todayStr?: string
): boolean {
  const due = normalizeDateOnlyInput(item.dueDate)
  if (!due || DONE_STATUSES.includes(item.status)) return false
  const today = isValidDateOnly(todayStr) ? todayStr : getLocalTodayDateOnly()
  const delta = diffDateOnlyDays(today, due)
  return delta >= 0 && delta <= daysThreshold
}

export const TYPE_LABEL_TO_ENUM: Record<string, WorkItemType> = {
  需求: 'REQ',
  缺陷: 'BUG',
  调研: 'RESEARCH',
  其他: 'OTHER'
}

export const STATUS_LABEL_TO_ENUM: Record<string, WorkItemStatus> = {
  未排期: 'UNSCHEDULED',
  未开始: 'NOT_STARTED',
  开发中: 'IN_PROGRESS',
  联调中: 'INTEGRATING',
  // 历史表格兼容兜底：旧表中“已完成 / 完成”自动映射为“已上线”
  已完成: 'RELEASED',
  完成: 'RELEASED',
  待上线: 'PENDING_RELEASE',
  已上线: 'RELEASED'
}

export const PRIORITY_LABEL_TO_ENUM: Record<string, WorkItemPriority> = {
  P0: 'P0',
  P1: 'P1',
  P2: 'P2'
}

export function getTypeMeta(value: WorkItemType): EnumMeta<WorkItemType> {
  return WORK_ITEM_TYPE_LIST.find((i) => i.value === value) ?? WORK_ITEM_TYPE_LIST[0]
}

export function getPriorityMeta(value: WorkItemPriority): EnumMeta<WorkItemPriority> {
  return WORK_ITEM_PRIORITY_LIST.find((i) => i.value === value) ?? WORK_ITEM_PRIORITY_LIST[1]
}

export function getStatusMeta(value: WorkItemStatus): EnumMeta<WorkItemStatus> {
  return WORK_ITEM_STATUS_LIST.find((i) => i.value === value) ?? WORK_ITEM_STATUS_LIST[0]
}

export function getSprintStatusMeta(value: SprintStatus): EnumMeta<SprintStatus> {
  return SPRINT_STATUS_LIST.find((i) => i.value === value) ?? SPRINT_STATUS_LIST[0]
}

export function getCodePrefix(type: WorkItemType): 'REQ' | 'BUG' | 'OTH' {
  if (type === 'REQ') return 'REQ'
  if (type === 'BUG') return 'BUG'
  return 'OTH'
}

// Shared data-permission rules (single source of truth for server & web)
export interface PermissionActor {
  id: number
  role: UserRole
  isSuperAdmin?: boolean
  permissions?: readonly PermissionCode[]
}

export interface WorkItemPermissionTarget {
  ownerId: number | null
  createdById: number | null
  sprintStatus?: SprintStatus | null
  sprint?: { status: SprintStatus } | null
}

export function canManageAllWorkItems(actor: PermissionActor | null | undefined): boolean {
  return hasPermission(actor, 'work_item:manage_all')
}

export function canWriteWorkItems(actor: PermissionActor | null | undefined): boolean {
  if (!actor) return false
  if (canManageAllWorkItems(actor)) return true
  if (actor.permissions === undefined) return true
  return hasPermission(actor, 'work_item:write')
}

export function isWorkItemInClosedSprint(item: WorkItemPermissionTarget): boolean {
  return (item.sprintStatus ?? item.sprint?.status ?? null) === 'CLOSED'
}

export function isWorkItemOwnedByActor(
  item: WorkItemPermissionTarget,
  actor: PermissionActor | null | undefined
): boolean {
  if (!actor) return false
  if (canManageAllWorkItems(actor)) return true
  return item.ownerId === actor.id || (item.ownerId === null && item.createdById === actor.id)
}

export function canEditWorkItem(
  item: WorkItemPermissionTarget,
  actor: PermissionActor | null | undefined
): boolean {
  if (!actor) return false
  if (canManageAllWorkItems(actor)) return true
  if (!canWriteWorkItems(actor)) return false
  if (isWorkItemInClosedSprint(item)) return false
  return isWorkItemOwnedByActor(item, actor)
}

export function canDeleteWorkItem(
  item: WorkItemPermissionTarget,
  actor: PermissionActor | null | undefined
): boolean {
  if (!actor) return false
  if (canManageAllWorkItems(actor)) return true
  if (!canWriteWorkItems(actor)) return false
  if (isWorkItemInClosedSprint(item)) return false
  return item.createdById === actor.id && (item.ownerId === null || item.ownerId === actor.id)
}

export function canReturnWorkItemToFeedback(
  item: WorkItemPermissionTarget & {
    status?: WorkItemStatus
    feedbackRefs?: readonly unknown[]
    feedbackLinkCount?: number
  },
  actor: PermissionActor | null | undefined
): boolean {
  if (!actor) return false
  const linkCount = item.feedbackLinkCount ?? item.feedbackRefs?.length ?? 0
  if (linkCount === 0) return false
  if (item.status === 'RELEASED') return false
  if (canManageAllWorkItems(actor)) return true
  if (isWorkItemInClosedSprint(item)) return false
  if (hasPermission(actor, 'feedback:convert') && canWriteWorkItems(actor)) return true
  return canDeleteWorkItem(item, actor)
}

export function canAssignWorkItemOwner(
  item: WorkItemPermissionTarget,
  actor: PermissionActor | null | undefined,
  nextOwnerId: number | null
): boolean {
  if (!actor) return false
  if (canManageAllWorkItems(actor)) return true
  if (!canEditWorkItem(item, actor)) return false
  if (nextOwnerId === actor.id) return true
  if (nextOwnerId === null) return item.createdById === actor.id
  return false
}

export function canCreateWorkItemForOwner(
  actor: PermissionActor | null | undefined,
  ownerId: number | null | undefined
): boolean {
  if (!actor) return false
  if (canManageAllWorkItems(actor)) return true
  if (!canWriteWorkItems(actor)) return false
  return ownerId === undefined || ownerId === null || ownerId === actor.id
}

// Shared DTO types
export interface YunxiaoBindingSummaryDTO {
  orgId: string
  orgName: string | null
  yunxiaoUserId: string | null
  yunxiaoUsername: string | null
  yunxiaoName: string | null
  yunxiaoEmail: string | null
  tokenMask: string
  lastVerifiedAt: string | null
  updatedAt: string
}

export interface YunxiaoEnterpriseConfigDTO {
  apiBaseUrl: string
  defaultOrgId: string
  defaultOrgName: string
}

export interface YunxiaoEnterpriseConfigItemDTO extends YunxiaoEnterpriseConfigDTO {
  id: number
  name: string
  isPrimary: boolean
  remark: string | null
  boundUserCount: number
  createdAt: string
  updatedAt: string
}

export interface YunxiaoEnterpriseConfigUpsertPayload {
  name: string
  apiBaseUrl: string
  defaultOrgId: string
  defaultOrgName?: string
  isPrimary?: boolean
  remark?: string | null
}

export interface YunxiaoUserProfileDTO {
  id: string
  username: string
  name: string
  email: string | null
  lastOrganization: string | null
}

export interface YunxiaoOrganizationDTO {
  organizationId: string
  organizationName: string
  organizationRole: string | null
  accessLevel: number | null
}

export interface YunxiaoCodeGroupDTO {
  id: string
  name: string
  path: string
  pathWithNamespace: string
  displayPath: string
  parentId: string | null
  depth: number
  visibility: string
  description: string | null
  webUrl: string | null
  repoCount?: number
  derived?: boolean
}

export interface YunxiaoCreateCodeGroupPayload {
  name: string
  path: string
  parentId?: string | null
  visibility?: 'private' | 'internal'
  description?: string | null
}

export interface YunxiaoCreateRepoPayload {
  name: string
  path: string
  namespaceId?: string | null
  visibility?: 'private' | 'internal'
  description?: string | null
  readmeType?: 'EMPTY' | 'USER_GUIDE' | null
  gitignoreType?: string | null
  importUrl?: string | null
  importAccount?: string | null
  importToken?: string | null
  createParentPath?: boolean
}

export interface YunxiaoRepoDTO {
  id: string
  name: string
  path: string
  pathWithNamespace: string
  nameWithNamespace: string
  namespaceId: string | null
  groupPath: string
  groupName: string
  description: string | null
  visibility: string
  archived: boolean
  webUrl: string
  httpUrlToRepo: string | null
  sshUrlToRepo: string | null
  defaultBranch: string | null
  starCount: number
  lastActivityAt: string | null
  createdAt: string | null
  updatedAt: string | null
}

export interface YunxiaoBranchDTO {
  name: string
  defaultBranch: boolean
  protected: boolean
  webUrl: string | null
  commit: {
    id: string
    shortId: string
    title: string
    message: string
    authorName: string
    authorEmail: string | null
    authoredDate: string | null
    committedDate: string | null
  } | null
}

export interface YunxiaoCommitDTO {
  id: string
  shortId: string
  title: string
  message: string
  authorName: string
  authorEmail: string | null
  authoredDate: string | null
  committedDate: string | null
  webUrl: string | null
  stats?: {
    additions: number
    deletions: number
    total: number
  } | null
}

export interface YunxiaoChangeRequestDTO {
  localId: number | null
  mrBizId: string
  title: string
  description: string | null
  state: string
  sourceBranch: string
  targetBranch: string
  authorName: string | null
  ahead: number | null
  behind: number | null
  webUrl: string | null
  createdAt: string | null
  updatedAt: string | null
}

export type YunxiaoPipelineStatus =
  | 'RUNNING'
  | 'SUCCESS'
  | 'FAIL'
  | 'CANCELED'
  | 'WAITING'
  | 'INIT'
  | string

export interface YunxiaoPipelineRunSummaryDTO {
  pipelineId: string
  pipelineRunId: string
  status: YunxiaoPipelineStatus
  triggerMode: number | null
  startTime: number | null
  endTime: number | null
  creatorAccountId: string | null
  /** 操作执行人姓名（服务端按 creatorAccountId 解析），无法解析时为 null */
  creatorName: string | null
}

export interface YunxiaoPipelineGroupDTO {
  /** 仅统计当前绑定账号可见的流水线 */
  pipelineCount: number
  /** 云效没有提供组名时，标签来自当前账号可见的流水线名称 */
  derived: boolean
  id: number
  name: string
  createTime: number | null
}

export interface YunxiaoPipelineDTO {
  id: string
  name: string
  creatorAccountId: string | null
  createTime: number | null
  groupId: number | null
  groupName?: string | null
  webUrl: string
  latestRun: YunxiaoPipelineRunSummaryDTO | null
}

export interface YunxiaoPipelineSourceDTO {
  sign: string
  name: string
  type: string
  repo: string | null
  branch: string | null
  isBranchMode: boolean
  label: string | null
}

export interface YunxiaoPipelineGlobalParamDTO {
  key: string
  value: string
  encrypted?: boolean
}

export interface YunxiaoPipelineDetailDTO {
  id: string
  name: string
  creatorAccountId: string | null
  createTime: number | null
  updateTime: number | null
  groupId?: number | null
  groupName?: string | null
  pipelineType?: string | null
  content?: string | null
  isLegacyFlowSchema?: boolean
  webUrl: string
  sources: YunxiaoPipelineSourceDTO[]
  globalParams: YunxiaoPipelineGlobalParamDTO[]
}

export interface YunxiaoCreatePipelinePayload {
  name: string
  content: string
  groupId?: number | null
}

export interface YunxiaoCreatePipelineResultDTO {
  pipelineId: string
  name: string
  groupId: number | null
  groupJoined: boolean
  groupWarning?: string | null
  webUrl: string
}

export interface YunxiaoServiceConnectionDTO {
  id: string
  uuid: string | null
  yamlRef: string
  name: string
  type: string
  ownerAccountId: string | null
  createTime: number | null
}

export interface YunxiaoHostGroupDTO {
  id: string
  uuid: string | null
  yamlRef: string
  name: string
  type: string | null
  hostNum: number
  description: string | null
}

export interface YunxiaoPipelineJobDTO {
  id: string
  jobSign: string | null
  name: string
  status: YunxiaoPipelineStatus
  startTime: number | null
  endTime: number | null
  deployOrderId?: number | null
  actions: Array<{
    name: string
    title: string
    type: string
    displayType: string | null
    disable: boolean
  }>
}

export interface YunxiaoPipelineStageDTO {
  index: string
  name: string
  status: YunxiaoPipelineStatus
  startTime: number | null
  endTime: number | null
  jobs: YunxiaoPipelineJobDTO[]
}

export interface YunxiaoPipelineRunDetailDTO {
  pipelineId: string
  pipelineRunId: string
  status: YunxiaoPipelineStatus
  triggerMode: number | null
  creatorAccountId: string | null
  /** 操作执行人姓名（服务端按 creatorAccountId 解析），无法解析时为 null */
  creatorName: string | null
  createTime: number | null
  updateTime: number | null
  webUrl: string
  sources: YunxiaoPipelineSourceDTO[]
  stages: YunxiaoPipelineStageDTO[]
}

export interface YunxiaoPipelineJobStepDTO {
  stepIndex: number
  name: string
  status: string | null
  buildId: number | null
}

export interface YunxiaoVMDeployMachineDTO {
  machineSn: string
  hostName: string | null
  ip: string | null
  status: string
  clientStatus: string | null
  batchNum: number | null
  osArch: string | null
  createTime: number | null
  updateTime: number | null
}

export interface YunxiaoVMDeploySummaryDTO {
  deployOrderId: number
  status: string
  currentBatch: number | null
  totalBatch: number | null
  machines: YunxiaoVMDeployMachineDTO[]
  activeMachineSn: string | null
  deployLogPath: string | null
}

export interface YunxiaoPipelineJobLogDTO {
  logType?: 'step' | 'vm_deploy' | 'unavailable'
  steps: YunxiaoPipelineJobStepDTO[]
  activeStepIndex: number
  logs: string
  more: boolean
  last: number | null
  vmDeploy?: YunxiaoVMDeploySummaryDTO | null
  hint?: string | null
}

export interface UserDTO {
  id: number
  username: string
  realName: string
  role: UserRole
  roles: RoleSummaryDTO[]
  isSuperAdmin: boolean
  permissions?: PermissionCode[]
  isActive: boolean
  createdAt: string
  yunxiaoBinding?: YunxiaoBindingSummaryDTO | null
}

export interface ProjectDTO {
  id: number
  name: string
  category: ProjectCategory
  color: string
  sortOrder: number
  isArchived: boolean
  dingtalkWebhook?: string | null
  dingtalkSecret?: string | null
  workItemCount?: number
}

export interface SprintStatsDTO {
  total: number
  released: number
  pendingRelease: number
  inProgress: number
  notStarted: number
  carriedOut: number
  carriedIn: number
  done: number
  completionRate: number
  releaseRate: number
  projectCount: number
  ownerCount: number
}

export interface SprintDTO {
  id: number
  name: string
  startDate: string
  endDate: string
  status: SprintStatus
  goal: string | null
  closedAt: string | null
  createdAt: string
  stats?: SprintStatsDTO
}

export type SprintDeleteWorkItemAction = 'block' | 'unschedule' | 'delete_items'

export interface SprintSummaryDTO {
  totalSprints: number
  plannedSprints: number
  activeSprints: number
  closedSprints: number
  totalItems: number
  releasedItems: number
  pendingReleaseItems: number
  inProgressItems: number
  notStartedItems: number
  carriedOutItems: number
  completionRate: number
  releaseRate: number
}

export interface SprintPagedResponse {
  items: SprintDTO[]
  pagination: {
    page: number
    pageSize: number
    total: number
    totalPages: number
  }
  summary: SprintSummaryDTO
  facets: {
    years: string[]
  }
}

import type { WorkItemFeedbackRefDTO } from './feedback.js'

export interface WorkItemDTO {
  id: number
  code: string
  projectId: number
  project?: { id: number; name: string; color: string; category: ProjectCategory }
  moduleName: string
  type: WorkItemType
  description: string
  priority: WorkItemPriority
  ownerId: number | null
  owner?: {
    id: number
    realName: string
    username: string
    role?: UserRole
    isSuperAdmin?: boolean
  } | null
  sprintId: number | null
  sprint?: { id: number; name: string; status: SprintStatus; endDate?: string } | null
  status: WorkItemStatus
  carryOverCount: number
  dueDate: string | null
  completedAt: string | null
  remark: string | null
  sortOrder: number
  releaseVersion: string | null
  releasedAt: string | null
  createdById: number | null
  createdAt: string
  updatedAt: string
  feedbackRefs?: WorkItemFeedbackRefDTO[]
  /** 是否由客户反馈直接转化生成（区别于产品标准需求后置关联客户反馈） */
  createdFromFeedback?: boolean
}

export interface ReturnWorkItemsToFeedbackResult {
  returnedCount: number
  deletedWorkItemIds: number[]
  unlinkedWorkItemIds: number[]
  affectedFeedbackIds: number[]
  skippedCount: number
}

export interface WorkItemLogDTO {
  id: number
  workItemId: number
  operatorId: number | null
  operatorName: string
  action: string
  fieldName: string | null
  oldValue: string | null
  newValue: string | null
  createdAt: string
}

export interface CarryOverRecordDTO {
  id: number
  workItemId: number
  workItemCode: string
  workItemDescription: string
  projectName: string
  fromSprintId: number
  fromSprintName: string
  toSprintId: number
  toSprintName: string
  statusAtCarry: WorkItemStatus
  operatorName: string
  carriedAt: string
}
export * from './assets.js'
export * from './databases.js'
export * from './auth.js'
export * from './storage.js'
export * from './system-logs.js'
export * from './feedback.js'
export * from './help.js'
export * from './demo-portal.js'
export * from './app-release.js'
export * from './permissions.js'
export * from './workbench.js'
export * from './performance.js'
export * from './yunxiao-cache.js'
export * from './weekly.js'
export * from './model.js'

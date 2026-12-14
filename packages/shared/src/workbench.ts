import type { AssetSummary, AssetUrgency } from './assets.js'
import type { FeedbackSource, FeedbackStatus, FeedbackType } from './feedback.js'
import type { SprintStatus, WorkItemDTO, WorkItemPriority } from './index.js'
import {
  hasAnyPermission,
  isSuperAdminSubject,
  type PermissionCode,
  type PermissionSubject
} from './permissions.js'

export type WorkbenchViewMode = 'admin' | 'member'

/**
 * 具备全局管控/管理视角能力的权限集合：
 * 拥有任一权限（或超级管理员）的账号默认进入「管理全局」工作台，并支持切换至「个人研发」视角；
 * 不具备上述权限的普通研发/只读成员默认进入「个人研发」工作台。
 */
export const WORKBENCH_ADMIN_PERMISSIONS: readonly PermissionCode[] = [
  'work_item:manage_all',
  'sprint:manage',
  'feedback:review',
  'feedback:convert',
  'feedback:board:manage',
  'system:project:manage',
  'system:user:manage',
  'system:role:manage',
  'asset:server:manage',
  'asset:domain:manage',
  'asset:cloud_account:manage'
]

export function canUseAdminWorkbench(subject: PermissionSubject | null | undefined): boolean {
  if (!subject) return false
  return isSuperAdminSubject(subject) || hasAnyPermission(subject, WORKBENCH_ADMIN_PERMISSIONS)
}

export function resolveDefaultWorkbenchMode(
  subject: PermissionSubject | null | undefined
): WorkbenchViewMode {
  return canUseAdminWorkbench(subject) ? 'admin' : 'member'
}

export interface WorkbenchCapabilitiesDTO {
  canUseAdminView: boolean
  defaultMode: WorkbenchViewMode
  canViewWorkItems: boolean
  canViewSprints: boolean
  canViewBacklog: boolean
  canViewAnalytics: boolean
  canViewFeedback: boolean
  canViewDevops: boolean
  canViewAssets: boolean
  canViewServerLogs: boolean
}

export interface WorkbenchSprintSummaryDTO {
  id: number
  name: string
  startDate: string
  endDate: string
  status: SprintStatus
  goal: string | null
  daysRemaining: number
  totalDays: number
  elapsedDays: number
  total: number
  released: number
  completed: number
  pendingRelease: number
  inProgress: number
  notStarted: number
  carriedOver: number
  unassigned: number
  p0Open: number
  completionRate: number
  releaseRate: number
}

export interface WorkbenchMyTaskStatsDTO {
  activeTotal: number
  activeDone: number
  activeReleased: number
  activePendingRelease: number
  activeInProgress: number
  activeNotStarted: number
  activeOpen: number
  activeCompletionRate: number
  allOpenTotal: number
  p0Open: number
  bugOpen: number
  carriedOverOpen: number
  createdOpen: number
}

export interface WorkbenchTeamTaskStatsDTO {
  riskOpenCount: number
  carriedOverOpenCount: number
  p0OpenCount: number
  pendingReleaseCount: number
  unassignedOpenCount: number
}

export interface WorkbenchProjectProgressDTO {
  projectId: number
  projectName: string
  color: string
  total: number
  released: number
  completed: number
  inProgress: number
  pendingRelease: number
  notStarted: number
  done: number
  completionRate: number
  myOpen: number
  myTotal: number
}

export interface WorkbenchMemberLoadDTO {
  ownerId: number | null
  ownerName: string
  total: number
  released: number
  completed: number
  pendingRelease: number
  inProgress: number
  notStarted: number
  carriedOver: number
  openCount: number
}

export interface WorkbenchWorkItemsSectionDTO {
  backlogCount: number
  myStats: WorkbenchMyTaskStatsDTO
  teamStats: WorkbenchTeamTaskStatsDTO
  myItems: WorkItemDTO[]
  myCreatedItems: WorkItemDTO[]
  pendingReleaseItems: WorkItemDTO[]
  riskItems: WorkItemDTO[]
  unassignedItems: WorkItemDTO[]
  projectProgress: WorkbenchProjectProgressDTO[]
  memberLoads: WorkbenchMemberLoadDTO[]
}

export interface WorkbenchFeedbackAttentionItemDTO {
  id: number
  boardId: number
  boardName: string
  boardCode: string
  boardColor: string
  seqNo: number
  displayCode: string
  type: FeedbackType
  priority: WorkItemPriority
  status: FeedbackStatus
  source: FeedbackSource
  reporterName: string
  reportedAt: string
  contentSummary: string
  linkedCount: number
}

export interface WorkbenchFeedbackSectionDTO {
  totalBoards: number
  pendingCount: number
  confirmedUnlinkedCount: number
  inProgressCount: number
  publicFormPendingCount: number
  attentionItems: WorkbenchFeedbackAttentionItemDTO[]
}

export type WorkbenchAssetAlertKind = 'server' | 'domain' | 'miniProgram'

export interface WorkbenchAssetAlertDTO {
  kind: WorkbenchAssetAlertKind
  id: number
  title: string
  subtitle: string
  expireAt: string | null
  daysLeft: number | null
  urgency: AssetUrgency
  routePath: string
}

export interface WorkbenchAssetsSectionDTO {
  summary: AssetSummary
  totalWarningCount: number
  totalExpiredCount: number
  alerts: WorkbenchAssetAlertDTO[]
}

export interface WorkbenchDevopsSectionDTO {
  bound: boolean
  orgId: string | null
  orgName: string | null
  yunxiaoName: string | null
  yunxiaoUsername: string | null
  canViewRepos: boolean
  canViewDeploy: boolean
  canTriggerDeploy: boolean
}

export interface WorkbenchActivityDTO {
  id: string
  domain: 'work_item' | 'feedback'
  operatorName: string
  actionLabel: string
  targetCode: string
  targetTitle: string
  detail: string | null
  color: string
  relatedToMe: boolean
  createdAt: string
  route: {
    path: string
    query?: Record<string, string>
  }
}

export interface WorkbenchOverviewDTO {
  generatedAt: string
  capabilities: WorkbenchCapabilitiesDTO
  sprint: WorkbenchSprintSummaryDTO | null
  workItems: WorkbenchWorkItemsSectionDTO | null
  feedback: WorkbenchFeedbackSectionDTO | null
  assets: WorkbenchAssetsSectionDTO | null
  devops: WorkbenchDevopsSectionDTO | null
  activities: WorkbenchActivityDTO[]
}

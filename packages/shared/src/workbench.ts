import type { AssetSummary, AssetUrgency } from './assets.js'
import type { FeedbackSource, FeedbackStatus, FeedbackType } from './feedback.js'
import type { SprintStatus, WorkItemDTO, WorkItemPriority } from './index.js'
import {
  isSuperAdminSubject,
  type PermissionSubject
} from './permissions.js'

export type WorkbenchViewMode = 'admin' | 'member'

/**
 * 工作台视角判定（按账号角色自动匹配，不提供手动视角切换）：
 * - 管理员账号（isSuperAdmin）：固定进入管理员全局视角（admin）；
 * - 非管理员账号（研发/PM/运维/访客等）：固定进入个人研发执行视角（member）。
 */
export function canUseAdminWorkbench(subject: PermissionSubject | null | undefined): boolean {
  return isSuperAdminSubject(subject)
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
  overdueOpen?: number
  dueSoonOpen?: number
  createdOpen: number
}

export interface WorkbenchTeamTaskStatsDTO {
  riskOpenCount: number
  carriedOverOpenCount: number
  p0OpenCount: number
  overdueOpenCount?: number
  dueSoonOpenCount?: number
  pendingReleaseCount: number
  unassignedOpenCount: number
}

export interface WorkbenchProjectProgressDTO {
  projectId: number
  projectName: string
  color: string
  total: number
  released: number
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

export type WorkbenchSection = 'workItems' | 'feedback' | 'assets' | 'devops' | 'activities'

export interface WorkbenchOverviewDTO {
  /** 仅列出已授权但加载失败的模块，不包含内部错误。 */
  failedSections?: WorkbenchSection[]
  generatedAt: string
  capabilities: WorkbenchCapabilitiesDTO
  sprint: WorkbenchSprintSummaryDTO | null
  workItems: WorkbenchWorkItemsSectionDTO | null
  feedback: WorkbenchFeedbackSectionDTO | null
  assets: WorkbenchAssetsSectionDTO | null
  devops: WorkbenchDevopsSectionDTO | null
  activities: WorkbenchActivityDTO[]
}

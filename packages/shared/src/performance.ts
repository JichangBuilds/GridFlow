import type {
  SprintStatus,
  WorkItemPriority,
  WorkItemStatus,
  WorkItemType
} from './index.js'
import { DONE_STATUSES, getWorkItemDueMeta } from './index.js'

export type PerformanceCycleStatus = 'DRAFT' | 'FINALIZED'

export type PerformanceGrade = 'A' | 'B' | 'C'

export type PerformanceSelfReviewStatus = 'PENDING' | 'SUBMITTED' | 'SKIPPED'

export const PERFORMANCE_SCORE_MAX = 10
export const PERFORMANCE_SCORE_MIN = 0
export const DEFAULT_SELF_WEIGHT = 0.4
export const DEFAULT_MANAGER_WEIGHT = 0.6
export const SELF_SCORE_DIVERGENCE_WARN = 1.5

export interface PerformanceQuickScorePreset {
  score: number
  label: string
  hint: string
  color: string
  bgColor: string
  borderColor: string
}

/** 10 分制快捷打分档位 */
export const PERFORMANCE_QUICK_SCORES: PerformanceQuickScorePreset[] = [
  {
    score: 9.5,
    label: '优秀',
    hint: '超预期完成，质量与效率俱佳',
    color: '#15803d',
    bgColor: '#f0fdf4',
    borderColor: '#bbf7d0'
  },
  {
    score: 8.5,
    label: '良好',
    hint: '按期高质量完成',
    color: '#1d4ed8',
    bgColor: '#eff6ff',
    borderColor: '#bfdbfe'
  },
  {
    score: 7.5,
    label: '达标',
    hint: '正常交付或轻微偏差',
    color: '#0f766e',
    bgColor: '#f0fdfa',
    borderColor: '#99f6e4'
  },
  {
    score: 6,
    label: '待改进',
    hint: '存在明显延期、返工或质量问题',
    color: '#b45309',
    bgColor: '#fffbeb',
    borderColor: '#fde68a'
  },
  {
    score: 4,
    label: '延期/未完',
    hint: '严重延期或跨月结转未交付',
    color: '#b91c1c',
    bgColor: '#fef2f2',
    borderColor: '#fecaca'
  }
]

export interface PerformanceGradeMeta {
  value: PerformanceGrade
  label: string
  shortLabel: string
  color: string
  bgColor: string
  borderColor: string
}

export const PERFORMANCE_GRADE_LIST: PerformanceGradeMeta[] = [
  {
    value: 'A',
    label: 'A · 优秀',
    shortLabel: 'A',
    color: '#15803d',
    bgColor: '#f0fdf4',
    borderColor: '#86efac'
  },
  {
    value: 'B',
    label: 'B · 良好',
    shortLabel: 'B',
    color: '#1d4ed8',
    bgColor: '#eff6ff',
    borderColor: '#93c5fd'
  },
  {
    value: 'C',
    label: 'C · 待改进',
    shortLabel: 'C',
    color: '#b91c1c',
    bgColor: '#fef2f2',
    borderColor: '#fca5a5'
  }
]

export function getPerformanceGradeMeta(grade: PerformanceGrade | null | undefined): PerformanceGradeMeta | null {
  if (!grade) return null
  return PERFORMANCE_GRADE_LIST.find((g) => g.value === grade) ?? null
}

export function roundPerformanceScore(value: number, decimals = 2): number {
  const factor = 10 ** decimals
  return Math.round((value + Number.EPSILON) * factor) / factor
}

/**
 * 统一计算成员综合平均分：
 * - 与 selfAvgScore / managerAvgScore 口径一致，以「已有最终分的任务数 scoredTaskCount」为分母，
 *   避免部分打分阶段把未评任务等价按 0 分拉低均分并误触发最低分/C档锁定；
 * - 定稿前校验强制要求 scoredTaskCount === taskCount，因此定稿口径与按总任务数平均完全等价。
 */
export function computeMemberAvgScore(totalScore: number, scoredTaskCount: number): number | null {
  if (scoredTaskCount <= 0) return null
  return roundPerformanceScore(roundPerformanceScore(totalScore, 2) / scoredTaskCount, 2)
}

export function normalizeSelfWeight(raw: number | null | undefined): number {
  if (typeof raw !== 'number' || !Number.isFinite(raw)) return DEFAULT_SELF_WEIGHT
  const clamped = Math.min(1, Math.max(0, raw))
  return roundPerformanceScore(clamped, 2)
}

/**
 * 计算单条任务的最终加权得分（默认 40% 自评 + 60% 管理复评）：
 * - 若未开启自评，或该成员自评状态为 SKIPPED，则直接取管理复评分（100% 权重）
 * - 开启自评且未跳过时，须自评分与管理复评分双方齐全后按加权公式产出最终分
 */
export function computeWeightedTaskScore(params: {
  selfReviewEnabled: boolean
  selfReviewStatus: PerformanceSelfReviewStatus
  selfWeight: number
  selfScore: number | null
  managerScore: number | null
}): number | null {
  const { selfReviewEnabled, selfReviewStatus, selfScore, managerScore } = params
  if (!selfReviewEnabled || selfReviewStatus === 'SKIPPED') {
    return managerScore !== null ? roundPerformanceScore(managerScore, 2) : null
  }
  if (selfScore === null || managerScore === null) {
    return null
  }
  const sw = normalizeSelfWeight(params.selfWeight)
  const mw = roundPerformanceScore(1 - sw, 2)
  return roundPerformanceScore(selfScore * sw + managerScore * mw, 2)
}

/**
 * 基于客观交付状态生成 10 分制参考基准分（仅作一键辅助预填，管理者可逐项微调）
 */
export function suggestReferenceScoreForTask(task: {
  statusSnapshot: WorkItemStatus
  dueDateSnapshot: string | null
  completedAtSnapshot: string | null
  carryOverCountSnapshot: number
  isCarriedOutOfCycle: boolean
}): number {
  if (task.isCarriedOutOfCycle) {
    return 5.5
  }

  if (DONE_STATUSES.includes(task.statusSnapshot)) {
    const dueMeta = getWorkItemDueMeta({
      dueDate: task.dueDateSnapshot,
      completedAt: task.completedAtSnapshot,
      status: task.statusSnapshot
    })
    if (dueMeta.state === 'DONE_LATE' && dueMeta.daysLeft !== null) {
      const lateDays = Math.abs(dueMeta.daysLeft)
      if (lateDays <= 2) return 7.5
      if (lateDays <= 5) return 6.5
      return 5.5
    }
    if (task.carryOverCountSnapshot > 0) {
      return 7.5
    }
    return 8.5
  }

  if (task.statusSnapshot === 'PENDING_RELEASE') {
    return 7
  }
  if (task.statusSnapshot === 'IN_PROGRESS' || task.statusSnapshot === 'INTEGRATING') {
    return 5.5
  }
  return 4
}

export interface RankableMemberInput {
  id: number
  userId: number
  userName: string
  taskCount: number
  scoredTaskCount: number
  avgScore: number | null
  finalGrade: PerformanceGrade | null
  selfReviewStatus?: PerformanceSelfReviewStatus
  selfScoredTaskCount?: number
  managerScoredTaskCount?: number
}

export interface ComputedMemberRuleResult {
  id: number
  rankNo: number | null
  isHighest: boolean
  isLowest: boolean
  isTiedHighest: boolean
  isTiedLowest: boolean
  allowedGrades: PerformanceGrade[]
  suggestedGrade: PerformanceGrade
  resolvedGrade: PerformanceGrade
  ruleHint: string
}

/**
 * 统一排名与 A/B/C 定级规则（前后端唯一权威实现）：
 * 1. 仅对「存在计分任务且已有最终平均分」的成员参与排名；无计分任务成员默认 B 且不占最高/最低名额
 * 2. 最高分（含并列）：可选 A / B，由管理员结合平时表现决定
 * 3. 中间名次：固定 B
 * 4. 唯一最低分（有效参评 ≥ 2 人）：强制锁定 C
 * 5. 并列最低分：由管理员在 B / C 中决定（全员同分时在 A / B / C 中决定），定稿时须至少 1 人评为 C
 */
export function computeMemberRankingsAndRules(
  members: readonly RankableMemberInput[]
): Map<number, ComputedMemberRuleResult> {
  const result = new Map<number, ComputedMemberRuleResult>()
  const scored = members
    .filter((m) => m.taskCount > 0 && m.avgScore !== null)
    .map((m) => ({
      ...m,
      avgRounded: roundPerformanceScore(m.avgScore!, 2)
    }))
    .sort((a, b) => b.avgRounded - a.avgRounded || a.id - b.id)

  const scoredCount = scored.length
  const maxAvg = scoredCount > 0 ? scored[0].avgRounded : null
  const minAvg = scoredCount > 0 ? scored[scoredCount - 1].avgRounded : null
  const highestCount = maxAvg === null ? 0 : scored.filter((m) => m.avgRounded === maxAvg).length
  const lowestCount = minAvg === null ? 0 : scored.filter((m) => m.avgRounded === minAvg).length

  const rankMap = new Map<number, number>()
  let prevAvg: number | null = null
  let prevRank = 0
  scored.forEach((m, index) => {
    const rank = prevAvg !== null && m.avgRounded === prevAvg ? prevRank : index + 1
    rankMap.set(m.id, rank)
    prevAvg = m.avgRounded
    prevRank = rank
  })

  for (const m of members) {
    if (m.taskCount === 0 || m.avgScore === null) {
      result.set(m.id, {
        id: m.id,
        rankNo: null,
        isHighest: false,
        isLowest: false,
        isTiedHighest: false,
        isTiedLowest: false,
        allowedGrades: ['B'],
        suggestedGrade: 'B',
        resolvedGrade: 'B',
        ruleHint: m.taskCount === 0 ? '无计分任务 · 默认B' : '待双评完成'
      })
      continue
    }

    const avgRounded = roundPerformanceScore(m.avgScore, 2)
    const rankNo = rankMap.get(m.id) ?? null
    const isHighest = maxAvg !== null && avgRounded === maxAvg
    const isLowest = minAvg !== null && avgRounded === minAvg
    const isTiedHighest = isHighest && highestCount > 1
    const isTiedLowest = isLowest && lowestCount > 1

    let allowedGrades: PerformanceGrade[]
    let suggestedGrade: PerformanceGrade
    let ruleHint: string

    if (scoredCount === 1) {
      allowedGrades = ['A', 'B', 'C']
      suggestedGrade = 'B'
      ruleHint = '单人参评 · 管理定级'
    } else if (isHighest && isLowest) {
      allowedGrades = ['A', 'B', 'C']
      suggestedGrade = 'B'
      ruleHint = '全员同分 · 管理定级（须至少1人C）'
    } else if (isHighest) {
      allowedGrades = ['A', 'B']
      suggestedGrade = 'B'
      ruleHint = isTiedHighest ? '并列最高分 · 结合表现可评A' : '最高分 · 结合表现可评A'
    } else if (isLowest) {
      if (isTiedLowest) {
        allowedGrades = ['B', 'C']
        suggestedGrade = 'C'
        ruleHint = '并列最低分 · 管理决定（须至少1人C）'
      } else {
        allowedGrades = ['C']
        suggestedGrade = 'C'
        ruleHint = '最低分 · 必为C'
      }
    } else {
      allowedGrades = ['B']
      suggestedGrade = 'B'
      ruleHint = '中间名次 · 固定B'
    }

    const resolvedGrade: PerformanceGrade =
      m.finalGrade && allowedGrades.includes(m.finalGrade) ? m.finalGrade : suggestedGrade

    result.set(m.id, {
      id: m.id,
      rankNo,
      isHighest,
      isLowest,
      isTiedHighest,
      isTiedLowest,
      allowedGrades,
      suggestedGrade,
      resolvedGrade,
      ruleHint
    })
  }

  return result
}

export interface PerformanceFinalizeValidation {
  canFinalize: boolean
  errors: string[]
  warnings: string[]
}

/**
 * 校验月度考核是否满足定稿归档条件（前后端共用）
 */
export function validatePerformanceCycleForFinalize(
  members: readonly RankableMemberInput[],
  options?: { selfReviewEnabled?: boolean }
): PerformanceFinalizeValidation {
  const errors: string[] = []
  const warnings: string[] = []
  const selfReviewEnabled = options?.selfReviewEnabled ?? false

  if (members.length === 0) {
    errors.push('当前考核周期尚未添加参评成员')
    return { canFinalize: false, errors, warnings }
  }

  if (selfReviewEnabled) {
    const pendingSelf = members.filter(
      (m) => m.taskCount > 0 && (m.selfReviewStatus ?? 'PENDING') === 'PENDING'
    )
    if (pendingSelf.length > 0) {
      const names = pendingSelf
        .slice(0, 4)
        .map((m) => m.userName)
        .join('、')
      const suffix = pendingSelf.length > 4 ? ` 等 ${pendingSelf.length} 人` : ''
      errors.push(`仍有成员未提交自评：${names}${suffix}（可提醒提交或点击「跳过自评」）`)
    }
  }

  const unscoredMembers = members.filter((m) => m.taskCount > 0 && m.scoredTaskCount < m.taskCount)
  if (unscoredMembers.length > 0) {
    const names = unscoredMembers
      .slice(0, 4)
      .map((m) => `${m.userName}(缺${m.taskCount - m.scoredTaskCount}项)`)
      .join('、')
    const suffix = unscoredMembers.length > 4 ? ` 等 ${unscoredMembers.length} 人` : ''
    errors.push(`仍有未完成最终打分的任务细项：${names}${suffix}`)
  }

  const zeroTaskMembers = members.filter((m) => m.taskCount === 0)
  if (zeroTaskMembers.length > 0) {
    warnings.push(
      `${zeroTaskMembers.map((m) => m.userName).join('、')} 本月无计分任务，将按默认 B 档归档`
    )
  }

  const rules = computeMemberRankingsAndRules(members)
  const scoredMembers = members.filter((m) => m.taskCount > 0 && m.avgScore !== null)

  if (scoredMembers.length === 0) {
    errors.push('至少需要 1 位成员存在已评分的考核任务')
  }

  for (const m of scoredMembers) {
    const rule = rules.get(m.id)
    if (!rule) continue
    if (!m.finalGrade) {
      errors.push(`成员「${m.userName}」尚未确定最终绩效等级`)
      continue
    }
    if (!rule.allowedGrades.includes(m.finalGrade)) {
      errors.push(
        `成员「${m.userName}」当前等级 ${m.finalGrade} 不符合规则（${rule.ruleHint}，可选：${rule.allowedGrades.join('/')}）`
      )
    }
  }

  if (scoredMembers.length >= 2) {
    const lowestMembers = scoredMembers.filter((m) => rules.get(m.id)?.isLowest)
    const lowestC = lowestMembers.filter((m) => m.finalGrade === 'C')
    if (lowestMembers.length === 1 && lowestC.length !== 1) {
      errors.push(`最低分成员「${lowestMembers[0].userName}」的绩效等级必须为 C`)
    } else if (lowestMembers.length > 1 && lowestC.length === 0) {
      errors.push(
        `并列最低分成员（${lowestMembers.map((m) => m.userName).join('、')}）中至少需评定 1 人为 C`
      )
    }
  }

  return {
    canFinalize: errors.length === 0,
    errors,
    warnings
  }
}

// ============================================================
// DTO 定义
// ============================================================

export interface PerformanceCycleSprintDTO {
  id: number
  sprintId: number | null
  sprintName: string
  startDate: string
  endDate: string
  currentStatus: SprintStatus | null
}

export interface PerformanceTaskScoreDTO {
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
  dueDateSnapshot: string | null
  completedAtSnapshot: string | null
  carryOverCountSnapshot: number
  isCarriedOutOfCycle: boolean
  /** 员工自评分（0~10） */
  selfScore: number | null
  /** 员工自评说明 */
  selfComment: string | null
  selfScoredAt: string | null
  /** 管理员复评分（0~10） */
  managerScore: number | null
  /** 最终单项得分（开启自评时为 selfWeight*自评 + (1-selfWeight)*管理；跳过或关闭自评时等于管理分） */
  score: number | null
  weight: number
  /** 管理复评评语 */
  comment: string | null
  isExcluded: boolean
  excludeReason: string | null
  scoredById: number | null
  scoredByName: string | null
  scoredAt: string | null
  updatedAt: string
}

export interface PerformanceMemberReviewDTO {
  id: number
  cycleId: number
  userId: number
  userName: string
  username: string | null
  isActive: boolean
  taskCount: number
  excludedTaskCount: number
  scoredTaskCount: number
  selfReviewStatus: PerformanceSelfReviewStatus
  selfScoredTaskCount: number
  selfAvgScore: number | null
  selfSubmittedAt: string | null
  selfSummary: string | null
  managerScoredTaskCount: number
  managerAvgScore: number | null
  doneTaskCount: number
  onTimeTaskCount: number
  carriedOutCount: number
  totalScore: number
  avgScore: number | null
  rankNo: number | null
  isHighest: boolean
  isLowest: boolean
  isTiedHighest: boolean
  isTiedLowest: boolean
  suggestedGrade: PerformanceGrade
  finalGrade: PerformanceGrade | null
  allowedGrades: PerformanceGrade[]
  ruleHint: string
  behaviorComment: string | null
  gradedById: number | null
  gradedByName: string | null
  gradedAt: string | null
  tasks: PerformanceTaskScoreDTO[]
}

export interface PerformanceCycleListItemDTO {
  id: number
  month: string
  title: string
  status: PerformanceCycleStatus
  scoreMax: number
  selfReviewEnabled: boolean
  selfReviewDeadline: string | null
  selfWeight: number
  managerWeight: number
  allowSelfView: boolean
  remark: string | null
  sprints: PerformanceCycleSprintDTO[]
  memberCount: number
  selfSubmittedCount: number
  selfSkippedCount: number
  taskCount: number
  scoredTaskCount: number
  teamAvgScore: number | null
  gradeCounts: {
    A: number
    B: number
    C: number
    ungraded: number
  }
  createdByName: string | null
  finalizedByName: string | null
  finalizedAt: string | null
  createdAt: string
  updatedAt: string
}

export interface PerformanceCycleDetailDTO extends PerformanceCycleListItemDTO {
  members: PerformanceMemberReviewDTO[]
  unassignedTaskCount: number
  validation: PerformanceFinalizeValidation
}

/** 单条任务细项的轻量变更快照（用于单条/批量打分增量回包） */
export interface PerformanceTaskScorePatchDTO {
  id: number
  memberReviewId: number
  selfScore: number | null
  selfComment: string | null
  selfScoredAt: string | null
  managerScore: number | null
  score: number | null
  comment: string | null
  isExcluded: boolean
  excludeReason: string | null
  scoredById: number | null
  scoredByName: string | null
  scoredAt: string | null
  updatedAt: string
}

/** 成员考核摘要（不含 tasks 列表） */
export type PerformanceMemberReviewSummaryDTO = Omit<PerformanceMemberReviewDTO, 'tasks'>

/** 管理端高频打分/评语/定级后的增量补丁回包（替代全量周期回包） */
export interface PerformanceCyclePatchDTO {
  cycleId: number
  taskCount: number
  scoredTaskCount: number
  selfSubmittedCount: number
  selfSkippedCount: number
  teamAvgScore: number | null
  gradeCounts: {
    A: number
    B: number
    C: number
    ungraded: number
  }
  updatedAt: string
  validation: PerformanceFinalizeValidation
  members: PerformanceMemberReviewSummaryDTO[]
  updatedTasks: PerformanceTaskScorePatchDTO[]
}

/** 员工自评高频打分/说明/总结后的增量补丁回包 */
export interface PerformanceSelfPatchDTO {
  cycleId: number
  review: {
    id: number
    taskCount: number
    excludedTaskCount: number
    selfReviewStatus: PerformanceSelfReviewStatus
    selfScoredTaskCount: number
    selfAvgScore: number | null
    selfSubmittedAt: string | null
    selfSummary: string | null
  }
  updatedTasks: Array<{
    id: number
    selfScore: number | null
    selfComment: string | null
    selfScoredAt: string | null
    updatedAt: string
  }>
}

/** 仅用于普通研发本人视角（严禁包含其他成员、全员排名；草稿态下严禁泄露管理复评分、评语与暂定等级） */
export interface PerformanceSelfCycleItemDTO {
  cycleId: number
  month: string
  title: string
  status: PerformanceCycleStatus
  scoreMax: number
  selfReviewEnabled: boolean
  selfReviewDeadline: string | null
  selfWeight: number
  managerWeight: number
  allowSelfView: boolean
  sprints: PerformanceCycleSprintDTO[]
  finalizedAt: string | null
  review: {
    id: number
    taskCount: number
    excludedTaskCount: number
    selfReviewStatus: PerformanceSelfReviewStatus
    selfScoredTaskCount: number
    selfAvgScore: number | null
    selfSubmittedAt: string | null
    selfSummary: string | null
    /** 定稿且开放查看后展示；草稿态强制返回 null */
    managerAvgScore: number | null
    doneTaskCount: number
    onTimeTaskCount: number
    carriedOutCount: number
    /** 定稿且开放查看后展示；草稿态强制返回 null */
    totalScore: number | null
    /** 定稿且开放查看后展示；草稿态强制返回 null */
    avgScore: number | null
    /** 定稿且开放查看后展示；草稿态强制返回 null */
    finalGrade: PerformanceGrade | null
    /** 定稿且开放查看后展示；草稿态强制返回 null */
    behaviorComment: string | null
    tasks: PerformanceTaskScoreDTO[]
  }
}

export interface PerformanceSelfResponseDTO {
  items: PerformanceSelfCycleItemDTO[]
  trend: Array<{
    month: string
    title: string
    avgScore: number | null
    selfAvgScore: number | null
    managerAvgScore: number | null
    finalGrade: PerformanceGrade | null
    taskCount: number
    doneTaskCount: number
  }>
}

export interface PerformancePreviewCandidateSprintDTO {
  id: number
  name: string
  startDate: string
  endDate: string
  status: SprintStatus
  workItemCount: number
  carriedOutCount: number
  recommended: boolean
}

export interface PerformancePreviewCandidateMemberDTO {
  id: number
  username: string
  realName: string
  isSuperAdmin: boolean
  roleNames: string[]
  taskCountInSprints: number
  recommended: boolean
}

export interface PerformanceCyclePreviewDTO {
  month: string
  suggestedTitle: string
  existingCycleId: number | null
  sprints: PerformancePreviewCandidateSprintDTO[]
  selectedSprintIds: number[]
  members: PerformancePreviewCandidateMemberDTO[]
  unassignedTaskCount: number
  unclosedSelectedSprints: string[]
}

export interface PerformanceTrendsDTO {
  months: Array<{
    cycleId: number
    month: string
    title: string
    status: PerformanceCycleStatus
    teamAvgScore: number | null
    memberCount: number
    gradeCounts: { A: number; B: number; C: number }
  }>
  members: Array<{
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
  }>
}

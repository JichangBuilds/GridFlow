<script setup lang="ts">
import { computed, onMounted, reactive, ref, watch } from 'vue'
import dayjs from 'dayjs'
import { ElMessage, ElMessageBox } from 'element-plus'
import {
  Check,
  CopyDocument,
  Delete,
  Download,
  Lock,
  MoreFilled,
  Plus,
  Refresh,
  Setting,
  TrendCharts,
  Trophy,
  Unlock,
  WarningFilled
} from '@element-plus/icons-vue'
import {
  getPerformanceGradeMeta,
  getSprintStatusMeta,
  SELF_SCORE_DIVERGENCE_WARN,
  type PerformanceCycleDetailDTO,
  type PerformanceCycleListItemDTO,
  type PerformanceCyclePatchDTO,
  type PerformanceGrade,
  type PerformanceMemberReviewDTO
} from '@proj-manager/shared'
import { performanceApi, type SelfReviewActionType } from '@/api/performance'
import { useAuthStore } from '@/stores/auth'
import { copyText } from '@/utils/clipboard'
import PerformanceCycleModal from '@/components/performance/PerformanceCycleModal.vue'
import PerformanceTaskScoringTable from '@/components/performance/PerformanceTaskScoringTable.vue'
import PerformanceTrendPanel from '@/components/performance/PerformanceTrendPanel.vue'
import PerformanceSelfView from '@/components/performance/PerformanceSelfView.vue'

const auth = useAuthStore()

const canViewAll = computed(
  () => auth.can('performance:view_all') || auth.can('performance:manage')
)
const canManage = computed(() => auth.can('performance:manage'))
const canExport = computed(() => auth.can('performance:export'))

type ActiveTab = 'monthly' | 'trends'
const activeTab = ref<ActiveTab>('monthly')
const trendPanelRef = ref<InstanceType<typeof PerformanceTrendPanel> | null>(null)
const scoringDrawerVisible = ref(false)

const loadingList = ref(false)
const loadingDetail = ref(false)
const syncing = ref(false)
const exporting = ref(false)
const finalizing = ref(false)
const togglingVisibility = ref(false)

const cycles = ref<PerformanceCycleListItemDTO[]>([])
const selectedCycleId = ref<number | null>(null)
const detail = ref<PerformanceCycleDetailDTO | null>(null)
const selectedMemberId = ref<number | null>(null)

const commentDrafts = reactive<Record<number, string>>({})
const memberReqSeq = new Map<number, number>()

// Create / Edit drawer
const drawerVisible = ref(false)
const editingCycle = ref<PerformanceCycleDetailDTO | null>(null)

const isDraft = computed(() => detail.value?.status === 'DRAFT')
const canEditCurrent = computed(() => canManage.value && isDraft.value)

const selfWeightPct = computed(() => Math.round((detail.value?.selfWeight ?? 0.4) * 100))
const managerWeightPct = computed(() => Math.round((detail.value?.managerWeight ?? 0.6) * 100))

const selectedMember = computed<PerformanceMemberReviewDTO | null>(() => {
  if (!detail.value || selectedMemberId.value === null) return null
  return detail.value.members.find((m) => m.id === selectedMemberId.value) ?? null
})

const selectedMemberIndex = computed(() => {
  if (!detail.value || !selectedMember.value) return -1
  return detail.value.members.findIndex((m) => m.id === selectedMember.value!.id)
})

const progressPercent = computed(() => {
  if (!detail.value || detail.value.taskCount === 0) return 0
  return Math.round((detail.value.scoredTaskCount / detail.value.taskCount) * 100)
})

const selfReviewNeedTotal = computed(() => {
  if (!detail.value) return 0
  return detail.value.members.filter((m) => m.taskCount > 0 && m.selfReviewStatus !== 'SKIPPED')
    .length
})

const selfReviewSubmittedWithTasks = computed(() => {
  if (!detail.value) return 0
  return detail.value.members.filter((m) => m.taskCount > 0 && m.selfReviewStatus === 'SUBMITTED')
    .length
})

function syncMemberCommentDrafts(c: PerformanceCycleDetailDTO | null) {
  for (const key of Object.keys(commentDrafts)) delete commentDrafts[Number(key)]
  if (!c) return
  for (const m of c.members) {
    commentDrafts[m.id] = m.behaviorComment ?? ''
  }
}

function syncCycleSummaryInList(c: PerformanceCycleDetailDTO) {
  const idx = cycles.value.findIndex((item) => item.id === c.id)
  const summaryItem: PerformanceCycleListItemDTO = {
    id: c.id,
    month: c.month,
    title: c.title,
    status: c.status,
    scoreMax: c.scoreMax,
    selfReviewEnabled: c.selfReviewEnabled,
    selfReviewDeadline: c.selfReviewDeadline,
    selfWeight: c.selfWeight,
    managerWeight: c.managerWeight,
    allowSelfView: c.allowSelfView,
    remark: c.remark,
    sprints: c.sprints,
    memberCount: c.memberCount,
    selfSubmittedCount: c.selfSubmittedCount,
    selfSkippedCount: c.selfSkippedCount,
    taskCount: c.taskCount,
    scoredTaskCount: c.scoredTaskCount,
    teamAvgScore: c.teamAvgScore,
    gradeCounts: c.gradeCounts,
    createdByName: c.createdByName,
    finalizedByName: c.finalizedByName,
    finalizedAt: c.finalizedAt,
    createdAt: c.createdAt,
    updatedAt: c.updatedAt
  }
  if (idx >= 0) {
    cycles.value[idx] = summaryItem
  } else {
    cycles.value = [summaryItem, ...cycles.value].sort((a, b) =>
      b.month.localeCompare(a.month)
    )
  }
}

function applyCycleDetail(next: PerformanceCycleDetailDTO) {
  detail.value = next
  selectedCycleId.value = next.id
  syncMemberCommentDrafts(next)

  if (
    selectedMemberId.value !== null &&
    !next.members.some((m) => m.id === selectedMemberId.value)
  ) {
    selectedMemberId.value = null
    scoringDrawerVisible.value = false
  }

  syncCycleSummaryInList(next)
}

/**
 * 原地增量合并服务端轻量补丁：
 * 保持未改动任务对象引用完全不变，彻底避免整表重绘与抽屉滚动抖动
 */
function applyCyclePatch(
  patch: PerformanceCyclePatchDTO,
  options?: {
    skipTaskIds?: ReadonlySet<number>
    skipMemberMetricIds?: ReadonlySet<number>
  }
) {
  const cur = detail.value
  if (!cur || cur.id !== patch.cycleId) return

  cur.taskCount = patch.taskCount
  cur.scoredTaskCount = patch.scoredTaskCount
  cur.selfSubmittedCount = patch.selfSubmittedCount
  cur.selfSkippedCount = patch.selfSkippedCount
  cur.teamAvgScore = patch.teamAvgScore
  cur.gradeCounts = patch.gradeCounts
  cur.updatedAt = patch.updatedAt
  cur.validation = patch.validation

  const memberById = new Map<number, PerformanceMemberReviewDTO>()
  for (const m of cur.members) memberById.set(m.id, m)

  // 1) 原地更新发生变更的任务细项（仅改动 1..N 个对象，其余 140+ 行零触发）
  const excludedToggledMembers = new Set<number>()
  for (const tp of patch.updatedTasks) {
    if (options?.skipTaskIds?.has(tp.id)) continue
    const member = memberById.get(tp.memberReviewId)
    if (!member) continue
    const task = member.tasks.find((item) => item.id === tp.id)
    if (!task) continue
    const prevExcluded = task.isExcluded
    task.selfScore = tp.selfScore
    task.selfComment = tp.selfComment
    task.selfScoredAt = tp.selfScoredAt
    task.managerScore = tp.managerScore
    task.score = tp.score
    task.comment = tp.comment
    task.isExcluded = tp.isExcluded
    task.excludeReason = tp.excludeReason
    task.scoredById = tp.scoredById
    task.scoredByName = tp.scoredByName
    task.scoredAt = tp.scoredAt
    task.updatedAt = tp.updatedAt
    if (prevExcluded !== tp.isExcluded) {
      excludedToggledMembers.add(member.id)
    }
  }

  // 排除状态变化时，将已排除项沉底对齐服务端排序
  for (const memberId of excludedToggledMembers) {
    const member = memberById.get(memberId)
    if (!member) continue
    member.tasks.sort((a, b) => {
      if (a.isExcluded !== b.isExcluded) return a.isExcluded ? 1 : -1
      return a.id - b.id
    })
  }

  // 2) 原地更新成员摘要与排名（保留每个 member.tasks 引用不变）
  const nextOrder: PerformanceMemberReviewDTO[] = []
  let orderChanged = false
  patch.members.forEach((ms, idx) => {
    const existing = memberById.get(ms.id)
    if (!existing) return

    const skipMetrics = options?.skipMemberMetricIds?.has(ms.id) ?? false
    if (!skipMetrics) {
      existing.taskCount = ms.taskCount
      existing.excludedTaskCount = ms.excludedTaskCount
      existing.scoredTaskCount = ms.scoredTaskCount
      existing.selfScoredTaskCount = ms.selfScoredTaskCount
      existing.selfAvgScore = ms.selfAvgScore
      existing.managerScoredTaskCount = ms.managerScoredTaskCount
      existing.managerAvgScore = ms.managerAvgScore
      existing.doneTaskCount = ms.doneTaskCount
      existing.onTimeTaskCount = ms.onTimeTaskCount
      existing.carriedOutCount = ms.carriedOutCount
      existing.totalScore = ms.totalScore
      existing.avgScore = ms.avgScore
    }

    existing.selfReviewStatus = ms.selfReviewStatus
    existing.selfSubmittedAt = ms.selfSubmittedAt
    existing.selfSummary = ms.selfSummary
    existing.rankNo = ms.rankNo
    existing.isHighest = ms.isHighest
    existing.isLowest = ms.isLowest
    existing.isTiedHighest = ms.isTiedHighest
    existing.isTiedLowest = ms.isTiedLowest
    existing.suggestedGrade = ms.suggestedGrade
    existing.finalGrade = ms.finalGrade
    existing.allowedGrades = ms.allowedGrades
    existing.ruleHint = ms.ruleHint
    if (existing.behaviorComment !== ms.behaviorComment) {
      existing.behaviorComment = ms.behaviorComment
      commentDrafts[ms.id] = ms.behaviorComment ?? ''
    }
    existing.gradedById = ms.gradedById
    existing.gradedByName = ms.gradedByName
    existing.gradedAt = ms.gradedAt

    nextOrder.push(existing)
    if (cur.members[idx]?.id !== ms.id) {
      orderChanged = true
    }
  })

  if (orderChanged && nextOrder.length === cur.members.length) {
    cur.members = nextOrder
  }

  syncCycleSummaryInList(cur)
}

async function loadCycles(preferId?: number) {
  if (!canViewAll.value) return
  loadingList.value = true
  try {
    const list = await performanceApi.listCycles()
    cycles.value = list
    if (list.length === 0) {
      selectedCycleId.value = null
      detail.value = null
      selectedMemberId.value = null
      return
    }
    const targetId =
      preferId && list.some((c) => c.id === preferId)
        ? preferId
        : selectedCycleId.value && list.some((c) => c.id === selectedCycleId.value)
          ? selectedCycleId.value
          : list[0].id
    await loadCycleDetail(targetId)
  } finally {
    loadingList.value = false
  }
}

async function loadCycleDetail(id: number) {
  loadingDetail.value = true
  try {
    const res = await performanceApi.getCycle(id)
    applyCycleDetail(res)
  } finally {
    loadingDetail.value = false
  }
}

function handleCycleChange(id: number) {
  selectedMemberId.value = null
  scoringDrawerVisible.value = false
  void loadCycleDetail(id)
}

function openMemberScoringDrawer(memberId: number) {
  selectedMemberId.value = memberId
  scoringDrawerVisible.value = true
}

function openCreateDrawer() {
  editingCycle.value = null
  drawerVisible.value = true
}

function openEditDrawer() {
  if (!detail.value || !canEditCurrent.value) return
  editingCycle.value = detail.value
  drawerVisible.value = true
}

function handleDrawerSaved(saved: PerformanceCycleDetailDTO) {
  applyCycleDetail(saved)
  if (activeTab.value === 'trends') {
    void trendPanelRef.value?.reload()
  }
}

async function handleSyncTasks() {
  if (!detail.value || !canEditCurrent.value) return
  syncing.value = true
  try {
    const { cycle, syncSummary } = await performanceApi.syncCycle(detail.value.id)
    applyCycleDetail(cycle)
    ElMessage.success(
      `同步完成：新增 ${syncSummary.addedTasks} 项，更新 ${syncSummary.updatedTasks} 项，清理 ${syncSummary.removedTasks} 项`
    )
  } finally {
    syncing.value = false
  }
}

async function handleToggleSelfView(val: string | number | boolean) {
  if (!detail.value || !canManage.value) return
  const nextVal = Boolean(val)
  togglingVisibility.value = true
  try {
    const updated = await performanceApi.updateCycle(detail.value.id, {
      allowSelfView: nextVal
    })
    applyCycleDetail(updated)
    ElMessage.success(
      nextVal ? '已开启：定稿后成员仅可查看本人绩效凭据' : '已关闭：仅管理层可见本次绩效'
    )
  } finally {
    togglingVisibility.value = false
  }
}

async function handleSelfReviewAction(
  member: PerformanceMemberReviewDTO,
  action: SelfReviewActionType
) {
  if (!canEditCurrent.value) return
  const confirmConfig: Record<SelfReviewActionType, { title: string; msg: string; btn: string } | null> = {
    return: {
      title: '退回员工自评',
      msg: `确定退回「${member.userName}」已提交的自评吗？退回后该成员可重新修改并提交自评分（已填写的分数会保留）。`,
      btn: '确认退回'
    },
    skip: {
      title: '跳过该成员自评',
      msg: `确定跳过「${member.userName}」的自评环节吗？跳过后本月该成员任务分将直接按 100% 管理复评分计算。`,
      btn: '确认跳过'
    },
    reopen_self: null
  }

  const cfg = confirmConfig[action]
  if (cfg) {
    try {
      await ElMessageBox.confirm(cfg.msg, cfg.title, {
        type: 'warning',
        confirmButtonText: cfg.btn,
        cancelButtonText: '取消'
      })
    } catch {
      return
    }
  }

  const res = await performanceApi.selfReviewAction(member.id, action)
  applyCyclePatch(res.patch)
  ElMessage.success(res.message)
}

async function handleGradeSelect(member: PerformanceMemberReviewDTO, grade: PerformanceGrade) {
  if (!canEditCurrent.value) return
  if (member.finalGrade === grade) return
  if (!member.allowedGrades.includes(grade)) return

  const prevGrade = member.finalGrade
  const seq = (memberReqSeq.get(member.id) ?? 0) + 1
  memberReqSeq.set(member.id, seq)

  // 0ms 乐观更新，点击定级即时高亮
  member.finalGrade = grade
  try {
    const patch = await performanceApi.updateMemberReview(member.id, {
      finalGrade: grade
    })
    if (memberReqSeq.get(member.id) === seq) {
      applyCyclePatch(patch)
    }
  } catch {
    if (memberReqSeq.get(member.id) === seq) {
      member.finalGrade = prevGrade
    }
  }
}

async function commitBehaviorComment(member: PerformanceMemberReviewDTO) {
  if (!canEditCurrent.value) return
  const nextVal = (commentDrafts[member.id] ?? '').trim() || null
  const prevVal = (member.behaviorComment ?? '').trim() || null
  if (nextVal === prevVal) return

  const seq = (memberReqSeq.get(member.id) ?? 0) + 1
  memberReqSeq.set(member.id, seq)
  member.behaviorComment = nextVal
  try {
    const patch = await performanceApi.updateMemberReview(member.id, {
      behaviorComment: nextVal
    })
    if (memberReqSeq.get(member.id) === seq) {
      applyCyclePatch(patch)
    }
  } catch {
    if (memberReqSeq.get(member.id) === seq) {
      member.behaviorComment = prevVal
      commentDrafts[member.id] = prevVal ?? ''
    }
  }
}

async function handleFinalize() {
  if (!detail.value || !canEditCurrent.value) return
  if (!detail.value.validation.canFinalize) {
    ElMessage.warning(detail.value.validation.errors[0] || '尚不满足定稿归档条件')
    return
  }

  const c = detail.value
  const highestA = c.members.filter((m) => m.finalGrade === 'A').map((m) => m.userName)
  const lowestC = c.members.filter((m) => m.finalGrade === 'C').map((m) => m.userName)
  const summaryLine = `A 档：${highestA.length > 0 ? highestA.join('、') : '无'} ｜ C 档：${lowestC.length > 0 ? lowestC.join('、') : '无'}`

  try {
    await ElMessageBox.confirm(
      `确定将「${c.title}」定稿归档吗？归档后任务快照、自评与复评分数、最终等级将被锁定（${c.allowSelfView ? '普通研发可查看本人双评绩效凭据' : '当前未开放成员查看'}）。\n\n${summaryLine}`,
      '确认定稿归档',
      {
        type: 'warning',
        confirmButtonText: '确认定稿归档',
        cancelButtonText: '再检查一下'
      }
    )
  } catch {
    return
  }

  finalizing.value = true
  try {
    const res = await performanceApi.finalizeCycle(c.id)
    applyCycleDetail(res.cycle)
    ElMessage.success(res.message)
  } finally {
    finalizing.value = false
  }
}

async function handleReopen() {
  if (!detail.value || !canManage.value || detail.value.status !== 'FINALIZED') return
  try {
    const { value } = await ElMessageBox.prompt(
      '解封后该月绩效将恢复为「打分中」草稿态，可重新调整复评分与定级，解封原因将自动记入审计备注。',
      '解封重评',
      {
        inputPlaceholder: '请输入解封重评原因（必填）',
        confirmButtonText: '确认解封',
        cancelButtonText: '取消',
        inputValidator: (v) => (v && v.trim().length >= 2 ? true : '请填写至少 2 个字的解封原因')
      }
    )
    const res = await performanceApi.reopenCycle(detail.value.id, value.trim())
    applyCycleDetail(res.cycle)
    ElMessage.success(res.message)
  } catch {
    // cancelled
  }
}

async function handleDeleteCycle() {
  if (!detail.value || !canEditCurrent.value) return
  try {
    await ElMessageBox.confirm(
      `确定删除「${detail.value.title}」草稿吗？删除后该月已录入的自评与复评记录将被清除，且不会影响原迭代任务。`,
      '删除草稿考核',
      {
        type: 'warning',
        confirmButtonText: '确认删除',
        confirmButtonClass: 'el-button--danger',
        cancelButtonText: '取消'
      }
    )
  } catch {
    return
  }

  const deletedId = detail.value.id
  const res = await performanceApi.deleteCycle(deletedId)
  ElMessage.success(res.message)
  cycles.value = cycles.value.filter((c) => c.id !== deletedId)
  selectedCycleId.value = null
  detail.value = null
  selectedMemberId.value = null
  if (cycles.value.length > 0) {
    await loadCycleDetail(cycles.value[0].id)
  }
}

async function handleExportExcel() {
  if (!detail.value || !canExport.value) return
  exporting.value = true
  try {
    await performanceApi.exportExcel(detail.value.id, detail.value.month)
    ElMessage.success('已导出月度绩效汇总 Excel')
  } finally {
    exporting.value = false
  }
}

async function handleCopyMemberMarkdown(member: PerformanceMemberReviewDTO) {
  if (!detail.value) return
  const res = await performanceApi.getMemberMarkdown(detail.value.id, member.id)
  await copyText(res.markdown)
  ElMessage.success(`已复制 ${member.userName} 的绩效凭据单`)
}

function goPrevMember() {
  if (!detail.value || selectedMemberIndex.value <= 0) return
  selectedMemberId.value = detail.value.members[selectedMemberIndex.value - 1].id
}

function goNextMember() {
  if (!detail.value || selectedMemberIndex.value < 0) return
  const next = detail.value.members[selectedMemberIndex.value + 1]
  if (next) selectedMemberId.value = next.id
}

function formatOnTimeRate(m: PerformanceMemberReviewDTO): string {
  if (m.taskCount === 0) return '—'
  return `${Math.round((m.onTimeTaskCount / m.taskCount) * 100)}%`
}

function getSelfStatusBadge(m: PerformanceMemberReviewDTO): {
  label: string
  cls: string
  tooltip: string
} {
  if (m.taskCount === 0) {
    return { label: '无任务', cls: 'is-muted', tooltip: '本月无计分任务' }
  }
  if (m.selfReviewStatus === 'SUBMITTED') {
    return {
      label: '已提交',
      cls: 'is-submitted',
      tooltip: m.selfSubmittedAt
        ? `提交于 ${dayjs(m.selfSubmittedAt).format('MM-DD HH:mm')}`
        : '已完成自评并提交'
    }
  }
  if (m.selfReviewStatus === 'SKIPPED') {
    return {
      label: '已跳过',
      cls: 'is-skipped',
      tooltip: '管理员已跳过自评，按 100% 管理复评分计算'
    }
  }
  if (m.selfScoredTaskCount > 0) {
    return {
      label: `自评中 ${m.selfScoredTaskCount}/${m.taskCount}`,
      cls: 'is-progress',
      tooltip: `已自评 ${m.selfScoredTaskCount}/${m.taskCount} 项，尚未正式提交`
    }
  }
  return {
    label: '待自评',
    cls: 'is-pending',
    tooltip: '等待研发成员填写并提交自评'
  }
}

function getScoreDivergence(m: PerformanceMemberReviewDTO): number | null {
  if (
    !detail.value?.selfReviewEnabled ||
    m.selfReviewStatus === 'SKIPPED' ||
    m.selfAvgScore === null ||
    m.managerAvgScore === null
  ) {
    return null
  }
  const diff = Number((m.selfAvgScore - m.managerAvgScore).toFixed(2))
  return diff >= SELF_SCORE_DIVERGENCE_WARN ? diff : null
}

function handleReloadRequested() {
  if (detail.value) {
    void loadCycleDetail(detail.value.id)
  }
}

watch(activeTab, (tab) => {
  if (tab === 'trends') {
    void trendPanelRef.value?.reload()
  }
})

onMounted(() => {
  if (canViewAll.value) {
    void loadCycles()
  }
})
</script>

<template>
  <PerformanceSelfView v-if="!canViewAll" />

  <div v-else class="perf-page">
    <!-- 顶部固定通栏 Header -->
    <header class="perf-header">
      <div class="flex flex-wrap items-center justify-between gap-3">
        <div>
          <div class="flex items-center gap-2.5 flex-wrap">
            <h1 class="text-lg font-bold m-0 text-slate-900">绩效考核</h1>
            <span class="role-badge">
              10 分制 ·
              <template v-if="!detail || detail.selfReviewEnabled">
                {{ selfWeightPct }}%自评 + {{ managerWeightPct }}%管理
              </template>
              <template v-else>100%管理评分</template>
              · 最高可评 A · 最低必为 C
            </span>
            <span class="pm-kicker">PERFORMANCE REVIEW</span>
            <div class="mode-tabs">
              <button
                type="button"
                class="mode-tab"
                :class="{ 'is-active': activeTab === 'monthly' }"
                @click="activeTab = 'monthly'"
              >
                <el-icon :size="13"><Trophy /></el-icon>
                <span>月度打分</span>
              </button>
              <button
                type="button"
                class="mode-tab"
                :class="{ 'is-active': activeTab === 'trends' }"
                @click="activeTab = 'trends'"
              >
                <el-icon :size="13"><TrendCharts /></el-icon>
                <span>历史趋势</span>
              </button>
            </div>
          </div>
          <p class="text-xs text-slate-500 mt-1 mb-0">
            创建月度考核后研发可对本人任务细项进行自评提交，管理员再完成二次复评并按权重加权得出最终均分与绩效凭据
          </p>
        </div>

        <div v-if="activeTab === 'monthly'" class="flex items-center gap-2 flex-wrap">
          <el-select
            v-if="cycles.length > 0"
            v-model="selectedCycleId"
            size="small"
            style="width: 196px"
            placeholder="选择考核月份"
            @change="handleCycleChange"
          >
            <el-option
              v-for="c in cycles"
              :key="c.id"
              :label="`${c.month} · ${c.status === 'FINALIZED' ? '已归档' : '打分中'}`"
              :value="c.id"
            >
              <div class="cycle-option">
                <span class="font-mono-code font-semibold">{{ c.month }}</span>
                <span
                  class="opt-status"
                  :class="c.status === 'FINALIZED' ? 'is-finalized' : 'is-draft'"
                >
                  {{ c.status === 'FINALIZED' ? '已归档' : '打分中' }}
                </span>
              </div>
            </el-option>
          </el-select>

          <el-button
            v-if="detail && canEditCurrent"
            size="small"
            :icon="Setting"
            @click="openEditDrawer"
          >
            考核配置
          </el-button>

          <el-tooltip
            v-if="detail && canEditCurrent"
            content="增量拉取关联双周迭代最新任务与交付状态，已填自评分与复评分保留不变"
            placement="bottom"
          >
            <el-button size="small" :icon="Refresh" :loading="syncing" @click="handleSyncTasks">
              同步任务
            </el-button>
          </el-tooltip>

          <el-button
            v-if="detail && canExport"
            size="small"
            :icon="Download"
            :loading="exporting"
            @click="handleExportExcel"
          >
            导出 Excel
          </el-button>

          <el-button
            v-if="detail && canEditCurrent"
            size="small"
            type="success"
            :icon="Check"
            :loading="finalizing"
            :disabled="!detail.validation.canFinalize"
            @click="handleFinalize"
          >
            定稿归档
          </el-button>

          <el-button
            v-if="detail && canManage && detail.status === 'FINALIZED'"
            size="small"
            type="warning"
            plain
            :icon="Unlock"
            @click="handleReopen"
          >
            解封重评
          </el-button>

          <el-button
            v-if="detail && canEditCurrent"
            size="small"
            type="danger"
            plain
            :icon="Delete"
            @click="handleDeleteCycle"
          >
            删除草稿
          </el-button>

          <el-button
            v-if="canManage"
            size="small"
            type="primary"
            :icon="Plus"
            @click="openCreateDrawer"
          >
            新建月度考核
          </el-button>
        </div>
      </div>

      <!-- 聚合指标条 -->
      <div v-if="activeTab === 'monthly' && detail" class="summary-strip">
        <span
          class="pm-pill compact-pill font-semibold"
          :style="
            detail.status === 'FINALIZED'
              ? { color: '#15803d', backgroundColor: '#f0fdf4', borderColor: '#86efac' }
              : { color: '#1d4ed8', backgroundColor: '#eff6ff', borderColor: '#bfdbfe' }
          "
        >
          <el-icon :size="11">
            <Lock v-if="detail.status === 'FINALIZED'" />
            <Unlock v-else />
          </el-icon>
          {{ detail.status === 'FINALIZED' ? '已定稿归档' : '打分中' }}
        </span>

        <span
          v-for="sp in detail.sprints"
          :key="sp.id"
          class="sprint-meta-chip"
          :title="`${sp.startDate} ~ ${sp.endDate}`"
        >
          <span>{{ sp.sprintName }}</span>
          <span
            v-if="sp.currentStatus"
            class="sprint-dot"
            :style="{ backgroundColor: getSprintStatusMeta(sp.currentStatus).dotColor }"
          />
        </span>

        <div class="sum-sep" />

        <div class="sum-chip">
          <span class="sum-label">参评</span>
          <span class="sum-val font-mono-code text-slate-900">{{ detail.memberCount }}</span>
          <span class="sum-label">人</span>
        </div>

        <div v-if="detail.selfReviewEnabled" class="sum-chip">
          <span class="sum-label">自评</span>
          <span
            class="self-sum-pill font-mono-code"
            :class="
              selfReviewNeedTotal > 0 && selfReviewSubmittedWithTasks === selfReviewNeedTotal
                ? 'is-all-done'
                : 'is-waiting'
            "
          >
            {{ selfReviewSubmittedWithTasks }}/{{ selfReviewNeedTotal }} 已提交
            <template v-if="detail.selfSkippedCount > 0"> · 跳过{{ detail.selfSkippedCount }}</template>
          </span>
          <span v-if="detail.selfReviewDeadline" class="sum-sub font-mono-code">
            截止 {{ detail.selfReviewDeadline }}
          </span>
        </div>

        <div class="sum-chip">
          <span class="sum-label">团队均分</span>
          <span class="sum-val font-mono-code text-blue-600">
            {{ detail.teamAvgScore !== null ? detail.teamAvgScore.toFixed(2) : '—' }}
          </span>
          <span class="sum-sub font-mono-code">/ {{ detail.scoreMax }}</span>
        </div>

        <div class="sum-chip">
          <span class="sum-label">等级</span>
          <span class="dist-chip is-a font-mono-code">A {{ detail.gradeCounts.A }}</span>
          <span class="dist-chip is-b font-mono-code">B {{ detail.gradeCounts.B }}</span>
          <span class="dist-chip is-c font-mono-code">C {{ detail.gradeCounts.C }}</span>
        </div>

        <div class="sum-sep" />

        <div class="sum-chip" title="普通研发仅可查看本人已定稿绩效，严禁查看他人">
          <span class="sum-label">定稿可见</span>
          <el-switch
            v-if="canManage"
            :model-value="detail.allowSelfView"
            :loading="togglingVisibility"
            size="small"
            @change="handleToggleSelfView"
          />
          <span v-else class="text-xs font-medium text-slate-700">
            {{ detail.allowSelfView ? '已开启' : '仅管理' }}
          </span>
        </div>

        <span v-if="detail.finalizedAt" class="text-xs text-slate-400 font-mono-code">
          定稿于 {{ dayjs(detail.finalizedAt).format('MM-DD HH:mm') }}
        </span>

        <div class="sum-progress">
          <span class="text-xs text-slate-500">双评进度</span>
          <div class="sum-bar">
            <div
              class="sum-bar-fill"
              :class="{ 'is-complete': progressPercent === 100 && detail.taskCount > 0 }"
              :style="{ width: `${progressPercent}%` }"
            />
          </div>
          <span class="text-xs font-bold font-mono-code text-slate-800">
            {{ detail.scoredTaskCount }}/{{ detail.taskCount }} ({{ progressPercent }}%)
          </span>
        </div>
      </div>
    </header>

    <!-- 主内容独立滚动区 -->
    <div class="perf-body">
      <PerformanceTrendPanel v-if="activeTab === 'trends'" ref="trendPanelRef" />

      <template v-else>
        <div v-if="loadingList && !detail" class="pm-card p-6">
          <el-skeleton animated :rows="6" />
        </div>

        <div v-else-if="!detail" class="pm-card empty-hero">
          <div class="empty-icon-wrap">
            <el-icon :size="26"><Trophy /></el-icon>
          </div>
          <h2 class="empty-title">暂无月度绩效考核记录</h2>
          <p class="empty-desc">
            点击右上角「新建月度考核」，默认选中上个月并自动匹配该月双周迭代与非管理研发成员，支持员工自评与管理复评双轨打分。
          </p>
          <el-button v-if="canManage" type="primary" size="small" :icon="Plus" @click="openCreateDrawer">
            新建月度考核
          </el-button>
        </div>

        <div v-else v-loading="loadingDetail" class="cycle-workspace">
          <!-- 提醒与定稿校验条 -->
          <div v-if="detail.unassignedTaskCount > 0 && isDraft" class="notice-banner is-warning">
            <el-icon><WarningFilled /></el-icon>
            <span>
              关联迭代中仍有 <strong>{{ detail.unassignedTaskCount }}</strong> 条未指派负责人的需求未纳入考核，建议在「双周迭代」分配负责人后点击「同步任务」。
            </span>
          </div>

          <div
            v-if="isDraft && canManage && detail.validation.errors.length > 0"
            class="notice-banner is-info"
          >
            <el-icon><WarningFilled /></el-icon>
            <span>
              <strong>定稿前待完成：</strong>{{ detail.validation.errors.join('；') }}
            </span>
          </div>

          <div
            v-else-if="isDraft && canManage && detail.validation.canFinalize"
            class="notice-banner is-success"
          >
            <el-icon><Check /></el-icon>
            <span>
              全部计分任务已完成双评打分且等级符合规则，可点击右上角「定稿归档」锁定本月绩效凭据。
            </span>
          </div>

          <!-- 团队月度排名与定级总览表 -->
          <section class="pm-card ranking-card">
            <div class="section-head">
              <div class="flex items-center gap-2 flex-wrap">
                <h3 class="section-title">{{ detail.title }} · 团队排名与定级</h3>
                <span class="text-xs text-slate-400">
                  点击任意研发成员行打开右侧任务细项{{ detail.selfReviewEnabled ? '自评对比与复评' : '打分' }}抽屉
                </span>
              </div>
              <span v-if="detail.selfReviewEnabled" class="formula-pill font-mono-code">
                最终分 = 自评 × {{ selfWeightPct }}% + 管理 × {{ managerWeightPct }}%
              </span>
            </div>

            <div class="table-wrap">
              <table class="pm-grid-table ranking-grid-table">
                <thead>
                  <tr>
                    <th style="width: 56px; text-align: center">排名</th>
                    <th style="width: 106px">研发成员</th>
                    <th style="width: 118px; text-align: center">任务（完/转）</th>
                    <th style="width: 68px; text-align: center">按期率</th>
                    <template v-if="detail.selfReviewEnabled">
                      <th style="width: 108px; text-align: center">自评状态</th>
                      <th style="width: 82px; text-align: right">自评均分</th>
                      <th style="width: 96px; text-align: right">管理均分</th>
                    </template>
                    <template v-else>
                      <th style="width: 88px; text-align: center">评分进度</th>
                      <th style="width: 80px; text-align: right">任务总分</th>
                    </template>
                    <th style="width: 108px; text-align: right">最终均分</th>
                    <th style="width: 156px">规则提示</th>
                    <th style="width: 112px; text-align: center">最终等级</th>
                    <th>平时表现与定级评语</th>
                    <th style="width: 122px; text-align: center">操作</th>
                  </tr>
                </thead>
                <tbody>
                  <tr
                    v-for="m in detail.members"
                    :key="m.id"
                    class="pm-grid-row ranking-row"
                    :class="{
                      'is-selected': scoringDrawerVisible && selectedMember?.id === m.id,
                      'is-highest': m.isHighest && m.taskCount > 0,
                      'is-lowest': m.isLowest && m.taskCount > 0
                    }"
                    @click="openMemberScoringDrawer(m.id)"
                  >
                    <td class="pm-grid-cell" style="text-align: center">
                      <span
                        v-if="m.rankNo !== null"
                        class="rank-badge font-mono-code"
                        :class="{
                          'rank-1': m.rankNo === 1,
                          'rank-last': m.isLowest && !m.isHighest
                        }"
                      >
                        #{{ m.rankNo }}
                      </span>
                      <span v-else class="text-slate-300">—</span>
                    </td>

                    <td class="pm-grid-cell">
                      <div class="member-cell">
                        <span class="mini-avatar">{{ m.userName.slice(0, 1) }}</span>
                        <span class="font-semibold text-slate-800">{{ m.userName }}</span>
                      </div>
                    </td>

                    <td class="pm-grid-cell font-mono-code" style="text-align: center">
                      <strong class="text-slate-900">{{ m.taskCount }}</strong>
                      <span class="text-xs text-slate-400 ml-1">
                        ({{ m.doneTaskCount }}完<template v-if="m.carriedOutCount > 0">/<span class="text-red-600 font-semibold">{{ m.carriedOutCount }}转</span></template>)
                      </span>
                    </td>

                    <td class="pm-grid-cell font-mono-code text-slate-600" style="text-align: center">
                      {{ formatOnTimeRate(m) }}
                    </td>

                    <template v-if="detail.selfReviewEnabled">
                      <td class="pm-grid-cell" style="text-align: center">
                        <span
                          class="self-status-chip font-mono-code"
                          :class="getSelfStatusBadge(m).cls"
                          :title="getSelfStatusBadge(m).tooltip"
                        >
                          {{ getSelfStatusBadge(m).label }}
                        </span>
                      </td>

                      <td class="pm-grid-cell font-mono-code" style="text-align: right">
                        <span
                          v-if="m.selfReviewStatus === 'SKIPPED'"
                          class="text-xs text-slate-400"
                        >
                          已跳过
                        </span>
                        <span
                          v-else-if="m.selfAvgScore !== null"
                          class="sub-score-num text-sky-700"
                        >
                          {{ m.selfAvgScore.toFixed(2) }}
                        </span>
                        <span v-else class="text-slate-300">—</span>
                      </td>

                      <td class="pm-grid-cell font-mono-code" style="text-align: right">
                        <div class="mgr-score-cell">
                          <span
                            v-if="m.managerAvgScore !== null"
                            class="sub-score-num text-slate-800"
                          >
                            {{ m.managerAvgScore.toFixed(2) }}
                          </span>
                          <span v-else class="text-slate-300">—</span>
                          <span
                            v-if="m.taskCount > 0 && m.managerScoredTaskCount < m.taskCount"
                            class="mgr-progress-mini"
                            :title="`管理复评进度：${m.managerScoredTaskCount}/${m.taskCount}`"
                          >
                            {{ m.managerScoredTaskCount }}/{{ m.taskCount }}
                          </span>
                        </div>
                      </td>
                    </template>

                    <template v-else>
                      <td class="pm-grid-cell font-mono-code" style="text-align: center">
                        <span
                          class="progress-chip"
                          :class="
                            m.taskCount > 0 && m.scoredTaskCount === m.taskCount
                              ? 'is-done'
                              : 'is-pending'
                          "
                        >
                          {{ m.scoredTaskCount }}/{{ m.taskCount }}
                        </span>
                      </td>

                      <td class="pm-grid-cell font-mono-code text-slate-700" style="text-align: right">
                        {{ m.totalScore.toFixed(2) }}
                      </td>
                    </template>

                    <td class="pm-grid-cell font-mono-code" style="text-align: right">
                      <div class="final-score-cell">
                        <span
                          v-if="getScoreDivergence(m) !== null"
                          class="divergence-warn-wrap"
                          :title="`自评均分高于管理复评 ${getScoreDivergence(m)!.toFixed(2)} 分，建议重点复核沟通`"
                        >
                          <el-icon class="divergence-warn-icon"><WarningFilled /></el-icon>
                        </span>
                        <span v-if="m.avgScore !== null" class="avg-score-num">
                          {{ m.avgScore.toFixed(2) }}
                        </span>
                        <span v-else class="text-slate-300">—</span>
                      </div>
                    </td>

                    <td class="pm-grid-cell">
                      <span
                        class="rule-badge"
                        :class="{
                          'is-highest': m.isHighest && m.taskCount > 0,
                          'is-lowest': m.isLowest && m.taskCount > 0
                        }"
                      >
                        {{ m.ruleHint }}
                      </span>
                    </td>

                    <td class="pm-grid-cell" style="text-align: center" @click.stop>
                      <div
                        v-if="canEditCurrent && m.allowedGrades.length > 1"
                        class="grade-switcher"
                      >
                        <button
                          v-for="g in m.allowedGrades"
                          :key="g"
                          type="button"
                          class="grade-btn"
                          :class="[`is-${g.toLowerCase()}`, { 'is-active': m.finalGrade === g }]"
                          @click="handleGradeSelect(m, g)"
                        >
                          {{ g }}
                        </button>
                      </div>
                      <span
                        v-else-if="m.finalGrade"
                        class="pm-pill compact-pill font-bold"
                        :style="{
                          color: getPerformanceGradeMeta(m.finalGrade)!.color,
                          backgroundColor: getPerformanceGradeMeta(m.finalGrade)!.bgColor,
                          borderColor: getPerformanceGradeMeta(m.finalGrade)!.borderColor
                        }"
                        :title="m.ruleHint"
                      >
                        <span>{{ m.finalGrade }}</span>
                        <el-icon v-if="m.isLowest && !m.isTiedLowest && m.finalGrade === 'C'" :size="11">
                          <Lock />
                        </el-icon>
                      </span>
                      <span v-else class="text-slate-300">—</span>
                    </td>

                    <td class="pm-grid-cell" @click.stop>
                      <input
                        v-if="canEditCurrent"
                        v-model="commentDrafts[m.id]"
                        type="text"
                        class="behavior-input"
                        :placeholder="
                          m.isHighest
                            ? '结合平时表现说明是否评 A...'
                            : m.isLowest
                              ? '记录改进建议或并列裁决说明...'
                              : '平时表现评语（可选）'
                        "
                        maxlength="500"
                        @blur="commitBehaviorComment(m)"
                        @keydown.enter="($event.target as HTMLInputElement).blur()"
                      />
                      <span v-else class="text-xs text-slate-600">{{ m.behaviorComment || '—' }}</span>
                    </td>

                    <td class="pm-grid-cell" style="text-align: center" @click.stop>
                      <div class="inline-flex items-center gap-1.5">
                        <el-button
                          size="small"
                          link
                          type="primary"
                          @click="openMemberScoringDrawer(m.id)"
                        >
                          {{ canEditCurrent ? (detail.selfReviewEnabled ? '复评' : '打分') : '明细' }}
                        </el-button>

                        <el-button
                          size="small"
                          link
                          :icon="CopyDocument"
                          title="复制个人绩效凭据（Markdown）"
                          @click="handleCopyMemberMarkdown(m)"
                        />

                        <el-dropdown
                          v-if="canEditCurrent && detail.selfReviewEnabled && m.taskCount > 0"
                          trigger="click"
                          @command="(cmd: SelfReviewActionType) => handleSelfReviewAction(m, cmd)"
                        >
                          <el-button
                            size="small"
                            link
                            :icon="MoreFilled"
                            title="自评状态操作"
                          />
                          <template #dropdown>
                            <el-dropdown-menu>
                              <el-dropdown-item
                                v-if="m.selfReviewStatus === 'SUBMITTED'"
                                command="return"
                              >
                                退回自评（解锁重填）
                              </el-dropdown-item>
                              <el-dropdown-item
                                v-if="m.selfReviewStatus !== 'SKIPPED'"
                                command="skip"
                              >
                                跳过自评（按100%管理分）
                              </el-dropdown-item>
                              <el-dropdown-item
                                v-if="m.selfReviewStatus === 'SKIPPED'"
                                command="reopen_self"
                              >
                                恢复自评环节
                              </el-dropdown-item>
                            </el-dropdown-menu>
                          </template>
                        </el-dropdown>
                      </div>
                    </td>
                  </tr>
                </tbody>
              </table>
            </div>
          </section>

          <!-- 月度备注 / 解封审计留痕 -->
          <div v-if="detail.remark" class="pm-card remark-card">
            <div class="remark-title">月度备注与操作留痕</div>
            <pre class="remark-body">{{ detail.remark }}</pre>
          </div>
        </div>
      </template>
    </div>

    <!-- 研发成员任务细项打分抽屉 -->
    <PerformanceTaskScoringTable
      v-if="detail"
      v-model="scoringDrawerVisible"
      :cycle="detail"
      :member="selectedMember"
      :can-manage="canManage"
      :has-prev-member="selectedMemberIndex > 0"
      :has-next-member="selectedMemberIndex >= 0 && selectedMemberIndex < detail.members.length - 1"
      @patched="applyCyclePatch"
      @reload-requested="handleReloadRequested"
      @prev-member="goPrevMember"
      @next-member="goNextMember"
    />

    <PerformanceCycleModal
      v-model="drawerVisible"
      :editing-cycle="editingCycle"
      @saved="handleDrawerSaved"
    />
  </div>
</template>

<style scoped>
.perf-page {
  height: 100%;
  display: flex;
  flex-direction: column;
  overflow: hidden;
}

.perf-header {
  padding: 12px 20px 10px;
  background: var(--surface-card);
  border-bottom: 1px solid var(--border-subtle);
  display: flex;
  flex-direction: column;
  gap: 8px;
  flex-shrink: 0;
}

.role-badge {
  font-size: 11px;
  font-weight: 600;
  padding: 2px 8px;
  border-radius: 999px;
  background: var(--surface-track);
  color: var(--text-secondary);
  border: 1px solid var(--border-subtle);
}

.mode-tabs {
  display: inline-flex;
  background: var(--surface-sidebar);
  border: 1px solid var(--border-subtle);
  border-radius: 7px;
  padding: 2px;
  gap: 2px;
}

.mode-tab {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  border: none;
  background: transparent;
  color: var(--text-secondary);
  font-size: 11.5px;
  font-weight: 600;
  padding: 2px 9px;
  border-radius: 5px;
  cursor: pointer;
  transition: all 120ms ease;
}

.mode-tab.is-active {
  background: var(--surface-card);
  color: var(--brand-primary);
  box-shadow: 0 1px 2px oklch(0.2 0.02 255 / 0.08);
}

.summary-strip {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px 10px;
}

.sprint-meta-chip {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  font-size: 11.5px;
  font-weight: 600;
  color: var(--text-secondary);
  background: var(--surface-canvas);
  border: 1px solid var(--border-subtle);
  padding: 1px 8px;
  border-radius: 6px;
}

.sprint-dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
}

.sum-sep {
  width: 1px;
  height: 14px;
  background: var(--border-default);
}

.sum-chip {
  display: inline-flex;
  align-items: center;
  gap: 5px;
}

.sum-label {
  font-size: 12px;
  color: var(--text-muted);
}

.sum-val {
  font-size: 14.5px;
  font-weight: 700;
}

.sum-sub {
  font-size: 11px;
  color: var(--text-muted);
}

.self-sum-pill {
  font-size: 11px;
  font-weight: 700;
  padding: 1px 7px;
  border-radius: 999px;
  line-height: 18px;
}

.self-sum-pill.is-all-done {
  color: var(--status-success-fg);
  background: var(--status-success-bg);
  border: 1px solid var(--status-success-border);
}

.self-sum-pill.is-waiting {
  color: var(--status-info-fg);
  background: var(--status-info-bg);
  border: 1px solid var(--status-info-border);
}

.dist-chip {
  font-size: 11px;
  font-weight: 700;
  padding: 0 6px;
  border-radius: 4px;
  line-height: 19px;
}

.dist-chip.is-a {
  color: var(--status-success-fg);
  background: var(--status-success-bg);
  border: 1px solid var(--status-success-border);
}

.dist-chip.is-b {
  color: var(--status-info-fg);
  background: var(--status-info-bg);
  border: 1px solid var(--status-info-border);
}

.dist-chip.is-c {
  color: var(--status-danger-fg);
  background: var(--status-danger-bg);
  border: 1px solid var(--status-danger-border);
}

.sum-progress {
  margin-left: auto;
  display: inline-flex;
  align-items: center;
  gap: 8px;
}

.sum-bar {
  width: 96px;
  height: 6px;
  border-radius: 999px;
  background: var(--surface-track);
  overflow: hidden;
}

.sum-bar-fill {
  height: 100%;
  border-radius: 999px;
  background: var(--brand-primary);
  transition: width 220ms ease;
}

.sum-bar-fill.is-complete {
  background: #16a34a;
}

.perf-body {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  padding: 14px 20px 28px;
  display: flex;
  flex-direction: column;
  gap: 14px;
}

.cycle-workspace {
  display: flex;
  flex-direction: column;
  gap: 14px;
}

.cycle-option {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.opt-status {
  font-size: 11px;
  padding: 0 6px;
  border-radius: 4px;
}

.opt-status.is-finalized {
  background: var(--status-success-bg);
  color: var(--status-success-fg);
}

.opt-status.is-draft {
  background: var(--status-info-bg);
  color: var(--status-info-fg);
}

.empty-hero {
  padding: 56px 24px;
  text-align: center;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 8px;
}

.empty-icon-wrap {
  width: 50px;
  height: 50px;
  border-radius: 12px;
  background: var(--brand-soft);
  color: var(--brand-primary);
  display: grid;
  place-items: center;
}

.empty-title {
  margin: 4px 0 0;
  font-size: 15px;
  font-weight: 700;
  color: var(--text-primary);
}

.empty-desc {
  margin: 0 0 8px;
  max-width: 520px;
  font-size: 12.5px;
  color: var(--text-muted);
  line-height: 1.6;
}

.notice-banner {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 8px 12px;
  border-radius: 8px;
  font-size: 12px;
  line-height: 1.5;
  flex-shrink: 0;
}

.notice-banner.is-warning {
  background: var(--status-warning-bg);
  border: 1px solid var(--status-warning-border);
  color: var(--status-warning-fg);
}

.notice-banner.is-info {
  background: var(--status-info-bg);
  border: 1px solid var(--status-info-border);
  color: var(--status-info-fg);
}

.notice-banner.is-success {
  background: var(--status-success-bg);
  border: 1px solid var(--status-success-border);
  color: var(--status-success-fg);
}

.ranking-card {
  overflow: hidden;
  flex-shrink: 0;
}

.section-head {
  padding: 10px 16px;
  border-bottom: 1px solid var(--border-subtle);
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  flex-wrap: wrap;
}

.section-title {
  margin: 0;
  font-size: 13.5px;
  font-weight: 700;
  color: var(--text-primary);
}

.formula-pill {
  font-size: 11px;
  font-weight: 600;
  color: var(--status-info-fg);
  background: var(--status-info-bg);
  border: 1px solid var(--status-info-border);
  padding: 1px 8px;
  border-radius: 999px;
}

.table-wrap {
  overflow-x: auto;
}

.ranking-grid-table {
  table-layout: auto;
}

.ranking-row {
  cursor: pointer;
}

.ranking-row.is-selected td:first-child {
  box-shadow: inset 3px 0 0 var(--brand-primary);
}

.rank-badge {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 28px;
  height: 20px;
  padding: 0 5px;
  border-radius: 5px;
  font-size: 11px;
  font-weight: 700;
  background: var(--surface-hover);
  color: var(--text-secondary);
}

.rank-badge.rank-1 {
  background: var(--status-warning-bg);
  color: var(--status-warning-fg);
  border: 1px solid var(--status-warning-border);
}

.rank-badge.rank-last {
  background: var(--status-danger-bg);
  color: var(--status-danger-fg);
  border: 1px solid var(--status-danger-border);
}

.member-cell {
  display: flex;
  align-items: center;
  gap: 7px;
  white-space: nowrap;
}

.mini-avatar {
  width: 22px;
  height: 22px;
  border-radius: 6px;
  background: var(--brand-soft);
  color: var(--text-primary);
  font-size: 11px;
  font-weight: 700;
  display: grid;
  place-items: center;
  flex-shrink: 0;
}

.ranking-row.is-selected .mini-avatar {
  background: var(--brand-primary);
  color: #fff;
}

.self-status-chip {
  display: inline-block;
  font-size: 11px;
  font-weight: 600;
  padding: 1px 8px;
  border-radius: 999px;
  line-height: 18px;
  white-space: nowrap;
}

.self-status-chip.is-submitted {
  color: var(--status-success-fg);
  background: var(--status-success-bg);
  border: 1px solid var(--status-success-border);
}

.self-status-chip.is-progress {
  color: var(--status-info-fg);
  background: var(--status-info-bg);
  border: 1px solid var(--status-info-border);
}

.self-status-chip.is-pending {
  color: var(--status-warning-fg);
  background: var(--status-warning-bg);
  border: 1px solid var(--status-warning-border);
}

.self-status-chip.is-skipped,
.self-status-chip.is-muted {
  color: var(--text-muted);
  background: var(--surface-canvas);
  border: 1px solid var(--border-subtle);
}

.sub-score-num {
  font-size: 13px;
  font-weight: 700;
}

.mgr-score-cell {
  display: inline-flex;
  align-items: baseline;
  justify-content: flex-end;
  gap: 4px;
}

.mgr-progress-mini {
  font-size: 10.5px;
  color: var(--status-warning-fg);
  background: var(--status-warning-bg);
  padding: 0 4px;
  border-radius: 4px;
}

.final-score-cell {
  display: inline-flex;
  align-items: center;
  justify-content: flex-end;
  gap: 4px;
}

.divergence-warn-wrap {
  display: inline-flex;
  align-items: center;
}

.divergence-warn-icon {
  color: #d97706;
  font-size: 13px;
}

.progress-chip {
  display: inline-block;
  font-size: 11px;
  font-weight: 600;
  padding: 0 7px;
  border-radius: 999px;
  line-height: 19px;
}

.progress-chip.is-done {
  color: var(--status-success-fg);
  background: var(--status-success-bg);
}

.progress-chip.is-pending {
  color: var(--status-warning-fg);
  background: var(--status-warning-bg);
}

.avg-score-num {
  font-size: 14.5px;
  font-weight: 800;
  color: var(--text-primary);
}

.ranking-row.is-highest .avg-score-num {
  color: var(--status-success-fg);
}

.ranking-row.is-lowest .avg-score-num {
  color: var(--status-danger-fg);
}

.rule-badge {
  display: inline-block;
  font-size: 11px;
  color: var(--text-secondary);
  background: var(--surface-canvas);
  border: 1px solid var(--border-subtle);
  padding: 1px 7px;
  border-radius: 5px;
  white-space: nowrap;
}

.rule-badge.is-highest {
  color: var(--status-success-fg);
  background: var(--status-success-bg);
  border-color: var(--status-success-border);
  font-weight: 600;
}

.rule-badge.is-lowest {
  color: var(--status-danger-fg);
  background: var(--status-danger-bg);
  border-color: var(--status-danger-border);
  font-weight: 600;
}

.grade-switcher {
  display: inline-flex;
  background: var(--surface-canvas);
  border: 1px solid var(--border-default);
  border-radius: 6px;
  padding: 2px;
  gap: 2px;
}

.grade-btn {
  min-width: 26px;
  height: 22px;
  border: none;
  border-radius: 4px;
  background: transparent;
  font-size: 11.5px;
  font-weight: 700;
  color: var(--text-muted);
  cursor: pointer;
  transition: all 100ms ease;
}

.grade-btn:hover {
  color: var(--text-primary);
  background: var(--surface-hover);
}

.grade-btn.is-a.is-active {
  background: #16a34a;
  color: #fff;
}

.grade-btn.is-b.is-active {
  background: #2563eb;
  color: #fff;
}

.grade-btn.is-c.is-active {
  background: #dc2626;
  color: #fff;
}

.behavior-input {
  width: 100%;
  min-width: 150px;
  height: 26px;
  padding: 0 7px;
  border-radius: 5px;
  border: 1px solid transparent;
  background: transparent;
  font-size: 12px;
  color: var(--text-primary);
  transition: border-color 120ms ease, background-color 120ms ease;
}

.behavior-input:hover {
  border-color: var(--border-subtle);
  background: var(--surface-card);
}

.behavior-input:focus {
  outline: none;
  border-color: var(--brand-primary);
  background: var(--surface-card);
  box-shadow: var(--focus-ring);
}

.remark-card {
  padding: 12px 16px;
  flex-shrink: 0;
}

.remark-title {
  font-size: 12px;
  font-weight: 700;
  color: var(--text-secondary);
  margin-bottom: 5px;
}

.remark-body {
  margin: 0;
  font-family: inherit;
  font-size: 12px;
  color: var(--text-secondary);
  white-space: pre-wrap;
  line-height: 1.6;
}
</style>

<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue'
import { useRouter } from 'vue-router'
import dayjs from 'dayjs'
import { ElMessage, ElMessageBox } from 'element-plus'
import {
  ArrowLeft,
  ArrowRight,
  ChatLineSquare,
  Check,
  CopyDocument,
  EditPen,
  InfoFilled,
  MagicStick,
  RefreshLeft,
  Remove,
  WarningFilled
} from '@element-plus/icons-vue'
import {
  computeMemberAvgScore,
  computeWeightedTaskScore,
  formatRichTextSummary,
  getPerformanceGradeMeta,
  getPriorityMeta,
  getStatusMeta,
  getTypeMeta,
  getWorkItemDueMeta,
  PERFORMANCE_QUICK_SCORES,
  PERFORMANCE_SCORE_MAX,
  roundPerformanceScore,
  SELF_SCORE_DIVERGENCE_WARN,
  type PerformanceCycleDetailDTO,
  type PerformanceCyclePatchDTO,
  type PerformanceMemberReviewDTO,
  type PerformanceTaskScoreDTO
} from '@proj-manager/shared'
import { performanceApi, type SelfReviewActionType } from '@/api/performance'
import { useDragSelect } from '@/composables/useDragSelect'
import { copyText } from '@/utils/clipboard'
import AppDrawer from '@/components/common/AppDrawer.vue'

const props = defineProps<{
  modelValue: boolean
  cycle: PerformanceCycleDetailDTO
  member: PerformanceMemberReviewDTO | null
  canManage: boolean
  hasPrevMember: boolean
  hasNextMember: boolean
}>()

const emit = defineEmits<{
  'update:modelValue': [value: boolean]
  patched: [
    patch: PerformanceCyclePatchDTO,
    options?: {
      skipTaskIds?: ReadonlySet<number>
      skipMemberMetricIds?: ReadonlySet<number>
    }
  ]
  reloadRequested: []
  prevMember: []
  nextMember: []
}>()

const router = useRouter()

type TaskFilter = 'all' | 'unscored' | 'divergent' | 'carried' | 'excluded'
const activeFilter = ref<TaskFilter>('all')
const fillingRef = ref(false)
const copyingMd = ref(false)
const actingSelfStatus = ref(false)

// 批量选择 & 批量改分/改评语/采纳自评
const selectedIds = ref<number[]>([])
const batchLoading = ref(false)
const batchScorePopoverVisible = ref(false)
const batchCommentPopoverVisible = ref(false)
const batchScoreInput = ref<string>('8.5')
const batchCommentInput = ref<string>('')

const BATCH_COMMENT_PRESETS = [
  '按期高质量交付',
  '按期完成',
  '轻微延期已上线',
  '跨月结转未按期交付',
  '存在返工需提升质量'
]

const scoreDrafts = reactive<Record<number, string>>({})
const commentDrafts = reactive<Record<number, string>>({})
const scoreInputRefs = new Map<number, HTMLInputElement>()

// 非响应式并发序列控制：支持多行连续快点，零全局重绘、零旧响应覆盖新点击
const taskReqSeq = new Map<number, number>()
const inFlightTaskIds = new Set<number>()
const inFlightMemberCounts = new Map<number, number>()

// 静态元数据缓存（避免每次点击分数重复执行数百次 dayjs 逾期解析与富文本正则解析）
interface CachedTaskStaticMeta {
  key: string
  shortDesc: string
  fullDesc: string
  typeMeta: ReturnType<typeof getTypeMeta>
  priorityMeta: ReturnType<typeof getPriorityMeta>
  statusMeta: ReturnType<typeof getStatusMeta>
  dueBadge: ReturnType<typeof getWorkItemDueMeta> | null
}
const taskStaticMetaCache = new Map<number, CachedTaskStaticMeta>()

function getTaskStaticMeta(t: PerformanceTaskScoreDTO): CachedTaskStaticMeta {
  const key = `${t.statusSnapshot}|${t.dueDateSnapshot ?? ''}|${t.completedAtSnapshot ?? ''}|${t.isCarriedOutOfCycle ? 1 : 0}|${t.workItemType}|${t.priority}|${t.description.length}`
  const cached = taskStaticMetaCache.get(t.id)
  if (cached && cached.key === key) return cached

  let dueBadge: ReturnType<typeof getWorkItemDueMeta> | null = null
  if (!t.isCarriedOutOfCycle) {
    const meta = getWorkItemDueMeta({
      dueDate: t.dueDateSnapshot,
      completedAt: t.completedAtSnapshot,
      status: t.statusSnapshot
    })
    if (meta.state !== 'NONE') dueBadge = meta
  }

  const built: CachedTaskStaticMeta = {
    key,
    shortDesc: formatRichTextSummary(t.description, 140),
    fullDesc: formatRichTextSummary(t.description, 400),
    typeMeta: getTypeMeta(t.workItemType),
    priorityMeta: getPriorityMeta(t.priority),
    statusMeta: getStatusMeta(t.statusSnapshot),
    dueBadge
  }
  taskStaticMetaCache.set(t.id, built)
  return built
}

const isEditable = computed(() => props.canManage && props.cycle.status === 'DRAFT')
const memberTasks = computed(() => props.member?.tasks ?? [])
const showDualColumns = computed(() => props.cycle.selfReviewEnabled)
const selfWeightPct = computed(() => Math.round((props.cycle.selfWeight ?? 0.4) * 100))
const managerWeightPct = computed(() => Math.round((props.cycle.managerWeight ?? 0.6) * 100))
const effectiveManagerPct = computed(() =>
  props.cycle.selfReviewEnabled && props.member?.selfReviewStatus !== 'SKIPPED'
    ? managerWeightPct.value
    : 100
)

const unscoredCount = computed(
  () => memberTasks.value.filter((t) => !t.isExcluded && t.managerScore === null).length
)
const divergentCount = computed(() =>
  memberTasks.value.filter(
    (t) =>
      !t.isExcluded &&
      t.selfScore !== null &&
      t.managerScore !== null &&
      Math.abs(t.selfScore - t.managerScore) >= SELF_SCORE_DIVERGENCE_WARN
  ).length
)
const carriedCount = computed(
  () =>
    memberTasks.value.filter(
      (t) => !t.isExcluded && (t.isCarriedOutOfCycle || t.carryOverCountSnapshot > 0)
    ).length
)
const excludedCount = computed(() => memberTasks.value.filter((t) => t.isExcluded).length)

const filteredTasks = computed(() => {
  return memberTasks.value.filter((t) => {
    if (activeFilter.value === 'unscored') return !t.isExcluded && t.managerScore === null
    if (activeFilter.value === 'divergent')
      return (
        !t.isExcluded &&
        t.selfScore !== null &&
        t.managerScore !== null &&
        Math.abs(t.selfScore - t.managerScore) >= SELF_SCORE_DIVERGENCE_WARN
      )
    if (activeFilter.value === 'carried')
      return !t.isExcluded && (t.isCarriedOutOfCycle || t.carryOverCountSnapshot > 0)
    if (activeFilter.value === 'excluded') return t.isExcluded
    return true
  })
})

function canSelectTask(task: PerformanceTaskScoreDTO): boolean {
  return isEditable.value && !task.isExcluded
}

const selectableIds = computed(() =>
  filteredTasks.value.filter((t) => canSelectTask(t)).map((t) => t.id)
)

const selectedSet = computed(() => new Set(selectedIds.value))

const selectedHasSelfScoreCount = computed(
  () =>
    memberTasks.value.filter(
      (t) => selectedSet.value.has(t.id) && !t.isExcluded && t.selfScore !== null
    ).length
)

const allSelectableChecked = computed(
  () =>
    selectableIds.value.length > 0 &&
    selectableIds.value.every((id) => selectedSet.value.has(id))
)

const someSelectableChecked = computed(
  () => selectedIds.value.length > 0 && !allSelectableChecked.value
)

const dragSelect = useDragSelect<number>({
  selectedIds,
  getOrderedIds: () => selectableIds.value,
  canSelect: (id) => {
    const task = filteredTasks.value.find((t) => t.id === id)
    return Boolean(task && canSelectTask(task))
  }
})

function toggleSelectAll() {
  if (!isEditable.value || selectableIds.value.length === 0) return
  if (allSelectableChecked.value) {
    selectedIds.value = []
  } else {
    selectedIds.value = [...selectableIds.value]
  }
  dragSelect.resetAnchor()
}

function clearSelection() {
  selectedIds.value = []
  batchScorePopoverVisible.value = false
  batchCommentPopoverVisible.value = false
  dragSelect.resetAnchor()
}

function syncDraftsFromMember(resetAll = false) {
  if (resetAll) {
    for (const key of Object.keys(scoreDrafts)) delete scoreDrafts[Number(key)]
    for (const key of Object.keys(commentDrafts)) delete commentDrafts[Number(key)]
  }
  for (const t of memberTasks.value) {
    if (inFlightTaskIds.has(t.id)) continue
    scoreDrafts[t.id] = t.managerScore !== null ? String(t.managerScore) : ''
    commentDrafts[t.id] = t.comment ?? ''
  }
}

function syncDraftsFromPatch(patch: PerformanceCyclePatchDTO) {
  for (const tp of patch.updatedTasks) {
    if (inFlightTaskIds.has(tp.id)) continue
    scoreDrafts[tp.id] = tp.managerScore !== null ? String(tp.managerScore) : ''
    commentDrafts[tp.id] = tp.comment ?? ''
  }
}

/** 0ms 乐观重算当前成员均分与进度（纯内存标量累加，141 行耗时 < 0.02ms） */
function recomputeLocalMemberMetrics(member: PerformanceMemberReviewDTO) {
  let taskCount = 0
  let excludedTaskCount = 0
  let scoredTaskCount = 0
  let managerScoredTaskCount = 0
  let managerTotal = 0
  let totalScore = 0

  for (const t of member.tasks) {
    if (t.isExcluded) {
      excludedTaskCount++
      continue
    }
    taskCount++
    if (t.managerScore !== null) {
      managerScoredTaskCount++
      managerTotal += t.managerScore
    }
    if (t.score !== null) {
      scoredTaskCount++
      totalScore += t.score
    }
  }

  const roundedTotal = roundPerformanceScore(totalScore, 2)
  member.taskCount = taskCount
  member.excludedTaskCount = excludedTaskCount
  member.scoredTaskCount = scoredTaskCount
  member.managerScoredTaskCount = managerScoredTaskCount
  member.managerAvgScore =
    managerScoredTaskCount > 0 ? roundPerformanceScore(managerTotal / managerScoredTaskCount, 2) : null
  member.totalScore = roundedTotal
  member.avgScore = taskCount > 0 ? computeMemberAvgScore(roundedTotal, scoredTaskCount) : null
}

watch(
  () => props.member?.id,
  () => {
    activeFilter.value = 'all'
    clearSelection()
    syncDraftsFromMember(true)
  },
  { immediate: true }
)

watch(
  () => props.member?.tasks.length,
  () => {
    syncDraftsFromMember(false)
    const validSet = new Set(selectableIds.value)
    if (selectedIds.value.some((id) => !validSet.has(id))) {
      selectedIds.value = selectedIds.value.filter((id) => validSet.has(id))
    }
  }
)

watch(
  () => props.modelValue,
  (open) => {
    if (!open) {
      clearSelection()
    } else {
      syncDraftsFromMember(true)
    }
  }
)

watch(activeFilter, () => {
  const validSet = new Set(selectableIds.value)
  selectedIds.value = selectedIds.value.filter((id) => validSet.has(id))
  dragSelect.resetAnchor()
})

watch(isEditable, (editable) => {
  if (!editable) clearSelection()
})

function handleGlobalKeydown(event: KeyboardEvent) {
  if (!props.modelValue || event.key !== 'Escape' || selectedIds.value.length === 0) return
  if (batchScorePopoverVisible.value || batchCommentPopoverVisible.value) {
    batchScorePopoverVisible.value = false
    batchCommentPopoverVisible.value = false
    return
  }
  const target = event.target as HTMLElement | null
  if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA')) return
  clearSelection()
}

onMounted(() => {
  window.addEventListener('keydown', handleGlobalKeydown)
})

onBeforeUnmount(() => {
  window.removeEventListener('keydown', handleGlobalKeydown)
})

function setScoreInputRef(taskId: number, el: unknown) {
  if (el instanceof HTMLInputElement) {
    scoreInputRefs.set(taskId, el)
  } else {
    scoreInputRefs.delete(taskId)
  }
}

function isTaskDivergent(t: PerformanceTaskScoreDTO): boolean {
  return (
    !t.isExcluded &&
    t.selfScore !== null &&
    t.managerScore !== null &&
    t.selfScore - t.managerScore >= SELF_SCORE_DIVERGENCE_WARN
  )
}

async function saveQuickScore(task: PerformanceTaskScoreDTO, value: number) {
  if (!isEditable.value || task.isExcluded) return
  scoreDrafts[task.id] = String(value)
  if (task.managerScore === value) return
  await persistTaskPatch(task, { managerScore: value })
}

async function adoptSingleSelfScore(task: PerformanceTaskScoreDTO) {
  if (!isEditable.value || task.isExcluded || task.selfScore === null) return
  scoreDrafts[task.id] = String(task.selfScore)
  if (task.managerScore === task.selfScore) return
  await persistTaskPatch(task, { managerScore: task.selfScore })
}

async function commitScoreInput(task: PerformanceTaskScoreDTO, moveToNext = false) {
  if (!isEditable.value || task.isExcluded) return
  const raw = (scoreDrafts[task.id] ?? '').trim()
  let parsed: number | null = null
  if (raw !== '') {
    const n = Number(raw)
    if (!Number.isFinite(n) || n < 0 || n > (props.cycle.scoreMax || PERFORMANCE_SCORE_MAX)) {
      ElMessage.warning(`请输入 0 ~ ${props.cycle.scoreMax || PERFORMANCE_SCORE_MAX} 之间的有效分值`)
      scoreDrafts[task.id] = task.managerScore !== null ? String(task.managerScore) : ''
      return
    }
    parsed = Math.round(n * 10) / 10
    scoreDrafts[task.id] = String(parsed)
  }

  if (moveToNext) {
    await nextTick()
    const list = filteredTasks.value.filter((t) => !t.isExcluded)
    const idx = list.findIndex((t) => t.id === task.id)
    const nextTask = idx >= 0 ? list[idx + 1] : null
    if (nextTask) {
      const input = scoreInputRefs.get(nextTask.id)
      input?.focus()
      input?.select()
    }
  }

  if (parsed !== task.managerScore) {
    await persistTaskPatch(task, { managerScore: parsed })
  }
}

async function commitCommentInput(task: PerformanceTaskScoreDTO) {
  if (!isEditable.value || task.isExcluded) return
  const nextVal = (commentDrafts[task.id] ?? '').trim() || null
  const prevVal = (task.comment ?? '').trim() || null
  if (nextVal === prevVal) return
  await persistTaskPatch(task, { comment: nextVal })
}

async function toggleExclude(task: PerformanceTaskScoreDTO) {
  if (!isEditable.value || !props.member) return
  if (task.isExcluded) {
    await persistTaskPatch(task, { isExcluded: false, excludeReason: null })
    ElMessage.success('已恢复计入考核')
    return
  }

  try {
    const { value } = await ElMessageBox.prompt(
      `排除「${task.workItemCode}」后，该任务不再计入 ${props.member.userName} 的平均分分母，但保留原始记录作为留痕凭据。`,
      '排除考核任务',
      {
        inputPlaceholder: '请输入排除原因（必填，例如：需求取消 / 非研发责任阻塞 / 误分配）',
        confirmButtonText: '确认排除',
        cancelButtonText: '取消',
        inputValidator: (v) => (v && v.trim().length >= 2 ? true : '请填写至少 2 个字的排除原因')
      }
    )
    await persistTaskPatch(task, {
      isExcluded: true,
      excludeReason: value.trim()
    })
    ElMessage.success('已排除该任务并重新计算均分')
  } catch {
    // user cancelled
  }
}

async function persistTaskPatch(
  task: PerformanceTaskScoreDTO,
  payload: {
    managerScore?: number | null
    comment?: string | null
    isExcluded?: boolean
    excludeReason?: string | null
  }
) {
  const member = props.member
  if (!member) return

  const prevSnapshot = {
    managerScore: task.managerScore,
    score: task.score,
    comment: task.comment,
    isExcluded: task.isExcluded,
    excludeReason: task.excludeReason
  }

  const seq = (taskReqSeq.get(task.id) ?? 0) + 1
  taskReqSeq.set(task.id, seq)
  inFlightTaskIds.add(task.id)
  const memberId = member.id
  inFlightMemberCounts.set(memberId, (inFlightMemberCounts.get(memberId) ?? 0) + 1)

  // 0ms 乐观更新当前任务与抽屉头部均分（无等待、不禁用其他行）
  if (payload.managerScore !== undefined) {
    task.managerScore = payload.managerScore
    task.score = computeWeightedTaskScore({
      selfReviewEnabled: props.cycle.selfReviewEnabled,
      selfReviewStatus: member.selfReviewStatus,
      selfWeight: props.cycle.selfWeight,
      selfScore: task.selfScore,
      managerScore: payload.managerScore
    })
  }
  if (payload.comment !== undefined) {
    task.comment = payload.comment
  }
  if (payload.isExcluded !== undefined) {
    task.isExcluded = payload.isExcluded
    task.excludeReason = payload.isExcluded ? payload.excludeReason ?? null : null
  }
  if (payload.managerScore !== undefined || payload.isExcluded !== undefined) {
    recomputeLocalMemberMetrics(member)
  }

  try {
    const patch = await performanceApi.updateTaskScore(task.id, payload)
    const remaining = Math.max(0, (inFlightMemberCounts.get(memberId) ?? 1) - 1)
    if (remaining === 0) inFlightMemberCounts.delete(memberId)
    else inFlightMemberCounts.set(memberId, remaining)

    if (taskReqSeq.get(task.id) === seq) {
      inFlightTaskIds.delete(task.id)
    }

    // 若同成员仍有后续快点在途，跳过覆盖在途任务与成员均分，待最后一笔落定后全量对齐
    const skipMemberMetricIds =
      inFlightMemberCounts.size > 0 ? new Set(inFlightMemberCounts.keys()) : undefined
    const skipTaskIds = inFlightTaskIds.size > 0 ? new Set(inFlightTaskIds) : undefined
    emit('patched', patch, { skipTaskIds, skipMemberMetricIds })
  } catch {
    const remaining = Math.max(0, (inFlightMemberCounts.get(memberId) ?? 1) - 1)
    if (remaining === 0) inFlightMemberCounts.delete(memberId)
    else inFlightMemberCounts.set(memberId, remaining)

    if (taskReqSeq.get(task.id) === seq) {
      inFlightTaskIds.delete(task.id)
      task.managerScore = prevSnapshot.managerScore
      task.score = prevSnapshot.score
      task.comment = prevSnapshot.comment
      task.isExcluded = prevSnapshot.isExcluded
      task.excludeReason = prevSnapshot.excludeReason
      scoreDrafts[task.id] = prevSnapshot.managerScore !== null ? String(prevSnapshot.managerScore) : ''
      commentDrafts[task.id] = prevSnapshot.comment ?? ''
      recomputeLocalMemberMetrics(member)
      emit('reloadRequested')
    }
  }
}

async function applyBatchUpdate(
  payload: { managerScore?: number | null; comment?: string | null },
  successText: string
) {
  if (!isEditable.value || selectedIds.value.length === 0 || batchLoading.value) return
  batchLoading.value = true
  try {
    const { patch, updatedCount } = await performanceApi.batchUpdateTaskScores(
      props.cycle.id,
      [...selectedIds.value],
      payload
    )
    emit('patched', patch)
    syncDraftsFromPatch(patch)
    ElMessage.success(`${successText}（已更新 ${updatedCount} 条）`)
    batchScorePopoverVisible.value = false
    batchCommentPopoverVisible.value = false
  } finally {
    batchLoading.value = false
  }
}

async function handleBatchAdoptSelf() {
  if (!isEditable.value || selectedIds.value.length === 0 || batchLoading.value) return
  if (selectedHasSelfScoreCount.value === 0) {
    ElMessage.warning('当前勾选的任务尚未填写员工自评分，无法采纳')
    return
  }
  batchLoading.value = true
  try {
    const { patch, adoptedCount, skippedNoSelfCount } = await performanceApi.batchAdoptSelfScores(
      props.cycle.id,
      [...selectedIds.value]
    )
    emit('patched', patch)
    syncDraftsFromPatch(patch)
    ElMessage.success(
      skippedNoSelfCount > 0
        ? `已采纳 ${adoptedCount} 条自评分作为管理复评分（跳过 ${skippedNoSelfCount} 条未自评任务）`
        : `已采纳 ${adoptedCount} 条自评分作为管理复评分`
    )
  } finally {
    batchLoading.value = false
  }
}

async function applyBatchCustomScore() {
  const raw = batchScoreInput.value.trim()
  const max = props.cycle.scoreMax || PERFORMANCE_SCORE_MAX
  const n = Number(raw)
  if (!raw || !Number.isFinite(n) || n < 0 || n > max) {
    ElMessage.warning(`请输入 0 ~ ${max} 之间的有效分值`)
    return
  }
  const managerScore = Math.round(n * 10) / 10
  batchScoreInput.value = String(managerScore)
  await applyBatchUpdate({ managerScore }, `已批量复评 ${managerScore} 分`)
}

async function applyBatchCommentValue(comment: string | null) {
  await applyBatchUpdate(
    { comment },
    comment ? '已批量更新评语' : '已批量清空评语'
  )
  if (comment === null) {
    batchCommentInput.value = ''
  }
}

async function handleFillReference() {
  if (!isEditable.value || !props.member || unscoredCount.value === 0) return
  fillingRef.value = true
  try {
    const res = await performanceApi.fillReference(props.cycle.id, props.member.id)
    emit('patched', res.patch)
    syncDraftsFromPatch(res.patch)
    ElMessage.success(
      res.filledCount > 0
        ? `已为 ${props.member.userName} 预填 ${res.filledCount} 条未复评任务的参考分，可继续逐项微调`
        : '所有计分任务已完成管理复评'
    )
  } finally {
    fillingRef.value = false
  }
}

async function handleSelfReviewAction(action: SelfReviewActionType) {
  if (!isEditable.value || !props.member) return
  const m = props.member
  if (action === 'return' || action === 'skip') {
    try {
      await ElMessageBox.confirm(
        action === 'return'
          ? `确定退回「${m.userName}」已提交的自评吗？退回后该成员可重新修改并提交自评分。`
          : `确定跳过「${m.userName}」的自评环节吗？跳过后本月该成员任务分将直接按 100% 管理复评分计算。`,
        action === 'return' ? '退回员工自评' : '跳过员工自评',
        {
          type: 'warning',
          confirmButtonText: action === 'return' ? '确认退回' : '确认跳过',
          cancelButtonText: '取消'
        }
      )
    } catch {
      return
    }
  }

  actingSelfStatus.value = true
  try {
    const res = await performanceApi.selfReviewAction(m.id, action)
    emit('patched', res.patch)
    ElMessage.success(res.message)
  } finally {
    actingSelfStatus.value = false
  }
}

async function handleCopyMarkdown() {
  if (!props.member) return
  copyingMd.value = true
  try {
    const res = await performanceApi.getMemberMarkdown(props.cycle.id, props.member.id)
    await copyText(res.markdown)
    ElMessage.success(`已复制 ${props.member.userName} 的 ${res.month} 绩效凭据单（Markdown）`)
  } finally {
    copyingMd.value = false
  }
}

function openWorkItem(code: string) {
  const url = router.resolve({ path: '/requirements', query: { keyword: code } }).href
  window.open(url, '_blank', 'noopener')
}

const gradeMeta = computed(() => getPerformanceGradeMeta(props.member?.finalGrade))

const selfStatusBadge = computed(() => {
  const m = props.member
  if (!m || !props.cycle.selfReviewEnabled) return null
  if (m.selfReviewStatus === 'SUBMITTED') {
    return {
      label: m.selfSubmittedAt
        ? `已提交自评 · ${dayjs(m.selfSubmittedAt).format('MM-DD HH:mm')}`
        : '已提交自评',
      cls: 'is-submitted'
    }
  }
  if (m.selfReviewStatus === 'SKIPPED') {
    return { label: '已跳过自评 · 100%管理分', cls: 'is-skipped' }
  }
  return {
    label: `待提交自评 (${m.selfScoredTaskCount}/${m.taskCount})`,
    cls: 'is-pending'
  }
})
</script>

<template>
  <AppDrawer
    :model-value="modelValue"
    size="xl"
    mode="detail"
    no-padding
    :close-on-press-escape="selectedIds.length === 0"
    @update:model-value="emit('update:modelValue', $event)"
  >
    <template #header>
      <div v-if="member" class="pm-drawer-header drawer-scoring-header">
        <div class="member-headline">
          <div class="member-badge-avatar">{{ member.userName.slice(0, 1) }}</div>
          <div class="min-w-0">
            <div class="headline-title-row">
              <h3 class="pm-drawer-title">
                {{ member.userName }} · 任务细项{{ showDualColumns ? '双评复核' : '打分明细' }}
              </h3>
              <span
                v-if="gradeMeta"
                class="pm-pill compact-pill font-bold"
                :style="{
                  color: gradeMeta.color,
                  backgroundColor: gradeMeta.bgColor,
                  borderColor: gradeMeta.borderColor
                }"
              >
                {{ gradeMeta.label }}
              </span>
              <span
                v-if="selfStatusBadge"
                class="self-header-pill font-mono-code"
                :class="selfStatusBadge.cls"
              >
                {{ selfStatusBadge.label }}
              </span>
              <span class="rule-pill" :class="{ 'is-highest': member.isHighest, 'is-lowest': member.isLowest }">
                {{ member.ruleHint }}
              </span>
            </div>
            <div class="headline-formula font-mono-code">
              <span>
                最终均分
                <strong class="avg-highlight">
                  {{ member.avgScore !== null ? member.avgScore.toFixed(2) : '—' }}
                </strong>
                / {{ cycle.scoreMax }}
              </span>
              <template v-if="showDualColumns && member.selfReviewStatus !== 'SKIPPED'">
                <span class="dot-sep">·</span>
                <span class="text-sky-700">
                  自评均分 {{ member.selfAvgScore !== null ? member.selfAvgScore.toFixed(2) : '—' }} ({{ selfWeightPct }}%)
                </span>
                <span class="dot-sep">·</span>
                <span>
                  管理均分 {{ member.managerAvgScore !== null ? member.managerAvgScore.toFixed(2) : '—' }} ({{ managerWeightPct }}%)
                </span>
              </template>
              <template v-else>
                <span class="dot-sep">·</span>
                <span>总分 {{ member.totalScore.toFixed(2) }} ÷ 计分 {{ member.taskCount }} 项</span>
              </template>
              <span class="dot-sep">·</span>
              <span :class="{ 'text-amber-700 font-semibold': member.managerScoredTaskCount < member.taskCount }">
                已复评 {{ member.managerScoredTaskCount }}/{{ member.taskCount }}
              </span>
            </div>
          </div>
        </div>

        <div class="pm-drawer-header-extra">
          <el-button-group size="small">
            <el-button :disabled="!hasPrevMember" :icon="ArrowLeft" @click="emit('prevMember')">
              上一位
            </el-button>
            <el-button :disabled="!hasNextMember" @click="emit('nextMember')">
              下一位
              <el-icon class="el-icon--right"><ArrowRight /></el-icon>
            </el-button>
          </el-button-group>

          <template v-if="isEditable && showDualColumns && member.taskCount > 0">
            <el-button
              v-if="member.selfReviewStatus === 'SUBMITTED'"
              size="small"
              type="warning"
              plain
              :loading="actingSelfStatus"
              @click="handleSelfReviewAction('return')"
            >
              退回自评
            </el-button>
            <el-button
              v-else-if="member.selfReviewStatus === 'PENDING'"
              size="small"
              plain
              :loading="actingSelfStatus"
              @click="handleSelfReviewAction('skip')"
            >
              跳过自评
            </el-button>
            <el-button
              v-else-if="member.selfReviewStatus === 'SKIPPED'"
              size="small"
              plain
              :loading="actingSelfStatus"
              @click="handleSelfReviewAction('reopen_self')"
            >
              恢复自评
            </el-button>
          </template>

          <el-tooltip
            v-if="isEditable"
            content="按按期完成(8.5) / 轻微延期(7.5) / 跨月结转(5.5) 为未复评任务一键预填基准分，已有复评分不会覆盖"
            placement="bottom"
          >
            <el-button
              size="small"
              :icon="MagicStick"
              :loading="fillingRef"
              :disabled="unscoredCount === 0"
              @click="handleFillReference"
            >
              预填参考分 ({{ unscoredCount }})
            </el-button>
          </el-tooltip>

          <el-button size="small" :icon="CopyDocument" :loading="copyingMd" @click="handleCopyMarkdown">
            复制凭据
          </el-button>
        </div>
      </div>
    </template>

    <div v-if="member" class="drawer-scoring-shell">
      <!-- 员工自评总结或未提交提醒条 -->
      <div v-if="showDualColumns && member.selfSummary" class="self-summary-banner">
        <span class="summary-tag">员工月度自评总结</span>
        <span class="summary-text">{{ member.selfSummary }}</span>
      </div>
      <div
        v-else-if="showDualColumns && isEditable && member.selfReviewStatus === 'PENDING' && member.taskCount > 0"
        class="pending-self-banner"
      >
        <el-icon><InfoFilled /></el-icon>
        <span>
          {{ member.userName }} 尚未正式提交自评（已填 {{ member.selfScoredTaskCount }}/{{ member.taskCount }} 项）。您现在即可先录入管理复评分，或在成员缺席时点击右上角「跳过自评」按 100% 管理分计算。
        </span>
      </div>

      <div class="filter-strip">
        <div class="filter-tabs">
          <button
            type="button"
            class="filter-pill"
            :class="{ 'is-active': activeFilter === 'all' }"
            @click="activeFilter = 'all'"
          >
            全部 ({{ member.tasks.length }})
          </button>
          <button
            type="button"
            class="filter-pill"
            :class="{ 'is-active': activeFilter === 'unscored', 'has-alert': unscoredCount > 0 }"
            @click="activeFilter = 'unscored'"
          >
            {{ showDualColumns ? '未复评' : '未打分' }} ({{ unscoredCount }})
          </button>
          <button
            v-if="showDualColumns && member.selfReviewStatus !== 'SKIPPED' && divergentCount > 0"
            type="button"
            class="filter-pill"
            :class="{ 'is-active': activeFilter === 'divergent', 'has-alert': true }"
            @click="activeFilter = 'divergent'"
          >
            差值≥{{ SELF_SCORE_DIVERGENCE_WARN }} ({{ divergentCount }})
          </button>
          <button
            type="button"
            class="filter-pill"
            :class="{ 'is-active': activeFilter === 'carried' }"
            @click="activeFilter = 'carried'"
          >
            结转项 ({{ carriedCount }})
          </button>
          <button
            type="button"
            class="filter-pill"
            :class="{ 'is-active': activeFilter === 'excluded' }"
            @click="activeFilter = 'excluded'"
          >
            已排除 ({{ excludedCount }})
          </button>
        </div>
        <div v-if="isEditable" class="scale-legend">
          按住勾选框或行空白处上下拖移连选（支持 <kbd>Shift</kbd> 区间多选）批量复评/采纳自评 · <kbd>Enter</kbd> 跳下一项
        </div>
      </div>

      <div v-if="filteredTasks.length === 0" class="empty-tasks">
        <template v-if="member.tasks.length === 0">
          {{ member.userName }} 在当前关联的双周迭代中暂无分配的任务细项。
        </template>
        <template v-else>当前筛选条件下暂无任务细项。</template>
      </div>

      <div
        v-else
        class="drawer-table-scroll"
        :class="{ 'has-batch-bar': selectedIds.length > 0 && isEditable }"
      >
        <table data-drag-select-root class="pm-grid-table task-grid-table">
          <thead>
            <tr>
              <th v-if="isEditable" style="width: 38px; text-align: center">
                <input
                  type="checkbox"
                  class="pm-checkbox"
                  :checked="allSelectableChecked"
                  :indeterminate.prop="someSelectableChecked"
                  :disabled="selectableIds.length === 0"
                  title="全选 / 取消全选当前列表中的计分任务"
                  @change="toggleSelectAll"
                />
              </th>
              <th :style="{ width: showDualColumns ? '27%' : '35%' }">任务细项</th>
              <th :style="{ width: showDualColumns ? '16%' : '21%' }">迭代与交付凭据</th>
              <th v-if="showDualColumns" style="width: 14%">
                员工自评（{{ member.selfReviewStatus === 'SKIPPED' ? '已跳过' : `${selfWeightPct}%` }}）
              </th>
              <th :style="{ width: showDualColumns ? '21%' : '22%' }">
                管理复评（{{ effectiveManagerPct }}%）
              </th>
              <th v-if="showDualColumns" style="width: 72px; text-align: center">最终分</th>
              <th :style="{ width: showDualColumns ? '13%' : '15%' }">管理评语 / 说明</th>
              <th v-if="isEditable" style="width: 48px; text-align: center">排除</th>
            </tr>
          </thead>
          <tbody>
            <tr
              v-for="t in filteredTasks"
              :key="t.id"
              v-memo="[
                t.managerScore,
                t.selfScore,
                t.score,
                t.comment,
                t.selfComment,
                t.isExcluded,
                t.excludeReason,
                t.statusSnapshot,
                scoreDrafts[t.id],
                commentDrafts[t.id],
                selectedSet.has(t.id),
                isEditable,
                showDualColumns,
                member.selfReviewStatus,
                cycle.scoreMax
              ]"
              :data-drag-select-id="canSelectTask(t) ? t.id : undefined"
              class="pm-grid-row"
              :class="{
                'is-excluded': t.isExcluded,
                'is-unscored': !t.isExcluded && t.managerScore === null,
                'is-carried-out': !t.isExcluded && t.isCarriedOutOfCycle,
                'is-selected': selectedSet.has(t.id)
              }"
              @mousedown="isEditable && dragSelect.onRowBodyMouseDown(t.id, $event)"
            >
              <td
                v-if="isEditable"
                class="pm-grid-cell text-center"
                :class="{ 'is-drag-select-cell': canSelectTask(t) }"
                @mousedown.stop="dragSelect.onRowMouseDown(t.id, $event)"
              >
                <input
                  type="checkbox"
                  class="pm-checkbox"
                  :checked="selectedSet.has(t.id)"
                  :disabled="!canSelectTask(t)"
                  :title="
                    canSelectTask(t)
                      ? '点击勾选，按住上下拖动可连选（也支持 Shift 区间多选）'
                      : '已排除任务不参与批量打分'
                  "
                  @click.stop.prevent
                  @keydown.space.prevent="dragSelect.toggleSingle(t.id)"
                />
              </td>

              <td class="pm-grid-cell">
                <div class="task-meta-line">
                  <span class="asset-project-chip">
                    <span class="asset-project-dot" :style="{ backgroundColor: t.projectColor || '#2563eb' }" />
                    <span class="font-semibold text-slate-700">{{ t.projectName }}</span>
                    <span v-if="t.moduleName" class="text-slate-400">/ {{ t.moduleName }}</span>
                  </span>
                  <button
                    type="button"
                    class="code-link font-mono-code"
                    title="在新标签页查看原需求记录"
                    @click="openWorkItem(t.workItemCode)"
                  >
                    {{ t.workItemCode }}
                  </button>
                  <span
                    class="pm-pill compact-pill"
                    :style="{
                      color: getTaskStaticMeta(t).typeMeta.color,
                      backgroundColor: getTaskStaticMeta(t).typeMeta.bgColor,
                      borderColor: getTaskStaticMeta(t).typeMeta.borderColor
                    }"
                  >
                    {{ getTaskStaticMeta(t).typeMeta.label }}
                  </span>
                  <span
                    class="pm-pill compact-pill font-mono-code"
                    :style="{
                      color: getTaskStaticMeta(t).priorityMeta.color,
                      backgroundColor: getTaskStaticMeta(t).priorityMeta.bgColor,
                      borderColor: getTaskStaticMeta(t).priorityMeta.borderColor
                    }"
                  >
                    {{ t.priority }}
                  </span>
                </div>
                <div class="task-desc" :title="getTaskStaticMeta(t).fullDesc">
                  {{ getTaskStaticMeta(t).shortDesc }}
                </div>
              </td>

              <td class="pm-grid-cell">
                <div class="delivery-cell">
                  <div class="sprint-tag-text">{{ t.sprintName || '未关联迭代' }}</div>
                  <div class="delivery-badges">
                    <span
                      class="pm-pill compact-pill"
                      :style="{
                        color: getTaskStaticMeta(t).statusMeta.color,
                        backgroundColor: getTaskStaticMeta(t).statusMeta.bgColor,
                        borderColor: getTaskStaticMeta(t).statusMeta.borderColor
                      }"
                    >
                      <span
                        class="pm-pill-dot"
                        :style="{ backgroundColor: getTaskStaticMeta(t).statusMeta.dotColor }"
                      />
                      {{ getTaskStaticMeta(t).statusMeta.label }}
                    </span>

                    <span
                      v-if="t.isCarriedOutOfCycle"
                      class="carry-out-badge"
                      :title="`该任务在本月迭代未完成并结转至后续迭代，结转时状态：${getTaskStaticMeta(t).statusMeta.label}`"
                    >
                      跨月结转
                    </span>
                    <span
                      v-else-if="t.carryOverCountSnapshot > 0"
                      class="carry-in-badge"
                      :title="`历史上累计结转 ${t.carryOverCountSnapshot} 次`"
                    >
                      结转{{ t.carryOverCountSnapshot }}次
                    </span>

                    <span
                      v-if="getTaskStaticMeta(t).dueBadge"
                      class="pm-pill compact-pill"
                      :title="getTaskStaticMeta(t).dueBadge!.tooltip"
                      :style="{
                        color: getTaskStaticMeta(t).dueBadge!.color,
                        backgroundColor: getTaskStaticMeta(t).dueBadge!.bgColor,
                        borderColor: getTaskStaticMeta(t).dueBadge!.borderColor
                      }"
                    >
                      {{ getTaskStaticMeta(t).dueBadge!.label }}
                    </span>
                  </div>
                </div>
              </td>

              <!-- 员工自评只读对比列 -->
              <td v-if="showDualColumns" class="pm-grid-cell">
                <div v-if="t.isExcluded" class="text-xs text-slate-400">—</div>
                <div v-else class="self-score-cell">
                  <div class="self-score-top">
                    <span
                      v-if="t.selfScore !== null"
                      class="self-score-num font-mono-code"
                      :class="{ 'is-skipped-val': member.selfReviewStatus === 'SKIPPED' }"
                    >
                      {{ t.selfScore.toFixed(1) }}
                    </span>
                    <span v-else class="text-xs text-slate-400">未自评</span>

                    <button
                      v-if="isEditable && t.selfScore !== null && t.managerScore !== t.selfScore"
                      type="button"
                      class="adopt-inline-btn"
                      title="采纳该自评分作为管理复评分"
                      @click.stop="adoptSingleSelfScore(t)"
                    >
                      采纳
                    </button>
                  </div>
                  <div v-if="t.selfComment" class="self-comment-text" :title="t.selfComment">
                    {{ t.selfComment }}
                  </div>
                </div>
              </td>

              <!-- 管理复评分编辑列 -->
              <td class="pm-grid-cell">
                <div v-if="t.isExcluded" class="excluded-label">已排除不计分</div>
                <div v-else-if="isEditable" class="score-editor">
                  <div class="quick-pills">
                    <button
                      v-for="preset in PERFORMANCE_QUICK_SCORES"
                      :key="preset.score"
                      type="button"
                      class="quick-pill font-mono-code"
                      :class="{ 'is-active': t.managerScore === preset.score }"
                      :title="`${preset.label}（${preset.score}分）：${preset.hint}`"
                      :style="
                        t.managerScore === preset.score
                          ? {
                              color: preset.color,
                              backgroundColor: preset.bgColor,
                              borderColor: preset.borderColor
                            }
                          : undefined
                      "
                      @click="saveQuickScore(t, preset.score)"
                    >
                      {{ preset.score }}
                    </button>
                  </div>
                  <input
                    :ref="(el) => setScoreInputRef(t.id, el)"
                    v-model="scoreDrafts[t.id]"
                    type="number"
                    min="0"
                    :max="cycle.scoreMax"
                    step="0.5"
                    placeholder="0~10"
                    class="score-input font-mono-code"
                    :class="{ 'is-empty': t.managerScore === null }"
                    @blur="commitScoreInput(t, false)"
                    @keydown.enter.prevent="commitScoreInput(t, true)"
                  />
                </div>
                <div v-else class="readonly-score font-mono-code">
                  <span v-if="t.managerScore !== null" class="score-num">{{ t.managerScore.toFixed(1) }}</span>
                  <span v-else class="score-empty">未评</span>
                  <span class="score-denom">/ {{ cycle.scoreMax }}</span>
                </div>
              </td>

              <!-- 加权最终分列 -->
              <td v-if="showDualColumns" class="pm-grid-cell font-mono-code" style="text-align: center">
                <span v-if="t.isExcluded" class="text-xs text-slate-400">—</span>
                <div
                  v-else-if="t.score !== null"
                  class="final-task-score"
                  :class="{ 'is-divergent': isTaskDivergent(t) }"
                  :title="
                    isTaskDivergent(t)
                      ? `自评(${t.selfScore?.toFixed(1)}) 比管理复评(${t.managerScore?.toFixed(1)}) 高 ${(t.selfScore! - t.managerScore!).toFixed(1)} 分`
                      : undefined
                  "
                >
                  <el-icon v-if="isTaskDivergent(t)" class="task-div-icon"><WarningFilled /></el-icon>
                  <span>{{ t.score.toFixed(2) }}</span>
                </div>
                <span v-else class="text-xs text-slate-400">待双评</span>
              </td>

              <td class="pm-grid-cell">
                <div v-if="t.isExcluded" class="exclude-reason-text">
                  原因：{{ t.excludeReason || '无' }}
                </div>
                <input
                  v-else-if="isEditable"
                  v-model="commentDrafts[t.id]"
                  type="text"
                  class="comment-input"
                  placeholder="填写复评依据..."
                  maxlength="500"
                  @blur="commitCommentInput(t)"
                  @keydown.enter="($event.target as HTMLInputElement).blur()"
                />
                <div v-else class="readonly-comment">{{ t.comment || '—' }}</div>
              </td>

              <td v-if="isEditable" class="pm-grid-cell" style="text-align: center">
                <button
                  type="button"
                  class="exclude-icon-btn"
                  :class="t.isExcluded ? 'is-restore' : 'is-remove'"
                  :title="t.isExcluded ? '恢复计入考核平均分' : '排除该任务（不计入分母）'"
                  @click.stop="toggleExclude(t)"
                >
                  <el-icon :size="14">
                    <RefreshLeft v-if="t.isExcluded" />
                    <Remove v-else />
                  </el-icon>
                </button>
              </td>
            </tr>
          </tbody>
        </table>
      </div>

      <!-- 抽屉底部居中悬浮批量操作栏 -->
      <transition name="batch-bar">
        <div v-if="selectedIds.length > 0 && isEditable" class="perf-batch-bar">
          <span class="batch-count">
            已勾选 <strong class="font-mono-code">{{ selectedIds.length }}</strong> 条
          </span>

          <el-button
            v-if="showDualColumns"
            size="small"
            type="success"
            :icon="Check"
            :loading="batchLoading"
            :disabled="selectedHasSelfScoreCount === 0"
            title="将已勾选任务的员工自评分一键复制到管理复评分"
            @click="handleBatchAdoptSelf"
          >
            批量采纳自评分 ({{ selectedHasSelfScoreCount }})
          </el-button>

          <el-popover
            v-model:visible="batchScorePopoverVisible"
            placement="top"
            :width="304"
            trigger="click"
            popper-class="perf-batch-popover"
          >
            <template #reference>
              <el-button size="small" type="primary" :icon="EditPen" :loading="batchLoading">
                {{ showDualColumns ? '批量改复评分' : '批量改分数' }}
              </el-button>
            </template>
            <div class="batch-pop-panel">
              <div class="batch-pop-title">一键应用快捷复评分档（{{ cycle.scoreMax }} 分制）</div>
              <div class="batch-preset-row">
                <button
                  v-for="preset in PERFORMANCE_QUICK_SCORES"
                  :key="preset.score"
                  type="button"
                  class="batch-preset-btn"
                  :style="{
                    color: preset.color,
                    backgroundColor: preset.bgColor,
                    borderColor: preset.borderColor
                  }"
                  :disabled="batchLoading"
                  @click="applyBatchUpdate({ managerScore: preset.score }, `已批量复评 ${preset.score} 分`)"
                >
                  <strong class="font-mono-code">{{ preset.score }}</strong>
                  <span>{{ preset.label }}</span>
                </button>
              </div>
              <div class="batch-pop-title mt-2.5">自定义精确分值</div>
              <div class="batch-custom-row">
                <el-input
                  v-model="batchScoreInput"
                  type="number"
                  size="small"
                  min="0"
                  :max="cycle.scoreMax"
                  step="0.5"
                  placeholder="0 ~ 10"
                  @keydown.enter.prevent="applyBatchCustomScore"
                />
                <el-button
                  size="small"
                  type="primary"
                  :loading="batchLoading"
                  @click="applyBatchCustomScore"
                >
                  应用
                </el-button>
                <el-button
                  size="small"
                  :loading="batchLoading"
                  @click="applyBatchUpdate({ managerScore: null }, '已批量清空复评分')"
                >
                  清空
                </el-button>
              </div>
            </div>
          </el-popover>

          <el-popover
            v-model:visible="batchCommentPopoverVisible"
            placement="top"
            :width="330"
            trigger="click"
            popper-class="perf-batch-popover"
          >
            <template #reference>
              <el-button size="small" :icon="ChatLineSquare" :loading="batchLoading">
                批量改评语
              </el-button>
            </template>
            <div class="batch-pop-panel">
              <div class="batch-pop-title">批量设置管理复评评语 / 依据</div>
              <div class="batch-phrase-list">
                <button
                  v-for="phrase in BATCH_COMMENT_PRESETS"
                  :key="phrase"
                  type="button"
                  class="batch-phrase-chip"
                  @click="batchCommentInput = phrase"
                >
                  {{ phrase }}
                </button>
              </div>
              <el-input
                v-model="batchCommentInput"
                type="textarea"
                :rows="2"
                size="small"
                maxlength="500"
                placeholder="输入批量评语（点击上方短语可快速填入）"
              />
              <div class="flex items-center justify-end gap-1.5 mt-2">
                <el-button
                  size="small"
                  :loading="batchLoading"
                  @click="applyBatchCommentValue(null)"
                >
                  清空评语
                </el-button>
                <el-button
                  size="small"
                  type="primary"
                  :loading="batchLoading"
                  :disabled="!batchCommentInput.trim()"
                  @click="applyBatchCommentValue(batchCommentInput.trim())"
                >
                  应用评语
                </el-button>
              </div>
            </div>
          </el-popover>

          <button type="button" class="batch-cancel-btn" @click="clearSelection">
            取消 (Esc)
          </button>
        </div>
      </transition>
    </div>
  </AppDrawer>
</template>

<style scoped>
.drawer-scoring-header {
  gap: 12px;
  flex-wrap: wrap;
}

.member-headline {
  display: flex;
  align-items: center;
  gap: 10px;
  min-width: 0;
}

.member-badge-avatar {
  width: 34px;
  height: 34px;
  border-radius: 8px;
  background: var(--brand-primary);
  color: #fff;
  font-size: 14px;
  font-weight: 700;
  display: grid;
  place-items: center;
  flex-shrink: 0;
}

.headline-title-row {
  display: flex;
  align-items: center;
  gap: 7px;
  flex-wrap: wrap;
}

.self-header-pill {
  font-size: 11px;
  font-weight: 600;
  padding: 1px 8px;
  border-radius: 999px;
  white-space: nowrap;
}

.self-header-pill.is-submitted {
  color: var(--status-success-fg);
  background: var(--status-success-bg);
  border: 1px solid var(--status-success-border);
}

.self-header-pill.is-pending {
  color: var(--status-warning-fg);
  background: var(--status-warning-bg);
  border: 1px solid var(--status-warning-border);
}

.self-header-pill.is-skipped {
  color: var(--text-muted);
  background: var(--surface-canvas);
  border: 1px solid var(--border-subtle);
}

.rule-pill {
  font-size: 11px;
  color: var(--text-secondary);
  background: var(--surface-hover);
  padding: 1px 7px;
  border-radius: 999px;
  white-space: nowrap;
}

.rule-pill.is-highest {
  color: var(--status-success-fg);
  background: var(--status-success-bg);
}

.rule-pill.is-lowest {
  color: var(--status-danger-fg);
  background: var(--status-danger-bg);
}

.headline-formula {
  margin-top: 2px;
  font-size: 12px;
  color: var(--text-secondary);
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}

.avg-highlight {
  font-size: 14.5px;
  color: var(--brand-primary);
}

.dot-sep {
  color: var(--border-strong);
}

.drawer-scoring-shell {
  position: relative;
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
  overflow: hidden;
  background: var(--surface-card);
}

.self-summary-banner {
  display: flex;
  align-items: baseline;
  gap: 8px;
  padding: 8px 20px;
  background: var(--status-info-bg);
  border-bottom: 1px solid var(--status-info-border);
  font-size: 12px;
  color: var(--status-info-fg);
  line-height: 1.5;
  flex-shrink: 0;
}

.summary-tag {
  font-size: 11px;
  font-weight: 700;
  color: var(--status-info-fg);
  background: var(--status-info-bg);
  padding: 0 7px;
  border-radius: 4px;
  white-space: nowrap;
}

.summary-text {
  white-space: pre-wrap;
  word-break: break-word;
}

.pending-self-banner {
  display: flex;
  align-items: center;
  gap: 7px;
  padding: 7px 20px;
  background: var(--status-warning-bg);
  border-bottom: 1px solid var(--status-warning-border);
  font-size: 12px;
  color: var(--status-warning-fg);
  flex-shrink: 0;
}

.filter-strip {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  flex-wrap: wrap;
  padding: 9px 20px;
  border-bottom: 1px solid var(--border-subtle);
  background: var(--surface-subtle);
  flex-shrink: 0;
}

.filter-tabs {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}

.filter-pill {
  border: 1px solid var(--border-subtle);
  background: var(--surface-card);
  color: var(--text-secondary);
  font-size: 11.5px;
  padding: 2px 9px;
  border-radius: 6px;
  cursor: pointer;
  transition: all 120ms ease;
}

.filter-pill:hover {
  border-color: var(--border-strong);
  color: var(--text-primary);
}

.filter-pill.is-active {
  background: var(--brand-soft);
  border-color: var(--brand-primary);
  color: var(--brand-primary);
  font-weight: 600;
}

.filter-pill.has-alert:not(.is-active) {
  border-color: var(--status-warning-border);
  color: var(--status-warning-fg);
  background: var(--status-warning-bg);
}

.scale-legend {
  font-size: 11.5px;
  color: var(--text-muted);
}

.scale-legend kbd {
  font-family: var(--font-mono);
  font-size: 10.5px;
  padding: 1px 5px;
  border-radius: 4px;
  background: var(--surface-card);
  border: 1px solid var(--border-default);
  color: var(--text-secondary);
}

.empty-tasks {
  flex: 1;
  display: grid;
  place-items: center;
  padding: 48px 20px;
  text-align: center;
  font-size: 13px;
  color: var(--text-muted);
}

.drawer-table-scroll {
  flex: 1;
  min-height: 0;
  overflow: auto;
}

.drawer-table-scroll.has-batch-bar {
  padding-bottom: 72px;
}

.task-grid-table {
  table-layout: auto;
}

.pm-checkbox {
  width: 15px;
  height: 15px;
  accent-color: var(--brand-primary);
  cursor: pointer;
  vertical-align: middle;
}

.pm-checkbox:disabled {
  cursor: not-allowed;
  opacity: 0.35;
}

.is-drag-select-cell {
  cursor: pointer;
  user-select: none;
}

.task-grid-table tbody tr.is-unscored {
  background: var(--surface-subtle);
}

.task-grid-table tbody tr.is-carried-out {
  background: var(--surface-subtle);
}

.task-grid-table tbody tr.is-excluded {
  opacity: 0.6;
  background: var(--surface-canvas);
}

/* 拖移/勾选态优先级最高，保证 120fps 划选高亮清晰 */
.task-grid-table tbody tr.pm-grid-row.is-selected {
  background: var(--surface-selected);
}

.task-grid-table tbody tr.pm-grid-row.is-selected > td:first-child {
  box-shadow: inset 3px 0 0 var(--brand-primary);
}

.task-meta-line {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
  margin-bottom: 4px;
}

.code-link {
  border: none;
  background: transparent;
  padding: 0;
  font-size: 11px;
  color: var(--brand-primary);
  cursor: pointer;
}

.code-link:hover {
  text-decoration: underline;
}

.task-desc {
  font-size: 12.5px;
  color: var(--text-primary);
  line-height: 1.45;
  white-space: normal;
  word-break: break-word;
}

.delivery-cell {
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.sprint-tag-text {
  font-size: 11.5px;
  font-weight: 600;
  color: var(--text-secondary);
}

.delivery-badges {
  display: flex;
  align-items: center;
  gap: 4px;
  flex-wrap: wrap;
}

.carry-out-badge {
  font-size: 10.5px;
  font-weight: 700;
  color: var(--status-danger-fg);
  background: var(--status-danger-bg);
  border: 1px solid var(--status-danger-border);
  padding: 0 5px;
  border-radius: 4px;
  line-height: 18px;
  white-space: nowrap;
}

.carry-in-badge {
  font-size: 10.5px;
  font-weight: 600;
  color: var(--status-warning-fg);
  background: var(--status-warning-bg);
  border: 1px solid var(--status-warning-border);
  padding: 0 5px;
  border-radius: 4px;
  line-height: 18px;
  white-space: nowrap;
}

.self-score-cell {
  display: flex;
  flex-direction: column;
  gap: 3px;
}

.self-score-top {
  display: flex;
  align-items: center;
  gap: 6px;
}

.self-score-num {
  font-size: 13.5px;
  font-weight: 800;
  color: var(--status-info-fg);
}

.self-score-num.is-skipped-val {
  color: var(--text-muted);
  text-decoration: line-through;
}

.adopt-inline-btn {
  border: 1px solid var(--status-info-border);
  background: var(--status-info-bg);
  color: var(--status-info-fg);
  font-size: 10.5px;
  font-weight: 600;
  padding: 0 6px;
  border-radius: 4px;
  line-height: 18px;
  cursor: pointer;
  transition: all 100ms ease;
}

.adopt-inline-btn:hover {
  background: #0284c7;
  border-color: #0284c7;
  color: #ffffff;
}

.self-comment-text {
  font-size: 11.5px;
  color: var(--text-secondary);
  line-height: 1.4;
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
  word-break: break-word;
}

.final-task-score {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 3px;
  font-size: 13.5px;
  font-weight: 800;
  color: var(--brand-primary);
}

.final-task-score.is-divergent {
  color: var(--status-warning-fg);
}

.task-div-icon {
  color: #d97706;
  font-size: 12px;
}

.score-editor {
  display: flex;
  align-items: center;
  gap: 5px;
  flex-wrap: nowrap;
}

.quick-pills {
  display: inline-flex;
  align-items: center;
  gap: 3px;
}

.quick-pill {
  height: 25px;
  min-width: 28px;
  padding: 0 4px;
  border-radius: 5px;
  border: 1px solid var(--border-subtle);
  background: var(--surface-card);
  color: var(--text-secondary);
  font-size: 11px;
  font-weight: 600;
  cursor: pointer;
  transition: background-color 80ms ease, border-color 80ms ease, color 80ms ease;
}

.quick-pill:hover {
  border-color: var(--brand-primary);
  color: var(--brand-primary);
}

.quick-pill.is-active {
  font-weight: 700;
  box-shadow: inset 0 0 0 1px currentColor;
}

.score-input {
  width: 56px;
  height: 26px;
  padding: 0 6px;
  border-radius: 6px;
  border: 1px solid var(--border-default);
  background: var(--surface-card);
  font-size: 12.5px;
  font-weight: 700;
  color: var(--text-primary);
  text-align: center;
}

.score-input.is-empty {
  border-color: #f59e0b;
  background: var(--status-warning-bg);
}

.score-input:focus {
  outline: none;
  border-color: var(--brand-primary);
  box-shadow: var(--focus-ring);
}

.readonly-score {
  display: inline-flex;
  align-items: baseline;
  gap: 3px;
}

.score-num {
  font-size: 14.5px;
  font-weight: 700;
  color: var(--text-primary);
}

.score-empty {
  font-size: 12px;
  color: var(--text-muted);
}

.score-denom {
  font-size: 11px;
  color: var(--text-muted);
}

.excluded-label {
  font-size: 11.5px;
  color: var(--text-muted);
  font-style: italic;
}

.comment-input {
  width: 100%;
  height: 26px;
  padding: 0 7px;
  border-radius: 5px;
  border: 1px solid transparent;
  background: transparent;
  font-size: 12px;
  color: var(--text-primary);
  transition: border-color 120ms ease, background-color 120ms ease;
}

.comment-input:hover {
  border-color: var(--border-subtle);
  background: var(--surface-card);
}

.comment-input:focus {
  outline: none;
  border-color: var(--brand-primary);
  background: var(--surface-card);
  box-shadow: var(--focus-ring);
}

.readonly-comment {
  font-size: 12px;
  color: var(--text-secondary);
  line-height: 1.45;
}

.exclude-reason-text {
  font-size: 11.5px;
  color: var(--text-muted);
}

.exclude-icon-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 24px;
  height: 24px;
  border: none;
  border-radius: 5px;
  background: transparent;
  cursor: pointer;
  transition: background-color 100ms ease, color 100ms ease;
}

.exclude-icon-btn.is-remove {
  color: #dc2626;
}

.exclude-icon-btn.is-remove:hover {
  background: var(--status-danger-bg);
}

.exclude-icon-btn.is-restore {
  color: #16a34a;
}

.exclude-icon-btn.is-restore:hover {
  background: var(--status-success-bg);
}

/* 抽屉内底部居中悬浮批量操作栏 */
.perf-batch-bar {
  position: absolute;
  left: 50%;
  bottom: 16px;
  transform: translateX(-50%);
  z-index: 30;
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 8px 14px;
  border-radius: 12px;
  border: 1px solid oklch(0.32 0.025 255);
  background: oklch(0.2 0.025 255);
  color: #f8fafc;
  box-shadow: 0 12px 30px oklch(0.15 0.03 255 / 0.28);
}

.perf-batch-bar .batch-count {
  font-size: 13px;
  margin-right: 4px;
  color: #f8fafc;
  white-space: nowrap;
}

.perf-batch-bar :deep(.el-button:not(.el-button--primary):not(.el-button--success):not(.el-button--danger)) {
  background: oklch(0.28 0.022 255);
  border-color: oklch(0.38 0.025 255);
  color: #f1f5f9;
}

.perf-batch-bar :deep(.el-button:not(.el-button--primary):not(.el-button--success):not(.el-button--danger):hover:not(:disabled)) {
  background: oklch(0.34 0.025 255);
  border-color: oklch(0.46 0.03 255);
  color: #ffffff;
}

.perf-batch-bar .batch-cancel-btn {
  border: none;
  background: transparent;
  padding: 4px 8px;
  border-radius: 6px;
  color: oklch(0.84 0.015 250);
  font-size: 12px;
  font-family: inherit;
  cursor: pointer;
  white-space: nowrap;
  transition: background-color 120ms ease, color 120ms ease;
}

.perf-batch-bar .batch-cancel-btn:hover {
  background: oklch(0.3 0.025 255);
  color: #ffffff;
}

.batch-bar-enter-active,
.batch-bar-leave-active {
  transition: all 180ms cubic-bezier(0.16, 1, 0.3, 1);
}

.batch-bar-enter-from,
.batch-bar-leave-to {
  opacity: 0;
  transform: translate(-50%, 14px);
}
</style>

<style>
/* Element Plus Popover 挂载在 body 上，使用非 scoped 类保证样式生效 */
.perf-batch-popover .batch-pop-panel {
  display: flex;
  flex-direction: column;
}

.perf-batch-popover .batch-pop-title {
  font-size: 12px;
  font-weight: 600;
  color: var(--text-secondary);
  margin-bottom: 7px;
}

.perf-batch-popover .batch-preset-row {
  display: grid;
  grid-template-columns: repeat(5, minmax(0, 1fr));
  gap: 5px;
}

.perf-batch-popover .batch-preset-btn {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 1px;
  padding: 5px 4px;
  border-radius: 6px;
  border: 1px solid transparent;
  font-size: 10.5px;
  cursor: pointer;
  transition: transform 100ms ease, filter 100ms ease;
}

.perf-batch-popover .batch-preset-btn:hover {
  filter: brightness(0.95);
  transform: translateY(-1px);
}

.perf-batch-popover .batch-preset-btn strong {
  font-size: 12.5px;
  line-height: 1.2;
}

.perf-batch-popover .batch-custom-row {
  display: flex;
  align-items: center;
  gap: 6px;
}

.perf-batch-popover .batch-phrase-list {
  display: flex;
  flex-wrap: wrap;
  gap: 5px;
  margin-bottom: 8px;
}

.perf-batch-popover .batch-phrase-chip {
  border: 1px solid var(--border-subtle);
  background: var(--surface-canvas);
  color: var(--text-secondary);
  font-size: 11px;
  padding: 2px 8px;
  border-radius: 999px;
  cursor: pointer;
  transition: all 100ms ease;
}

.perf-batch-popover .batch-phrase-chip:hover {
  border-color: var(--brand-primary);
  color: var(--brand-primary);
  background: var(--brand-soft);
}
</style>

<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue'
import { useRouter } from 'vue-router'
import dayjs from 'dayjs'
import * as echarts from 'echarts/core'
import { LineChart } from 'echarts/charts'
import { GridComponent, LegendComponent, TooltipComponent } from 'echarts/components'
import { CanvasRenderer } from 'echarts/renderers'
import { ElMessage, ElMessageBox } from 'element-plus'
import {
  ChatLineSquare,
  Check,
  CopyDocument,
  EditPen,
  InfoFilled,
  Lock,
  Promotion
} from '@element-plus/icons-vue'
import {
  formatRichTextSummary,
  getPerformanceGradeMeta,
  getPriorityMeta,
  getStatusMeta,
  getTypeMeta,
  getWorkItemDueMeta,
  PERFORMANCE_QUICK_SCORES,
  PERFORMANCE_SCORE_MAX,
  roundPerformanceScore,
  type PerformanceSelfCycleItemDTO,
  type PerformanceSelfPatchDTO,
  type PerformanceSelfResponseDTO,
  type PerformanceTaskScoreDTO
} from '@proj-manager/shared'
import { performanceApi } from '@/api/performance'
import { useAuthStore } from '@/stores/auth'
import { useDragSelect } from '@/composables/useDragSelect'
import { useUiPreferences } from '@/composables/useUiPreferences'
import { copyText } from '@/utils/clipboard'
import { buildChartTooltipBase, getChartTheme } from '@/utils/chart-theme'

echarts.use([LineChart, GridComponent, LegendComponent, TooltipComponent, CanvasRenderer])

const router = useRouter()
const auth = useAuthStore()
const { isDark } = useUiPreferences()

const loading = ref(false)
const submittingSelf = ref(false)
const savingSummary = ref(false)
const payload = ref<PerformanceSelfResponseDTO | null>(null)
const selectedCycleId = ref<number | null>(null)
const trendChartEl = ref<HTMLDivElement | null>(null)
let chart: echarts.ECharts | null = null

type SelfTaskFilter = 'all' | 'unscored' | 'carried' | 'excluded'
const activeFilter = ref<SelfTaskFilter>('all')

const selfScoreDrafts = reactive<Record<number, string>>({})
const selfCommentDrafts = reactive<Record<number, string>>({})
const selfSummaryDraft = ref('')
const scoreInputRefs = new Map<number, HTMLInputElement>()

// 非响应式并发序列与静态元数据缓存（保障研发端连续自评 0ms 响应）
const selfTaskReqSeq = new Map<number, number>()
const inFlightSelfTaskIds = new Set<number>()

interface CachedSelfTaskMeta {
  key: string
  shortDesc: string
  typeMeta: ReturnType<typeof getTypeMeta>
  priorityMeta: ReturnType<typeof getPriorityMeta>
  statusMeta: ReturnType<typeof getStatusMeta>
  dueBadge: ReturnType<typeof getWorkItemDueMeta> | null
}
const selfTaskStaticMetaCache = new Map<number, CachedSelfTaskMeta>()

function getTaskStaticMeta(t: PerformanceTaskScoreDTO): CachedSelfTaskMeta {
  const key = `${t.statusSnapshot}|${t.dueDateSnapshot ?? ''}|${t.completedAtSnapshot ?? ''}|${t.isCarriedOutOfCycle ? 1 : 0}|${t.workItemType}|${t.priority}|${t.description.length}`
  const cached = selfTaskStaticMetaCache.get(t.id)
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

  const built: CachedSelfTaskMeta = {
    key,
    shortDesc: formatRichTextSummary(t.description, 160),
    typeMeta: getTypeMeta(t.workItemType),
    priorityMeta: getPriorityMeta(t.priority),
    statusMeta: getStatusMeta(t.statusSnapshot),
    dueBadge
  }
  selfTaskStaticMetaCache.set(t.id, built)
  return built
}

// 批量勾选自评
const selectedIds = ref<number[]>([])
const batchLoading = ref(false)
const batchScorePopoverVisible = ref(false)
const batchCommentPopoverVisible = ref(false)
const batchScoreInput = ref<string>('8.5')
const batchCommentInput = ref<string>('')

const SELF_COMMENT_PRESETS = [
  '按期高质量完成并自测通过',
  '按期完成开发联调上线',
  '核心难点攻坚已交付',
  '因需求变更/依赖轻微延期',
  '存在遗留问题下个迭代优化'
]

const currentItem = computed<PerformanceSelfCycleItemDTO | null>(() => {
  if (!payload.value || payload.value.items.length === 0) return null
  return (
    payload.value.items.find((i) => i.cycleId === selectedCycleId.value) ??
    payload.value.items[0]
  )
})

const isDraftMode = computed(() => currentItem.value?.status === 'DRAFT')
const canSelfEdit = computed(
  () =>
    Boolean(
      currentItem.value &&
        currentItem.value.status === 'DRAFT' &&
        currentItem.value.selfReviewEnabled &&
        currentItem.value.review.selfReviewStatus === 'PENDING'
    )
)

const selfWeightPct = computed(() => Math.round((currentItem.value?.selfWeight ?? 0.4) * 100))
const managerWeightPct = computed(() => Math.round((currentItem.value?.managerWeight ?? 0.6) * 100))

const isDeadlineOverdue = computed(() => {
  const dl = currentItem.value?.selfReviewDeadline
  if (!dl || !canSelfEdit.value) return false
  return dayjs().format('YYYY-MM-DD') > dl
})

const gradeMeta = computed(() =>
  getPerformanceGradeMeta(currentItem.value?.review.finalGrade)
)

const onTimeRate = computed(() => {
  const r = currentItem.value?.review
  if (!r || r.taskCount === 0) return '—'
  return `${Math.round((r.onTimeTaskCount / r.taskCount) * 100)}%`
})

const allTasks = computed(() => currentItem.value?.review.tasks ?? [])

const unselfScoredCount = computed(
  () => allTasks.value.filter((t) => !t.isExcluded && t.selfScore === null).length
)
const carriedCount = computed(
  () =>
    allTasks.value.filter(
      (t) => !t.isExcluded && (t.isCarriedOutOfCycle || t.carryOverCountSnapshot > 0)
    ).length
)
const excludedCount = computed(() => allTasks.value.filter((t) => t.isExcluded).length)

const selfProgressPercent = computed(() => {
  const r = currentItem.value?.review
  if (!r || r.taskCount === 0) return 100
  return Math.round((r.selfScoredTaskCount / r.taskCount) * 100)
})

const filteredTasks = computed(() => {
  return allTasks.value.filter((t) => {
    if (activeFilter.value === 'unscored') return !t.isExcluded && t.selfScore === null
    if (activeFilter.value === 'carried')
      return !t.isExcluded && (t.isCarriedOutOfCycle || t.carryOverCountSnapshot > 0)
    if (activeFilter.value === 'excluded') return t.isExcluded
    return true
  })
})

function canSelectTask(task: PerformanceTaskScoreDTO): boolean {
  return canSelfEdit.value && !task.isExcluded
}

const selectableIds = computed(() =>
  filteredTasks.value.filter((t) => canSelectTask(t)).map((t) => t.id)
)
const selectedSet = computed(() => new Set(selectedIds.value))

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
  if (!canSelfEdit.value || selectableIds.value.length === 0) return
  selectedIds.value = allSelectableChecked.value ? [] : [...selectableIds.value]
  dragSelect.resetAnchor()
}

function clearSelection() {
  selectedIds.value = []
  batchScorePopoverVisible.value = false
  batchCommentPopoverVisible.value = false
  dragSelect.resetAnchor()
}

function syncDraftsFromCurrent(resetAll = false) {
  if (resetAll) {
    for (const k of Object.keys(selfScoreDrafts)) delete selfScoreDrafts[Number(k)]
    for (const k of Object.keys(selfCommentDrafts)) delete selfCommentDrafts[Number(k)]
  }
  const item = currentItem.value
  selfSummaryDraft.value = item?.review.selfSummary ?? ''
  if (!item) return
  for (const t of item.review.tasks) {
    if (inFlightSelfTaskIds.has(t.id)) continue
    selfScoreDrafts[t.id] = t.selfScore !== null ? String(t.selfScore) : ''
    selfCommentDrafts[t.id] = t.selfComment ?? ''
  }
}

function recomputeLocalSelfReviewMetrics(item: PerformanceSelfCycleItemDTO) {
  let scored = 0
  let sum = 0
  for (const t of item.review.tasks) {
    if (t.isExcluded) continue
    if (t.selfScore !== null) {
      scored++
      sum += t.selfScore
    }
  }
  item.review.selfScoredTaskCount = scored
  item.review.selfAvgScore = scored > 0 ? roundPerformanceScore(sum / scored, 2) : null
}

function applySelfPatch(
  patch: PerformanceSelfPatchDTO,
  options?: { syncDrafts?: boolean; skipReviewMetrics?: boolean }
) {
  const item = payload.value?.items.find((i) => i.cycleId === patch.cycleId)
  if (!item) return

  if (!options?.skipReviewMetrics) {
    item.review.taskCount = patch.review.taskCount
    item.review.excludedTaskCount = patch.review.excludedTaskCount
    item.review.selfScoredTaskCount = patch.review.selfScoredTaskCount
    item.review.selfAvgScore = patch.review.selfAvgScore
  }
  item.review.selfReviewStatus = patch.review.selfReviewStatus
  item.review.selfSubmittedAt = patch.review.selfSubmittedAt
  item.review.selfSummary = patch.review.selfSummary

  for (const tp of patch.updatedTasks) {
    if (inFlightSelfTaskIds.has(tp.id)) continue
    const task = item.review.tasks.find((t) => t.id === tp.id)
    if (!task) continue
    task.selfScore = tp.selfScore
    task.selfComment = tp.selfComment
    task.selfScoredAt = tp.selfScoredAt
    task.updatedAt = tp.updatedAt
    if (options?.syncDrafts) {
      selfScoreDrafts[tp.id] = tp.selfScore !== null ? String(tp.selfScore) : ''
      selfCommentDrafts[tp.id] = tp.selfComment ?? ''
    }
  }
}

function applyResponse(res: PerformanceSelfResponseDTO, isInitial = false) {
  payload.value = res
  if (res.items.length === 0) {
    selectedCycleId.value = null
  } else if (isInitial || !res.items.some((i) => i.cycleId === selectedCycleId.value)) {
    const pendingDraft = res.items.find(
      (i) => i.status === 'DRAFT' && i.review.selfReviewStatus === 'PENDING'
    )
    selectedCycleId.value = (pendingDraft ?? res.items[0]).cycleId
  }
  syncDraftsFromCurrent(isInitial)
  const validSet = new Set(selectableIds.value)
  selectedIds.value = selectedIds.value.filter((id) => validSet.has(id))
}

function disposeChart() {
  if (chart) {
    chart.dispose()
    chart = null
  }
}

function renderTrendChart() {
  disposeChart()
  if (!trendChartEl.value || !payload.value || payload.value.trend.length < 2) return
  const ct = getChartTheme(isDark.value)
  chart = echarts.init(trendChartEl.value)
  const hasDualSeries = payload.value.trend.some(
    (t) => t.selfAvgScore !== null || t.managerAvgScore !== null
  )
  const series: echarts.EChartsCoreOption[] = [
    {
      name: '最终月度均分',
      type: 'line',
      smooth: true,
      symbolSize: 8,
      areaStyle: { color: ct.areaBlue },
      lineStyle: { width: 2.5, color: '#3b82f6' },
      itemStyle: { color: '#3b82f6' },
      data: payload.value.trend.map((t) => t.avgScore)
    }
  ]
  if (hasDualSeries) {
    series.push(
      {
        name: '我的自评均分',
        type: 'line',
        smooth: true,
        connectNulls: true,
        symbolSize: 6,
        lineStyle: { width: 1.8, type: 'dashed', color: '#38bdf8' },
        itemStyle: { color: '#38bdf8' },
        data: payload.value.trend.map((t) => t.selfAvgScore)
      },
      {
        name: '管理复评均分',
        type: 'line',
        smooth: true,
        connectNulls: true,
        symbolSize: 6,
        lineStyle: { width: 1.8, type: 'dashed', color: '#f59e0b' },
        itemStyle: { color: '#f59e0b' },
        data: payload.value.trend.map((t) => t.managerAvgScore)
      }
    )
  }

  chart.setOption({
    textStyle: { fontFamily: 'DM Sans, Noto Sans SC, PingFang SC, sans-serif', color: ct.textSecondary },
    tooltip: {
      ...buildChartTooltipBase(ct),
      trigger: 'axis',
      valueFormatter: (val: unknown) =>
        typeof val === 'number' ? `${val.toFixed(2)} / ${PERFORMANCE_SCORE_MAX}` : '—'
    },
    legend: hasDualSeries
      ? { top: 0, itemWidth: 12, itemHeight: 8, textStyle: { fontSize: 11.5, color: ct.textSecondary } }
      : undefined,
    grid: { left: 40, right: 20, top: hasDualSeries ? 34 : 20, bottom: 26 },
    xAxis: {
      type: 'category',
      data: payload.value.trend.map((t) => t.month),
      axisTick: { show: false },
      axisLine: { lineStyle: { color: ct.axisLine } },
      axisLabel: { color: ct.textSecondary, fontSize: 11.5 }
    },
    yAxis: {
      type: 'value',
      min: 0,
      max: PERFORMANCE_SCORE_MAX,
      interval: 2,
      splitLine: { lineStyle: { color: ct.splitLine } },
      axisLabel: { color: ct.textMuted, fontSize: 11 }
    },
    series
  })
}

watch(isDark, () => {
  renderTrendChart()
})

async function loadData() {
  loading.value = true
  try {
    const res = await performanceApi.getMy()
    applyResponse(res, true)
    await nextTick()
    renderTrendChart()
  } finally {
    loading.value = false
  }
}

function setScoreInputRef(taskId: number, el: unknown) {
  if (el instanceof HTMLInputElement) {
    scoreInputRefs.set(taskId, el)
  } else {
    scoreInputRefs.delete(taskId)
  }
}

async function saveQuickSelfScore(task: PerformanceTaskScoreDTO, value: number) {
  if (!canSelfEdit.value || task.isExcluded) return
  selfScoreDrafts[task.id] = String(value)
  if (task.selfScore === value) return
  await persistSelfTaskPatch(task, { selfScore: value })
}

async function commitSelfScoreInput(task: PerformanceTaskScoreDTO, moveToNext = false) {
  if (!canSelfEdit.value || task.isExcluded) return
  const raw = (selfScoreDrafts[task.id] ?? '').trim()
  const max = currentItem.value?.scoreMax || PERFORMANCE_SCORE_MAX
  let parsed: number | null = null
  if (raw !== '') {
    const n = Number(raw)
    if (!Number.isFinite(n) || n < 0 || n > max) {
      ElMessage.warning(`请输入 0 ~ ${max} 之间的有效分值`)
      selfScoreDrafts[task.id] = task.selfScore !== null ? String(task.selfScore) : ''
      return
    }
    parsed = Math.round(n * 10) / 10
    selfScoreDrafts[task.id] = String(parsed)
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

  if (parsed !== task.selfScore) {
    await persistSelfTaskPatch(task, { selfScore: parsed })
  }
}

async function commitSelfCommentInput(task: PerformanceTaskScoreDTO) {
  if (!canSelfEdit.value || task.isExcluded) return
  const nextVal = (selfCommentDrafts[task.id] ?? '').trim() || null
  const prevVal = (task.selfComment ?? '').trim() || null
  if (nextVal === prevVal) return
  await persistSelfTaskPatch(task, { selfComment: nextVal })
}

async function persistSelfTaskPatch(
  task: PerformanceTaskScoreDTO,
  body: { selfScore?: number | null; selfComment?: string | null }
) {
  const item = currentItem.value
  if (!item) return

  const prev = { selfScore: task.selfScore, selfComment: task.selfComment }
  const seq = (selfTaskReqSeq.get(task.id) ?? 0) + 1
  selfTaskReqSeq.set(task.id, seq)
  inFlightSelfTaskIds.add(task.id)

  // 0ms 乐观更新单条任务自评分与顶部自评均分
  if (body.selfScore !== undefined) {
    task.selfScore = body.selfScore
    recomputeLocalSelfReviewMetrics(item)
  }
  if (body.selfComment !== undefined) {
    task.selfComment = body.selfComment
  }

  try {
    const patch = await performanceApi.updateMyTaskScore(task.id, body)
    if (selfTaskReqSeq.get(task.id) === seq) {
      inFlightSelfTaskIds.delete(task.id)
    }
    applySelfPatch(patch, { skipReviewMetrics: inFlightSelfTaskIds.size > 0 })
  } catch {
    if (selfTaskReqSeq.get(task.id) === seq) {
      inFlightSelfTaskIds.delete(task.id)
      task.selfScore = prev.selfScore
      task.selfComment = prev.selfComment
      selfScoreDrafts[task.id] = prev.selfScore !== null ? String(prev.selfScore) : ''
      selfCommentDrafts[task.id] = prev.selfComment ?? ''
      recomputeLocalSelfReviewMetrics(item)
    }
  }
}

async function commitSelfSummary() {
  if (!canSelfEdit.value || !currentItem.value) return
  const nextVal = selfSummaryDraft.value.trim() || null
  const prevVal = (currentItem.value.review.selfSummary ?? '').trim() || null
  if (nextVal === prevVal) return
  savingSummary.value = true
  try {
    const patch = await performanceApi.updateMySummary(currentItem.value.cycleId, nextVal)
    applySelfPatch(patch)
    ElMessage.success('月度自评总结已自动保存')
  } finally {
    savingSummary.value = false
  }
}

async function applyBatchSelfUpdate(
  body: { selfScore?: number | null; selfComment?: string | null },
  successText: string
) {
  if (!canSelfEdit.value || !currentItem.value || selectedIds.value.length === 0 || batchLoading.value) {
    return
  }
  batchLoading.value = true
  try {
    const res = await performanceApi.batchUpdateMyTaskScores(
      currentItem.value.cycleId,
      [...selectedIds.value],
      body
    )
    applySelfPatch(res.patch, { syncDrafts: true })
    ElMessage.success(`${successText}（已更新 ${res.updatedCount} 条）`)
    batchScorePopoverVisible.value = false
    batchCommentPopoverVisible.value = false
  } finally {
    batchLoading.value = false
  }
}

async function applyBatchCustomSelfScore() {
  const raw = batchScoreInput.value.trim()
  const max = currentItem.value?.scoreMax || PERFORMANCE_SCORE_MAX
  const n = Number(raw)
  if (!raw || !Number.isFinite(n) || n < 0 || n > max) {
    ElMessage.warning(`请输入 0 ~ ${max} 之间的有效分值`)
    return
  }
  const selfScore = Math.round(n * 10) / 10
  batchScoreInput.value = String(selfScore)
  await applyBatchSelfUpdate({ selfScore }, `已批量自评 ${selfScore} 分`)
}

async function applyBatchSelfComment(comment: string | null) {
  await applyBatchSelfUpdate(
    { selfComment: comment },
    comment ? '已批量更新自评说明' : '已批量清空自评说明'
  )
  if (comment === null) {
    batchCommentInput.value = ''
  }
}

async function handleSubmitSelfReview() {
  if (!canSelfEdit.value || !currentItem.value) return
  if (unselfScoredCount.value > 0) {
    ElMessage.warning(`您还有 ${unselfScoredCount.value} 条任务细项未填写自评分，请全部打完后再提交`)
    activeFilter.value = 'unscored'
    return
  }

  // 提交前确保未失焦的总结先落库
  await commitSelfSummary()

  const item = currentItem.value
  const avgText = item.review.selfAvgScore !== null ? item.review.selfAvgScore.toFixed(2) : '—'

  try {
    await ElMessageBox.confirm(
      `确认提交「${item.title}」的个人绩效自评吗？\n\n共 ${item.review.taskCount} 项计分任务，当前自评均分 ${avgText} / ${item.scoreMax}（最终分 = 自评 ${selfWeightPct.value}% + 管理复评 ${managerWeightPct.value}%）。提交后自评分将锁定为只读，如需修改请联系管理员退回。`,
      '确认提交自评',
      {
        type: 'info',
        confirmButtonText: '确认提交自评',
        cancelButtonText: '再检查一下'
      }
    )
  } catch {
    return
  }

  submittingSelf.value = true
  try {
    const res = await performanceApi.submitMySelfReview(item.cycleId)
    applyResponse(res, false)
    clearSelection()
    ElMessage.success(res.message)
  } finally {
    submittingSelf.value = false
  }
}

function formatCycleOptionLabel(item: PerformanceSelfCycleItemDTO): string {
  if (item.status === 'DRAFT') {
    if (item.review.selfReviewStatus === 'SUBMITTED') {
      return `${item.month} · 已提交自评（待复评）`
    }
    if (item.review.selfReviewStatus === 'SKIPPED') {
      return `${item.month} · 已跳过自评`
    }
    return `${item.month} · 待自评（${item.review.selfScoredTaskCount}/${item.review.taskCount}）`
  }
  const scoreText = item.review.avgScore !== null ? `${item.review.avgScore.toFixed(2)}分` : '—'
  return `${item.month} · ${item.review.finalGrade ?? '-'}档（${scoreText}）`
}

function openWorkItem(code: string) {
  const url = router.resolve({ path: '/requirements', query: { keyword: code } }).href
  window.open(url, '_blank', 'noopener')
}

async function copySelfMarkdown() {
  if (!currentItem.value || currentItem.value.status !== 'FINALIZED') return
  const item = currentItem.value
  const r = item.review
  const selfPct = Math.round(item.selfWeight * 100)
  const mgrPct = Math.round(item.managerWeight * 100)
  const useDual = item.selfReviewEnabled && r.selfReviewStatus !== 'SKIPPED'

  const lines: string[] = [
    `# ${item.title} — ${auth.user?.realName || '本人'} 个人绩效凭据`,
    '',
    `- **考核月份**：${item.month}`,
    `- **汇总迭代**：${item.sprints.map((s) => s.sprintName).join(' + ') || '—'}`,
    `- **计分权重**：${useDual ? `员工自评 ${selfPct}% + 管理复评 ${mgrPct}%` : '管理复评 100%'}`,
    `- **最终等级**：**${r.finalGrade ?? '—'}**`,
    `- **最终月度平均分**：**${r.avgScore !== null ? r.avgScore.toFixed(2) : '—'} / ${item.scoreMax}**（总分 ${r.totalScore !== null ? r.totalScore.toFixed(2) : '—'} ÷ 计分任务 ${r.taskCount} 项）`,
    ...(useDual
      ? [
          `- **双评均分**：自评 ${r.selfAvgScore !== null ? r.selfAvgScore.toFixed(2) : '—'} ｜ 管理复评 ${r.managerAvgScore !== null ? r.managerAvgScore.toFixed(2) : '—'}`
        ]
      : []),
    ...(r.selfSummary ? [`- **我的自评总结**：${r.selfSummary}`] : []),
    ...(r.behaviorComment ? [`- **平时表现与评语**：${r.behaviorComment}`] : []),
    '',
    '## 任务细项得分明细',
    ''
  ]
  for (const t of r.tasks) {
    const desc = formatRichTextSummary(t.description, 100)
    if (t.isExcluded) {
      lines.push(`- [已排除] [${t.workItemCode}] ${desc}（原因：${t.excludeReason || '无'}）`)
    } else if (useDual) {
      const scorePart = `最终 **${t.score !== null ? t.score.toFixed(2) : '—'}**（自评 ${t.selfScore !== null ? t.selfScore.toFixed(1) : '—'} / 管理 ${t.managerScore !== null ? t.managerScore.toFixed(1) : '—'}）`
      const comments = [
        t.selfComment ? `自评：${t.selfComment}` : '',
        t.comment ? `管理：${t.comment}` : ''
      ]
        .filter(Boolean)
        .join('；')
      lines.push(`- ${scorePart} [${t.workItemCode}] ${desc}${comments ? ` — ${comments}` : ''}`)
    } else {
      lines.push(
        `- **${t.score !== null ? t.score.toFixed(2) : '—'}分** [${t.workItemCode}] ${desc}${t.comment ? ` — ${t.comment}` : ''}`
      )
    }
  }
  await copyText(lines.join('\n'))
  ElMessage.success('已复制本人绩效凭据到剪贴板')
}

function handleResize() {
  chart?.resize()
}

function handleGlobalKeydown(event: KeyboardEvent) {
  if (event.key !== 'Escape' || selectedIds.value.length === 0) return
  if (batchScorePopoverVisible.value || batchCommentPopoverVisible.value) {
    batchScorePopoverVisible.value = false
    batchCommentPopoverVisible.value = false
    return
  }
  const target = event.target as HTMLElement | null
  if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA')) return
  clearSelection()
}

watch(selectedCycleId, () => {
  activeFilter.value = 'all'
  clearSelection()
  syncDraftsFromCurrent(true)
  void nextTick(() => renderTrendChart())
})

watch(activeFilter, () => {
  const validSet = new Set(selectableIds.value)
  selectedIds.value = selectedIds.value.filter((id) => validSet.has(id))
  dragSelect.resetAnchor()
})

watch(
  () => payload.value?.trend.length,
  async () => {
    await nextTick()
    renderTrendChart()
  }
)

onMounted(() => {
  window.addEventListener('resize', handleResize)
  window.addEventListener('keydown', handleGlobalKeydown)
  void loadData()
})

onBeforeUnmount(() => {
  window.removeEventListener('resize', handleResize)
  window.removeEventListener('keydown', handleGlobalKeydown)
  disposeChart()
})
</script>

<template>
  <div class="self-perf-page">
    <header class="self-header">
      <div class="flex flex-wrap items-center justify-between gap-3">
        <div>
          <div class="flex items-center gap-2.5 flex-wrap">
            <h1 class="text-lg font-bold m-0 text-slate-900">我的月度绩效</h1>
            <span class="role-badge">
              <el-icon :size="11" style="vertical-align: -1px"><Lock /></el-icon>
              个人隐私视图 · 仅本人可见
            </span>
            <span class="pm-kicker">MY PERFORMANCE</span>
          </div>
          <p class="text-xs text-slate-500 mt-1 mb-0">
            管理者开启月度考核后，您可在此完成本人任务细项自评并提交；定稿开放后可查阅双评明细与历史走势（严禁查看其他同事数据）
          </p>
        </div>

        <div v-if="payload && payload.items.length > 0" class="flex items-center gap-2 flex-wrap">
          <el-select v-model="selectedCycleId" size="small" style="width: 246px" placeholder="选择考核月份">
            <el-option
              v-for="item in payload.items"
              :key="item.cycleId"
              :label="formatCycleOptionLabel(item)"
              :value="item.cycleId"
            />
          </el-select>

          <el-button
            v-if="currentItem && currentItem.status === 'FINALIZED'"
            size="small"
            :icon="CopyDocument"
            @click="copySelfMarkdown"
          >
            复制个人凭据
          </el-button>
        </div>
      </div>
    </header>

    <div
      v-loading="loading"
      class="self-body"
      :class="{ 'has-batch-bar': selectedIds.length > 0 && canSelfEdit }"
    >
      <div v-if="!loading && !currentItem" class="pm-card empty-state">
        <div class="empty-title">暂无待自评或已归档开放的个人绩效记录</div>
        <div class="empty-desc">
          每月月初管理者创建绩效考核后，您的本月任务明细将出现在此供您自评提交；定稿归档后可查看最终双评凭据。
        </div>
      </div>

      <!-- ================================================================= -->
      <!-- 模式 A：草稿态自评工作台（严格隐藏管理复评分、评语与等级） -->
      <!-- ================================================================= -->
      <template v-else-if="currentItem && isDraftMode">
        <div class="pm-card draft-hero-card">
          <div class="draft-hero-left">
            <div class="hero-title-row">
              <h2 class="hero-title">{{ currentItem.title }}</h2>
              <span
                class="self-stage-pill"
                :class="{
                  'is-pending': currentItem.review.selfReviewStatus === 'PENDING',
                  'is-submitted': currentItem.review.selfReviewStatus === 'SUBMITTED',
                  'is-skipped': currentItem.review.selfReviewStatus === 'SKIPPED'
                }"
              >
                <template v-if="currentItem.review.selfReviewStatus === 'PENDING'">待自评提交</template>
                <template v-else-if="currentItem.review.selfReviewStatus === 'SUBMITTED'">
                  已提交自评 · 等待管理复评
                </template>
                <template v-else>已跳过自评</template>
              </span>
              <span class="formula-badge font-mono-code">
                计分权重：自评 {{ selfWeightPct }}% + 管理 {{ managerWeightPct }}%
              </span>
              <span
                v-if="currentItem.selfReviewDeadline"
                class="deadline-badge font-mono-code"
                :class="{ 'is-overdue': isDeadlineOverdue }"
              >
                截止 {{ currentItem.selfReviewDeadline }}
              </span>
            </div>

            <div class="sprint-chips">
              <span v-for="sp in currentItem.sprints" :key="sp.id" class="sprint-chip">
                {{ sp.sprintName }}（{{ sp.startDate }} ~ {{ sp.endDate }}）
              </span>
            </div>

            <div
              v-if="currentItem.review.selfReviewStatus === 'SUBMITTED'"
              class="stage-notice is-success"
            >
              <el-icon><Check /></el-icon>
              <span>
                您已于
                {{
                  currentItem.review.selfSubmittedAt
                    ? dayjs(currentItem.review.selfSubmittedAt).format('YYYY-MM-DD HH:mm')
                    : '稍早'
                }}
                提交本月自评并锁定。管理员完成二次复评并定稿归档后，您将看到最终得分、等级与双方对比凭据；如需修改请联系管理员退回。
              </span>
            </div>
            <div
              v-else-if="currentItem.review.selfReviewStatus === 'SKIPPED'"
              class="stage-notice is-muted"
            >
              <el-icon><InfoFilled /></el-icon>
              <span>管理员已跳过本周期的个人自评环节，本月绩效将直接按 100% 管理复评分计算。</span>
            </div>
            <div v-else class="stage-notice is-info">
              <el-icon><InfoFilled /></el-icon>
              <span>
                请对照下方本月双周迭代任务逐项完成 10 分制自评（支持拖移连选批量打分，自动实时保存），全部打完后点击右侧「提交自评」。
              </span>
            </div>
          </div>

          <div class="draft-hero-right">
            <div class="metric-item is-primary">
              <div class="metric-label">我的自评均分（{{ currentItem.scoreMax }} 分制）</div>
              <div class="metric-value font-mono-code">
                {{
                  currentItem.review.selfAvgScore !== null
                    ? currentItem.review.selfAvgScore.toFixed(2)
                    : '—'
                }}
                <span class="metric-unit">/ {{ currentItem.scoreMax }}</span>
              </div>
              <div class="metric-sub font-mono-code">
                已自评 {{ currentItem.review.selfScoredTaskCount }} / {{ currentItem.review.taskCount }} 项（{{ selfProgressPercent }}%）
              </div>
            </div>

            <div v-if="canSelfEdit" class="submit-action-box">
              <el-tooltip
                :disabled="unselfScoredCount === 0"
                :content="`还有 ${unselfScoredCount} 条计分任务未填自评分，全部打完后即可提交`"
                placement="top"
              >
                <el-button
                  type="primary"
                  size="default"
                  :icon="Promotion"
                  :loading="submittingSelf"
                  :disabled="unselfScoredCount > 0"
                  class="submit-self-btn"
                  @click="handleSubmitSelfReview"
                >
                  提交自评
                </el-button>
              </el-tooltip>
              <div class="submit-hint">
                {{ unselfScoredCount > 0 ? `还差 ${unselfScoredCount} 项未自评` : '全部已打分，可提交' }}
              </div>
            </div>
          </div>
        </div>

        <!-- 本月工作自评总结 -->
        <div class="pm-card summary-card">
          <div class="summary-card-head">
            <span class="panel-title">本月工作自评总结（可选）</span>
            <span class="text-xs text-slate-400">
              {{ canSelfEdit ? (savingSummary ? '保存中...' : '失焦自动保存，提交后将一并呈现给管理员参考') : '已锁定' }}
            </span>
          </div>
          <el-input
            v-if="canSelfEdit"
            v-model="selfSummaryDraft"
            type="textarea"
            :rows="2"
            maxlength="2000"
            show-word-limit
            placeholder="简述本月核心产出、攻坚难点、跨团队协作亮点或下月改进方向..."
            @blur="commitSelfSummary"
          />
          <div v-else class="readonly-summary-text">
            {{ currentItem.review.selfSummary || '未填写月度自评总结' }}
          </div>
        </div>

        <!-- 自评任务明细表 -->
        <div class="pm-card panel-card">
          <div class="filter-strip">
            <div class="filter-tabs">
              <button
                type="button"
                class="filter-pill"
                :class="{ 'is-active': activeFilter === 'all' }"
                @click="activeFilter = 'all'"
              >
                全部 ({{ allTasks.length }})
              </button>
              <button
                type="button"
                class="filter-pill"
                :class="{ 'is-active': activeFilter === 'unscored', 'has-alert': unselfScoredCount > 0 }"
                @click="activeFilter = 'unscored'"
              >
                未自评 ({{ unselfScoredCount }})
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
            <div v-if="canSelfEdit" class="scale-legend">
              按住勾选框或行空白处上下拖移连选（支持 <kbd>Shift</kbd> 区间多选）批量自评 · <kbd>Enter</kbd> 跳下一项
            </div>
          </div>

          <div v-if="filteredTasks.length === 0" class="empty-tasks">
            <template v-if="allTasks.length === 0">本月关联的双周迭代中暂无分配给您的任务细项。</template>
            <template v-else>当前筛选条件下暂无任务细项。</template>
          </div>

          <div v-else class="table-wrap">
            <table data-drag-select-root class="pm-grid-table self-grid-table">
              <thead>
                <tr>
                  <th v-if="canSelfEdit" style="width: 38px; text-align: center">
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
                  <th style="width: 36%">任务细项</th>
                  <th style="width: 20%">迭代与交付凭据</th>
                  <th style="width: 24%">我的自评分（{{ currentItem.scoreMax }} 分制）</th>
                  <th style="width: 18%">自评说明（可选）</th>
                </tr>
              </thead>
              <tbody>
                <tr
                  v-for="t in filteredTasks"
                  :key="t.id"
                  v-memo="[
                    t.selfScore,
                    t.selfComment,
                    t.isExcluded,
                    t.excludeReason,
                    t.statusSnapshot,
                    selfScoreDrafts[t.id],
                    selfCommentDrafts[t.id],
                    selectedSet.has(t.id),
                    canSelfEdit,
                    currentItem.scoreMax
                  ]"
                  :data-drag-select-id="canSelectTask(t) ? t.id : undefined"
                  class="pm-grid-row"
                  :class="{
                    'is-excluded': t.isExcluded,
                    'is-unscored': !t.isExcluded && t.selfScore === null && canSelfEdit,
                    'is-carried-out': !t.isExcluded && t.isCarriedOutOfCycle,
                    'is-selected': selectedSet.has(t.id)
                  }"
                  @mousedown="canSelfEdit && dragSelect.onRowBodyMouseDown(t.id, $event)"
                >
                  <td
                    v-if="canSelfEdit"
                    class="pm-grid-cell text-center"
                    :class="{ 'is-drag-select-cell': canSelectTask(t) }"
                    @mousedown.stop="dragSelect.onRowMouseDown(t.id, $event)"
                  >
                    <input
                      type="checkbox"
                      class="pm-checkbox"
                      :checked="selectedSet.has(t.id)"
                      :disabled="!canSelectTask(t)"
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
                    <div class="task-desc">{{ getTaskStaticMeta(t).shortDesc }}</div>
                  </td>

                  <td class="pm-grid-cell">
                    <div class="sprint-label">{{ t.sprintName || '—' }}</div>
                    <div class="badge-row">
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
                      <span v-if="t.isCarriedOutOfCycle" class="carry-badge">跨月结转</span>
                      <span
                        v-if="getTaskStaticMeta(t).dueBadge"
                        class="pm-pill compact-pill"
                        :style="{
                          color: getTaskStaticMeta(t).dueBadge!.color,
                          backgroundColor: getTaskStaticMeta(t).dueBadge!.bgColor,
                          borderColor: getTaskStaticMeta(t).dueBadge!.borderColor
                        }"
                      >
                        {{ getTaskStaticMeta(t).dueBadge!.label }}
                      </span>
                    </div>
                  </td>

                  <td class="pm-grid-cell">
                    <div v-if="t.isExcluded" class="text-xs text-slate-400 italic">已排除不计分</div>
                    <div v-else-if="canSelfEdit" class="score-editor">
                      <div class="quick-pills">
                        <button
                          v-for="preset in PERFORMANCE_QUICK_SCORES"
                          :key="preset.score"
                          type="button"
                          class="quick-pill font-mono-code"
                          :class="{ 'is-active': t.selfScore === preset.score }"
                          :title="`${preset.label}（${preset.score}分）：${preset.hint}`"
                          :style="
                            t.selfScore === preset.score
                              ? {
                                  color: preset.color,
                                  backgroundColor: preset.bgColor,
                                  borderColor: preset.borderColor
                                }
                              : undefined
                          "
                          @click="saveQuickSelfScore(t, preset.score)"
                        >
                          {{ preset.score }}
                        </button>
                      </div>
                      <input
                        :ref="(el) => setScoreInputRef(t.id, el)"
                        v-model="selfScoreDrafts[t.id]"
                        type="number"
                        min="0"
                        :max="currentItem.scoreMax"
                        step="0.5"
                        placeholder="0~10"
                        class="score-input font-mono-code"
                        :class="{ 'is-empty': t.selfScore === null }"
                        @blur="commitSelfScoreInput(t, false)"
                        @keydown.enter.prevent="commitSelfScoreInput(t, true)"
                      />
                    </div>
                    <div v-else class="font-mono-code">
                      <span v-if="t.selfScore !== null" class="score-val">{{ t.selfScore.toFixed(1) }}</span>
                      <span v-else class="text-xs text-slate-400">未自评</span>
                    </div>
                  </td>

                  <td class="pm-grid-cell">
                    <span v-if="t.isExcluded" class="text-xs text-slate-400">
                      排除原因：{{ t.excludeReason || '无' }}
                    </span>
                    <input
                      v-else-if="canSelfEdit"
                      v-model="selfCommentDrafts[t.id]"
                      type="text"
                      class="comment-input"
                      placeholder="填写完成亮点或情况说明..."
                      maxlength="500"
                      @blur="commitSelfCommentInput(t)"
                      @keydown.enter="($event.target as HTMLInputElement).blur()"
                    />
                    <span v-else class="text-xs text-slate-600">{{ t.selfComment || '—' }}</span>
                  </td>
                </tr>
              </tbody>
            </table>
          </div>
        </div>
      </template>

      <!-- ================================================================= -->
      <!-- 模式 B：已定稿归档的个人双评绩效凭据 -->
      <!-- ================================================================= -->
      <template v-else-if="currentItem">
        <div class="pm-card hero-card">
          <div class="hero-left">
            <div
              v-if="gradeMeta"
              class="big-grade-box"
              :style="{
                color: gradeMeta.color,
                backgroundColor: gradeMeta.bgColor,
                borderColor: gradeMeta.borderColor
              }"
            >
              <span class="big-grade-letter">{{ gradeMeta.shortLabel }}</span>
              <span class="big-grade-sub">{{ gradeMeta.label.split(' · ')[1] }}</span>
            </div>

            <div class="hero-main">
              <div class="hero-title-row">
                <h2 class="hero-title">{{ currentItem.title }}</h2>
                <span v-if="currentItem.finalizedAt" class="text-xs text-slate-400 font-mono-code">
                  定稿于 {{ dayjs(currentItem.finalizedAt).format('YYYY-MM-DD HH:mm') }}
                </span>
                <span class="formula-badge font-mono-code">
                  {{
                    currentItem.selfReviewEnabled && currentItem.review.selfReviewStatus !== 'SKIPPED'
                      ? `自评 ${selfWeightPct}% + 管理 ${managerWeightPct}%`
                      : '管理复评 100%'
                  }}
                </span>
              </div>
              <div class="sprint-chips">
                <span v-for="sp in currentItem.sprints" :key="sp.id" class="sprint-chip">
                  {{ sp.sprintName }}（{{ sp.startDate }} ~ {{ sp.endDate }}）
                </span>
              </div>
              <div v-if="currentItem.review.selfSummary" class="self-summary-box">
                <span class="self-summary-label">我的月度自评总结：</span>
                <span>{{ currentItem.review.selfSummary }}</span>
              </div>
              <div v-if="currentItem.review.behaviorComment" class="behavior-box">
                <span class="behavior-label">管理平时表现与评语：</span>
                <span>{{ currentItem.review.behaviorComment }}</span>
              </div>
            </div>
          </div>

          <div class="hero-metrics">
            <div class="metric-item is-primary">
              <div class="metric-label">最终月度均分（{{ currentItem.scoreMax }} 分制）</div>
              <div class="metric-value font-mono-code">
                {{
                  currentItem.review.avgScore !== null
                    ? currentItem.review.avgScore.toFixed(2)
                    : '—'
                }}
                <span class="metric-unit">/ {{ currentItem.scoreMax }}</span>
              </div>
              <div class="metric-sub font-mono-code">
                总分 {{ currentItem.review.totalScore !== null ? currentItem.review.totalScore.toFixed(2) : '—' }} ÷ {{ currentItem.review.taskCount }} 项
              </div>
            </div>

            <div
              v-if="currentItem.selfReviewEnabled && currentItem.review.selfReviewStatus !== 'SKIPPED'"
              class="metric-item"
            >
              <div class="metric-label">双评均分对比</div>
              <div class="dual-metric-row font-mono-code">
                <span>自评 <strong class="text-sky-700">{{ currentItem.review.selfAvgScore !== null ? currentItem.review.selfAvgScore.toFixed(2) : '—' }}</strong></span>
                <span class="text-slate-300">/</span>
                <span>管理 <strong class="text-slate-800">{{ currentItem.review.managerAvgScore !== null ? currentItem.review.managerAvgScore.toFixed(2) : '—' }}</strong></span>
              </div>
              <div class="metric-sub">
                权重 {{ selfWeightPct }}% : {{ managerWeightPct }}%
              </div>
            </div>

            <div class="metric-item">
              <div class="metric-label">完成上线 / 计分任务</div>
              <div class="metric-value font-mono-code">
                {{ currentItem.review.doneTaskCount }}
                <span class="metric-unit">/ {{ currentItem.review.taskCount }}</span>
              </div>
              <div class="metric-sub">按期率 {{ onTimeRate }} · 结转 {{ currentItem.review.carriedOutCount }}</div>
            </div>
          </div>
        </div>

        <div class="pm-card panel-card">
          <div class="panel-head">
            <h3 class="panel-title">任务细项打分凭据（{{ currentItem.review.tasks.length }} 项）</h3>
          </div>
          <div class="table-wrap">
            <table class="pm-grid-table self-grid-table">
              <thead>
                <tr>
                  <th style="width: 34%">任务细项</th>
                  <th style="width: 19%">迭代与交付凭据</th>
                  <template v-if="currentItem.selfReviewEnabled && currentItem.review.selfReviewStatus !== 'SKIPPED'">
                    <th style="width: 9%; text-align: center">我的自评</th>
                    <th style="width: 9%; text-align: center">管理复评</th>
                  </template>
                  <th style="width: 9%; text-align: center">最终得分</th>
                  <th style="width: 20%">双方评语 / 说明</th>
                </tr>
              </thead>
              <tbody>
                <tr
                  v-for="t in currentItem.review.tasks"
                  :key="t.id"
                  class="pm-grid-row"
                  :class="{ 'is-excluded': t.isExcluded }"
                >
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
                    <div class="task-desc">{{ getTaskStaticMeta(t).shortDesc }}</div>
                  </td>
                  <td class="pm-grid-cell">
                    <div class="sprint-label">{{ t.sprintName || '—' }}</div>
                    <div class="badge-row">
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
                      <span v-if="t.isCarriedOutOfCycle" class="carry-badge">跨月结转</span>
                      <span
                        v-if="getTaskStaticMeta(t).dueBadge"
                        class="pm-pill compact-pill"
                        :style="{
                          color: getTaskStaticMeta(t).dueBadge!.color,
                          backgroundColor: getTaskStaticMeta(t).dueBadge!.bgColor,
                          borderColor: getTaskStaticMeta(t).dueBadge!.borderColor
                        }"
                      >
                        {{ getTaskStaticMeta(t).dueBadge!.label }}
                      </span>
                    </div>
                  </td>

                  <template v-if="currentItem.selfReviewEnabled && currentItem.review.selfReviewStatus !== 'SKIPPED'">
                    <td class="pm-grid-cell font-mono-code" style="text-align: center">
                      <span v-if="t.isExcluded" class="text-xs text-slate-400">—</span>
                      <span v-else class="text-sky-700 font-bold">
                        {{ t.selfScore !== null ? t.selfScore.toFixed(1) : '—' }}
                      </span>
                    </td>
                    <td class="pm-grid-cell font-mono-code" style="text-align: center">
                      <span v-if="t.isExcluded" class="text-xs text-slate-400">—</span>
                      <span v-else class="text-slate-800 font-bold">
                        {{ t.managerScore !== null ? t.managerScore.toFixed(1) : '—' }}
                      </span>
                    </td>
                  </template>

                  <td class="pm-grid-cell" style="text-align: center">
                    <span v-if="t.isExcluded" class="text-xs text-slate-400">不计入</span>
                    <span v-else class="score-val font-mono-code">
                      {{ t.score !== null ? t.score.toFixed(2) : '—' }}
                    </span>
                  </td>
                  <td class="pm-grid-cell">
                    <span v-if="t.isExcluded" class="text-xs text-slate-400">
                      排除原因：{{ t.excludeReason || '无' }}
                    </span>
                    <div v-else class="dual-comments">
                      <div v-if="t.selfComment" class="text-xs text-sky-800">
                        <span class="font-semibold">自评：</span>{{ t.selfComment }}
                      </div>
                      <div v-if="t.comment" class="text-xs text-slate-700">
                        <span class="font-semibold">管理：</span>{{ t.comment }}
                      </div>
                      <span v-if="!t.selfComment && !t.comment" class="text-xs text-slate-400">—</span>
                    </div>
                  </td>
                </tr>
              </tbody>
            </table>
          </div>
        </div>

        <div v-if="payload && payload.trend.length >= 2" class="pm-card panel-card">
          <div class="panel-head">
            <h3 class="panel-title">我的历史月度均分趋势（10 分制）</h3>
          </div>
          <div ref="trendChartEl" class="self-trend-chart" />
        </div>
      </template>
    </div>

    <!-- 员工自评底部居中悬浮批量操作栏 -->
    <transition name="batch-bar">
      <div v-if="selectedIds.length > 0 && canSelfEdit" class="perf-batch-bar">
        <span class="batch-count">
          已勾选 <strong class="font-mono-code">{{ selectedIds.length }}</strong> 条
        </span>

        <el-popover
          v-model:visible="batchScorePopoverVisible"
          placement="top"
          :width="304"
          trigger="click"
          popper-class="perf-batch-popover"
        >
          <template #reference>
            <el-button size="small" type="primary" :icon="EditPen" :loading="batchLoading">
              批量改自评分
            </el-button>
          </template>
          <div class="batch-pop-panel">
            <div class="batch-pop-title">一键应用快捷自评分档（{{ currentItem?.scoreMax || 10 }} 分制）</div>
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
                @click="applyBatchSelfUpdate({ selfScore: preset.score }, `已批量自评 ${preset.score} 分`)"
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
                :max="currentItem?.scoreMax || 10"
                step="0.5"
                placeholder="0 ~ 10"
                @keydown.enter.prevent="applyBatchCustomSelfScore"
              />
              <el-button
                size="small"
                type="primary"
                :loading="batchLoading"
                @click="applyBatchCustomSelfScore"
              >
                应用
              </el-button>
              <el-button
                size="small"
                :loading="batchLoading"
                @click="applyBatchSelfUpdate({ selfScore: null }, '已批量清空自评分')"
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
              批量改自评说明
            </el-button>
          </template>
          <div class="batch-pop-panel">
            <div class="batch-pop-title">批量填写自评说明</div>
            <div class="batch-phrase-list">
              <button
                v-for="phrase in SELF_COMMENT_PRESETS"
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
              placeholder="输入自评说明（点击上方短语可快速填入）"
            />
            <div class="flex items-center justify-end gap-1.5 mt-2">
              <el-button
                size="small"
                :loading="batchLoading"
                @click="applyBatchSelfComment(null)"
              >
                清空说明
              </el-button>
              <el-button
                size="small"
                type="primary"
                :loading="batchLoading"
                :disabled="!batchCommentInput.trim()"
                @click="applyBatchSelfComment(batchCommentInput.trim())"
              >
                应用说明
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
</template>

<style scoped>
.self-perf-page {
  position: relative;
  height: 100%;
  display: flex;
  flex-direction: column;
  overflow: hidden;
}

.self-header {
  padding: 12px 20px 10px;
  background: var(--surface-card);
  border-bottom: 1px solid var(--border-subtle);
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

.self-body {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  padding: 14px 20px 28px;
  display: flex;
  flex-direction: column;
  gap: 14px;
}

.self-body.has-batch-bar {
  padding-bottom: 84px;
}

.empty-state {
  padding: 56px 20px;
  text-align: center;
}

.empty-title {
  font-size: 15px;
  font-weight: 600;
  color: var(--text-primary);
}

.empty-desc {
  margin-top: 6px;
  font-size: 12.5px;
  color: var(--text-muted);
}

.draft-hero-card {
  padding: 16px 18px;
  display: flex;
  align-items: stretch;
  justify-content: space-between;
  gap: 18px;
  flex-wrap: wrap;
  flex-shrink: 0;
}

.draft-hero-left {
  flex: 1;
  min-width: 300px;
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.draft-hero-right {
  display: flex;
  align-items: stretch;
  gap: 12px;
  flex-wrap: wrap;
}

.self-stage-pill {
  font-size: 11px;
  font-weight: 700;
  padding: 2px 9px;
  border-radius: 999px;
}

.self-stage-pill.is-pending {
  color: var(--status-info-fg);
  background: var(--status-info-bg);
  border: 1px solid var(--status-info-border);
}

.self-stage-pill.is-submitted {
  color: var(--status-success-fg);
  background: var(--status-success-bg);
  border: 1px solid var(--status-success-border);
}

.self-stage-pill.is-skipped {
  color: var(--text-muted);
  background: var(--surface-canvas);
  border: 1px solid var(--border-subtle);
}

.formula-badge {
  font-size: 11px;
  font-weight: 600;
  color: var(--status-info-fg);
  background: var(--status-info-bg);
  border: 1px solid var(--status-info-border);
  padding: 1px 8px;
  border-radius: 999px;
}

.deadline-badge {
  font-size: 11px;
  font-weight: 600;
  color: var(--text-secondary);
  background: var(--surface-canvas);
  border: 1px solid var(--border-subtle);
  padding: 1px 8px;
  border-radius: 999px;
}

.deadline-badge.is-overdue {
  color: var(--status-danger-fg);
  background: var(--status-danger-bg);
  border-color: var(--status-danger-border);
}

.stage-notice {
  display: flex;
  align-items: flex-start;
  gap: 7px;
  padding: 8px 10px;
  border-radius: 8px;
  font-size: 12px;
  line-height: 1.5;
}

.stage-notice.is-info {
  background: var(--status-info-bg);
  border: 1px solid var(--status-info-border);
  color: #1e40af;
}

.stage-notice.is-success {
  background: var(--status-success-bg);
  border: 1px solid var(--status-success-border);
  color: var(--status-success-fg);
}

.stage-notice.is-muted {
  background: var(--surface-canvas);
  border: 1px solid var(--border-subtle);
  color: var(--text-secondary);
}

.submit-action-box {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 5px;
  min-width: 136px;
  padding: 10px 14px;
  border-radius: 10px;
  border: 1px solid var(--border-subtle);
  background: var(--surface-subtle);
}

.submit-self-btn {
  width: 100%;
  font-weight: 700;
}

.submit-hint {
  font-size: 11px;
  color: var(--text-muted);
}

.summary-card {
  padding: 12px 16px;
  flex-shrink: 0;
}

.summary-card-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  margin-bottom: 8px;
}

.readonly-summary-text {
  font-size: 12.5px;
  color: var(--text-secondary);
  line-height: 1.55;
  white-space: pre-wrap;
}

.hero-card {
  padding: 16px 18px;
  display: flex;
  align-items: stretch;
  justify-content: space-between;
  gap: 18px;
  flex-wrap: wrap;
  flex-shrink: 0;
}

.hero-left {
  display: flex;
  align-items: flex-start;
  gap: 14px;
  flex: 1;
  min-width: 280px;
}

.big-grade-box {
  width: 64px;
  height: 70px;
  border-radius: 10px;
  border: 1.5px solid transparent;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
}

.big-grade-letter {
  font-size: 28px;
  font-weight: 800;
  line-height: 1;
}

.big-grade-sub {
  font-size: 11px;
  font-weight: 600;
  margin-top: 3px;
}

.hero-main {
  flex: 1;
  display: flex;
  flex-direction: column;
  gap: 7px;
}

.hero-title-row {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.hero-title {
  margin: 0;
  font-size: 15px;
  font-weight: 700;
  color: var(--text-primary);
}

.sprint-chips {
  display: flex;
  gap: 6px;
  flex-wrap: wrap;
}

.sprint-chip {
  font-size: 11.5px;
  color: var(--text-secondary);
  background: var(--surface-canvas);
  border: 1px solid var(--border-subtle);
  padding: 2px 8px;
  border-radius: 6px;
}

.self-summary-box {
  padding: 7px 10px;
  border-radius: 8px;
  background: var(--status-info-bg);
  border: 1px solid #e0f2fe;
  font-size: 12.5px;
  color: var(--status-info-fg);
  line-height: 1.5;
}

.self-summary-label {
  font-weight: 700;
  color: var(--status-info-fg);
}

.behavior-box {
  padding: 7px 10px;
  border-radius: 8px;
  background: var(--brand-soft);
  font-size: 12.5px;
  color: var(--text-primary);
  line-height: 1.5;
}

.behavior-label {
  font-weight: 700;
  color: var(--brand-primary);
}

.hero-metrics {
  display: flex;
  gap: 10px;
  flex-wrap: wrap;
}

.metric-item {
  min-width: 142px;
  padding: 10px 14px;
  border-radius: 10px;
  border: 1px solid var(--border-subtle);
  background: var(--surface-canvas);
  display: flex;
  flex-direction: column;
  justify-content: center;
}

.metric-item.is-primary {
  background: var(--surface-card);
  border-color: oklch(0.84 0.06 255);
}

.metric-label {
  font-size: 11px;
  color: var(--text-muted);
}

.metric-value {
  font-size: 22px;
  font-weight: 800;
  color: var(--text-primary);
  margin-top: 2px;
}

.metric-item.is-primary .metric-value {
  color: var(--brand-primary);
}

.dual-metric-row {
  font-size: 13.5px;
  color: var(--text-secondary);
  margin-top: 6px;
  display: flex;
  align-items: baseline;
  gap: 6px;
}

.metric-unit {
  font-size: 12px;
  font-weight: 500;
  color: var(--text-muted);
}

.metric-sub {
  font-size: 11px;
  color: var(--text-secondary);
  margin-top: 3px;
}

.panel-card {
  overflow: hidden;
  flex-shrink: 0;
}

.panel-head {
  padding: 11px 16px;
  border-bottom: 1px solid var(--border-subtle);
}

.panel-title {
  margin: 0;
  font-size: 13.5px;
  font-weight: 700;
  color: var(--text-primary);
}

.filter-strip {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  flex-wrap: wrap;
  padding: 9px 16px;
  border-bottom: 1px solid var(--border-subtle);
  background: var(--surface-subtle);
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
  padding: 40px 20px;
  text-align: center;
  font-size: 13px;
  color: var(--text-muted);
}

.table-wrap {
  overflow-x: auto;
}

.self-grid-table {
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

.self-grid-table tbody tr.is-unscored {
  background: var(--surface-subtle);
}

.self-grid-table tbody tr.is-carried-out {
  background: var(--surface-subtle);
}

.self-grid-table tbody tr.is-excluded {
  opacity: 0.6;
  background: var(--surface-canvas);
}

.self-grid-table tbody tr.pm-grid-row.is-selected {
  background: var(--surface-selected);
}

.self-grid-table tbody tr.pm-grid-row.is-selected > td:first-child {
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

.sprint-label {
  font-size: 11.5px;
  font-weight: 600;
  color: var(--text-secondary);
  margin-bottom: 4px;
}

.badge-row {
  display: flex;
  gap: 4px;
  flex-wrap: wrap;
}

.carry-badge {
  font-size: 10.5px;
  font-weight: 700;
  color: var(--status-danger-fg);
  background: var(--status-danger-bg);
  border: 1px solid var(--status-danger-border);
  padding: 0 5px;
  border-radius: 4px;
  line-height: 18px;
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

.score-val {
  font-size: 14.5px;
  font-weight: 800;
  color: var(--brand-primary);
}

.dual-comments {
  display: flex;
  flex-direction: column;
  gap: 3px;
  line-height: 1.45;
}

.self-trend-chart {
  height: 240px;
  padding: 8px 14px;
}

/* 底部居中悬浮批量自评操作栏 */
.perf-batch-bar {
  position: absolute;
  left: 50%;
  bottom: 18px;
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

.perf-batch-bar :deep(.el-button:not(.el-button--primary):not(.el-button--danger)) {
  background: oklch(0.28 0.022 255);
  border-color: oklch(0.38 0.025 255);
  color: #f1f5f9;
}

.perf-batch-bar :deep(.el-button:not(.el-button--primary):not(.el-button--danger):hover:not(:disabled)) {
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

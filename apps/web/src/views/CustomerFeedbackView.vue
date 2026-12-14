<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import dayjs from 'dayjs'
import { ElMessage, ElMessageBox } from 'element-plus'
import {
  Box,
  Check,
  Close,
  CopyDocument,
  Delete,
  DocumentCopy,
  Download,
  Edit,
  Expand,
  Filter,
  Fold,
  Grid,
  Link,
  List,
  MoreFilled,
  Plus,
  Promotion,
  Refresh,
  RefreshLeft,
  Search,
  Setting,
  Share,
  Tickets,
  TopRight,
  Upload
} from '@element-plus/icons-vue'
import {
  FEEDBACK_PRIORITY_LIST,
  FEEDBACK_STATUS_LIST,
  FEEDBACK_TYPE_LIST,
  formatRichTextSummary,
  getFeedbackPriorityMeta,
  getFeedbackStatusMeta,
  getFeedbackTypeMeta,
  getStatusMeta,
  type CustomerFeedbackBoardDTO,
  type CustomerFeedbackBoardStatsDTO,
  type CustomerFeedbackItemDTO,
  type CustomerReleaseDTO,
  type FeedbackStatus,
  type FeedbackType,
  type WorkItemDTO,
  type WorkItemPriority
} from '@proj-manager/shared'
import { workItemApi } from '@/api'
import { feedbackApi } from '@/api/feedback'
import { useAuthStore } from '@/stores/auth'
import { useFeedbackStore } from '@/stores/feedback'
import { useWorkspaceStore } from '@/stores/workspace'
import { copyText } from '@/utils/clipboard'
import RichCellContent from '@/components/common/RichCellContent.vue'
import WorkItemDrawer from '@/components/grid/WorkItemDrawer.vue'
import FeedbackBoardDialog from '@/components/feedback/FeedbackBoardDialog.vue'
import FeedbackDrawer from '@/components/feedback/FeedbackDrawer.vue'
import FeedbackConvertModal from '@/components/feedback/FeedbackConvertModal.vue'
import FeedbackBatchConvertModal from '@/components/feedback/FeedbackBatchConvertModal.vue'
import FeedbackImportModal from '@/components/feedback/FeedbackImportModal.vue'
import FeedbackTencentBatchImportModal from '@/components/feedback/FeedbackTencentBatchImportModal.vue'
import FeedbackPasteModal from '@/components/feedback/FeedbackPasteModal.vue'
import FeedbackReleaseModal from '@/components/feedback/FeedbackReleaseModal.vue'

const route = useRoute()
const router = useRouter()
const auth = useAuthStore()
const workspace = useWorkspaceStore()
const feedbackStore = useFeedbackStore()

// Permissions
const canSubmit = computed(() => auth.canAny(['feedback:submit', 'feedback:review']))
const canSelfSubmit = computed(() => auth.can('feedback:submit'))
const canReview = computed(() => auth.can('feedback:review'))
const canConvert = computed(() => auth.can('feedback:convert'))
const canDeleteFeedback = computed(() => auth.can('feedback:delete'))
const canManageBoards = computed(() => auth.can('feedback:board:manage'))
const canDeleteBoards = computed(() => auth.can('feedback:board:delete'))
const canManageShare = computed(() => auth.can('feedback:share:manage'))
const canManageReleases = computed(() => auth.can('feedback:release:manage'))
const canImport = computed(() => auth.can('feedback:import'))
const canExport = computed(() => auth.can('feedback:export'))
const canExportInternal = computed(() => auth.can('feedback:export_internal'))
const canViewArchivedBoards = computed(() => canManageBoards.value || canDeleteBoards.value)
const canBatchOperate = computed(
  () => canReview.value || canConvert.value || canDeleteFeedback.value
)
const hasRailBoardActions = computed(
  () => canManageBoards.value || canManageShare.value || canDeleteBoards.value
)
const hasRailFoot = computed(
  () => canManageBoards.value || canImport.value || canViewArchivedBoards.value
)

const hasBoardMoreMenu = computed(
  () =>
    canSubmit.value ||
    canImport.value ||
    canExport.value ||
    canManageShare.value ||
    canManageReleases.value ||
    canManageBoards.value
)

function canDeleteRowItem(item: CustomerFeedbackItemDTO) {
  if (canDeleteFeedback.value) return true
  if (!canSelfSubmit.value) return false
  return (
    item.createdById === auth.user?.id &&
    item.status === 'PENDING' &&
    item.linkedWorkItems.length === 0
  )
}

// Persistent UI Preferences
const RAIL_COLLAPSED_KEY = 'pm_fb_rail_collapsed'
const DENSITY_KEY = 'pm_fb_density'

const savedRailCollapsed = localStorage.getItem(RAIL_COLLAPSED_KEY)
const railCollapsed = ref(
  savedRailCollapsed !== null ? savedRailCollapsed === '1' : window.innerWidth < 1180
)
watch(railCollapsed, (v) => localStorage.setItem(RAIL_COLLAPSED_KEY, v ? '1' : '0'))

const density = ref<'compact' | 'comfortable'>(
  localStorage.getItem(DENSITY_KEY) === 'compact' ? 'compact' : 'comfortable'
)
watch(density, (v) => localStorage.setItem(DENSITY_KEY, v))

// Boards & Mode State
const boards = ref<CustomerFeedbackBoardDTO[]>([])
const globalStats = ref<CustomerFeedbackBoardStatsDTO>({
  total: 0,
  pending: 0,
  confirmed: 0,
  confirmedUnlinked: 0,
  scheduled: 0,
  inProgress: 0,
  completed: 0,
  released: 0,
  deferred: 0,
  rejected: 0,
  resolutionRate: 0
})
const loadingBoards = ref(false)
const includeArchived = ref(false)
const selectedBoardId = ref<number | null>(null)

// Overview mode: 'list' (triage table) vs 'boards' (customer overview cards)
const overviewViewMode = ref<'list' | 'boards'>('list')

// Single-board tab state ('items' vs 'releases') & section filter
const boardViewTab = ref<'items' | 'releases'>('items')
const selectedSectionId = ref<number | 'all'>('all')
const boardFacets = ref<{ modules: string[]; reporters: string[] }>({ modules: [], reporters: [] })

// Triage quick tab for overview list mode
type TriageTab = 'pending' | 'unlinked_confirmed' | 'active' | 'completed' | 'deferred' | 'all'
const overviewTab = ref<TriageTab>('pending')

// Filter popover & active dropdown row tracking
const filterPopoverOpen = ref(false)
const activeRowMenuId = ref<number | null>(null)

// Items state
const items = ref<CustomerFeedbackItemDTO[]>([])
const loadingItems = ref(false)
const pagination = reactive({ page: 1, pageSize: 50, total: 0, totalPages: 1 })
const listSummary = ref<CustomerFeedbackBoardStatsDTO>({
  total: 0,
  pending: 0,
  confirmed: 0,
  confirmedUnlinked: 0,
  scheduled: 0,
  inProgress: 0,
  completed: 0,
  released: 0,
  deferred: 0,
  rejected: 0,
  resolutionRate: 0
})

const filters = reactive({
  keyword: '',
  boardIds: [] as number[],
  statuses: [] as FeedbackStatus[],
  types: [] as FeedbackType[],
  priorities: [] as WorkItemPriority[],
  onlyUnlinked: false
})

// Releases state
const releases = ref<CustomerReleaseDTO[]>([])
const loadingReleases = ref(false)

// Selection for bulk ops
const selectedIds = ref<number[]>([])
const selectedSet = computed(() => new Set(selectedIds.value))
const allSelected = computed(
  () => items.value.length > 0 && items.value.every((i) => selectedSet.value.has(i.id))
)

// On-demand inline quick-add bar (Single Board Mode)
const quickAddOpen = ref(false)
const quickAddContentRef = ref<HTMLInputElement | null>(null)
const quickAdd = reactive({
  reporterName: '',
  moduleName: '',
  type: 'REQ' as FeedbackType,
  priority: 'P1' as WorkItemPriority,
  content: ''
})
const quickAdding = ref(false)

function openQuickAdd() {
  if (!currentBoard.value) return
  if (boardViewTab.value !== 'items') boardViewTab.value = 'items'
  quickAddOpen.value = true
  void nextTick(() => {
    quickAddContentRef.value?.focus()
  })
}

function closeQuickAdd() {
  quickAddOpen.value = false
}

// Dialogs & Drawers
const boardDialogVisible = ref(false)
const boardDialogTarget = ref<CustomerFeedbackBoardDTO | null>(null)
const boardDialogTab = ref<'basic' | 'sections' | 'share'>('basic')

const drawerVisible = ref(false)
const activeFeedback = ref<CustomerFeedbackItemDTO | null>(null)

const convertVisible = ref(false)
const convertTarget = ref<CustomerFeedbackItemDTO | null>(null)
const convertTab = ref<'create' | 'link'>('create')

const batchConvertVisible = ref(false)
const importVisible = ref(false)
const tencentBatchVisible = ref(false)
const pasteVisible = ref(false)

const releaseModalVisible = ref(false)
const editingRelease = ref<CustomerReleaseDTO | null>(null)

const workItemDrawerVisible = ref(false)
const activeWorkItem = ref<WorkItemDTO | null>(null)

const currentBoard = computed(
  () => boards.value.find((b) => b.id === selectedBoardId.value) ?? null
)

const activeBoardStats = computed(() =>
  currentBoard.value ? currentBoard.value.stats : globalStats.value
)

// 4 harmonized macro progress segments (calm & scannable)
const macroProgressSegments = computed(() => {
  const s = activeBoardStats.value
  return [
    {
      key: 'done',
      label: '已闭环',
      count: s.released + s.completed,
      color: '#16a34a',
      statuses: ['RELEASED', 'COMPLETED'] as FeedbackStatus[]
    },
    {
      key: 'progress',
      label: '推进中',
      count: s.confirmed + s.scheduled + s.inProgress,
      color: '#2563eb',
      statuses: ['CONFIRMED', 'SCHEDULED', 'IN_PROGRESS'] as FeedbackStatus[]
    },
    {
      key: 'pending',
      label: '待确认',
      count: s.pending,
      color: '#f59e0b',
      statuses: ['PENDING'] as FeedbackStatus[]
    },
    {
      key: 'shelved',
      label: '搁置',
      count: s.deferred + s.rejected,
      color: '#cbd5e1',
      statuses: ['DEFERRED', 'REJECTED'] as FeedbackStatus[]
    }
  ].filter((seg) => seg.count > 0)
})

// Detailed 8-status breakdown shown on hover popover
const detailedStatusBreakdown = computed(() => {
  const s = activeBoardStats.value
  const counts: Record<FeedbackStatus, number> = {
    PENDING: s.pending,
    CONFIRMED: s.confirmed,
    SCHEDULED: s.scheduled,
    IN_PROGRESS: s.inProgress,
    COMPLETED: s.completed,
    RELEASED: s.released,
    DEFERRED: s.deferred,
    REJECTED: s.rejected
  }
  return FEEDBACK_STATUS_LIST.map((meta) => ({
    ...meta,
    count: counts[meta.value]
  })).filter((row) => row.count > 0)
})

const advancedFilterCount = computed(
  () =>
    (selectedBoardId.value === null ? filters.boardIds.length : 0) +
    filters.statuses.length +
    filters.types.length +
    filters.priorities.length +
    (filters.onlyUnlinked ? 1 : 0)
)

const hasActiveFilters = computed(
  () => Boolean(filters.keyword.trim()) || advancedFilterCount.value > 0
)

interface FilterChip {
  key: string
  label: string
  clear: () => void
}

const activeFilterChips = computed<FilterChip[]>(() => {
  const chips: FilterChip[] = []
  if (filters.keyword.trim()) {
    chips.push({
      key: 'kw',
      label: `关键词：${filters.keyword.trim()}`,
      clear: () => (filters.keyword = '')
    })
  }
  if (selectedBoardId.value === null) {
    for (const id of filters.boardIds) {
      const name = boards.value.find((b) => b.id === id)?.name ?? `#${id}`
      chips.push({
        key: `board-${id}`,
        label: `客户：${name}`,
        clear: () => (filters.boardIds = filters.boardIds.filter((v) => v !== id))
      })
    }
  }
  for (const st of filters.statuses) {
    chips.push({
      key: `st-${st}`,
      label: `状态：${getFeedbackStatusMeta(st).label}`,
      clear: () => (filters.statuses = filters.statuses.filter((v) => v !== st))
    })
  }
  for (const t of filters.types) {
    chips.push({
      key: `type-${t}`,
      label: `类型：${getFeedbackTypeMeta(t).label}`,
      clear: () => (filters.types = filters.types.filter((v) => v !== t))
    })
  }
  for (const p of filters.priorities) {
    chips.push({
      key: `pri-${p}`,
      label: `优先级：${getFeedbackPriorityMeta(p).label}`,
      clear: () => (filters.priorities = filters.priorities.filter((v) => v !== p))
    })
  }
  if (filters.onlyUnlinked) {
    chips.push({
      key: 'unlinked',
      label: '仅未转研发',
      clear: () => (filters.onlyUnlinked = false)
    })
  }
  return chips
})

function isSegmentActive(statuses: FeedbackStatus[]) {
  return (
    filters.statuses.length === statuses.length &&
    statuses.every((s) => filters.statuses.includes(s))
  )
}

function toggleSegment(statuses: FeedbackStatus[]) {
  if (!selectedBoardId.value) {
    overviewViewMode.value = 'list'
    overviewTab.value = 'all'
  } else if (boardViewTab.value !== 'items') {
    boardViewTab.value = 'items'
  }
  filters.statuses = isSegmentActive(statuses) ? [] : [...statuses]
}

const currentYearPrefix = `${dayjs().format('YYYY')}-`
function formatShortDate(dateStr: string) {
  if (!dateStr) return ''
  return dateStr.startsWith(currentYearPrefix) ? dateStr.slice(5) : dateStr
}

async function loadBoards() {
  loadingBoards.value = true
  try {
    const res = await feedbackApi.listBoards(canViewArchivedBoards.value && includeArchived.value)
    boards.value = res.items
    globalStats.value = res.globalStats
    if (selectedBoardId.value && !boards.value.some((b) => b.id === selectedBoardId.value)) {
      selectedBoardId.value = null
    }
    void feedbackStore.refreshSummary()
  } finally {
    loadingBoards.value = false
  }
}

async function loadBoardFacets(boardId: number) {
  try {
    boardFacets.value = await feedbackApi.boardFacets(boardId)
  } catch {
    boardFacets.value = { modules: [], reporters: [] }
  }
}

async function loadReleases(boardId: number) {
  loadingReleases.value = true
  try {
    releases.value = await feedbackApi.listReleases(boardId)
  } finally {
    loadingReleases.value = false
  }
}

async function loadItems() {
  loadingItems.value = true
  try {
    let effectiveStatuses = [...filters.statuses]
    let effectiveOnlyUnlinked = filters.onlyUnlinked

    if (selectedBoardId.value === null && filters.statuses.length === 0) {
      if (overviewTab.value === 'pending') effectiveStatuses = ['PENDING']
      else if (overviewTab.value === 'unlinked_confirmed') {
        effectiveStatuses = ['CONFIRMED']
        effectiveOnlyUnlinked = true
      } else if (overviewTab.value === 'active') {
        effectiveStatuses = ['SCHEDULED', 'IN_PROGRESS']
      } else if (overviewTab.value === 'completed') {
        effectiveStatuses = ['COMPLETED']
      } else if (overviewTab.value === 'deferred') {
        effectiveStatuses = ['DEFERRED']
      }
    }

    const res = await feedbackApi.listItems({
      boardId: selectedBoardId.value ?? undefined,
      boardIds: selectedBoardId.value === null ? filters.boardIds : undefined,
      sectionId:
        selectedBoardId.value !== null && selectedSectionId.value !== 'all'
          ? selectedSectionId.value
          : undefined,
      statuses: effectiveStatuses.length ? effectiveStatuses : undefined,
      types: filters.types.length ? filters.types : undefined,
      priorities: filters.priorities.length ? filters.priorities : undefined,
      onlyUnlinked: effectiveOnlyUnlinked || undefined,
      keyword: filters.keyword.trim() || undefined,
      page: pagination.page,
      pageSize: pagination.pageSize
    })

    items.value = res.items
    pagination.total = res.pagination.total
    pagination.totalPages = res.pagination.totalPages
    listSummary.value = res.summary
    selectedIds.value = []

    if (activeFeedback.value) {
      const refreshed = res.items.find((i) => i.id === activeFeedback.value!.id)
      if (refreshed) activeFeedback.value = refreshed
    }
  } finally {
    loadingItems.value = false
  }
}

function selectBoard(boardId: number | null) {
  selectedBoardId.value = boardId
  selectedSectionId.value = 'all'
  boardViewTab.value = 'items'
  quickAddOpen.value = false
  pagination.page = 1
  selectedIds.value = []
  filters.statuses = []
  filters.onlyUnlinked = false
  if (boardId !== null) {
    filters.boardIds = []
    void loadBoardFacets(boardId)
    void loadReleases(boardId)
  }
  void loadItems()
}

function selectOverviewTab(tab: TriageTab) {
  overviewTab.value = tab
  filters.statuses = []
  filters.onlyUnlinked = false
  pagination.page = 1
  void loadItems()
}

function clearFilters() {
  filters.keyword = ''
  filters.boardIds = []
  filters.statuses = []
  filters.types = []
  filters.priorities = []
  filters.onlyUnlinked = false
}

function clearAdvancedFilters() {
  filters.boardIds = []
  filters.statuses = []
  filters.types = []
  filters.priorities = []
  filters.onlyUnlinked = false
}

let filterTimer: ReturnType<typeof setTimeout> | null = null
watch(
  () => [
    filters.keyword,
    filters.boardIds.join(','),
    filters.statuses.join(','),
    filters.types.join(','),
    filters.priorities.join(','),
    filters.onlyUnlinked,
    selectedSectionId.value
  ],
  () => {
    pagination.page = 1
    if (filterTimer) clearTimeout(filterTimer)
    filterTimer = setTimeout(() => {
      if (boardViewTab.value === 'items') void loadItems()
    }, 150)
  }
)

watch(includeArchived, () => {
  void loadBoards()
})

async function handleRouteQueryDeepLink() {
  const qBoardId = Number(route.query.boardId)
  const qFeedbackId = Number(route.query.feedbackId)
  if (Number.isInteger(qBoardId) && qBoardId > 0 && boards.value.some((b) => b.id === qBoardId)) {
    selectedBoardId.value = qBoardId
    boardViewTab.value = 'items'
    selectedSectionId.value = 'all'
    await Promise.all([loadBoardFacets(qBoardId), loadReleases(qBoardId), loadItems()])
    if (Number.isInteger(qFeedbackId) && qFeedbackId > 0) {
      const found = items.value.find((i) => i.id === qFeedbackId)
      if (found) {
        activeFeedback.value = found
        drawerVisible.value = true
      }
    }
    void router.replace({ query: {} })
  }
}

onMounted(async () => {
  if (!workspace.loaded) await workspace.refreshAll()
  await loadBoards()
  if (route.query.boardId) {
    await handleRouteQueryDeepLink()
  } else {
    await loadItems()
  }
})

onBeforeUnmount(() => {
  if (filterTimer) clearTimeout(filterTimer)
})

// Board dialogs & commands
function openCreateBoard() {
  boardDialogTarget.value = null
  boardDialogTab.value = 'basic'
  boardDialogVisible.value = true
}

function openEditBoard(board: CustomerFeedbackBoardDTO, tab: 'basic' | 'sections' | 'share' = 'basic') {
  boardDialogTarget.value = board
  boardDialogTab.value = tab
  boardDialogVisible.value = true
}

function handleBoardHeaderCommand(cmd: string) {
  if (!currentBoard.value) return
  if (cmd === 'paste') pasteVisible.value = true
  else if (cmd === 'import') importVisible.value = true
  else if (cmd === 'export-customer') void handleExport('customer')
  else if (cmd === 'export-internal') void handleExport('internal')
  else if (cmd === 'share') openEditBoard(currentBoard.value, 'share')
  else if (cmd === 'release') openCreateRelease()
  else if (cmd === 'sections') openEditBoard(currentBoard.value, 'sections')
  else if (cmd === 'settings') openEditBoard(currentBoard.value, 'basic')
}

async function handleBoardSaved(boardId?: number) {
  await loadBoards()
  if (boardId && !selectedBoardId.value && !boardDialogTarget.value) {
    selectBoard(boardId)
  } else if (selectedBoardId.value) {
    if (!boards.value.some((b) => b.id === selectedBoardId.value)) {
      selectedBoardId.value = null
      selectedSectionId.value = 'all'
    }
    await loadItems()
  }
}

async function handleBoardDeleted(boardId: number) {
  if (selectedBoardId.value === boardId) {
    selectedBoardId.value = null
    selectedSectionId.value = 'all'
    boardViewTab.value = 'items'
  }
  selectedIds.value = []
  await Promise.all([loadBoards(), loadItems()])
}

async function handleToggleArchiveBoard(board: CustomerFeedbackBoardDTO) {
  const nextArchived = !board.isArchived
  if (nextArchived) {
    try {
      await ElMessageBox.confirm(
        `归档后「${board.name}」将从左侧默认列表中隐藏，对外分享链接也会暂停访问，历史数据完整保留并可随时恢复。确定归档吗？`,
        '归档客户产线',
        { type: 'warning', confirmButtonText: '确认归档', cancelButtonText: '取消' }
      )
    } catch {
      return
    }
  }
  await feedbackApi.updateBoard(board.id, { isArchived: nextArchived })
  ElMessage.success(nextArchived ? `已归档客户产线「${board.name}」` : `已恢复启用「${board.name}」`)
  await handleBoardSaved(board.id)
}

async function handleDeleteBoard(board: CustomerFeedbackBoardDTO) {
  const itemCount = board.stats.total
  const releaseCount = board.releaseCount
  const detailText =
    itemCount > 0 || releaseCount > 0
      ? `确定彻底删除客户产线「${board.name}」吗？该产线下的 ${itemCount} 条反馈记录与 ${releaseCount} 条版本发布记录将一并清除（已转入研发排期的需求不受影响），此操作不可撤销。如只需停用，建议在设置中选择「归档产线」。`
      : `确定删除客户产线「${board.name}」吗？此操作不可撤销。`

  try {
    await ElMessageBox.confirm(detailText, '删除客户产线', {
      type: 'warning',
      confirmButtonText: '确认删除',
      cancelButtonText: '取消',
      confirmButtonClass: 'el-button--danger'
    })
  } catch {
    return
  }

  await feedbackApi.removeBoard(board.id, true)
  ElMessage.success(`已删除客户产线「${board.name}」`)
  await handleBoardDeleted(board.id)
}

async function handleFeedbackDeleted(itemId: number) {
  if (activeFeedback.value?.id === itemId) activeFeedback.value = null
  selectedIds.value = selectedIds.value.filter((id) => id !== itemId)
  await Promise.all([loadItems(), loadBoards()])
}

async function copyBoardShareUrl(board: CustomerFeedbackBoardDTO) {
  if (!board.shareEnabled || !board.shareToken) {
    if (canManageShare.value) openEditBoard(board, 'share')
    return
  }
  const url = `${window.location.origin}/share/feedback/${board.shareToken}`
  const text = board.sharePasscode
    ? `${board.name} 需求反馈进度：${url}\n访问码：${board.sharePasscode}`
    : url
  try {
    await copyText(text)
    ElMessage.success(board.sharePasscode ? '已复制分享链接与访问码' : '已复制客户分享链接')
  } catch {
    ElMessage.error('复制失败')
  }
}

// Inline quick add
async function handleQuickAdd() {
  if (!selectedBoardId.value) return
  const content = quickAdd.content.trim()
  if (!content) {
    ElMessage.warning('请输入需求或问题描述')
    return
  }
  quickAdding.value = true
  try {
    await feedbackApi.createItem({
      boardId: selectedBoardId.value,
      sectionId: selectedSectionId.value === 'all' ? null : selectedSectionId.value,
      moduleName: quickAdd.moduleName.trim(),
      reporterName: quickAdd.reporterName.trim(),
      type: quickAdd.type,
      priority: quickAdd.priority,
      content,
      reportedAt: dayjs().format('YYYY-MM-DD')
    })
    quickAdd.content = ''
    ElMessage.success('已新增客户反馈')
    await Promise.all([loadItems(), loadBoards(), loadBoardFacets(selectedBoardId.value)])
    void nextTick(() => quickAddContentRef.value?.focus())
  } finally {
    quickAdding.value = false
  }
}

// Inline single item update
async function quickPatchItem(
  item: CustomerFeedbackItemDTO,
  patch: { status?: FeedbackStatus; priority?: WorkItemPriority; type?: FeedbackType; customerReply?: string | null },
  toast?: string
) {
  const updated = await feedbackApi.updateItem(item.id, patch)
  const idx = items.value.findIndex((i) => i.id === updated.id)
  if (idx >= 0) items.value[idx] = updated
  if (activeFeedback.value?.id === updated.id) activeFeedback.value = updated
  if (toast) ElMessage.success(toast)
  void loadBoards()
}

async function promptQuickReject(item: CustomerFeedbackItemDTO) {
  try {
    const { value } = await ElMessageBox.prompt(
      '可填写给客户的说明（例如：系统已有配置项支持 / 暂不在本期范围），客户分享页可见：',
      `标记「${item.displayCode}」为不处理`,
      {
        inputPlaceholder: '选填对外答复说明',
        inputValue: item.customerReply || '',
        confirmButtonText: '确认不处理',
        cancelButtonText: '取消'
      }
    )
    await quickPatchItem(
      item,
      { status: 'REJECTED', customerReply: value?.trim() || item.customerReply },
      `已将 ${item.displayCode} 标记为不处理`
    )
  } catch {
    // canceled
  }
}

async function handleDeleteItem(item: CustomerFeedbackItemDTO) {
  try {
    await ElMessageBox.confirm(`确定删除反馈 ${item.displayCode} 吗？此操作不可撤销。`, '删除反馈', {
      type: 'warning',
      confirmButtonText: '确认删除',
      cancelButtonText: '取消',
      confirmButtonClass: 'el-button--danger'
    })
  } catch {
    return
  }
  await feedbackApi.removeItem(item.id)
  ElMessage.success(`已删除 ${item.displayCode}`)
  await Promise.all([loadItems(), loadBoards()])
}

function handleRowMoreCommand(item: CustomerFeedbackItemDTO, cmd: string) {
  if (cmd === 'confirm') {
    void quickPatchItem(item, { status: 'CONFIRMED' }, `已确认 ${item.displayCode}`)
  } else if (cmd === 'convert') {
    openConvertModal(item, 'create')
  } else if (cmd === 'link') {
    openConvertModal(item, 'link')
  } else if (cmd === 'defer') {
    void quickPatchItem(item, { status: 'DEFERRED' }, `已将 ${item.displayCode} 移入暂缓池`)
  } else if (cmd === 'reject') {
    void promptQuickReject(item)
  } else if (cmd === 'delete') {
    void handleDeleteItem(item)
  } else if (cmd === 'detail') {
    openFeedbackDrawer(item)
  }
}

function hasRowMoreMenu(item: CustomerFeedbackItemDTO): boolean {
  return (
    canConvert.value ||
    (canReview.value && item.status !== 'RELEASED') ||
    canDeleteRowItem(item)
  )
}

// Selection & Bulk Actions
function toggleSelectAll() {
  selectedIds.value = allSelected.value ? [] : items.value.map((i) => i.id)
}

function toggleSelectRow(id: number) {
  const idx = selectedIds.value.indexOf(id)
  if (idx >= 0) selectedIds.value.splice(idx, 1)
  else selectedIds.value.push(id)
}

async function batchSetStatus(status: FeedbackStatus) {
  if (selectedIds.value.length === 0) return
  const label = getFeedbackStatusMeta(status).label
  await feedbackApi.batchUpdateItems(selectedIds.value, { status })
  ElMessage.success(`已将 ${selectedIds.value.length} 条反馈批量设为「${label}」`)
  await Promise.all([loadItems(), loadBoards()])
}

async function batchDelete() {
  if (selectedIds.value.length === 0) return
  try {
    await ElMessageBox.confirm(
      `确定永久删除选中的 ${selectedIds.value.length} 条客户反馈吗？`,
      '批量删除',
      { type: 'warning', confirmButtonText: '确认删除', cancelButtonText: '取消', confirmButtonClass: 'el-button--danger' }
    )
  } catch {
    return
  }
  const res = await feedbackApi.batchDeleteItems(selectedIds.value)
  ElMessage.success(`已删除 ${res.deletedCount} 条反馈`)
  await Promise.all([loadItems(), loadBoards()])
}

// Drawer / Convert / WorkItem linkage
function openFeedbackDrawer(item: CustomerFeedbackItemDTO) {
  if (window.getSelection()?.toString().trim()) return
  activeFeedback.value = item
  drawerVisible.value = true
}

function openConvertModal(item: CustomerFeedbackItemDTO, tab: 'create' | 'link' = 'create') {
  convertTarget.value = item
  convertTab.value = tab
  convertVisible.value = true
}

function getBoardForItem(item: CustomerFeedbackItemDTO | null): CustomerFeedbackBoardDTO | null {
  if (!item) return currentBoard.value
  return boards.value.find((b) => b.id === item.boardId) ?? currentBoard.value
}

async function handleFeedbackUpdated(updated: CustomerFeedbackItemDTO) {
  const idx = items.value.findIndex((i) => i.id === updated.id)
  if (idx >= 0) items.value[idx] = updated
  if (activeFeedback.value?.id === updated.id) activeFeedback.value = updated
  await loadBoards()
}

async function openLinkedWorkItem(workItemId: number) {
  const item = await workItemApi.get(workItemId)
  activeWorkItem.value = item
  workItemDrawerVisible.value = true
}

async function handleWorkItemUpdated(updated: WorkItemDTO) {
  activeWorkItem.value = updated
  await Promise.all([loadItems(), loadBoards()])
}

// Export & Release actions
async function handleExport(mode: 'customer' | 'internal') {
  if (!selectedBoardId.value) return
  await feedbackApi.downloadExcel(selectedBoardId.value, {
    mode,
    sectionId: selectedSectionId.value === 'all' ? undefined : selectedSectionId.value,
    statuses: filters.statuses.length ? filters.statuses : undefined
  })
  ElMessage.success(mode === 'customer' ? '已开始下载客户同步版 Excel' : '已开始下载内部完整版 Excel')
}

function openCreateRelease() {
  editingRelease.value = null
  releaseModalVisible.value = true
}

function openEditRelease(rel: CustomerReleaseDTO) {
  editingRelease.value = rel
  releaseModalVisible.value = true
}

async function handleDeleteRelease(rel: CustomerReleaseDTO) {
  try {
    await ElMessageBox.confirm(`确定删除版本发布记录「${rel.version}」吗？`, '删除发布记录', {
      type: 'warning',
      confirmButtonText: '确认删除',
      cancelButtonText: '取消'
    })
  } catch {
    return
  }
  await feedbackApi.removeRelease(rel.id)
  ElMessage.success(`已删除发布记录 ${rel.version}`)
  if (selectedBoardId.value) {
    await Promise.all([loadReleases(selectedBoardId.value), loadItems(), loadBoards()])
  }
}

async function handleReleaseSaved() {
  if (selectedBoardId.value) {
    await Promise.all([loadReleases(selectedBoardId.value), loadItems(), loadBoards()])
  }
}

async function handleImportedOrPasted() {
  await loadBoards()
  if (selectedBoardId.value) {
    await Promise.all([
      loadBoardFacets(selectedBoardId.value),
      loadReleases(selectedBoardId.value),
      loadItems()
    ])
  } else {
    await loadItems()
  }
}
</script>

<template>
  <div class="fb-page">
    <!-- Left Customer Board Rail (Collapsible) -->
    <aside v-show="!railCollapsed" class="fb-rail">
      <div class="rail-head">
        <span class="rail-title">客户反馈本</span>
        <div class="flex items-center gap-0.5">
          <button
            type="button"
            class="rail-icon-btn"
            title="刷新"
            @click="loadBoards(); loadItems()"
          >
            <el-icon :size="13"><Refresh /></el-icon>
          </button>
          <button
            type="button"
            class="rail-icon-btn"
            title="收起侧栏以扩展表格视野"
            @click="railCollapsed = true"
          >
            <el-icon :size="14"><Fold /></el-icon>
          </button>
        </div>
      </div>

      <div class="rail-list">
        <button
          type="button"
          class="rail-item"
          :class="{ 'is-active': selectedBoardId === null }"
          @click="selectBoard(null)"
        >
          <span class="rail-all-dot" />
          <span class="rail-item-name">全部客户总览</span>
          <span v-if="globalStats.pending > 0" class="rail-badge is-warn font-mono-code" title="全局待确认反馈">
            {{ globalStats.pending }}
          </span>
        </button>

        <div class="rail-sep" />

        <div v-if="loadingBoards && boards.length === 0" class="p-3">
          <el-skeleton :rows="5" animated />
        </div>

        <div v-else-if="boards.length === 0" class="px-3 py-6 text-center text-xs text-slate-400">
          暂无客户反馈本
        </div>

        <div
          v-for="b in boards"
          :key="b.id"
          class="rail-item"
          :class="{ 'is-active': selectedBoardId === b.id, 'is-archived': b.isArchived, 'has-actions': hasRailBoardActions }"
          @click="selectBoard(b.id)"
        >
          <span class="pm-pill-dot shrink-0" :style="{ background: b.color }" />
          <div class="rail-item-meta">
            <span class="rail-item-name">{{ b.name }}</span>
            <span v-if="b.shareEnabled" class="rail-share-ico" title="已开启对外分享页">
              <el-icon :size="11"><Share /></el-icon>
            </span>
          </div>
          <span
            v-if="b.stats.pending > 0"
            class="rail-badge is-warn font-mono-code"
            :title="`待确认 ${b.stats.pending} 条`"
          >
            {{ b.stats.pending }}
          </span>
          <span v-else class="rail-count font-mono-code">{{ b.stats.total }}</span>

          <span v-if="hasRailBoardActions" class="rail-actions">
            <button
              v-if="canManageBoards || canManageShare"
              type="button"
              class="rail-gear"
              :title="canManageBoards ? '产线设置 / 分享' : '对外分享设置'"
              @click.stop="openEditBoard(b, canManageBoards ? 'basic' : 'share')"
            >
              <el-icon :size="12"><Setting /></el-icon>
            </button>
            <button
              v-if="canManageBoards"
              type="button"
              class="rail-gear"
              :class="b.isArchived ? 'is-ok' : 'is-warn'"
              :title="b.isArchived ? '恢复启用产线' : '归档产线（保留数据）'"
              @click.stop="handleToggleArchiveBoard(b)"
            >
              <el-icon :size="12">
                <RefreshLeft v-if="b.isArchived" />
                <Box v-else />
              </el-icon>
            </button>
            <button
              v-if="canDeleteBoards"
              type="button"
              class="rail-gear is-danger"
              title="删除客户产线"
              @click.stop="handleDeleteBoard(b)"
            >
              <el-icon :size="12"><Delete /></el-icon>
            </button>
          </span>
        </div>
      </div>

      <div v-if="hasRailFoot" class="rail-foot">
        <el-button
          v-if="canManageBoards"
          size="small"
          plain
          :icon="Plus"
          class="w-full"
          @click="openCreateBoard"
        >
          新建客户反馈本
        </el-button>
        <label v-if="canViewArchivedBoards" class="rail-archive-toggle">
          <input v-model="includeArchived" type="checkbox" />
          <span>显示已归档反馈本</span>
        </label>
      </div>
    </aside>

    <!-- Right Main Workspace -->
    <div class="fb-main">
      <!-- Minimal Header (Layer 1) -->
      <header class="fb-header">
        <div class="fb-header-row">
          <div class="fb-title-group">
            <el-tooltip v-if="railCollapsed" content="展开客户反馈本列表" placement="bottom" :show-after="150">
              <button type="button" class="rail-expand-btn" @click="railCollapsed = false">
                <el-icon :size="15"><Expand /></el-icon>
              </button>
            </el-tooltip>

            <template v-if="currentBoard">
              <span class="w-2.5 h-2.5 rounded-full shrink-0" :style="{ background: currentBoard.color }" />
              <h1 class="fb-title">{{ currentBoard.name }}</h1>
              <span class="code-tag font-mono-code">{{ currentBoard.code }}</span>
              <span v-if="currentBoard.isArchived" class="meta-text-tag is-warn">已归档</span>
              <span v-if="currentBoard.defaultProject" class="meta-subtle-text">
                {{ currentBoard.defaultProject.name }}
              </span>
              <button
                v-if="currentBoard.shareEnabled"
                type="button"
                class="meta-share-pill"
                title="点击复制客户分享链接"
                @click="copyBoardShareUrl(currentBoard)"
              >
                <el-icon :size="11"><Share /></el-icon>
                <span>共享中{{ currentBoard.allowPublicSubmit ? ' · 可提单' : '' }}</span>
              </button>
              <a
                v-if="currentBoard.externalDocUrl"
                :href="currentBoard.externalDocUrl"
                target="_blank"
                rel="noopener"
                class="meta-doc-link"
                title="打开关联的原始在线文档"
              >
                原文档 <el-icon :size="11"><TopRight /></el-icon>
              </a>
            </template>

            <template v-else>
              <h1 class="fb-title">客户反馈</h1>
              <div class="segmented-switch" role="tablist" aria-label="总览视图切换">
                <button
                  type="button"
                  class="seg-opt"
                  :class="{ 'is-active': overviewViewMode === 'list' }"
                  @click="overviewViewMode = 'list'"
                >
                  <el-icon :size="13"><List /></el-icon>
                  <span>分拣列表</span>
                </button>
                <button
                  type="button"
                  class="seg-opt"
                  :class="{ 'is-active': overviewViewMode === 'boards' }"
                  @click="overviewViewMode = 'boards'"
                >
                  <el-icon :size="13"><Grid /></el-icon>
                  <span>客户概览</span>
                  <span class="seg-count font-mono-code">{{ boards.length }}</span>
                </button>
              </div>
            </template>
          </div>

          <!-- Right Actions (1 Primary CTA + View Segmented + Overflow Menu) -->
          <div class="fb-header-actions">
            <template v-if="currentBoard">
              <div class="segmented-switch" role="tablist" aria-label="产线视图切换">
                <button
                  type="button"
                  class="seg-opt"
                  :class="{ 'is-active': boardViewTab === 'items' }"
                  @click="boardViewTab = 'items'"
                >
                  <el-icon :size="13"><List /></el-icon>
                  <span>反馈清单</span>
                </button>
                <button
                  type="button"
                  class="seg-opt"
                  :class="{ 'is-active': boardViewTab === 'releases' }"
                  @click="boardViewTab = 'releases'; loadReleases(currentBoard.id)"
                >
                  <el-icon :size="13"><Tickets /></el-icon>
                  <span>版本发布</span>
                  <span v-if="currentBoard.releaseCount > 0" class="seg-count font-mono-code">
                    {{ currentBoard.releaseCount }}
                  </span>
                </button>
              </div>

              <el-button
                v-if="boardViewTab === 'items' && canSubmit"
                size="small"
                type="primary"
                :icon="Plus"
                @click="quickAddOpen ? closeQuickAdd() : openQuickAdd()"
              >
                {{ quickAddOpen ? '收起录入' : '登记反馈' }}
              </el-button>
              <el-button
                v-else-if="boardViewTab === 'releases' && canManageReleases"
                size="small"
                type="primary"
                :icon="Promotion"
                @click="openCreateRelease"
              >
                发布版本
              </el-button>

              <el-dropdown
                v-if="hasBoardMoreMenu"
                trigger="click"
                placement="bottom-end"
                @command="handleBoardHeaderCommand"
              >
                <el-button size="small" :icon="MoreFilled" title="更多操作" />
                <template #dropdown>
                  <el-dropdown-menu>
                    <el-dropdown-item v-if="canSubmit" command="paste" :icon="DocumentCopy">
                      粘贴批量建行
                    </el-dropdown-item>
                    <el-dropdown-item v-if="canImport" command="import" :icon="Upload">
                      腾讯文档 / Excel 导入同步
                    </el-dropdown-item>
                    <el-dropdown-item v-if="canExport" command="export-customer" :icon="Download" :divided="canSubmit || canImport">
                      导出客户同步版 (.xlsx)
                    </el-dropdown-item>
                    <el-dropdown-item v-if="canExport && canExportInternal" command="export-internal" :icon="Download">
                      导出内部完整版 (.xlsx)
                    </el-dropdown-item>
                    <el-dropdown-item v-if="canManageShare" command="share" :icon="Share" divided>
                      对外分享设置
                    </el-dropdown-item>
                    <el-dropdown-item v-if="canManageReleases" command="release" :icon="Promotion">
                      发布新版本记录
                    </el-dropdown-item>
                    <el-dropdown-item v-if="canManageBoards" command="sections" :icon="Tickets">
                      管理业务专题
                    </el-dropdown-item>
                    <el-dropdown-item v-if="canManageBoards" command="settings" :icon="Setting">
                      产线设置 / 归档 / 删除
                    </el-dropdown-item>
                  </el-dropdown-menu>
                </template>
              </el-dropdown>
            </template>

            <template v-else>
              <el-button v-if="canImport" size="small" plain :icon="Link" @click="tencentBatchVisible = true">
                腾讯文档导入
              </el-button>
              <el-button v-if="canManageBoards" size="small" type="primary" :icon="Plus" @click="openCreateBoard">
                新建客户本
              </el-button>
            </template>
          </div>
        </div>

        <!-- Subtle 4-Segment Micro Progress Strip (Hover reveals exact 8-state breakdown) -->
        <div class="fb-micro-strip">
          <el-popover placement="bottom-start" :width="260" trigger="hover" :show-after="120">
            <template #reference>
              <div class="micro-bar-wrap">
                <div class="micro-bar">
                  <button
                    v-for="seg in macroProgressSegments"
                    :key="seg.key"
                    type="button"
                    class="micro-seg"
                    :class="{ 'is-active': isSegmentActive(seg.statuses) }"
                    :style="{ flexGrow: seg.count, background: seg.color }"
                    @click="toggleSegment(seg.statuses)"
                  />
                </div>
              </div>
            </template>
            <div class="space-y-2">
              <div class="flex items-center justify-between text-xs font-semibold text-slate-700 pb-1 border-b border-slate-100">
                <span>状态分布明细（点击可筛选）</span>
                <span class="font-mono-code text-slate-500">共 {{ activeBoardStats.total }}</span>
              </div>
              <div v-if="detailedStatusBreakdown.length === 0" class="text-xs text-slate-400 py-1">
                暂无反馈记录
              </div>
              <div v-else class="grid grid-cols-2 gap-1.5">
                <button
                  v-for="row in detailedStatusBreakdown"
                  :key="row.value"
                  type="button"
                  class="breakdown-btn"
                  :class="{ 'is-active': isSegmentActive([row.value]) }"
                  @click="toggleSegment([row.value])"
                >
                  <span class="pm-pill-dot" :style="{ background: row.dotColor }" />
                  <span class="flex-1 text-left">{{ row.label }}</span>
                  <b class="font-mono-code">{{ row.count }}</b>
                </button>
              </div>
            </div>
          </el-popover>

          <div class="micro-metrics">
            <span>总计 <b class="font-mono-code text-slate-800">{{ activeBoardStats.total }}</b></span>
            <span class="metric-sep">·</span>
            <button
              type="button"
              class="metric-link"
              :class="{ 'is-warn': activeBoardStats.pending > 0 }"
              @click="toggleSegment(['PENDING'])"
            >
              待确认 <b class="font-mono-code">{{ activeBoardStats.pending }}</b>
            </button>
            <span class="metric-sep">·</span>
            <span>推进中 <b class="font-mono-code text-slate-700">{{ activeBoardStats.confirmed + activeBoardStats.scheduled + activeBoardStats.inProgress }}</b></span>
            <span class="metric-sep">·</span>
            <span>解决率 <b class="font-mono-code text-emerald-700">{{ activeBoardStats.resolutionRate }}%</b></span>
          </div>
        </div>
      </header>

      <!-- VIEW 1: Overview Customer Health Cards Grid -->
      <div v-if="!currentBoard && overviewViewMode === 'boards'" class="fb-body">
        <div v-if="loadingBoards && boards.length === 0" class="p-6">
          <el-skeleton :rows="6" animated />
        </div>
        <div v-else-if="boards.length === 0" class="pm-card p-12 text-center space-y-3">
          <div class="text-sm font-semibold text-slate-700">暂无客户反馈本</div>
          <p class="text-xs text-slate-400 m-0">可直接粘贴腾讯文档链接一键智能建本导入，或手动创建客户产线反馈本。</p>
          <div class="flex items-center justify-center gap-2 pt-1">
            <el-button v-if="canImport && canManageBoards" size="small" type="primary" :icon="Link" @click="tencentBatchVisible = true">
              腾讯文档一键导入
            </el-button>
            <el-button v-if="canManageBoards" size="small" plain :icon="Plus" @click="openCreateBoard">
              新建客户反馈本
            </el-button>
          </div>
        </div>
        <div v-else class="flex-1 overflow-y-auto pr-1">
          <div class="health-grid">
            <div
              v-for="b in boards"
              :key="b.id"
              class="health-card"
              :class="{ 'is-archived': b.isArchived }"
              @click="selectBoard(b.id)"
            >
              <div class="flex items-center justify-between gap-2 mb-3">
                <div class="flex items-center gap-2 min-w-0">
                  <span class="w-2.5 h-2.5 rounded-full shrink-0" :style="{ background: b.color }" />
                  <span class="text-sm font-bold text-slate-800 truncate">{{ b.name }}</span>
                  <span class="text-[11px] font-mono-code text-slate-400">{{ b.code }}</span>
                </div>
                <button
                  v-if="b.shareEnabled"
                  type="button"
                  class="card-share-btn"
                  title="点击复制对外分享链接"
                  @click.stop="copyBoardShareUrl(b)"
                >
                  <el-icon :size="12"><CopyDocument /></el-icon>
                </button>
              </div>

              <div class="grid grid-cols-4 gap-2 text-center mb-3">
                <div class="hc-metric">
                  <div class="hc-val font-mono-code" :class="b.stats.pending > 0 ? 'text-amber-600' : 'text-slate-400'">
                    {{ b.stats.pending }}
                  </div>
                  <div class="hc-lbl">待确认</div>
                </div>
                <div class="hc-metric">
                  <div class="hc-val font-mono-code" :class="b.stats.confirmedUnlinked > 0 ? 'text-blue-600' : 'text-slate-400'">
                    {{ b.stats.confirmedUnlinked }}
                  </div>
                  <div class="hc-lbl">待排期</div>
                </div>
                <div class="hc-metric">
                  <div class="hc-val font-mono-code text-slate-700">
                    {{ b.stats.scheduled + b.stats.inProgress }}
                  </div>
                  <div class="hc-lbl">推进中</div>
                </div>
                <div class="hc-metric">
                  <div class="hc-val font-mono-code text-emerald-700">
                    {{ b.stats.released + b.stats.completed }}
                  </div>
                  <div class="hc-lbl">已闭环</div>
                </div>
              </div>

              <div class="flex items-center gap-2 mb-2">
                <div class="hc-bar">
                  <div class="hc-bar-fill" :style="{ width: `${b.stats.resolutionRate}%`, background: b.color }" />
                </div>
                <span class="text-[11px] font-mono-code text-slate-500">{{ b.stats.resolutionRate }}%</span>
              </div>

              <div class="flex items-center justify-between text-[11px] text-slate-400 pt-2 border-t border-slate-100">
                <span class="truncate">{{ b.defaultProject?.name || '未绑定默认项目' }}</span>
                <span class="font-mono-code shrink-0">共 {{ b.stats.total }} 项 · {{ b.releaseCount }} 版本</span>
              </div>
            </div>
          </div>
        </div>
      </div>

      <!-- VIEW 2: Single-Board Releases -->
      <div v-else-if="currentBoard && boardViewTab === 'releases'" class="fb-body">
        <div class="flex items-center justify-between gap-2">
          <div class="text-xs text-slate-500">
            共 <b class="text-slate-800">{{ releases.length }}</b> 个发布版本；
            当前有 <b class="text-teal-700 font-mono-code">{{ currentBoard.stats.completed }}</b> 条「已完成」反馈等待归入新版本
          </div>
        </div>

        <div v-loading="loadingReleases" class="flex-1 overflow-y-auto space-y-3 pr-1">
          <div v-if="releases.length === 0" class="pm-card p-10 text-center space-y-2">
            <div class="text-sm font-semibold text-slate-700">暂无版本发布记录</div>
            <p class="text-xs text-slate-400 m-0">
              点击右上角「发布版本」，系统会自动勾出该客户已完成的反馈并生成版本说明，客户分享页将同步展示。
            </p>
          </div>

          <div v-for="rel in releases" :key="rel.id" class="release-card">
            <div class="flex items-center justify-between gap-2 mb-2">
              <div class="flex items-center gap-2.5 flex-wrap">
                <span class="rel-version font-mono-code">{{ rel.version }}</span>
                <span class="text-xs font-mono-code text-slate-500">{{ rel.releasedAt }}</span>
                <span class="text-xs px-2 py-0.5 rounded-full bg-emerald-50 text-emerald-700 border border-emerald-200">
                  含 {{ rel.itemCount }} 项反馈
                </span>
                <span v-if="rel.createdByName" class="text-[11px] text-slate-400">
                  发布人：{{ rel.createdByName }}
                </span>
              </div>
              <div v-if="canManageReleases" class="flex items-center gap-1">
                <el-button size="small" link type="primary" :icon="Edit" @click="openEditRelease(rel)">
                  编辑
                </el-button>
                <el-button size="small" link type="danger" :icon="Delete" @click="handleDeleteRelease(rel)">
                  删除
                </el-button>
              </div>
            </div>
            <div class="rel-summary">{{ rel.summary }}</div>
            <div v-if="rel.items.length > 0" class="mt-2.5 pt-2.5 border-t border-slate-100 flex flex-wrap gap-1.5">
              <span
                v-for="it in rel.items"
                :key="it.id"
                class="rel-item-chip"
                :title="formatRichTextSummary(it.content, 200)"
              >
                <b class="font-mono-code">{{ it.displayCode }}</b>
                <span class="truncate max-w-[260px]">{{ formatRichTextSummary(it.content, 50) }}</span>
              </span>
            </div>
          </div>
        </div>
      </div>

      <!-- VIEW 3: Unified Clean Triage & Board Feedback Table (Layer 2 + Main Canvas) -->
      <template v-else>
        <!-- Unified Toolbar (Tabs + Compact Search/Filter/Density) -->
        <div class="fb-toolbar">
          <!-- Left: Single-Row Scrollable Tabs -->
          <div class="toolbar-tabs">
            <template v-if="currentBoard">
              <button
                type="button"
                class="tab-pill"
                :class="{ 'is-active': selectedSectionId === 'all' }"
                @click="selectedSectionId = 'all'"
              >
                <span>全部</span>
                <span class="tab-cnt font-mono-code">{{ currentBoard.stats.total }}</span>
              </button>
              <button
                v-for="sec in currentBoard.sections"
                :key="sec.id"
                type="button"
                class="tab-pill"
                :class="{ 'is-active': selectedSectionId === sec.id }"
                @click="selectedSectionId = sec.id"
              >
                <span>{{ sec.name }}</span>
                <span class="tab-cnt font-mono-code">{{ sec.itemCount ?? 0 }}</span>
                <span v-if="(sec.pendingCount ?? 0) > 0" class="tab-warn-dot" :title="`待确认 ${sec.pendingCount} 条`" />
              </button>
              <button
                v-if="canManageBoards"
                type="button"
                class="tab-add-btn"
                title="管理专题页签"
                @click="openEditBoard(currentBoard, 'sections')"
              >
                + 专题
              </button>
            </template>

            <template v-else>
              <button
                type="button"
                class="tab-pill"
                :class="{ 'is-active': overviewTab === 'pending' && filters.statuses.length === 0 }"
                @click="selectOverviewTab('pending')"
              >
                <span>待确认</span>
                <span v-if="globalStats.pending > 0" class="tab-warn-badge font-mono-code">
                  {{ globalStats.pending }}
                </span>
                <span v-else class="tab-cnt font-mono-code">0</span>
              </button>
              <button
                type="button"
                class="tab-pill"
                :class="{ 'is-active': overviewTab === 'unlinked_confirmed' && filters.statuses.length === 0 }"
                @click="selectOverviewTab('unlinked_confirmed')"
              >
                <span>待排期</span>
                <span class="tab-cnt font-mono-code">{{ globalStats.confirmedUnlinked }}</span>
              </button>
              <button
                type="button"
                class="tab-pill"
                :class="{ 'is-active': overviewTab === 'active' && filters.statuses.length === 0 }"
                @click="selectOverviewTab('active')"
              >
                <span>处理中</span>
                <span class="tab-cnt font-mono-code">{{ globalStats.scheduled + globalStats.inProgress }}</span>
              </button>
              <button
                type="button"
                class="tab-pill"
                :class="{ 'is-active': overviewTab === 'completed' && filters.statuses.length === 0 }"
                @click="selectOverviewTab('completed')"
              >
                <span>待发版</span>
                <span class="tab-cnt font-mono-code">{{ globalStats.completed }}</span>
              </button>
              <button
                type="button"
                class="tab-pill"
                :class="{ 'is-active': overviewTab === 'deferred' && filters.statuses.length === 0 }"
                @click="selectOverviewTab('deferred')"
              >
                <span>暂缓</span>
                <span class="tab-cnt font-mono-code">{{ globalStats.deferred }}</span>
              </button>
              <button
                type="button"
                class="tab-pill"
                :class="{ 'is-active': overviewTab === 'all' && filters.statuses.length === 0 }"
                @click="selectOverviewTab('all')"
              >
                <span>全部</span>
                <span class="tab-cnt font-mono-code">{{ globalStats.total }}</span>
              </button>
            </template>
          </div>

          <!-- Right: Compact Search + Filter Popover + Density -->
          <div class="toolbar-controls">
            <el-input
              v-model="filters.keyword"
              size="small"
              clearable
              :prefix-icon="Search"
              placeholder="搜索反馈 / 编号 / 提出人..."
              class="fb-search-input"
            />

            <el-popover
              v-model:visible="filterPopoverOpen"
              placement="bottom-end"
              :width="300"
              trigger="click"
            >
              <template #reference>
                <button
                  type="button"
                  class="toolbar-btn"
                  :class="{ 'is-active': advancedFilterCount > 0 }"
                >
                  <el-icon :size="13"><Filter /></el-icon>
                  <span>筛选</span>
                  <span v-if="advancedFilterCount > 0" class="filter-count font-mono-code">
                    {{ advancedFilterCount }}
                  </span>
                </button>
              </template>

              <div class="space-y-3 p-1">
                <div class="flex items-center justify-between">
                  <span class="text-xs font-semibold text-slate-700">筛选条件</span>
                  <button
                    v-if="advancedFilterCount > 0"
                    type="button"
                    class="text-xs text-blue-600 hover:underline bg-transparent border-0 cursor-pointer p-0"
                    @click="clearAdvancedFilters"
                  >
                    清空
                  </button>
                </div>

                <div v-if="!currentBoard" class="space-y-1">
                  <div class="text-[11px] text-slate-500">客户产线</div>
                  <el-select
                    v-model="filters.boardIds"
                    size="small"
                    multiple
                    collapse-tags
                    clearable
                    filterable
                    placeholder="全部客户"
                    class="w-full"
                    :teleported="false"
                  >
                    <el-option v-for="b in boards" :key="b.id" :label="b.name" :value="b.id" />
                  </el-select>
                </div>

                <div class="space-y-1">
                  <div class="text-[11px] text-slate-500">反馈状态</div>
                  <el-select
                    v-model="filters.statuses"
                    size="small"
                    multiple
                    collapse-tags
                    clearable
                    placeholder="不限状态"
                    class="w-full"
                    :teleported="false"
                  >
                    <el-option v-for="st in FEEDBACK_STATUS_LIST" :key="st.value" :label="st.label" :value="st.value" />
                  </el-select>
                </div>

                <div class="grid grid-cols-2 gap-2">
                  <div class="space-y-1">
                    <div class="text-[11px] text-slate-500">类型</div>
                    <el-select
                      v-model="filters.types"
                      size="small"
                      multiple
                      collapse-tags
                      clearable
                      placeholder="不限"
                      class="w-full"
                      :teleported="false"
                    >
                      <el-option v-for="t in FEEDBACK_TYPE_LIST" :key="t.value" :label="t.label" :value="t.value" />
                    </el-select>
                  </div>
                  <div class="space-y-1">
                    <div class="text-[11px] text-slate-500">优先级</div>
                    <el-select
                      v-model="filters.priorities"
                      size="small"
                      multiple
                      collapse-tags
                      clearable
                      placeholder="不限"
                      class="w-full"
                      :teleported="false"
                    >
                      <el-option v-for="p in FEEDBACK_PRIORITY_LIST" :key="p.value" :label="p.label" :value="p.value" />
                    </el-select>
                  </div>
                </div>

                <div class="pt-1 border-t border-slate-100">
                  <el-checkbox v-model="filters.onlyUnlinked" size="small">仅查看尚未转入研发的需求</el-checkbox>
                </div>
              </div>
            </el-popover>

            <button
              type="button"
              class="toolbar-btn"
              :title="density === 'compact' ? '当前：紧凑行高（点击切换舒适）' : '当前：舒适行高（点击切换紧凑）'"
              @click="density = density === 'compact' ? 'comfortable' : 'compact'"
            >
              <span>{{ density === 'compact' ? '紧凑' : '舒适' }}</span>
            </button>

            <span class="toolbar-total font-mono-code">{{ pagination.total }} 条</span>
          </div>
        </div>

        <div class="fb-body">
          <!-- Active Filter Chips Strip (Only when filters applied) -->
          <div v-if="activeFilterChips.length > 0" class="filter-chips-bar">
            <span
              v-for="chip in activeFilterChips"
              :key="chip.key"
              class="filter-chip"
            >
              <span>{{ chip.label }}</span>
              <button type="button" class="chip-close" @click="chip.clear()">
                <el-icon :size="10"><Close /></el-icon>
              </button>
            </span>
            <button type="button" class="chips-clear-btn" @click="clearFilters">
              清空筛选
            </button>
          </div>

          <!-- On-Demand Inline Quick Add Bar (Single Board Mode) -->
          <div v-if="currentBoard && canSubmit && quickAddOpen" class="quick-add-bar">
            <input
              v-model="quickAdd.reporterName"
              list="qa-reporters"
              class="qa-input w-24"
              placeholder="提出人"
              @keydown.esc="closeQuickAdd"
            />
            <datalist id="qa-reporters">
              <option v-for="r in boardFacets.reporters" :key="r" :value="r" />
            </datalist>
            <input
              v-model="quickAdd.moduleName"
              list="qa-modules"
              class="qa-input w-28"
              placeholder="模块(可选)"
              @keydown.esc="closeQuickAdd"
            />
            <datalist id="qa-modules">
              <option v-for="m in boardFacets.modules" :key="m" :value="m" />
            </datalist>
            <select v-model="quickAdd.type" class="qa-select w-18">
              <option v-for="t in FEEDBACK_TYPE_LIST" :key="t.value" :value="t.value">{{ t.label }}</option>
            </select>
            <select v-model="quickAdd.priority" class="qa-select w-18">
              <option v-for="p in FEEDBACK_PRIORITY_LIST" :key="p.value" :value="p.value">{{ p.shortLabel }}</option>
            </select>
            <input
              ref="quickAddContentRef"
              v-model="quickAdd.content"
              class="qa-input flex-1 min-w-[180px]"
              placeholder="输入客户需求或问题描述，Enter 保存、Esc 收起..."
              :disabled="quickAdding"
              @keydown.enter.prevent="handleQuickAdd"
              @keydown.esc="closeQuickAdd"
            />
            <el-button
              size="small"
              type="primary"
              :loading="quickAdding"
              @click="handleQuickAdd"
            >
              保存
            </el-button>
            <button type="button" class="qa-close-btn" title="收起 (Esc)" @click="closeQuickAdd">
              <el-icon :size="13"><Close /></el-icon>
            </button>
          </div>

          <!-- Clean 6-Column Scannable Table Card -->
          <div class="table-card">
            <div v-if="loadingItems && items.length === 0" class="p-6">
              <el-skeleton :rows="8" animated />
            </div>

            <div v-else class="table-scroll" :class="{ 'is-dimmed': loadingItems }">
              <table class="fb-table" :class="`is-${density}`">
                <colgroup>
                  <col v-if="canBatchOperate" style="width: 36px" />
                  <col />
                  <col style="width: 108px" />
                  <col style="width: 168px" />
                  <col style="width: 184px" />
                  <col style="width: 96px" />
                </colgroup>

                <thead>
                  <tr>
                    <th v-if="canBatchOperate" class="text-center">
                      <input
                        type="checkbox"
                        class="row-checkbox"
                        :checked="allSelected"
                        @change="toggleSelectAll"
                      />
                    </th>
                    <th>反馈内容</th>
                    <th>状态</th>
                    <th>研发联动</th>
                    <th>答复 / 备注</th>
                    <th class="text-right">操作</th>
                  </tr>
                </thead>

                <tbody>
                  <tr v-if="items.length === 0">
                    <td :colspan="canBatchOperate ? 6 : 5" class="empty-td">
                      <div class="text-sm font-medium text-slate-600">
                        {{
                          !currentBoard && boards.length === 0
                            ? '暂无客户反馈数据，可直接粘贴腾讯文档链接一键分析并建本导入'
                            : '当前视角下暂无客户反馈'
                        }}
                      </div>
                      <div class="mt-2.5 flex items-center justify-center gap-2 flex-wrap">
                        <el-button v-if="hasActiveFilters" size="small" link type="primary" @click="clearFilters">
                          清空筛选
                        </el-button>
                        <el-button
                          v-if="!currentBoard && boards.length === 0 && canImport && canManageBoards"
                          size="small"
                          type="primary"
                          :icon="Link"
                          @click="tencentBatchVisible = true"
                        >
                          腾讯文档链接一键导入
                        </el-button>
                        <el-button
                          v-if="!currentBoard && boards.length === 0 && canManageBoards"
                          size="small"
                          plain
                          :icon="Plus"
                          @click="openCreateBoard"
                        >
                          手动新建客户本
                        </el-button>
                        <el-button
                          v-if="currentBoard && canSubmit"
                          size="small"
                          type="primary"
                          plain
                          :icon="Plus"
                          @click="openQuickAdd"
                        >
                          登记第一条反馈
                        </el-button>
                        <el-button
                          v-if="currentBoard && canImport"
                          size="small"
                          plain
                          :icon="Upload"
                          @click="importVisible = true"
                        >
                          腾讯文档 / Excel 导入
                        </el-button>
                      </div>
                    </td>
                  </tr>

                  <tr
                    v-for="item in items"
                    :key="item.id"
                    class="fb-row"
                    :class="{
                      'is-selected': selectedSet.has(item.id),
                      'is-menu-open': activeRowMenuId === item.id,
                      'is-p0': item.priority === 'P0',
                      'is-p1': item.priority === 'P1',
                      'is-muted': item.status === 'REJECTED' || item.status === 'DEFERRED'
                    }"
                    @click="openFeedbackDrawer(item)"
                  >
                    <!-- 1. Selection Checkbox -->
                    <td v-if="canBatchOperate" class="fb-cell cell-check" @click.stop>
                      <input
                        type="checkbox"
                        class="row-checkbox"
                        :checked="selectedSet.has(item.id)"
                        @change="toggleSelectRow(item.id)"
                      />
                    </td>

                    <!-- 2. Core Wide Content + Calm Metadata Subline -->
                    <td class="fb-cell cell-main">
                      <div class="main-body">
                        <RichCellContent
                          :content="item.content"
                          :max-lines="density === 'compact' ? 2 : 3"
                          :compact="density === 'compact'"
                        />
                      </div>

                      <div class="meta-line" @click.stop>
                        <span class="meta-code font-mono-code">{{ item.displayCode }}</span>

                        <!-- Quiet Priority Indicator (Only P0 stands out; click to change if reviewer) -->
                        <el-dropdown
                          v-if="canReview"
                          trigger="click"
                          @command="(v: WorkItemPriority) => quickPatchItem(item, { priority: v })"
                        >
                          <button
                            type="button"
                            class="meta-inline-trigger"
                            :class="{
                              'is-p0-text': item.priority === 'P0',
                              'is-p1-text': item.priority === 'P1'
                            }"
                            title="点击调整优先级"
                          >
                            {{ item.priority }}
                          </button>
                          <template #dropdown>
                            <el-dropdown-menu>
                              <el-dropdown-item v-for="p in FEEDBACK_PRIORITY_LIST" :key="p.value" :command="p.value">
                                {{ p.label }}
                              </el-dropdown-item>
                            </el-dropdown-menu>
                          </template>
                        </el-dropdown>
                        <span
                          v-else-if="item.priority === 'P0'"
                          class="meta-p0-static"
                        >
                          P0
                        </span>

                        <span class="meta-dot">·</span>

                        <!-- Quiet Type Label (Only BUG tinted subtly; click to change if reviewer) -->
                        <el-dropdown
                          v-if="canReview"
                          trigger="click"
                          @command="(v: FeedbackType) => quickPatchItem(item, { type: v })"
                        >
                          <button
                            type="button"
                            class="meta-inline-trigger"
                            :class="{ 'is-bug-text': item.type === 'BUG' }"
                            title="点击调整反馈类型"
                          >
                            {{ getFeedbackTypeMeta(item.type).label }}
                          </button>
                          <template #dropdown>
                            <el-dropdown-menu>
                              <el-dropdown-item v-for="t in FEEDBACK_TYPE_LIST" :key="t.value" :command="t.value">
                                {{ t.label }}
                              </el-dropdown-item>
                            </el-dropdown-menu>
                          </template>
                        </el-dropdown>
                        <span v-else :class="{ 'is-bug-text': item.type === 'BUG' }">
                          {{ getFeedbackTypeMeta(item.type).label }}
                        </span>

                        <!-- Board name in overview mode -->
                        <template v-if="!currentBoard">
                          <span class="meta-dot">·</span>
                          <button
                            type="button"
                            class="meta-board-link"
                            @click="selectBoard(item.boardId)"
                          >
                            <span class="meta-board-dot" :style="{ background: item.boardColor }" />
                            <span class="truncate max-w-[110px]">{{ item.boardName }}</span>
                          </button>
                        </template>

                        <!-- Section / Module -->
                        <template v-if="item.sectionName || item.moduleName">
                          <span class="meta-dot">·</span>
                          <span class="meta-context truncate max-w-[160px]">
                            {{ [item.sectionName, item.moduleName].filter(Boolean).join(' / ') }}
                          </span>
                        </template>

                        <!-- Reporter & Date -->
                        <template v-if="item.reporterName || item.reportedAt">
                          <span class="meta-dot">·</span>
                          <span class="meta-reporter">
                            {{ item.reporterName || '客户' }}
                            <span class="font-mono-code ml-1">{{ formatShortDate(item.reportedAt) }}</span>
                          </span>
                        </template>

                        <!-- Source or Release Version -->
                        <span v-if="item.source === 'PUBLIC_FORM'" class="meta-source-tag">客户提单</span>
                        <span v-else-if="item.releaseVersion" class="meta-version-tag font-mono-code">
                          {{ item.releaseVersion }}
                        </span>
                      </div>
                    </td>

                    <!-- 3. Status (The SINGLE Color Focal Pill per Row) -->
                    <td class="fb-cell cell-status" @click.stop>
                      <el-dropdown
                        v-if="canReview"
                        trigger="click"
                        @command="(v: FeedbackStatus) => quickPatchItem(item, { status: v }, `状态已切为「${getFeedbackStatusMeta(v).label}」`)"
                      >
                        <span
                          class="status-pill is-clickable"
                          :style="{
                            color: getFeedbackStatusMeta(item.status).color,
                            backgroundColor: getFeedbackStatusMeta(item.status).bgColor,
                            borderColor: getFeedbackStatusMeta(item.status).borderColor
                          }"
                        >
                          <span class="pm-pill-dot" :style="{ background: getFeedbackStatusMeta(item.status).dotColor }" />
                          <span>{{ getFeedbackStatusMeta(item.status).label }}</span>
                        </span>
                        <template #dropdown>
                          <el-dropdown-menu>
                            <el-dropdown-item v-for="st in FEEDBACK_STATUS_LIST" :key="st.value" :command="st.value">
                              <span class="inline-flex items-center gap-1.5">
                                <span class="pm-pill-dot" :style="{ background: st.dotColor }" />
                                <span>{{ st.label }}</span>
                              </span>
                            </el-dropdown-item>
                          </el-dropdown-menu>
                        </template>
                      </el-dropdown>
                      <span
                        v-else
                        class="status-pill"
                        :style="{
                          color: getFeedbackStatusMeta(item.status).color,
                          backgroundColor: getFeedbackStatusMeta(item.status).bgColor,
                          borderColor: getFeedbackStatusMeta(item.status).borderColor
                        }"
                      >
                        <span class="pm-pill-dot" :style="{ background: getFeedbackStatusMeta(item.status).dotColor }" />
                        <span>{{ getFeedbackStatusMeta(item.status).label }}</span>
                      </span>
                    </td>

                    <!-- 4. Linked R&D WorkItems (Quiet by default; Hover reveals + Convert) -->
                    <td class="fb-cell cell-rd" @click.stop>
                      <div v-if="item.linkedWorkItems.length > 0" class="flex flex-col gap-1">
                        <button
                          v-for="wi in item.linkedWorkItems.slice(0, 2)"
                          :key="wi.workItemId"
                          type="button"
                          class="wi-chip"
                          :title="`${wi.code} · ${wi.projectName} · ${wi.sprintName || '待办池'} · ${getStatusMeta(wi.status).label}`"
                          @click="openLinkedWorkItem(wi.workItemId)"
                        >
                          <span class="pm-pill-dot shrink-0" :style="{ background: getStatusMeta(wi.status).dotColor }" />
                          <span class="truncate flex-1">{{ wi.sprintName || wi.projectName }}</span>
                          <span class="wi-state shrink-0">{{ getStatusMeta(wi.status).label }}</span>
                        </button>
                        <button
                          v-if="item.linkedWorkItems.length > 2"
                          type="button"
                          class="wi-more-link"
                          @click="openFeedbackDrawer(item)"
                        >
                          +{{ item.linkedWorkItems.length - 2 }} 项研发任务
                        </button>
                      </div>
                      <div v-else class="rd-empty-slot">
                        <span v-if="item.plannedReleaseHint" class="rd-hint truncate" :title="item.plannedReleaseHint">
                          预计 {{ item.plannedReleaseHint }}
                        </span>
                        <template v-else-if="canConvert && item.status !== 'REJECTED'">
                          <span class="rd-dash">—</span>
                          <button
                            type="button"
                            class="convert-hover-btn"
                            @click="openConvertModal(item, 'create')"
                          >
                            + 转入研发
                          </button>
                        </template>
                        <span v-else class="rd-dash-static">—</span>
                      </div>
                    </td>

                    <!-- 5. Customer Reply & Quiet Internal Note Indicator -->
                    <td class="fb-cell cell-reply">
                      <div v-if="item.customerReply" class="reply-text">
                        {{ formatRichTextSummary(item.customerReply, 72) }}
                      </div>
                      <div v-if="item.internalNote" class="mt-1">
                        <el-tooltip
                          :content="formatRichTextSummary(item.internalNote, 240)"
                          placement="top"
                          :show-after="150"
                        >
                          <span class="note-indicator" @click.stop="openFeedbackDrawer(item)">
                            内部备注
                          </span>
                        </el-tooltip>
                      </div>
                      <span v-if="!item.customerReply && !item.internalNote" class="rd-dash-static">—</span>
                    </td>

                    <!-- 6. Hover-Revealed Contextual Action + Overflow Menu -->
                    <td class="fb-cell cell-ops" @click.stop>
                      <div class="row-hover-ops">
                        <button
                          v-if="canReview && item.status === 'PENDING'"
                          type="button"
                          class="op-primary-btn is-confirm"
                          @click="quickPatchItem(item, { status: 'CONFIRMED' }, `已确认 ${item.displayCode}`)"
                        >
                          <el-icon :size="11"><Check /></el-icon>
                          <span>确认</span>
                        </button>
                        <button
                          v-else-if="canConvert && item.linkedWorkItems.length === 0 && item.status !== 'REJECTED' && item.status !== 'RELEASED'"
                          type="button"
                          class="op-primary-btn"
                          @click="openConvertModal(item, 'create')"
                        >
                          转研发
                        </button>
                        <button
                          v-else
                          type="button"
                          class="op-primary-btn"
                          @click="openFeedbackDrawer(item)"
                        >
                          详情
                        </button>

                        <el-dropdown
                          v-if="hasRowMoreMenu(item)"
                          trigger="click"
                          placement="bottom-end"
                          @visible-change="(vis: boolean) => (activeRowMenuId = vis ? item.id : null)"
                          @command="(cmd: string) => handleRowMoreCommand(item, cmd)"
                        >
                          <button type="button" class="op-more-btn" title="更多操作">
                            <el-icon :size="13"><MoreFilled /></el-icon>
                          </button>
                          <template #dropdown>
                            <el-dropdown-menu>
                              <el-dropdown-item v-if="canReview && item.status === 'PENDING'" command="confirm" :icon="Check">
                                确认反馈
                              </el-dropdown-item>
                              <el-dropdown-item v-if="canConvert" command="convert" :icon="Plus">
                                拆分转入研发需求
                              </el-dropdown-item>
                              <el-dropdown-item v-if="canConvert" command="link" :icon="Link">
                                关联已有研发需求
                              </el-dropdown-item>
                              <el-dropdown-item
                                v-if="canReview && item.status !== 'DEFERRED' && item.status !== 'RELEASED'"
                                command="defer"
                                divided
                              >
                                移入暂缓池
                              </el-dropdown-item>
                              <el-dropdown-item
                                v-if="canReview && item.status !== 'REJECTED' && item.status !== 'RELEASED'"
                                command="reject"
                                :icon="Close"
                              >
                                标记不处理并答复
                              </el-dropdown-item>
                              <el-dropdown-item
                                v-if="canDeleteRowItem(item)"
                                command="delete"
                                :icon="Delete"
                                divided
                              >
                                <span class="text-red-600">删除该反馈</span>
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

            <!-- Pagination Footer -->
            <div v-if="pagination.total > pagination.pageSize" class="table-foot">
              <el-pagination
                v-model:current-page="pagination.page"
                v-model:page-size="pagination.pageSize"
                :page-sizes="[30, 50, 100, 200]"
                :total="pagination.total"
                size="small"
                layout="total, sizes, prev, pager, next"
                @current-change="loadItems"
                @size-change="pagination.page = 1; loadItems()"
              />
            </div>
          </div>

          <!-- Floating Batch Bar -->
          <Transition name="batch-slide">
            <div v-if="canBatchOperate && selectedIds.length > 0" class="batch-bar">
              <span class="text-xs font-semibold text-white">已选 {{ selectedIds.length }} 条</span>
              <div class="batch-sep" />
              <el-button v-if="canReview" size="small" type="success" plain @click="batchSetStatus('CONFIRMED')">
                批量确认
              </el-button>
              <el-button v-if="canConvert" size="small" type="primary" @click="batchConvertVisible = true">
                批量转研发
              </el-button>
              <el-button v-if="canReview" size="small" @click="batchSetStatus('DEFERRED')">暂缓</el-button>
              <el-button v-if="canReview" size="small" @click="batchSetStatus('REJECTED')">不处理</el-button>
              <el-button v-if="canDeleteFeedback" size="small" type="danger" plain @click="batchDelete">删除</el-button>
              <el-button size="small" link style="color: #cbd5e1" @click="selectedIds = []">取消</el-button>
            </div>
          </Transition>
        </div>
      </template>
    </div>

    <!-- Modals & Drawers -->
    <FeedbackBoardDialog
      v-model="boardDialogVisible"
      :board="boardDialogTarget"
      :initial-tab="boardDialogTab"
      @saved="handleBoardSaved"
      @deleted="handleBoardDeleted"
    />

    <FeedbackDrawer
      v-model="drawerVisible"
      :item="activeFeedback"
      :board="getBoardForItem(activeFeedback)"
      :module-suggestions="boardFacets.modules"
      :reporter-suggestions="boardFacets.reporters"
      @updated="handleFeedbackUpdated"
      @deleted="handleFeedbackDeleted"
      @open-convert="openConvertModal"
      @open-work-item="openLinkedWorkItem"
    />

    <FeedbackConvertModal
      v-model="convertVisible"
      :item="convertTarget"
      :board="getBoardForItem(convertTarget)"
      :initial-tab="convertTab"
      @converted="handleFeedbackUpdated"
    />

    <FeedbackBatchConvertModal
      v-model="batchConvertVisible"
      :selected-ids="selectedIds"
      :default-project-id="currentBoard?.defaultProjectId"
      @converted="loadItems(); loadBoards()"
    />

    <FeedbackImportModal
      v-model="importVisible"
      :board-id="currentBoard?.id ?? null"
      :board-name="currentBoard?.name || ''"
      :external-doc-url="currentBoard?.externalDocUrl ?? null"
      @imported="handleImportedOrPasted"
    />

    <FeedbackTencentBatchImportModal
      v-model="tencentBatchVisible"
      :existing-boards="boards"
      @imported="handleImportedOrPasted"
    />

    <FeedbackPasteModal
      v-model="pasteVisible"
      :board="currentBoard"
      :default-section-id="selectedSectionId === 'all' ? null : selectedSectionId"
      @created="handleImportedOrPasted"
    />

    <FeedbackReleaseModal
      v-model="releaseModalVisible"
      :board-id="currentBoard?.id ?? null"
      :board-name="currentBoard?.name || ''"
      :editing-release="editingRelease"
      @saved="handleReleaseSaved"
    />

    <WorkItemDrawer
      v-model="workItemDrawerVisible"
      :item="activeWorkItem"
      @updated="handleWorkItemUpdated"
    />
  </div>
</template>

<style scoped>
.fb-page {
  height: 100%;
  display: flex;
  overflow: hidden;
  background: var(--surface-canvas);
}

/* ==================== Left Rail ==================== */
.fb-rail {
  width: 212px;
  flex-shrink: 0;
  background: var(--surface-card);
  border-right: 1px solid var(--border-subtle);
  display: flex;
  flex-direction: column;
  overflow: hidden;
}

.rail-head {
  height: 48px;
  padding: 0 10px 0 14px;
  border-bottom: 1px solid var(--border-subtle);
  display: flex;
  align-items: center;
  justify-content: space-between;
}

.rail-title {
  font-size: 12.5px;
  font-weight: 700;
  color: var(--text-primary);
  letter-spacing: -0.01em;
}

.rail-icon-btn,
.rail-expand-btn {
  width: 26px;
  height: 26px;
  border: none;
  border-radius: 6px;
  background: transparent;
  color: var(--text-muted);
  display: grid;
  place-items: center;
  cursor: pointer;
  transition: background-color 120ms ease, color 120ms ease;
}
.rail-icon-btn:hover,
.rail-expand-btn:hover {
  background: var(--surface-hover);
  color: var(--text-primary);
}
.rail-expand-btn {
  border: 1px solid var(--border-subtle);
  background: var(--surface-card);
}

.rail-list {
  flex: 1;
  overflow-y: auto;
  padding: 8px;
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.rail-sep {
  height: 1px;
  background: var(--border-subtle);
  margin: 6px 6px;
}

.rail-item {
  width: 100%;
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 7px 9px;
  border: none;
  border-radius: 7px;
  background: transparent;
  color: var(--text-secondary);
  font-size: 12.5px;
  font-weight: 500;
  font-family: inherit;
  cursor: pointer;
  text-align: left;
  transition: background-color 120ms ease, color 120ms ease;
}

.rail-item:hover {
  background: var(--surface-hover);
  color: var(--text-primary);
}

.rail-item.is-active {
  background: var(--brand-soft);
  color: var(--brand-primary);
  font-weight: 600;
}

.rail-item.is-archived {
  opacity: 0.55;
}

.rail-all-dot {
  width: 7px;
  height: 7px;
  border-radius: 2px;
  background: linear-gradient(135deg, #2563eb, #0d9488);
  flex-shrink: 0;
}

.rail-item-meta {
  flex: 1;
  min-width: 0;
  display: flex;
  align-items: center;
  gap: 4px;
}

.rail-item-name {
  flex: 1;
  min-width: 0;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.rail-share-ico {
  color: #16a34a;
  display: inline-flex;
  flex-shrink: 0;
  opacity: 0.8;
}

.rail-badge {
  min-width: 18px;
  height: 17px;
  padding: 0 5px;
  border-radius: 999px;
  font-size: 10.5px;
  font-weight: 700;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
}

.rail-badge.is-warn {
  background: #fef3c7;
  color: #b45309;
}

.rail-count {
  font-size: 11px;
  color: var(--text-muted);
  flex-shrink: 0;
}

.rail-actions {
  display: none;
  align-items: center;
  gap: 2px;
  flex-shrink: 0;
}
.rail-item:hover .rail-actions {
  display: inline-flex;
}
.rail-item.has-actions:hover .rail-badge,
.rail-item.has-actions:hover .rail-count {
  display: none;
}

.rail-gear {
  width: 20px;
  height: 20px;
  border: none;
  border-radius: 5px;
  background: transparent;
  color: var(--text-muted);
  display: grid;
  place-items: center;
  cursor: pointer;
}
.rail-gear:hover {
  background: rgba(15, 23, 42, 0.08);
  color: var(--text-primary);
}
.rail-gear.is-warn:hover {
  background: #fef3c7;
  color: #b45309;
}
.rail-gear.is-ok:hover {
  background: #dcfce7;
  color: #15803d;
}
.rail-gear.is-danger:hover {
  background: #fee2e2;
  color: #dc2626;
}

.rail-foot {
  padding: 10px;
  border-top: 1px solid var(--border-subtle);
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.rail-archive-toggle {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 11.5px;
  color: var(--text-muted);
  cursor: pointer;
}

/* ==================== Main Area & Minimal Header ==================== */
.fb-main {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  overflow: hidden;
  position: relative;
}

.fb-header {
  padding: 12px 20px 10px;
  background: var(--surface-card);
  border-bottom: 1px solid var(--border-subtle);
  display: flex;
  flex-direction: column;
  gap: 9px;
  flex-shrink: 0;
}

.fb-header-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
}

.fb-title-group {
  display: flex;
  align-items: center;
  gap: 10px;
  min-width: 0;
  flex-wrap: wrap;
}

.fb-title {
  margin: 0;
  font-size: 17px;
  font-weight: 700;
  line-height: 1.25;
  color: var(--text-primary);
  letter-spacing: -0.015em;
}

.code-tag {
  font-size: 11px;
  font-weight: 600;
  padding: 1px 6px;
  border-radius: 5px;
  background: var(--surface-hover);
  color: var(--text-secondary);
}

.meta-text-tag.is-warn {
  font-size: 11px;
  padding: 1px 7px;
  border-radius: 999px;
  background: #fef3c7;
  color: #b45309;
  font-weight: 600;
}

.meta-subtle-text {
  font-size: 12px;
  color: var(--text-muted);
}

.meta-share-pill {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 2px 8px;
  border-radius: 999px;
  border: 1px solid #bbf7d0;
  background: #f0fdf4;
  color: #15803d;
  font-size: 11px;
  font-family: inherit;
  cursor: pointer;
  transition: background-color 120ms ease;
}
.meta-share-pill:hover {
  background: #dcfce7;
}

.meta-doc-link {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  font-size: 11.5px;
  color: var(--text-muted);
  text-decoration: none;
}
.meta-doc-link:hover {
  color: var(--brand-primary);
}

.fb-header-actions {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

/* Segmented Switch */
.segmented-switch {
  display: inline-flex;
  align-items: center;
  padding: 2px;
  border-radius: 8px;
  background: var(--surface-hover);
  border: 1px solid var(--border-subtle);
  gap: 2px;
}

.seg-opt {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  height: 24px;
  padding: 0 9px;
  border: none;
  border-radius: 6px;
  background: transparent;
  color: var(--text-secondary);
  font-size: 12px;
  font-weight: 500;
  font-family: inherit;
  cursor: pointer;
  transition: background-color 120ms ease, color 120ms ease;
}
.seg-opt:hover {
  color: var(--text-primary);
}
.seg-opt.is-active {
  background: var(--surface-card);
  color: var(--text-primary);
  font-weight: 600;
  box-shadow: 0 1px 2px rgba(15, 23, 42, 0.08);
}
.seg-count {
  font-size: 10.5px;
  color: var(--text-muted);
}

/* Subtle Micro Progress Strip */
.fb-micro-strip {
  display: flex;
  align-items: center;
  gap: 14px;
  flex-wrap: wrap;
}

.micro-bar-wrap {
  flex: 1;
  min-width: 140px;
  max-width: 360px;
  padding: 4px 0;
  cursor: pointer;
}

.micro-bar {
  display: flex;
  height: 5px;
  border-radius: 999px;
  overflow: hidden;
  background: var(--surface-track);
  gap: 1px;
}

.micro-seg {
  border: none;
  padding: 0;
  height: 100%;
  flex-basis: 0;
  min-width: 4px;
  cursor: pointer;
  transition: opacity 120ms ease;
}
.micro-seg:hover {
  opacity: 0.8;
}

.micro-metrics {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 11.5px;
  color: var(--text-muted);
}

.metric-sep {
  color: var(--border-strong);
}

.metric-link {
  border: none;
  background: transparent;
  padding: 0;
  font: inherit;
  color: inherit;
  cursor: pointer;
}
.metric-link:hover {
  color: var(--brand-primary);
}
.metric-link.is-warn b {
  color: #b45309;
}

.breakdown-btn {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 4px 7px;
  border-radius: 6px;
  border: 1px solid transparent;
  background: var(--surface-canvas);
  color: var(--text-secondary);
  font-size: 11.5px;
  font-family: inherit;
  cursor: pointer;
}
.breakdown-btn:hover {
  background: var(--surface-hover);
  color: var(--text-primary);
}
.breakdown-btn.is-active {
  border-color: var(--brand-primary);
  background: var(--brand-soft);
  color: var(--brand-primary);
}

/* ==================== Unified Layer 2 Toolbar ==================== */
.fb-toolbar {
  padding: 8px 20px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  flex-shrink: 0;
  border-bottom: 1px solid var(--border-subtle);
  background: oklch(0.99 0.003 250);
}

.toolbar-tabs {
  display: flex;
  align-items: center;
  gap: 4px;
  flex: 1;
  min-width: 0;
  overflow-x: auto;
  scrollbar-width: none;
}
.toolbar-tabs::-webkit-scrollbar {
  display: none;
}

.tab-pill {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: 28px;
  padding: 0 10px;
  border-radius: 7px;
  border: 1px solid transparent;
  background: transparent;
  color: var(--text-secondary);
  font-size: 12.5px;
  font-weight: 500;
  font-family: inherit;
  white-space: nowrap;
  cursor: pointer;
  flex-shrink: 0;
  transition: background-color 120ms ease, color 120ms ease;
}
.tab-pill:hover {
  background: var(--surface-hover);
  color: var(--text-primary);
}
.tab-pill.is-active {
  background: var(--surface-card);
  border-color: var(--border-default);
  color: var(--text-primary);
  font-weight: 600;
  box-shadow: 0 1px 2px rgba(15, 23, 42, 0.04);
}
.tab-cnt {
  font-size: 11px;
  color: var(--text-muted);
}
.tab-warn-badge {
  font-size: 10.5px;
  padding: 0 5px;
  line-height: 16px;
  border-radius: 999px;
  background: #fef3c7;
  color: #b45309;
  font-weight: 700;
}
.tab-warn-dot {
  width: 6px;
  height: 6px;
  border-radius: 999px;
  background: #f59e0b;
}
.tab-add-btn {
  border: none;
  background: transparent;
  color: var(--text-muted);
  font-size: 11.5px;
  padding: 4px 7px;
  white-space: nowrap;
  cursor: pointer;
  flex-shrink: 0;
}
.tab-add-btn:hover {
  color: var(--brand-primary);
}

.toolbar-controls {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-shrink: 0;
}

.fb-search-input {
  width: 210px;
}

.toolbar-btn {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: 26px;
  padding: 0 9px;
  border-radius: 6px;
  border: 1px solid var(--border-default);
  background: var(--surface-card);
  color: var(--text-secondary);
  font-size: 12px;
  font-family: inherit;
  cursor: pointer;
  white-space: nowrap;
  transition: border-color 120ms ease, color 120ms ease, background-color 120ms ease;
}
.toolbar-btn:hover {
  border-color: var(--border-strong);
  color: var(--text-primary);
}
.toolbar-btn.is-active {
  border-color: var(--brand-primary);
  background: var(--brand-soft);
  color: var(--brand-primary);
  font-weight: 600;
}

.filter-count {
  min-width: 15px;
  height: 15px;
  padding: 0 4px;
  border-radius: 999px;
  background: var(--brand-primary);
  color: #ffffff;
  font-size: 10px;
  font-weight: 700;
  display: inline-flex;
  align-items: center;
  justify-content: center;
}

.toolbar-total {
  font-size: 11.5px;
  color: var(--text-muted);
  margin-left: 2px;
  white-space: nowrap;
}

/* ==================== Body & Filter Chips ==================== */
.fb-body {
  flex: 1;
  min-height: 0;
  padding: 12px 20px 14px;
  display: flex;
  flex-direction: column;
  gap: 10px;
  overflow: hidden;
}

.filter-chips-bar {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
  flex-shrink: 0;
}

.filter-chip {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: 22px;
  padding: 0 7px;
  border-radius: 6px;
  background: var(--brand-soft);
  color: var(--brand-primary);
  font-size: 11.5px;
  font-weight: 500;
}

.chip-close {
  border: none;
  background: transparent;
  color: inherit;
  opacity: 0.7;
  padding: 0;
  display: inline-flex;
  cursor: pointer;
}
.chip-close:hover {
  opacity: 1;
}

.chips-clear-btn {
  border: none;
  background: transparent;
  color: var(--text-muted);
  font-size: 11.5px;
  cursor: pointer;
  padding: 0 4px;
}
.chips-clear-btn:hover {
  color: var(--text-primary);
}

/* On-demand Quick Add Bar */
.quick-add-bar {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 7px 9px;
  border-radius: 9px;
  background: var(--surface-card);
  border: 1px solid var(--brand-primary);
  box-shadow: 0 2px 8px rgba(37, 99, 235, 0.08);
  flex-shrink: 0;
}

.qa-input,
.qa-select {
  height: 28px;
  padding: 0 8px;
  border-radius: 6px;
  border: 1px solid var(--border-subtle);
  background: #f8fafc;
  color: var(--text-primary);
  font-size: 12px;
  font-family: inherit;
  outline: none;
}
.qa-input:focus,
.qa-select:focus {
  background: #ffffff;
  border-color: var(--brand-primary);
}
.qa-close-btn {
  width: 24px;
  height: 24px;
  border: none;
  border-radius: 5px;
  background: transparent;
  color: var(--text-muted);
  display: grid;
  place-items: center;
  cursor: pointer;
}
.qa-close-btn:hover {
  background: var(--surface-hover);
  color: var(--text-primary);
}

/* ==================== Clean 6-Column Scannable Table ==================== */
.table-card {
  flex: 1;
  min-height: 0;
  background: var(--surface-card);
  border: 1px solid var(--border-subtle);
  border-radius: 10px;
  display: flex;
  flex-direction: column;
  overflow: hidden;
}

.table-scroll {
  flex: 1;
  min-height: 0;
  overflow: auto;
}
.table-scroll.is-dimmed {
  opacity: 0.6;
}

.fb-table {
  width: 100%;
  min-width: 780px;
  border-collapse: separate;
  border-spacing: 0;
  table-layout: fixed;
}

.fb-table thead th {
  position: sticky;
  top: 0;
  z-index: 4;
  height: 36px;
  padding: 0 12px;
  background: #fafafa;
  border-bottom: 1px solid var(--border-subtle);
  font-size: 11.5px;
  font-weight: 600;
  color: var(--text-muted);
  text-align: left;
  white-space: nowrap;
}

.fb-row {
  cursor: pointer;
  transition: background-color 110ms ease;
}
.fb-row:hover {
  background: oklch(0.98 0.006 250);
}
.fb-row.is-selected {
  background: var(--surface-selected);
}
.fb-row.is-muted .main-body {
  opacity: 0.58;
}

.fb-cell {
  vertical-align: top;
  padding: 12px 12px;
  border-bottom: 1px solid oklch(0.945 0.006 250);
  position: relative;
}
.fb-table.is-compact .fb-cell {
  padding: 8px 10px;
}
.fb-row:last-child .fb-cell {
  border-bottom: none;
}

/* Subtle Priority Accent Bar on Left Edge of Main Cell */
.cell-main {
  padding-left: 14px;
}
.fb-row.is-p0 .cell-main::before {
  content: '';
  position: absolute;
  left: 0;
  top: 8px;
  bottom: 8px;
  width: 3px;
  border-radius: 0 3px 3px 0;
  background: #ef4444;
}
.fb-row.is-p1 .cell-main::before {
  content: '';
  position: absolute;
  left: 0;
  top: 10px;
  bottom: 10px;
  width: 2px;
  border-radius: 0 2px 2px 0;
  background: rgba(245, 158, 11, 0.45);
}

.cell-check {
  text-align: center;
  padding-top: 14px;
}
.fb-table.is-compact .cell-check {
  padding-top: 10px;
}
.row-checkbox {
  width: 14px;
  height: 14px;
  cursor: pointer;
  accent-color: var(--brand-primary);
}

/* Calm Metadata Subline under Content */
.meta-line {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 5px;
  margin-top: 5px;
  font-size: 11.5px;
  line-height: 1.4;
  color: var(--text-muted);
}

.meta-code {
  color: var(--text-secondary);
  font-weight: 500;
}

.meta-dot {
  color: var(--border-strong);
  user-select: none;
}

.meta-inline-trigger {
  border: none;
  background: transparent;
  padding: 0 4px;
  margin: 0 -2px;
  border-radius: 4px;
  font: inherit;
  color: inherit;
  cursor: pointer;
  transition: background-color 110ms ease, color 110ms ease;
}
.meta-inline-trigger:hover {
  background: var(--surface-hover);
  color: var(--text-primary);
}
.meta-inline-trigger.is-p0-text,
.meta-p0-static {
  color: #dc2626;
  font-weight: 700;
}
.meta-inline-trigger.is-p1-text {
  color: #b45309;
  font-weight: 600;
}
.is-bug-text {
  color: #b91c1c;
  font-weight: 500;
}

.meta-board-link {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  border: none;
  background: transparent;
  padding: 0;
  font: inherit;
  color: var(--text-secondary);
  cursor: pointer;
}
.meta-board-link:hover {
  color: var(--brand-primary);
}
.meta-board-dot {
  width: 6px;
  height: 6px;
  border-radius: 999px;
  flex-shrink: 0;
}

.meta-context {
  color: var(--text-secondary);
}

.meta-reporter {
  color: var(--text-muted);
}

.meta-source-tag {
  font-size: 10.5px;
  padding: 0 5px;
  border-radius: 4px;
  background: #eff6ff;
  color: #1d4ed8;
}

.meta-version-tag {
  font-size: 10.5px;
  padding: 0 5px;
  border-radius: 4px;
  background: #f0fdf4;
  color: #15803d;
}

/* Single Focal Status Pill */
.status-pill {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: 23px;
  padding: 0 8px;
  border-radius: 999px;
  border: 1px solid transparent;
  font-size: 11.5px;
  font-weight: 600;
  white-space: nowrap;
}
.status-pill.is-clickable {
  cursor: pointer;
  transition: filter 120ms ease;
}
.status-pill.is-clickable:hover {
  filter: brightness(0.96);
}

/* R&D Linkage Cell */
.wi-chip {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  width: 100%;
  padding: 3px 7px;
  border-radius: 6px;
  border: 1px solid var(--border-subtle);
  background: #ffffff;
  font-size: 11.5px;
  color: var(--text-secondary);
  cursor: pointer;
  text-align: left;
  transition: border-color 120ms ease, color 120ms ease, background-color 120ms ease;
}
.wi-chip:hover {
  border-color: var(--brand-primary);
  color: var(--text-primary);
  background: var(--brand-soft);
}
.wi-state {
  font-size: 10.5px;
  color: var(--text-muted);
}

.wi-more-link {
  border: none;
  background: transparent;
  padding: 0 2px;
  font-size: 11px;
  color: var(--text-muted);
  cursor: pointer;
  text-align: left;
}
.wi-more-link:hover {
  color: var(--brand-primary);
}

.rd-empty-slot {
  display: flex;
  align-items: center;
  min-height: 24px;
}
.rd-hint {
  font-size: 11.5px;
  color: var(--text-secondary);
}
.rd-dash,
.rd-dash-static {
  font-size: 12px;
  color: #cbd5e1;
}
.convert-hover-btn {
  display: none;
  padding: 2px 8px;
  border-radius: 6px;
  border: 1px solid var(--border-default);
  background: var(--surface-card);
  color: var(--brand-primary);
  font-size: 11.5px;
  font-weight: 500;
  font-family: inherit;
  cursor: pointer;
}
.convert-hover-btn:hover {
  border-color: var(--brand-primary);
  background: var(--brand-soft);
}
.fb-row:hover .rd-dash,
.fb-row.is-menu-open .rd-dash {
  display: none;
}
.fb-row:hover .convert-hover-btn,
.fb-row.is-menu-open .convert-hover-btn {
  display: inline-flex;
}

/* Reply & Calm Internal Note */
.reply-text {
  font-size: 12px;
  line-height: 1.45;
  color: var(--text-secondary);
  display: -webkit-box;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 2;
  overflow: hidden;
  word-break: break-word;
}

.note-indicator {
  display: inline-flex;
  align-items: center;
  padding: 1px 6px;
  border-radius: 4px;
  background: var(--surface-hover);
  color: var(--text-muted);
  font-size: 10.5px;
  font-weight: 500;
  cursor: pointer;
}
.note-indicator:hover {
  color: var(--text-primary);
  background: var(--border-subtle);
}

/* Hover-Revealed Row Operations */
.cell-ops {
  text-align: right;
}

.row-hover-ops {
  display: inline-flex;
  align-items: center;
  justify-content: flex-end;
  gap: 4px;
  opacity: 0;
  pointer-events: none;
  transition: opacity 120ms ease;
}
.fb-row:hover .row-hover-ops,
.fb-row.is-selected .row-hover-ops,
.fb-row.is-menu-open .row-hover-ops {
  opacity: 1;
  pointer-events: auto;
}

.op-primary-btn {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  height: 24px;
  padding: 0 8px;
  border-radius: 6px;
  border: 1px solid var(--border-default);
  background: var(--surface-card);
  color: var(--text-secondary);
  font-size: 11.5px;
  font-weight: 500;
  font-family: inherit;
  cursor: pointer;
  white-space: nowrap;
  transition: border-color 120ms ease, color 120ms ease, background-color 120ms ease;
}
.op-primary-btn:hover {
  border-color: var(--brand-primary);
  color: var(--brand-primary);
  background: var(--brand-soft);
}
.op-primary-btn.is-confirm {
  border-color: #86efac;
  background: #f0fdf4;
  color: #15803d;
}
.op-primary-btn.is-confirm:hover {
  background: #dcfce7;
}

.op-more-btn {
  width: 24px;
  height: 24px;
  border-radius: 6px;
  border: 1px solid transparent;
  background: transparent;
  color: var(--text-muted);
  display: inline-grid;
  place-items: center;
  cursor: pointer;
}
.op-more-btn:hover {
  border-color: var(--border-subtle);
  background: var(--surface-card);
  color: var(--text-primary);
}

.empty-td {
  padding: 56px 16px;
  text-align: center;
}

.table-foot {
  padding: 8px 14px;
  border-top: 1px solid var(--border-subtle);
  display: flex;
  justify-content: flex-end;
  background: #fafafa;
}

/* ==================== Overview Customer Health Grid ==================== */
.health-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(260px, 1fr));
  gap: 12px;
}

.health-card {
  padding: 14px 16px;
  border-radius: 10px;
  background: var(--surface-card);
  border: 1px solid var(--border-subtle);
  cursor: pointer;
  transition: border-color 140ms ease, box-shadow 140ms ease, transform 140ms ease;
}
.health-card:hover {
  border-color: var(--brand-primary);
  box-shadow: 0 6px 18px rgba(37, 99, 235, 0.08);
  transform: translateY(-1px);
}
.health-card.is-archived {
  opacity: 0.65;
}

.card-share-btn {
  width: 24px;
  height: 24px;
  border-radius: 6px;
  border: 1px solid #bbf7d0;
  background: #f0fdf4;
  color: #15803d;
  display: grid;
  place-items: center;
  cursor: pointer;
}
.card-share-btn:hover {
  background: #dcfce7;
}

.hc-val {
  font-size: 16px;
  font-weight: 700;
  line-height: 1.2;
}
.hc-lbl {
  font-size: 11px;
  color: var(--text-muted);
  margin-top: 2px;
}
.hc-bar {
  flex: 1;
  height: 5px;
  border-radius: 999px;
  background: var(--surface-track);
  overflow: hidden;
}
.hc-bar-fill {
  height: 100%;
  border-radius: 999px;
}

/* ==================== Releases ==================== */
.release-card {
  padding: 14px 16px;
  border-radius: 10px;
  background: var(--surface-card);
  border: 1px solid var(--border-subtle);
}

.rel-version {
  font-size: 13.5px;
  font-weight: 700;
  padding: 2px 9px;
  border-radius: 6px;
  background: #eff6ff;
  color: #1d4ed8;
  border: 1px solid #bfdbfe;
}

.rel-summary {
  font-size: 13px;
  line-height: 1.65;
  color: var(--text-primary);
  white-space: pre-wrap;
}

.rel-item-chip {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 2px 8px;
  border-radius: 6px;
  background: #f8fafc;
  border: 1px solid var(--border-subtle);
  font-size: 11.5px;
  color: var(--text-secondary);
}

/* ==================== Floating Batch Bar ==================== */
.batch-bar {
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
  background: #0f172a;
  box-shadow: 0 12px 32px rgba(15, 23, 42, 0.3);
}
.batch-sep {
  width: 1px;
  height: 16px;
  background: rgba(255, 255, 255, 0.16);
}
.batch-slide-enter-active,
.batch-slide-leave-active {
  transition: opacity 150ms ease, transform 150ms ease;
}
.batch-slide-enter-from,
.batch-slide-leave-to {
  opacity: 0;
  transform: translate(-50%, 10px);
}
</style>

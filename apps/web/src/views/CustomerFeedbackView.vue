<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import dayjs from 'dayjs'
import { ElMessage, ElMessageBox } from 'element-plus'
import {
  ArrowDown,
  Box,
  Check,
  Close,
  Delete,
  DocumentCopy,
  Download,
  Edit,
  Expand,
  Link,
  List,
  Loading,
  MoreFilled,
  Paperclip,
  Picture,
  Plus,
  Promotion,
  RefreshLeft,
  Search,
  Setting,
  Share,
  Tickets,
  TopRight,
  Upload
} from '@element-plus/icons-vue'
import {
  ATTACHMENT_ACCEPT_ATTR,
  FEEDBACK_PRIORITY_LIST,
  FEEDBACK_STATUS_LIST,
  FEEDBACK_TYPE_LIST,
  IMAGE_ACCEPT_ATTR,
  MAX_ATTACHMENT_BYTES,
  composeRichContent,
  extractFileExt,
  formatRichTextSummary,
  getAttachmentKindMeta,
  getFeedbackPriorityMeta,
  getFeedbackStatusMeta,
  getFeedbackTypeMeta,
  getStatusMeta,
  isAllowedAttachmentFile,
  parseRichContent,
  type CustomerFeedbackBoardDTO,
  type CustomerFeedbackBoardStatsDTO,
  type CustomerFeedbackItemDTO,
  type CustomerReleaseDTO,
  type EmbeddedAttachment,
  type EmbeddedImage,
  type FeedbackStatus,
  type FeedbackType,
  type WorkItemDTO,
  type WorkItemPriority
} from '@proj-manager/shared'
import { storageApi, workItemApi } from '@/api'
import { InlineUploadSessionGuard } from '@/utils/upload-session'
import { feedbackApi, type UpdateFeedbackItemPayload } from '@/api/feedback'
import { openAttachmentPreview } from '@/composables/useAttachmentPreview'
import { useDragSelect } from '@/composables/useDragSelect'
import { useAuthStore } from '@/stores/auth'
import { useFeedbackStore } from '@/stores/feedback'
import { useWorkspaceStore } from '@/stores/workspace'
import { copyText } from '@/utils/clipboard'
import RichCellContent from '@/components/common/RichCellContent.vue'
import WorkItemDrawer from '@/components/grid/WorkItemDrawer.vue'
import FeedbackHealthRail, { type RailDrillTab } from '@/components/feedback/FeedbackHealthRail.vue'
import FeedbackBoardDialog from '@/components/feedback/FeedbackBoardDialog.vue'
import FeedbackDrawer from '@/components/feedback/FeedbackDrawer.vue'
import FeedbackConvertModal from '@/components/feedback/FeedbackConvertModal.vue'
import FeedbackBatchConvertModal from '@/components/feedback/FeedbackBatchConvertModal.vue'
import FeedbackImportModal from '@/components/feedback/FeedbackImportModal.vue'
import FeedbackTencentBatchImportModal from '@/components/feedback/FeedbackTencentBatchImportModal.vue'
import FeedbackPasteModal from '@/components/feedback/FeedbackPasteModal.vue'
import FeedbackReleaseModal from '@/components/feedback/FeedbackReleaseModal.vue'
import FeedbackSharePopover from '@/components/feedback/FeedbackSharePopover.vue'
import FeedbackShareOverviewDialog from '@/components/feedback/FeedbackShareOverviewDialog.vue'
import TopbarPortal from '@/components/layout/TopbarPortal.vue'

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

const hasBoardMoreMenu = computed(
  () =>
    canSubmit.value ||
    canImport.value ||
    canExport.value ||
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

function canEditDraftFields(item: CustomerFeedbackItemDTO) {
  if (canReview.value) return true
  if (!canSubmit.value) return false
  return item.createdById === auth.user?.id && item.status === 'PENDING'
}

// Persistent UI Preferences
const RAIL_COLLAPSED_KEY = 'pm_fb_rail_collapsed'
const RAIL_WIDTH_KEY = 'pm_fb_rail_width'
const DENSITY_KEY = 'pm_fb_density'

const savedRailCollapsed = localStorage.getItem(RAIL_COLLAPSED_KEY)
const railCollapsed = ref(
  savedRailCollapsed !== null ? savedRailCollapsed === '1' : window.innerWidth < 1180
)
watch(railCollapsed, (v) => localStorage.setItem(RAIL_COLLAPSED_KEY, v ? '1' : '0'))

const savedRailWidth = Number(localStorage.getItem(RAIL_WIDTH_KEY))
const railWidth = ref(
  Number.isFinite(savedRailWidth) && savedRailWidth >= 252 && savedRailWidth <= 368
    ? savedRailWidth
    : 284
)
watch(railWidth, (v) => localStorage.setItem(RAIL_WIDTH_KEY, String(v)))

const density = ref<'compact' | 'comfortable'>(
  localStorage.getItem(DENSITY_KEY) === 'compact' ? 'compact' : 'comfortable'
)
watch(density, (v) => localStorage.setItem(DENSITY_KEY, v))

// Collapsed-rail fallback customer picker popover
const collapsedPickerOpen = ref(false)
const collapsedPickerSearch = ref('')

// Boards & Mode State
const boards = ref<CustomerFeedbackBoardDTO[]>([])
const globalStats = ref<CustomerFeedbackBoardStatsDTO>({
  total: 0,
  pending: 0,
  confirmed: 0,
  confirmedUnlinked: 0,
  scheduled: 0,
  inProgress: 0,
  released: 0,
  deferred: 0,
  rejected: 0,
  resolutionRate: 0
})
const loadingBoards = ref(false)
const includeArchived = ref(false)
const selectedBoardId = ref<number | null>(null)

// Single-board tab state ('items' vs 'releases') & section filter
const boardViewTab = ref<'items' | 'releases'>('items')
const selectedSectionId = ref<number | 'all'>('all')
const boardFacets = ref<{ modules: string[]; reporters: string[] }>({ modules: [], reporters: [] })

// Unified status quick-filter tab for BOTH all-boards and single-board mode
type StatusTab =
  | 'all'
  | 'pending'
  | 'unlinked_confirmed'
  | 'active'
  | 'released'
  | 'shelved'
  | 'deferred'
  | 'rejected'

const statusTab = ref<StatusTab>('all')

// Column sorting
const sortBy = ref<'default' | 'priority' | 'reportedAt'>('default')
const sortDir = ref<'asc' | 'desc'>('desc')

function toggleColumnSort(field: 'priority' | 'reportedAt') {
  if (sortBy.value !== field) {
    sortBy.value = field
    sortDir.value = field === 'priority' ? 'asc' : 'desc'
  } else if (
    (field === 'priority' && sortDir.value === 'asc') ||
    (field === 'reportedAt' && sortDir.value === 'desc')
  ) {
    sortDir.value = sortDir.value === 'asc' ? 'desc' : 'asc'
  } else {
    sortBy.value = 'default'
    sortDir.value = 'desc'
  }
  pagination.page = 1
  void loadItems()
}

function sortIndicator(field: 'priority' | 'reportedAt') {
  if (sortBy.value !== field) return '⇅'
  return sortDir.value === 'asc' ? '↑' : '↓'
}

// Active dropdown tracking
const activeRowMenuId = ref<number | null>(null)
const activeBoardMenuId = ref<number | null>(null)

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
const isIndeterminate = computed(
  () => selectedIds.value.length > 0 && !allSelected.value
)

// On-demand inline quick-add bar (works in BOTH All-Boards and Single-Board mode)
const quickAddOpen = ref(false)
const quickAddContentRef = ref<HTMLInputElement | null>(null)
const quickAddAttachInputRef = ref<HTMLInputElement | null>(null)
const quickAdd = reactive({
  boardId: null as number | null,
  reporterName: '',
  moduleName: '',
  type: 'REQ' as FeedbackType,
  priority: 'P1' as WorkItemPriority,
  content: ''
})
const quickAddImages = ref<EmbeddedImage[]>([])
const quickAddAttachments = ref<EmbeddedAttachment[]>([])
const quickAddUploading = ref(false)
const quickAdding = ref(false)

const activeBoards = computed(() => boards.value.filter((b) => !b.isArchived))

function openQuickAdd() {
  if (selectedBoardId.value) {
    quickAdd.boardId = selectedBoardId.value
    if (boardViewTab.value !== 'items') boardViewTab.value = 'items'
  } else {
    if (!quickAdd.boardId || !activeBoards.value.some((b) => b.id === quickAdd.boardId)) {
      quickAdd.boardId = activeBoards.value[0]?.id ?? boards.value[0]?.id ?? null
    }
  }
  if (!quickAdd.boardId) {
    ElMessage.warning('请先创建至少一个客户反馈本后再登记反馈')
    return
  }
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
const shareOverviewVisible = ref(false)

const workItemDrawerVisible = ref(false)
const activeWorkItem = ref<WorkItemDTO | null>(null)

const currentBoard = computed(
  () => boards.value.find((b) => b.id === selectedBoardId.value) ?? null
)

const activeBoardsCount = computed(() => activeBoards.value.length)
const sharedBoardCount = computed(
  () => activeBoards.value.filter((b) => b.shareEnabled).length
)

const activeBoardStats = computed(() =>
  currentBoard.value ? currentBoard.value.stats : globalStats.value
)

const collapsedPickerBoards = computed(() => {
  const kw = collapsedPickerSearch.value.trim().toLowerCase()
  return boards.value.filter((b) => {
    if (!kw) return true
    return (
      b.name.toLowerCase().includes(kw) ||
      b.code.toLowerCase().includes(kw) ||
      (b.defaultProject?.name ?? '').toLowerCase().includes(kw)
    )
  })
})

// 5 harmonized macro progress segments on Pulse Strip
const macroProgressSegments = computed(() => {
  const s = activeBoardStats.value
  return [
    {
      key: 'pending',
      tab: 'pending' as StatusTab,
      label: '待确认',
      count: s.pending,
      color: '#f59e0b',
      statuses: ['PENDING'] as FeedbackStatus[]
    },
    {
      key: 'confirmed',
      tab: 'unlinked_confirmed' as StatusTab,
      label: '待排期',
      count: s.confirmed,
      color: '#2563eb',
      statuses: ['CONFIRMED'] as FeedbackStatus[]
    },
    {
      key: 'active',
      tab: 'active' as StatusTab,
      label: '推进中',
      count: s.scheduled + s.inProgress,
      color: '#0284c7',
      statuses: ['SCHEDULED', 'IN_PROGRESS'] as FeedbackStatus[]
    },
    {
      key: 'released',
      tab: 'released' as StatusTab,
      label: '已上线',
      count: s.released,
      color: '#16a34a',
      statuses: ['RELEASED'] as FeedbackStatus[]
    },
    {
      key: 'shelved',
      tab: 'shelved' as StatusTab,
      label: '已搁置',
      count: s.deferred + s.rejected,
      color: '#94a3b8',
      statuses: ['DEFERRED', 'REJECTED'] as FeedbackStatus[]
    }
  ].filter((seg) => seg.count > 0)
})

// Detailed 7-status breakdown shown on hover popover of progress bar
const detailedStatusBreakdown = computed(() => {
  const s = activeBoardStats.value
  const counts: Record<FeedbackStatus, number> = {
    PENDING: s.pending,
    CONFIRMED: s.confirmed,
    SCHEDULED: s.scheduled,
    IN_PROGRESS: s.inProgress,
    RELEASED: s.released,
    DEFERRED: s.deferred,
    REJECTED: s.rejected
  }
  return FEEDBACK_STATUS_LIST.map((meta) => ({
    ...meta,
    count: counts[meta.value]
  })).filter((row) => row.count > 0)
})

const hasActiveFilters = computed(
  () =>
    Boolean(filters.keyword.trim()) ||
    (selectedBoardId.value === null && filters.boardIds.length > 0) ||
    filters.statuses.length > 0 ||
    filters.types.length > 0 ||
    filters.priorities.length > 0 ||
    filters.onlyUnlinked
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
      label: `精确状态：${getFeedbackStatusMeta(st).label}`,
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
      label: `级别：${getFeedbackPriorityMeta(p).label}`,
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

interface StatusTabOption {
  key: StatusTab
  label: string
  count: number
  dotColor?: string
  warn?: boolean
}

const statusTabOptions = computed<StatusTabOption[]>(() => {
  const s = activeBoardStats.value
  return [
    { key: 'all', label: '全部', count: s.total },
    { key: 'pending', label: '待确认', count: s.pending, dotColor: '#f59e0b', warn: true },
    { key: 'unlinked_confirmed', label: '待排期', count: s.confirmed, dotColor: '#2563eb' },
    { key: 'active', label: '推进中', count: s.scheduled + s.inProgress, dotColor: '#0284c7' },
    { key: 'released', label: '已上线', count: s.released, dotColor: '#16a34a' },
    { key: 'shelved', label: '已搁置', count: s.deferred + s.rejected, dotColor: '#94a3b8' }
  ]
})

const activeStatusTabLabel = computed(() => {
  if (statusTab.value === 'deferred') return '暂缓处理'
  if (statusTab.value === 'rejected') return '不处理'
  return statusTabOptions.value.find((t) => t.key === statusTab.value)?.label ?? '全部'
})

function resolveStatusTabFilter(tab: StatusTab): {
  statuses: FeedbackStatus[]
  onlyUnlinked: boolean
} {
  switch (tab) {
    case 'pending':
      return { statuses: ['PENDING'], onlyUnlinked: false }
    case 'unlinked_confirmed':
      return { statuses: ['CONFIRMED'], onlyUnlinked: false }
    case 'active':
      return { statuses: ['SCHEDULED', 'IN_PROGRESS'], onlyUnlinked: false }
    case 'released':
      return { statuses: ['RELEASED'], onlyUnlinked: false }
    case 'shelved':
      return { statuses: ['DEFERRED', 'REJECTED'], onlyUnlinked: false }
    case 'deferred':
      return { statuses: ['DEFERRED'], onlyUnlinked: false }
    case 'rejected':
      return { statuses: ['REJECTED'], onlyUnlinked: false }
    case 'all':
    default:
      return { statuses: [], onlyUnlinked: false }
  }
}

function matchStatusesToTab(statuses: FeedbackStatus[]): StatusTab | null {
  if (statuses.length === 1) {
    if (statuses[0] === 'PENDING') return 'pending'
    if (statuses[0] === 'CONFIRMED') return 'unlinked_confirmed'
    if (statuses[0] === 'RELEASED') return 'released'
  }
  if (
    statuses.length === 2 &&
    statuses.includes('SCHEDULED') &&
    statuses.includes('IN_PROGRESS')
  ) {
    return 'active'
  }
  if (
    statuses.length === 2 &&
    statuses.includes('DEFERRED') &&
    statuses.includes('REJECTED')
  ) {
    return 'shelved'
  }
  return null
}

function isSegmentActive(statuses: FeedbackStatus[]) {
  if (filters.statuses.length > 0) {
    return (
      filters.statuses.length === statuses.length &&
      statuses.every((s) => filters.statuses.includes(s))
    )
  }
  const matched = matchStatusesToTab(statuses)
  return matched !== null && statusTab.value === matched
}

function toggleSegment(statuses: FeedbackStatus[]) {
  if (selectedBoardId.value && boardViewTab.value !== 'items') {
    boardViewTab.value = 'items'
  }
  const matched = matchStatusesToTab(statuses)
  if (matched) {
    filters.statuses = []
    filters.onlyUnlinked = false
    statusTab.value = statusTab.value === matched ? 'all' : matched
    pagination.page = 1
    void loadItems()
    return
  }
  statusTab.value = 'all'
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

    if (filters.statuses.length === 0) {
      const fromTab = resolveStatusTabFilter(statusTab.value)
      effectiveStatuses = fromTab.statuses
      if (fromTab.onlyUnlinked) effectiveOnlyUnlinked = true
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
      sortBy: sortBy.value,
      sortDir: sortBy.value === 'default' ? undefined : sortDir.value,
      page: pagination.page,
      pageSize: pagination.pageSize
    })

    if (
      res.items.length === 0 &&
      res.pagination.total > 0 &&
      pagination.page > res.pagination.totalPages
    ) {
      const nextPage = Math.max(1, res.pagination.totalPages)
      if (nextPage < pagination.page) {
        pagination.page = nextPage
        await loadItems()
        return
      }
    }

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

function selectBoard(boardId: number | null, nextStatusTab: StatusTab = 'all') {
  cancelInlineEdit()
  closeRowPicker()
  collapsedPickerOpen.value = false
  collapsedPickerSearch.value = ''
  selectedBoardId.value = boardId
  selectedSectionId.value = 'all'
  boardViewTab.value = 'items'
  statusTab.value = nextStatusTab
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

function handleRailDrillMetric(boardId: number | null, tab: RailDrillTab) {
  const sameTarget =
    selectedBoardId.value === boardId &&
    filters.statuses.length === 0 &&
    statusTab.value === tab &&
    boardViewTab.value === 'items'
  selectBoard(boardId, sameTarget ? 'all' : tab)
}

function selectStatusTab(tab: StatusTab) {
  cancelInlineEdit()
  closeRowPicker()
  statusTab.value = statusTab.value === tab && tab !== 'all' ? 'all' : tab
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
  if (statusTab.value !== 'all') {
    statusTab.value = 'all'
    pagination.page = 1
    void loadItems()
  }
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

const VALID_STATUS_TABS: ReadonlySet<StatusTab> = new Set([
  'all',
  'pending',
  'unlinked_confirmed',
  'active',
  'released',
  'shelved',
  'deferred',
  'rejected'
])

async function handleRouteQueryDeepLink() {
  const qBoardId = Number(route.query.boardId)
  const qFeedbackId = Number(route.query.feedbackId)
  const rawTab = Array.isArray(route.query.statusTab)
    ? route.query.statusTab[0]
    : route.query.statusTab
  const normalizedTab = rawTab === 'completed' ? 'released' : rawTab
  const qStatusTab =
    typeof normalizedTab === 'string' && VALID_STATUS_TABS.has(normalizedTab as StatusTab)
      ? (normalizedTab as StatusTab)
      : null

  if (Number.isInteger(qBoardId) && qBoardId > 0 && boards.value.some((b) => b.id === qBoardId)) {
    selectedBoardId.value = qBoardId
    boardViewTab.value = 'items'
    selectedSectionId.value = 'all'
    statusTab.value = qStatusTab ?? 'all'
    await Promise.all([loadBoardFacets(qBoardId), loadReleases(qBoardId), loadItems()])
    if (Number.isInteger(qFeedbackId) && qFeedbackId > 0) {
      const found = items.value.find((i) => i.id === qFeedbackId)
      if (found) {
        activeFeedback.value = found
        drawerVisible.value = true
      }
    }
    void router.replace({ query: {} })
  } else if (qStatusTab) {
    statusTab.value = qStatusTab
    await loadItems()
    void router.replace({ query: {} })
  }
}

onMounted(async () => {
  window.addEventListener('mousedown', handlePickerOutsideMousedown)
  window.addEventListener('keydown', handlePickerKeydown)
  if (!workspace.loaded) await workspace.refreshAll()
  await loadBoards()
  if (route.query.boardId || route.query.statusTab) {
    await handleRouteQueryDeepLink()
  } else {
    await loadItems()
  }
})

onBeforeUnmount(() => {
  inlineUploadGuard.close()
  if (filterTimer) clearTimeout(filterTimer)
  window.removeEventListener('mousedown', handlePickerOutsideMousedown)
  window.removeEventListener('keydown', handlePickerKeydown)
})

// Board dialogs & commands
function openCreateBoard() {
  boardDialogTarget.value = null
  boardDialogTab.value = 'basic'
  boardDialogVisible.value = true
}

function openEditBoard(
  board: CustomerFeedbackBoardDTO,
  tab: 'basic' | 'sections' | 'share' = 'basic'
) {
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
  else if (cmd === 'release') openCreateRelease()
  else if (cmd === 'sections') openEditBoard(currentBoard.value, 'sections')
  else if (cmd === 'settings') openEditBoard(currentBoard.value, 'basic')
}

function handleBoardShareUpdated(updated: CustomerFeedbackBoardDTO) {
  const idx = boards.value.findIndex((b) => b.id === updated.id)
  if (idx >= 0) {
    boards.value[idx] = {
      ...boards.value[idx],
      shareEnabled: updated.shareEnabled,
      shareToken: updated.shareToken,
      sharePasscode: updated.sharePasscode,
      hasSharePasscode: updated.hasSharePasscode,
      allowPublicSubmit: updated.allowPublicSubmit,
      updatedAt: updated.updatedAt
    }
  }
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
async function uploadQuickAddFiles(files: File[]) {
  if (files.length === 0) return
  const imageFiles: File[] = []
  const docFiles: File[] = []
  const rejectedNames: string[] = []
  const oversizedNames: string[] = []

  for (const file of files) {
    if (file.type.startsWith('image/')) {
      imageFiles.push(file)
    } else if (!isAllowedAttachmentFile(file.name)) {
      rejectedNames.push(file.name || '未知文件')
    } else if (file.size > MAX_ATTACHMENT_BYTES) {
      oversizedNames.push(file.name)
    } else {
      docFiles.push(file)
    }
  }

  if (rejectedNames.length > 0) {
    ElMessage.warning(
      `不支持的文件类型（${rejectedNames.slice(0, 2).join('、')}），支持截图及 Word/PDF/MD/TXT/Excel/PPT/ZIP`
    )
  }
  if (oversizedNames.length > 0) {
    ElMessage.warning(`以下附件超过 20MB 上限：${oversizedNames.slice(0, 2).join('、')}`)
  }
  if (imageFiles.length === 0 && docFiles.length === 0) return

  quickAddUploading.value = true
  let imgOk = 0
  let fileOk = 0
  try {
    for (const file of imageFiles) {
      try {
        const uploaded = await storageApi.uploadImage(file)
        const alt = file.name ? file.name.replace(/\.[^.]+$/, '') : '截图'
        quickAddImages.value = [...quickAddImages.value, { alt, url: uploaded.url }]
        imgOk++
      } catch {
        // interceptor shows toast
      }
    }
    for (const file of docFiles) {
      try {
        const uploaded = await storageApi.uploadFile(file)
        quickAddAttachments.value = [
          ...quickAddAttachments.value,
          {
            name: uploaded.name || file.name,
            url: uploaded.url,
            ext: uploaded.ext || extractFileExt(uploaded.name || file.name),
            size: uploaded.size || file.size
          }
        ]
        fileOk++
      } catch {
        // interceptor shows toast
      }
    }
    if (imgOk > 0 && fileOk > 0) {
      ElMessage.success(`已上传 ${imgOk} 张截图、${fileOk} 个附件`)
    } else if (imgOk > 0) {
      ElMessage.success(imgOk > 1 ? `已上传 ${imgOk} 张截图` : '截图已上传')
    } else if (fileOk > 0) {
      ElMessage.success(fileOk > 1 ? `已上传 ${fileOk} 个附件` : '附件已上传')
    }
  } finally {
    quickAddUploading.value = false
  }
}

function handleQuickAddPaste(event: ClipboardEvent) {
  const clipItems = event.clipboardData?.items
  if (!clipItems) return
  const files: File[] = []
  for (const clipItem of Array.from(clipItems)) {
    if (clipItem.kind === 'file') {
      const f = clipItem.getAsFile()
      if (f && (f.type.startsWith('image/') || isAllowedAttachmentFile(f.name))) {
        files.push(f)
      }
    }
  }
  if (files.length > 0) {
    event.preventDefault()
    void uploadQuickAddFiles(files)
  }
}

function handleQuickAddFileChange(event: Event) {
  const input = event.target as HTMLInputElement
  const files = Array.from(input.files ?? [])
  input.value = ''
  if (files.length > 0) {
    void uploadQuickAddFiles(files)
  }
}

function removeQuickAddImage(idx: number) {
  quickAddImages.value = quickAddImages.value.filter((_, i) => i !== idx)
}

function removeQuickAddAttachment(idx: number) {
  quickAddAttachments.value = quickAddAttachments.value.filter((_, i) => i !== idx)
}

async function handleQuickAdd() {
  const targetBoardId = selectedBoardId.value ?? quickAdd.boardId
  if (!targetBoardId) {
    ElMessage.warning('请选择所属客户产线')
    return
  }
  const composedContent = composeRichContent(
    quickAdd.content,
    quickAddImages.value,
    quickAddAttachments.value
  )
  if (!composedContent) {
    ElMessage.warning('请输入需求或问题描述')
    return
  }
  quickAdding.value = true
  try {
    await feedbackApi.createItem({
      boardId: targetBoardId,
      sectionId:
        selectedBoardId.value && selectedSectionId.value !== 'all'
          ? selectedSectionId.value
          : null,
      moduleName: quickAdd.moduleName.trim(),
      reporterName: quickAdd.reporterName.trim(),
      type: quickAdd.type,
      priority: quickAdd.priority,
      content: composedContent,
      reportedAt: dayjs().format('YYYY-MM-DD')
    })
    quickAdd.content = ''
    quickAddImages.value = []
    quickAddAttachments.value = []
    ElMessage.success('已新增客户反馈')
    const tasks: Array<Promise<unknown>> = [loadItems(), loadBoards()]
    if (selectedBoardId.value) tasks.push(loadBoardFacets(selectedBoardId.value))
    await Promise.all(tasks)
    void nextTick(() => quickAddContentRef.value?.focus())
  } finally {
    quickAdding.value = false
  }
}

function getInternalNoteAttachmentCount(note: string | null | undefined): number {
  if (!note) return 0
  return parseRichContent(note).attachments.length
}

// Inline single item update
async function quickPatchItem(
  item: CustomerFeedbackItemDTO,
  patch: UpdateFeedbackItemPayload,
  toast?: string
) {
  const updated = await feedbackApi.updateItem(item.id, patch)
  const idx = items.value.findIndex((i) => i.id === updated.id)
  if (idx >= 0) items.value[idx] = updated
  if (activeFeedback.value?.id === updated.id) activeFeedback.value = updated
  if (toast) ElMessage.success(toast)
  void loadBoards()
}

// ==================== Inline Cell Editing (Single-Click Edit) ====================
type InlineEditableField = 'content' | 'moduleName' | 'reporterName' | 'customerReply' | 'internalNote'

const editingCell = ref<{ id: number; field: InlineEditableField } | null>(null)
const editingValue = ref('')
const editingImages = ref<EmbeddedImage[]>([])
const editingAttachments = ref<EmbeddedAttachment[]>([])
const inlineUploading = ref(false)
const inlineDragOver = ref(false)
const suppressInlineBlur = ref(false)
const inlineUploadGuard = new InlineUploadSessionGuard<InlineEditableField>()
const inlineEditorRef = ref<HTMLInputElement | HTMLTextAreaElement | null>(null)
const inlineFileInputRef = ref<HTMLInputElement | null>(null)
const inlineAttachmentInputRef = ref<HTMLInputElement | null>(null)

function isRichInlineField(field: InlineEditableField): boolean {
  return field === 'content' || field === 'customerReply' || field === 'internalNote'
}

function isEditingCell(id: number, field: InlineEditableField): boolean {
  return editingCell.value?.id === id && editingCell.value?.field === field
}

function canInlineEditField(item: CustomerFeedbackItemDTO, field: InlineEditableField): boolean {
  if (field === 'customerReply') return canReview.value
  if (field === 'internalNote') return canSubmit.value
  return canEditDraftFields(item)
}

function getBoardSections(boardId: number) {
  return boards.value.find((b) => b.id === boardId)?.sections ?? []
}

async function startInlineEdit(item: CustomerFeedbackItemDTO, field: InlineEditableField) {
  if (!canInlineEditField(item, field)) return
  if (window.getSelection()?.toString().trim()) return
  if (isEditingCell(item.id, field)) return
  closeRowPicker()

  inlineUploadGuard.open(item.id, field)
  editingCell.value = { id: item.id, field }
  inlineUploading.value = false
  inlineDragOver.value = false
  suppressInlineBlur.value = false
  const rawVal = (item[field] ?? '') as string
  if (isRichInlineField(field)) {
    const parsed = parseRichContent(rawVal)
    editingValue.value = parsed.text
    editingImages.value = [...parsed.images]
    editingAttachments.value = [...parsed.attachments]
  } else {
    editingValue.value = rawVal
    editingImages.value = []
    editingAttachments.value = []
  }

  await nextTick()
  const el = Array.isArray(inlineEditorRef.value) ? inlineEditorRef.value[0] : inlineEditorRef.value
  el?.focus()
  if (el && 'select' in el && (field === 'moduleName' || field === 'reporterName')) {
    el.select()
  }
}

function cancelInlineEdit() {
  inlineUploadGuard.close()
  editingCell.value = null
  editingValue.value = ''
  editingImages.value = []
  editingAttachments.value = []
  inlineUploading.value = false
  inlineDragOver.value = false
  suppressInlineBlur.value = false
}

function handleInlineBlur(item: CustomerFeedbackItemDTO, field: InlineEditableField) {
  if (suppressInlineBlur.value || inlineUploading.value) return
  void commitInlineEdit(item, field)
}

function triggerInlineInput(inputEl: HTMLInputElement | null) {
  const sessionCtx = inlineUploadGuard.getActive()
  if (!sessionCtx) return
  suppressInlineBlur.value = true
  inputEl?.click()
  const restore = () => {
    window.removeEventListener('focus', restore)
    setTimeout(() => {
      if (inlineUploadGuard.isCurrent(sessionCtx) && !inlineUploadGuard.isUploading()) {
        suppressInlineBlur.value = false
        const el = Array.isArray(inlineEditorRef.value)
          ? inlineEditorRef.value[0]
          : inlineEditorRef.value
        el?.focus()
      }
    }, 250)
  }
  window.addEventListener('focus', restore)
}

function triggerInlineImageUpload() {
  triggerInlineInput(inlineFileInputRef.value)
}

function triggerInlineAttachmentUpload() {
  triggerInlineInput(inlineAttachmentInputRef.value)
}

async function uploadInlineFiles(files: File[]) {
  if (files.length === 0) return

  const imageFiles: File[] = []
  const docFiles: File[] = []
  const rejectedNames: string[] = []
  const oversizedNames: string[] = []

  for (const file of files) {
    if (file.type.startsWith('image/')) {
      imageFiles.push(file)
    } else if (!isAllowedAttachmentFile(file.name)) {
      rejectedNames.push(file.name || '未知文件')
    } else if (file.size > MAX_ATTACHMENT_BYTES) {
      oversizedNames.push(file.name)
    } else {
      docFiles.push(file)
    }
  }

  if (rejectedNames.length > 0) {
    ElMessage.warning(
      `不支持的文件类型（${rejectedNames.slice(0, 2).join('、')}），支持截图及 Word/PDF/MD/TXT/Excel/PPT/ZIP`
    )
  }
  if (oversizedNames.length > 0) {
    ElMessage.warning(`以下附件超过 20MB 上限：${oversizedNames.slice(0, 2).join('、')}`)
  }
  if (imageFiles.length === 0 && docFiles.length === 0) {
    suppressInlineBlur.value = false
    return
  }

  const uploadCtx = inlineUploadGuard.beginUpload()
  if (!uploadCtx) {
    suppressInlineBlur.value = false
    return
  }

  inlineUploading.value = true
  suppressInlineBlur.value = true
  let imgOk = 0
  let fileOk = 0
  const uploadScope = uploadCtx.field === 'internalNote' ? { scope: 'internal' as const } : undefined
  try {
    for (const file of imageFiles) {
      if (!inlineUploadGuard.isCurrent(uploadCtx)) break
      try {
        const uploaded = await storageApi.uploadImage(file, uploadScope)
        if (!inlineUploadGuard.isCurrent(uploadCtx)) break
        const alt = file.name ? file.name.replace(/\.[^.]+$/, '') : '截图'
        editingImages.value = [...editingImages.value, { alt, url: uploaded.url }]
        imgOk++
      } catch {
        // axios interceptor shows error toast
      }
    }
    for (const file of docFiles) {
      if (!inlineUploadGuard.isCurrent(uploadCtx)) break
      try {
        const uploaded = await storageApi.uploadFile(file, uploadScope)
        if (!inlineUploadGuard.isCurrent(uploadCtx)) break
        editingAttachments.value = [
          ...editingAttachments.value,
          {
            name: uploaded.name || file.name,
            url: uploaded.url,
            ext: uploaded.ext || extractFileExt(uploaded.name || file.name),
            size: uploaded.size || file.size
          }
        ]
        fileOk++
      } catch {
        // axios interceptor shows error toast
      }
    }
    if (inlineUploadGuard.isCurrent(uploadCtx)) {
      if (imgOk > 0 && fileOk > 0) {
        ElMessage.success(`已上传 ${imgOk} 张截图、${fileOk} 个附件`)
      } else if (imgOk > 0) {
        ElMessage.success(imgOk > 1 ? `已上传 ${imgOk} 张截图` : '截图已上传')
      } else if (fileOk > 0) {
        ElMessage.success(fileOk > 1 ? `已上传 ${fileOk} 个附件` : '附件已上传')
      }
    }
  } finally {
    const { stillCurrent, remaining } = inlineUploadGuard.endUpload(uploadCtx)
    if (stillCurrent && remaining === 0) {
      inlineUploading.value = false
      suppressInlineBlur.value = false
      await nextTick()
      if (inlineUploadGuard.isCurrent(uploadCtx)) {
        const el = Array.isArray(inlineEditorRef.value)
          ? inlineEditorRef.value[0]
          : inlineEditorRef.value
        el?.focus()
      }
    }
  }
}

function handleInlinePaste(event: ClipboardEvent) {
  const clipItems = event.clipboardData?.items
  if (!clipItems) return
  const files: File[] = []
  for (const clipItem of Array.from(clipItems)) {
    if (clipItem.kind === 'file') {
      const f = clipItem.getAsFile()
      if (f && (f.type.startsWith('image/') || isAllowedAttachmentFile(f.name))) {
        files.push(f)
      }
    }
  }
  if (files.length > 0) {
    event.preventDefault()
    void uploadInlineFiles(files)
  }
}

function handleInlineDrop(event: DragEvent) {
  inlineDragOver.value = false
  const files = Array.from(event.dataTransfer?.files ?? [])
  if (files.length > 0) {
    void uploadInlineFiles(files)
  }
}

function handleInlineFileChange(event: Event) {
  const input = event.target as HTMLInputElement
  const files = Array.from(input.files ?? [])
  input.value = ''
  if (files.length > 0) {
    void uploadInlineFiles(files)
  } else {
    suppressInlineBlur.value = false
  }
}

function removeInlineImage(idx: number) {
  editingImages.value = editingImages.value.filter((_, i) => i !== idx)
}

function removeInlineAttachment(idx: number) {
  editingAttachments.value = editingAttachments.value.filter((_, i) => i !== idx)
}

function onInlineSingleLineEnter(
  event: KeyboardEvent,
  item: CustomerFeedbackItemDTO,
  field: 'moduleName' | 'reporterName'
) {
  if (event.isComposing || event.keyCode === 229) return
  event.preventDefault()
  void commitInlineEdit(item, field)
}

async function commitInlineEdit(item: CustomerFeedbackItemDTO, field: InlineEditableField) {
  if (!isEditingCell(item.id, field)) return
  if (inlineUploading.value || inlineUploadGuard.isUploading()) {
    ElMessage.warning('附件仍在上传中，请稍候完成后再保存')
    return
  }
  const nextVal = isRichInlineField(field)
    ? composeRichContent(editingValue.value, editingImages.value, editingAttachments.value)
    : editingValue.value.trim()
  const prevVal = ((item[field] ?? '') as string).trim()
  cancelInlineEdit()

  if (field === 'content' && !nextVal) {
    ElMessage.warning('反馈内容不能为空')
    return
  }
  if (nextVal === prevVal) return

  const patch: UpdateFeedbackItemPayload =
    field === 'customerReply' || field === 'internalNote'
      ? { [field]: nextVal || null }
      : { [field]: nextVal }

  await quickPatchItem(item, patch)
  if ((field === 'moduleName' || field === 'reporterName') && selectedBoardId.value) {
    void loadBoardFacets(selectedBoardId.value)
  }
}

async function handleChangeSection(item: CustomerFeedbackItemDTO, sectionId: number | null) {
  if ((item.sectionId ?? null) === sectionId) return
  await quickPatchItem(item, { sectionId })
}

// ==================== Single Shared Floating Menu (Zero per-row Popper instances!) ====================
type RowPickerField = 'section' | 'priority' | 'type' | 'status' | 'more'

type ActivePickerState =
  | {
      kind: 'row'
      item: CustomerFeedbackItemDTO
      field: RowPickerField
      top: number
      left: number
    }
  | {
      kind: 'board'
      board: CustomerFeedbackBoardDTO
      top: number
      left: number
    }

const activePicker = ref<ActivePickerState | null>(null)

function closeRowPicker() {
  activePicker.value = null
  activeRowMenuId.value = null
  activeBoardMenuId.value = null
}

function openRowPicker(
  event: MouseEvent,
  item: CustomerFeedbackItemDTO,
  field: RowPickerField,
  alignRight = false
) {
  if (
    activePicker.value?.kind === 'row' &&
    activePicker.value.item.id === item.id &&
    activePicker.value.field === field
  ) {
    closeRowPicker()
    return
  }
  const trigger = event.currentTarget as HTMLElement | null
  if (!trigger) return
  const rect = trigger.getBoundingClientRect()
  const estWidth = field === 'more' ? 178 : field === 'section' ? 188 : 152
  const estHeight = field === 'status' ? 276 : field === 'more' ? 216 : 168
  const rawLeft = alignRight ? rect.right - estWidth : rect.left
  const left = Math.max(8, Math.min(rawLeft, window.innerWidth - estWidth - 8))
  const fitsBelow = rect.bottom + 4 + estHeight <= window.innerHeight - 8
  const top = fitsBelow ? rect.bottom + 4 : Math.max(8, rect.top - estHeight - 4)

  activePicker.value = { kind: 'row', item, field, top, left }
  activeRowMenuId.value = field === 'more' ? item.id : null
  activeBoardMenuId.value = null
}

function openRailBoardMenu(event: MouseEvent, board: CustomerFeedbackBoardDTO) {
  if (activePicker.value?.kind === 'board' && activePicker.value.board.id === board.id) {
    closeRowPicker()
    return
  }
  const trigger = event.currentTarget as HTMLElement | null
  if (!trigger) return
  const rect = trigger.getBoundingClientRect()
  const estWidth = 176
  const estHeight = 196
  const left = Math.max(8, Math.min(rect.right - estWidth, window.innerWidth - estWidth - 8))
  const fitsBelow = rect.bottom + 4 + estHeight <= window.innerHeight - 8
  const top = fitsBelow ? rect.bottom + 4 : Math.max(8, rect.top - estHeight - 4)

  activePicker.value = { kind: 'board', board, top, left }
  activeBoardMenuId.value = board.id
  activeRowMenuId.value = null
}

function handlePickerOutsideMousedown(event: MouseEvent) {
  if (!activePicker.value) return
  const target = event.target instanceof Element ? event.target : null
  if (target?.closest('.fb-float-menu') || target?.closest('[data-picker-trigger]')) return
  closeRowPicker()
}

function handlePickerKeydown(event: KeyboardEvent) {
  if (event.key === 'Escape' && activePicker.value) {
    closeRowPicker()
  }
}

function pickSection(sectionId: number | null) {
  const item = activePicker.value?.kind === 'row' ? activePicker.value.item : null
  closeRowPicker()
  if (item) void handleChangeSection(item, sectionId)
}

function pickPriority(priority: WorkItemPriority) {
  const item = activePicker.value?.kind === 'row' ? activePicker.value.item : null
  closeRowPicker()
  if (item && item.priority !== priority) void quickPatchItem(item, { priority })
}

function pickType(type: FeedbackType) {
  const item = activePicker.value?.kind === 'row' ? activePicker.value.item : null
  closeRowPicker()
  if (item && item.type !== type) void quickPatchItem(item, { type })
}

function pickStatus(status: FeedbackStatus) {
  const item = activePicker.value?.kind === 'row' ? activePicker.value.item : null
  closeRowPicker()
  if (item && item.status !== status) {
    void quickPatchItem(item, { status }, `状态已切为「${getFeedbackStatusMeta(status).label}」`)
  }
}

function pickRowMoreCommand(cmd: string) {
  const item = activePicker.value?.kind === 'row' ? activePicker.value.item : null
  closeRowPicker()
  if (item) handleRowMoreCommand(item, cmd)
}

function pickBoardMenuCommand(cmd: 'share' | 'sections' | 'settings' | 'archive' | 'delete') {
  const board = activePicker.value?.kind === 'board' ? activePicker.value.board : null
  closeRowPicker()
  if (!board) return
  if (cmd === 'share') openEditBoard(board, 'share')
  else if (cmd === 'sections') openEditBoard(board, 'sections')
  else if (cmd === 'settings') openEditBoard(board, 'basic')
  else if (cmd === 'archive') void handleToggleArchiveBoard(board)
  else if (cmd === 'delete') void handleDeleteBoard(board)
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

// Selection & Bulk Actions (supports click-drag up/down & Shift range select)
const dragSelect = useDragSelect<number>({
  selectedIds,
  getOrderedIds: () => items.value.map((i) => i.id)
})

function toggleSelectAll() {
  dragSelect.resetAnchor()
  selectedIds.value = allSelected.value ? [] : items.value.map((i) => i.id)
}

const batchLoading = ref(false)
const selectedItems = computed(() => items.value.filter((i) => selectedSet.value.has(i.id)))
const uniformSelectedStatus = computed<FeedbackStatus | null>(() => {
  if (selectedItems.value.length === 0) return null
  const first = selectedItems.value[0].status
  return selectedItems.value.every((i) => i.status === first) ? first : null
})

function handleBatchStatusCommand(status: FeedbackStatus) {
  void batchSetStatus(status)
}

async function batchSetStatus(status: FeedbackStatus) {
  if (selectedIds.value.length === 0 || batchLoading.value) return
  const label = getFeedbackStatusMeta(status).label
  if (uniformSelectedStatus.value === status) {
    ElMessage.info(`所选反馈均已处于「${label}」状态`)
    return
  }

  const ids = [...selectedIds.value]
  batchLoading.value = true
  try {
    const res = await feedbackApi.batchUpdateItems(ids, { status })
    const changed = res.updatedCount ?? ids.length
    if (changed === 0) {
      ElMessage.info(`所选反馈均已处于「${label}」状态`)
    } else if (changed < ids.length) {
      ElMessage.success(
        `已将 ${changed} 条反馈状态修改为「${label}」（${ids.length - changed} 条原本已是该状态）`
      )
    } else {
      ElMessage.success(`已将 ${changed} 条反馈状态修改为「${label}」`)
    }
    await Promise.all([loadItems(), loadBoards()])
  } finally {
    batchLoading.value = false
  }
}

async function batchDelete() {
  if (selectedIds.value.length === 0 || batchLoading.value) return
  const ids = [...selectedIds.value]
  try {
    await ElMessageBox.confirm(
      `确定永久删除选中的 ${ids.length} 条客户反馈吗？`,
      '批量删除',
      {
        type: 'warning',
        confirmButtonText: '确认删除',
        cancelButtonText: '取消',
        confirmButtonClass: 'el-button--danger'
      }
    )
  } catch {
    return
  }
  batchLoading.value = true
  try {
    const res = await feedbackApi.batchDeleteItems(ids)
    ElMessage.success(`已删除 ${res.deletedCount} 条反馈`)
    await Promise.all([loadItems(), loadBoards()])
  } finally {
    batchLoading.value = false
  }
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

async function handleWorkItemReturnedToFeedback() {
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
    <!-- Topbar Context & Actions Portaled into Unified AppTopbar -->
    <TopbarPortal target="context">
      <span class="fb-global-chip">
        <span>{{ activeBoardsCount }} 客户本</span>
        <span class="chip-sep">·</span>
        <span>
          待确认
          <b
            class="font-mono-code"
            :class="globalStats.pending > 0 ? 'text-amber-600' : 'text-slate-700'"
          >
            {{ globalStats.pending }}
          </b>
        </span>
        <span class="chip-sep">·</span>
        <span>
          解决率
          <b class="font-mono-code text-emerald-700">{{ globalStats.resolutionRate }}%</b>
        </span>
      </span>
    </TopbarPortal>

    <TopbarPortal target="actions">
      <div class="pm-topbar-btn-group">
        <button
          v-if="activeBoardsCount > 0 && (canManageShare || sharedBoardCount > 0)"
          type="button"
          class="overview-share-btn"
          :class="{ 'is-active': sharedBoardCount > 0 }"
          title="集中管理各客户产线对外分享开关与链接"
          @click="shareOverviewVisible = true"
        >
          <span v-if="sharedBoardCount > 0" class="share-live-dot" />
          <el-icon :size="13"><Share /></el-icon>
          <span>对外分享</span>
          <span class="overview-share-count font-mono-code">
            {{ sharedBoardCount }}/{{ activeBoardsCount }}
          </span>
        </button>

        <el-button
          v-if="canImport"
          size="small"
          plain
          :icon="Link"
          @click="tencentBatchVisible = true"
        >
          腾讯文档导入
        </el-button>

        <el-button
          v-if="canManageBoards"
          size="small"
          type="primary"
          :icon="Plus"
          @click="openCreateBoard"
        >
          新建客户本
        </el-button>
      </div>
    </TopbarPortal>

    <!-- Below-Topbar Split Workspace -->
    <div class="fb-workspace-split">
      <!-- Left Resizable & Collapsible Customer Health Card Rail -->
      <FeedbackHealthRail
        v-show="!railCollapsed"
        v-model:include-archived="includeArchived"
        v-model:width="railWidth"
        :boards="boards"
        :global-stats="globalStats"
        :loading="loadingBoards"
        :selected-board-id="selectedBoardId"
        :active-status-tab="filters.statuses.length === 0 ? statusTab : ''"
        :can-manage-boards="canManageBoards"
        :can-delete-boards="canDeleteBoards"
        :can-manage-share="canManageShare"
        :can-view-archived-boards="canViewArchivedBoards"
        :active-board-menu-id="activeBoardMenuId"
        @select-board="selectBoard($event)"
        @drill-metric="handleRailDrillMetric"
        @copy-share="copyBoardShareUrl"
        @open-board-menu="openRailBoardMenu"
        @create-board="openCreateBoard"
        @refresh="loadBoards(); loadItems()"
        @collapse="railCollapsed = true"
      />

      <!-- Right Cohesive Workspace -->
      <section class="fb-right-pane">
        <!-- Stable Context Bar (Zero jumping between All-Boards & Single-Board!) -->
        <div class="fb-ctx-bar">
          <div class="fb-ctx-left">
            <el-tooltip v-if="railCollapsed" content="展开客户产线栏" placement="bottom" :show-after="180">
              <button
                type="button"
                class="rail-expand-btn"
                aria-label="展开客户产线栏"
                @click="railCollapsed = false"
              >
                <el-icon :size="15"><Expand /></el-icon>
              </button>
            </el-tooltip>

            <!-- Collapsed-Rail Fallback Customer Picker -->
            <el-popover
              v-if="railCollapsed"
              v-model:visible="collapsedPickerOpen"
              placement="bottom-start"
              :width="276"
              trigger="click"
            >
              <template #reference>
                <button type="button" class="collapsed-picker-btn">
                  <template v-if="currentBoard">
                    <span class="w-2.5 h-2.5 rounded-full shrink-0" :style="{ background: currentBoard.color }" />
                    <span class="truncate max-w-[160px]">{{ currentBoard.name }}</span>
                    <span class="code-tag font-mono-code">{{ currentBoard.code }}</span>
                  </template>
                  <template v-else>
                    <span class="picker-all-dot" />
                    <span>全部客户总览 ({{ activeBoardsCount }})</span>
                  </template>
                  <el-icon :size="12" class="text-slate-400"><ArrowDown /></el-icon>
                </button>
              </template>

              <div class="space-y-1.5">
                <el-input
                  v-model="collapsedPickerSearch"
                  size="small"
                  clearable
                  :prefix-icon="Search"
                  placeholder="搜索客户产线或编码..."
                />
                <div class="collapsed-picker-list">
                  <button
                    type="button"
                    class="cp-opt"
                    :class="{ 'is-active': selectedBoardId === null }"
                    @click="selectBoard(null)"
                  >
                    <span class="picker-all-dot" />
                    <span class="flex-1 truncate">全部客户总览</span>
                    <span
                      v-if="globalStats.pending > 0"
                      class="cp-warn-badge font-mono-code"
                    >
                      {{ globalStats.pending }} 待
                    </span>
                    <span class="font-mono-code text-[11px] text-slate-400">
                      {{ globalStats.total }}
                    </span>
                  </button>
                  <div class="cp-sep" />
                  <button
                    v-for="b in collapsedPickerBoards"
                    :key="b.id"
                    type="button"
                    class="cp-opt"
                    :class="{ 'is-active': selectedBoardId === b.id, 'opacity-60': b.isArchived }"
                    @click="selectBoard(b.id)"
                  >
                    <span class="w-2 h-2 rounded-full shrink-0" :style="{ background: b.color }" />
                    <span class="flex-1 truncate">{{ b.name }}</span>
                    <span v-if="b.shareEnabled" class="cp-share-dot" title="对外共享中" />
                    <span v-if="b.stats.pending > 0" class="cp-warn-badge font-mono-code">
                      {{ b.stats.pending }}
                    </span>
                    <span v-else class="font-mono-code text-[11px] text-slate-400">
                      {{ b.stats.total }}
                    </span>
                  </button>
                </div>
              </div>
            </el-popover>

            <!-- Normal Expanded-Rail Context Heading -->
            <template v-else>
              <template v-if="currentBoard">
                <span
                  class="w-2.5 h-2.5 rounded-full shrink-0"
                  :style="{ background: currentBoard.color }"
                />
                <h2 class="fb-ctx-title">{{ currentBoard.name }}</h2>
                <span class="code-tag font-mono-code">{{ currentBoard.code }}</span>
                <span v-if="currentBoard.isArchived" class="meta-text-tag is-warn">已归档</span>
                <span v-if="currentBoard.defaultProject" class="meta-subtle-text">
                  {{ currentBoard.defaultProject.name }}
                </span>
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
                <h2 class="fb-ctx-title">全部客户反馈队列</h2>
                <span class="meta-subtle-text">
                  跨 {{ activeBoardsCount }} 个客户产线统一分拣与排期
                </span>
              </template>
            </template>

            <!-- Single-Board View Switch (Stable Left Anchor) -->
            <div v-if="currentBoard" class="segmented-switch" role="tablist" aria-label="产线视图切换">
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
          </div>

          <!-- Context Bar Right Actions -->
          <div class="fb-ctx-actions">
            <FeedbackSharePopover
              v-if="currentBoard && (canManageShare || currentBoard.shareEnabled)"
              :board="currentBoard"
              @updated="handleBoardShareUpdated"
            />

            <el-button
              v-if="currentBoard && boardViewTab === 'releases' && canManageReleases"
              size="small"
              type="primary"
              :icon="Promotion"
              @click="openCreateRelease"
            >
              发布版本
            </el-button>
            <el-button
              v-else-if="canSubmit"
              size="small"
              type="primary"
              :icon="Plus"
              @click="quickAddOpen ? closeQuickAdd() : openQuickAdd()"
            >
              {{ quickAddOpen ? '收起录入' : '登记反馈' }}
            </el-button>

            <el-dropdown
              v-if="currentBoard && hasBoardMoreMenu"
              trigger="click"
              placement="bottom-end"
              @command="handleBoardHeaderCommand"
            >
              <el-button size="small" :icon="MoreFilled" title="更多产线操作" />
              <template #dropdown>
                <el-dropdown-menu>
                  <el-dropdown-item v-if="canSubmit" command="paste" :icon="DocumentCopy">
                    粘贴批量建行
                  </el-dropdown-item>
                  <el-dropdown-item v-if="canImport" command="import" :icon="Upload">
                    腾讯文档 / Excel 导入同步
                  </el-dropdown-item>
                  <el-dropdown-item
                    v-if="canExport"
                    command="export-customer"
                    :icon="Download"
                    :divided="canSubmit || canImport"
                  >
                    导出客户同步版 (.xlsx)
                  </el-dropdown-item>
                  <el-dropdown-item
                    v-if="canExport && canExportInternal"
                    command="export-internal"
                    :icon="Download"
                  >
                    导出内部完整版 (.xlsx)
                  </el-dropdown-item>
                  <el-dropdown-item
                    v-if="canManageReleases"
                    command="release"
                    :icon="Promotion"
                    :divided="canSubmit || canImport || canExport"
                  >
                    发布新版本记录
                  </el-dropdown-item>
                  <el-dropdown-item
                    v-if="canManageBoards"
                    command="sections"
                    :icon="Tickets"
                    :divided="!canManageReleases && (canSubmit || canImport || canExport)"
                  >
                    管理业务专题
                  </el-dropdown-item>
                  <el-dropdown-item v-if="canManageBoards" command="settings" :icon="Setting">
                    产线设置 / 归档 / 删除
                  </el-dropdown-item>
                </el-dropdown-menu>
              </template>
            </el-dropdown>
          </div>
        </div>

        <!-- VIEW A: Single-Board Releases -->
        <div v-if="currentBoard && boardViewTab === 'releases'" class="fb-releases-wrap">
          <div class="text-xs text-slate-500">
            共 <b class="text-slate-800">{{ releases.length }}</b> 个发布版本；
            当前有
            <b class="text-sky-700 font-mono-code">{{ currentBoard.stats.inProgress }}</b>
            条处理中、
            <b class="text-emerald-700 font-mono-code">{{ currentBoard.stats.released }}</b>
            条已上线反馈
          </div>

          <div v-loading="loadingReleases" class="flex-1 overflow-y-auto space-y-3 pr-1">
            <div v-if="releases.length === 0" class="pm-card p-10 text-center space-y-2">
              <div class="text-sm font-semibold text-slate-700">暂无版本发布记录</div>
              <p class="text-xs text-slate-400 m-0">
                点击右上角「发布版本」，勾选本次随版本上线的反馈并生成版本说明，客户分享页将同步展示。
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
              <div
                v-if="rel.items.length > 0"
                class="mt-2.5 pt-2.5 border-t border-slate-100 flex flex-wrap gap-1.5"
              >
                <span
                  v-for="it in rel.items"
                  :key="it.id"
                  class="rel-item-chip"
                  :title="formatRichTextSummary(it.content, 200)"
                >
                  <b class="font-mono-code">{{ it.displayCode }}</b>
                  <span class="truncate max-w-[260px]">
                    {{ formatRichTextSummary(it.content, 50) }}
                  </span>
                </span>
              </div>
            </div>
          </div>
        </div>

        <!-- VIEW B: Cohesive White Workspace Card (Pulse Strip + Filter Bar + 8-Col Decoupled Table) -->
        <div v-else class="fb-unified-card">
          <!-- Hidden file inputs & datalists for inline editing -->
          <input
            ref="inlineFileInputRef"
            type="file"
            :accept="IMAGE_ACCEPT_ATTR"
            multiple
            class="hidden"
            @change="handleInlineFileChange"
          />
          <input
            ref="inlineAttachmentInputRef"
            type="file"
            :accept="ATTACHMENT_ACCEPT_ATTR"
            multiple
            class="hidden"
            @change="handleInlineFileChange"
          />
          <datalist id="inline-fb-modules">
            <option v-for="m in boardFacets.modules" :key="m" :value="m" />
          </datalist>
          <datalist id="inline-fb-reporters">
            <option v-for="r in boardFacets.reporters" :key="r" :value="r" />
          </datalist>

          <!-- Band 1: Unified Pulse Progress & Status Filter Strip (Scheme A DNA) -->
          <div class="card-pulse-band">
            <div class="pulse-total">
              <span>{{ currentBoard ? '本客户' : '全部' }}</span>
              <b class="font-mono-code">{{ activeBoardStats.total }}</b>
              <span>项</span>
            </div>

            <el-popover placement="bottom-start" :width="268" trigger="hover" :show-after="140">
              <template #reference>
                <div class="pulse-bar-wrap">
                  <div class="pulse-bar">
                    <button
                      v-for="seg in macroProgressSegments"
                      :key="seg.key"
                      type="button"
                      class="pulse-seg"
                      :class="{ 'is-active': isSegmentActive(seg.statuses) }"
                      :style="{ flexGrow: seg.count, background: seg.color }"
                      @click="toggleSegment(seg.statuses)"
                    />
                  </div>
                </div>
              </template>
              <div class="space-y-2">
                <div class="flex items-center justify-between text-xs font-semibold text-slate-700 pb-1 border-b border-slate-100">
                  <span>精确状态分布（点击可筛选）</span>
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

            <div class="pulse-tabs" role="tablist" aria-label="按反馈状态筛选">
              <button
                v-for="tab in statusTabOptions"
                :key="tab.key"
                type="button"
                role="tab"
                class="pulse-chip"
                :class="{
                  'is-active': statusTab === tab.key && filters.statuses.length === 0,
                  'is-warn': tab.warn
                }"
                :aria-selected="statusTab === tab.key && filters.statuses.length === 0"
                @click="selectStatusTab(tab.key)"
              >
                <span
                  v-if="tab.dotColor"
                  class="pm-pill-dot"
                  :style="{ background: tab.dotColor }"
                />
                <span>{{ tab.label }}</span>
                <b
                  class="font-mono-code"
                  :class="tab.warn && tab.count > 0 ? 'pulse-warn-num' : 'pulse-cnt'"
                >
                  {{ tab.count }}
                </b>
              </button>
            </div>

            <div class="pulse-rate">
              <span>解决率</span>
              <b class="font-mono-code">{{ activeBoardStats.resolutionRate }}%</b>
            </div>
          </div>

          <!-- Band 2: Slim Inline Sections + Search & Filters + Unified Density Switch -->
          <div class="card-filter-band">
            <div class="cf-left">
              <!-- Inline Sections (Single Board with sections) -->
              <template v-if="currentBoard && currentBoard.sections.length > 0">
                <button
                  type="button"
                  class="sec-pill"
                  :class="{ 'is-active': selectedSectionId === 'all' }"
                  @click="selectedSectionId = 'all'"
                >
                  全部专题
                </button>
                <button
                  v-for="sec in currentBoard.sections"
                  :key="sec.id"
                  type="button"
                  class="sec-pill"
                  :class="{ 'is-active': selectedSectionId === sec.id }"
                  @click="selectedSectionId = sec.id"
                >
                  <span>{{ sec.name }}</span>
                  <span
                    v-if="(sec.pendingCount ?? 0) > 0"
                    class="sec-warn-dot"
                    :title="`待确认 ${sec.pendingCount} 条`"
                  />
                </button>
                <button
                  v-if="canManageBoards"
                  type="button"
                  class="sec-add-btn"
                  title="管理业务专题"
                  @click="openEditBoard(currentBoard, 'sections')"
                >
                  + 专题
                </button>
                <span class="cf-divider" />
              </template>

              <el-input
                v-model="filters.keyword"
                size="small"
                clearable
                :prefix-icon="Search"
                placeholder="搜索正文 / 编号 / 提出人..."
                class="fb-search-input"
              />

              <el-select
                v-if="!currentBoard"
                v-model="filters.boardIds"
                size="small"
                multiple
                collapse-tags
                clearable
                filterable
                placeholder="客户产线"
                class="fb-board-select"
              >
                <el-option v-for="b in boards" :key="b.id" :label="b.name" :value="b.id" />
              </el-select>

              <el-select
                v-model="filters.types"
                size="small"
                multiple
                collapse-tags
                clearable
                placeholder="类型"
                class="fb-inline-select"
              >
                <el-option
                  v-for="t in FEEDBACK_TYPE_LIST"
                  :key="t.value"
                  :label="t.label"
                  :value="t.value"
                />
              </el-select>

              <el-select
                v-model="filters.priorities"
                size="small"
                multiple
                collapse-tags
                clearable
                placeholder="优先级"
                class="fb-inline-select"
              >
                <el-option
                  v-for="p in FEEDBACK_PRIORITY_LIST"
                  :key="p.value"
                  :label="p.label"
                  :value="p.value"
                />
              </el-select>

              <button
                type="button"
                class="unlinked-toggle-btn"
                :class="{ 'is-active': filters.onlyUnlinked }"
                :aria-pressed="filters.onlyUnlinked"
                title="仅查看尚未转入研发的需求"
                @click="filters.onlyUnlinked = !filters.onlyUnlinked"
              >
                <el-icon v-if="filters.onlyUnlinked" :size="11"><Check /></el-icon>
                <span>仅未转研发</span>
              </button>

              <button
                v-if="hasActiveFilters || statusTab !== 'all'"
                type="button"
                class="cf-reset-btn"
                @click="clearFilters"
              >
                重置
              </button>
            </div>

            <div class="cf-right">
              <div class="density-switch" role="group" aria-label="表格行高密度">
                <button
                  type="button"
                  :class="{ active: density === 'compact' }"
                  :aria-pressed="density === 'compact'"
                  @click="density = 'compact'"
                >
                  紧凑
                </button>
                <button
                  type="button"
                  :class="{ active: density === 'comfortable' }"
                  :aria-pressed="density === 'comfortable'"
                  @click="density = 'comfortable'"
                >
                  舒适
                </button>
              </div>
              <span class="toolbar-total font-mono-code">{{ pagination.total }} 条</span>
            </div>
          </div>

          <!-- Active Filter Chips Strip (Only when filters applied) -->
          <div v-if="activeFilterChips.length > 0" class="filter-chips-bar">
            <span v-for="chip in activeFilterChips" :key="chip.key" class="filter-chip">
              <span>{{ chip.label }}</span>
              <button type="button" class="chip-close" @click="chip.clear()">
                <el-icon :size="10"><Close /></el-icon>
              </button>
            </span>
            <button type="button" class="chips-clear-btn" @click="clearFilters">清空筛选</button>
          </div>

          <!-- On-Demand Inline Quick Add Band (Works in BOTH All-Boards & Single-Board!) -->
          <div v-if="canSubmit && quickAddOpen" class="quick-add-band">
            <div class="quick-add-bar">
              <select
                v-if="!currentBoard"
                v-model="quickAdd.boardId"
                class="qa-select w-28"
                title="选择所属客户产线"
              >
                <option v-for="b in activeBoards" :key="b.id" :value="b.id">
                  {{ b.name }}
                </option>
              </select>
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
                class="qa-input w-26"
                placeholder="模块(可选)"
                @keydown.esc="closeQuickAdd"
              />
              <datalist id="qa-modules">
                <option v-for="m in boardFacets.modules" :key="m" :value="m" />
              </datalist>
              <select v-model="quickAdd.type" class="qa-select w-17">
                <option v-for="t in FEEDBACK_TYPE_LIST" :key="t.value" :value="t.value">
                  {{ t.label }}
                </option>
              </select>
              <select v-model="quickAdd.priority" class="qa-select w-17">
                <option v-for="p in FEEDBACK_PRIORITY_LIST" :key="p.value" :value="p.value">
                  {{ p.shortLabel }}
                </option>
              </select>
              <input
                ref="quickAddContentRef"
                v-model="quickAdd.content"
                class="qa-input flex-1 min-w-[180px]"
                placeholder="输入客户需求或问题描述（可粘贴截图 / 右侧挂附件），Enter 保存..."
                :disabled="quickAdding"
                @paste="handleQuickAddPaste"
                @keydown.enter.prevent="handleQuickAdd"
                @keydown.esc="closeQuickAdd"
              />
              <button
                type="button"
                class="qa-attach-btn"
                :disabled="quickAddUploading || quickAdding"
                title="上传截图或 Word / PDF / MD 等文档附件"
                @click="quickAddAttachInputRef?.click()"
              >
                <el-icon v-if="quickAddUploading" :size="13" class="is-loading"><Loading /></el-icon>
                <el-icon v-else :size="13"><Paperclip /></el-icon>
                <span>附件</span>
              </button>
              <input
                ref="quickAddAttachInputRef"
                type="file"
                :accept="`${IMAGE_ACCEPT_ATTR},${ATTACHMENT_ACCEPT_ATTR}`"
                multiple
                class="hidden"
                @change="handleQuickAddFileChange"
              />
              <el-button
                size="small"
                type="primary"
                :loading="quickAdding"
                :disabled="quickAddUploading"
                @click="handleQuickAdd"
              >
                保存
              </el-button>
              <button type="button" class="qa-close-btn" title="收起 (Esc)" @click="closeQuickAdd">
                <el-icon :size="13"><Close /></el-icon>
              </button>
            </div>

            <div
              v-if="quickAddImages.length > 0 || quickAddAttachments.length > 0"
              class="qa-media-strip"
            >
              <div
                v-for="(img, idx) in quickAddImages"
                :key="`${img.url}-${idx}`"
                class="inline-thumb"
              >
                <img :src="img.url" :alt="img.alt" class="inline-thumb-img" />
                <button
                  type="button"
                  class="inline-thumb-del"
                  title="移除截图"
                  @click="removeQuickAddImage(idx)"
                >
                  <el-icon :size="9"><Close /></el-icon>
                </button>
              </div>
              <span
                v-for="(att, idx) in quickAddAttachments"
                :key="`${att.url}-${idx}`"
                class="inline-file-chip"
                :title="`点击预览：${att.name}`"
                @click="openAttachmentPreview(att)"
              >
                <span
                  class="inline-file-badge font-mono-code"
                  :style="{
                    color: getAttachmentKindMeta(att.ext).color,
                    backgroundColor: getAttachmentKindMeta(att.ext).bgColor,
                    borderColor: getAttachmentKindMeta(att.ext).borderColor
                  }"
                >
                  {{ getAttachmentKindMeta(att.ext).badge }}
                </span>
                <span class="inline-file-name">{{ att.name }}</span>
                <button
                  type="button"
                  class="inline-file-del"
                  title="移除附件"
                  @click.stop="removeQuickAddAttachment(idx)"
                >
                  <el-icon :size="9"><Close /></el-icon>
                </button>
              </span>
            </div>
          </div>

          <!-- Golden 8-Column Decoupled Table -->
          <div v-if="loadingItems && items.length === 0" class="p-6">
            <el-skeleton :rows="8" animated />
          </div>

          <div
            v-else
            class="table-scroll"
            :class="{ 'is-dimmed': loadingItems }"
            @scroll.passive="activePicker && closeRowPicker()"
          >
            <table class="fb-table" :class="`is-${density}`">
              <colgroup>
                <col v-if="canBatchOperate" style="width: 34px" />
                <col :style="{ width: currentBoard ? '122px' : '132px' }" />
                <col style="width: 102px" />
                <col />
                <col style="width: 96px" />
                <col style="width: 88px" />
                <col style="width: 186px" />
                <col style="width: 108px" />
              </colgroup>

              <thead>
                <tr>
                  <th v-if="canBatchOperate" class="text-center">
                    <input
                      type="checkbox"
                      class="row-checkbox"
                      :checked="allSelected"
                      :indeterminate="isIndeterminate"
                      title="全选当前页反馈"
                      @change="toggleSelectAll"
                    />
                  </th>
                  <th>{{ currentBoard ? '编号 / 专题' : '编号 / 客户' }}</th>
                  <th
                    class="th-sortable"
                    title="点击按优先级排序"
                    @click="toggleColumnSort('priority')"
                  >
                    类型 / 级别
                    <span class="sort-icon">{{ sortIndicator('priority') }}</span>
                  </th>
                  <th>反馈内容</th>
                  <th
                    class="th-sortable"
                    title="点击按提出时间排序"
                    @click="toggleColumnSort('reportedAt')"
                  >
                    提出人 / 时间
                    <span class="sort-icon">{{ sortIndicator('reportedAt') }}</span>
                  </th>
                  <th>状态</th>
                  <th>研发与答复</th>
                  <th>操作</th>
                </tr>
              </thead>

              <tbody>
                <tr v-if="items.length === 0">
                  <td :colspan="canBatchOperate ? 8 : 7" class="empty-td">
                    <div class="text-sm font-medium text-slate-600">
                      {{
                        !currentBoard && boards.length === 0
                          ? '暂无客户反馈数据，可直接粘贴腾讯文档链接一键分析并建本导入'
                          : statusTab !== 'all' &&
                              filters.statuses.length === 0 &&
                              activeBoardStats.total > 0
                            ? `当前「${activeStatusTabLabel}」暂无反馈（共有 ${activeBoardStats.total} 条历史反馈）`
                            : '当前视角下暂无客户反馈'
                      }}
                    </div>
                    <div class="mt-2.5 flex items-center justify-center gap-2 flex-wrap">
                      <el-button
                        v-if="
                          statusTab !== 'all' &&
                          filters.statuses.length === 0 &&
                          activeBoardStats.total > 0
                        "
                        size="small"
                        type="primary"
                        plain
                        @click="selectStatusTab('all')"
                      >
                        查看全部反馈 ({{ activeBoardStats.total }})
                      </el-button>
                      <el-button
                        v-if="hasActiveFilters"
                        size="small"
                        link
                        type="primary"
                        @click="clearFilters"
                      >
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
                        v-if="canSubmit && boards.length > 0"
                        size="small"
                        type="primary"
                        plain
                        :icon="Plus"
                        @click="openQuickAdd"
                      >
                        登记新反馈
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
                  :data-drag-select-id="canBatchOperate ? item.id : undefined"
                  class="fb-row"
                  :class="{
                    'is-selected': selectedSet.has(item.id),
                    'is-menu-open': activeRowMenuId === item.id,
                    'is-editing': editingCell?.id === item.id,
                    'is-muted': item.status === 'REJECTED' || item.status === 'DEFERRED'
                  }"
                  @mousedown="canBatchOperate && dragSelect.onRowBodyMouseDown(item.id, $event)"
                >
                  <!-- 1. Selection Checkbox (Click & drag up/down to multi-select) -->
                  <td
                    v-if="canBatchOperate"
                    class="fb-cell cell-check"
                    @mousedown.stop="dragSelect.onRowMouseDown(item.id, $event)"
                  >
                    <input
                      type="checkbox"
                      class="row-checkbox"
                      :checked="selectedSet.has(item.id)"
                      title="点击勾选，按住上下拖动可连选（支持 Shift 区间多选）"
                      @click.stop.prevent
                      @keydown.space.prevent="dragSelect.toggleSingle(item.id)"
                    />
                  </td>

                  <!-- 2. Code + Customer / Section & Module -->
                  <td class="fb-cell cell-origin">
                    <div class="origin-code-row">
                      <button
                        type="button"
                        class="code-primary font-mono-code"
                        title="点击打开反馈详情"
                        @click="openFeedbackDrawer(item)"
                      >
                        {{ item.displayCode }}
                      </button>
                      <span
                        v-if="item.releaseVersion"
                        class="version-mini-tag font-mono-code"
                        :title="`随版本 ${item.releaseVersion} 发布`"
                      >
                        {{ item.releaseVersion }}
                      </span>
                    </div>

                    <template v-if="!currentBoard">
                      <button
                        type="button"
                        class="board-cell-link"
                        :title="`聚焦「${item.boardName}」产线`"
                        @click="selectBoard(item.boardId)"
                      >
                        <span class="board-cell-dot" :style="{ background: item.boardColor }" />
                        <span class="truncate">{{ item.boardName }}</span>
                      </button>
                    </template>

                    <div class="origin-sub-row">
                      <template v-if="getBoardSections(item.boardId).length > 0">
                        <button
                          v-if="canReview"
                          type="button"
                          data-picker-trigger
                          class="sub-inline-trigger"
                          :class="{ 'is-empty': !item.sectionName }"
                          title="点击切换专题"
                          @click.stop="openRowPicker($event, item, 'section')"
                        >
                          {{ item.sectionName || '专题' }}
                        </button>
                        <span v-else-if="item.sectionName" class="sub-static truncate">
                          {{ item.sectionName }}
                        </span>
                        <span
                          v-if="
                            (item.sectionName || canReview) &&
                            (item.moduleName ||
                              isEditingCell(item.id, 'moduleName') ||
                              canEditDraftFields(item))
                          "
                          class="sub-sep"
                        >
                          /
                        </span>
                      </template>

                      <input
                        v-if="isEditingCell(item.id, 'moduleName')"
                        ref="inlineEditorRef"
                        v-model="editingValue"
                        list="inline-fb-modules"
                        class="inline-mini-input"
                        placeholder="模块名"
                        @blur="handleInlineBlur(item, 'moduleName')"
                        @keydown.enter="onInlineSingleLineEnter($event, item, 'moduleName')"
                        @keydown.esc.prevent="cancelInlineEdit"
                      />
                      <button
                        v-else-if="canEditDraftFields(item)"
                        type="button"
                        class="sub-inline-trigger"
                        :class="{ 'is-empty': !item.moduleName }"
                        title="点击直接编辑功能模块"
                        @click="startInlineEdit(item, 'moduleName')"
                      >
                        {{ item.moduleName || '+ 模块' }}
                      </button>
                      <span v-else-if="item.moduleName" class="sub-static truncate">
                        {{ item.moduleName }}
                      </span>
                    </div>
                  </td>

                  <!-- 3. Dedicated Type & Priority Column (Instant Scannability!) -->
                  <td class="fb-cell cell-attr">
                    <div class="attr-stack">
                      <button
                        v-if="canEditDraftFields(item)"
                        type="button"
                        data-picker-trigger
                        class="type-pill is-clickable"
                        :style="{
                          color: getFeedbackTypeMeta(item.type).color,
                          backgroundColor: getFeedbackTypeMeta(item.type).bgColor,
                          borderColor: getFeedbackTypeMeta(item.type).borderColor
                        }"
                        title="点击切换反馈类型"
                        @click.stop="openRowPicker($event, item, 'type')"
                      >
                        {{ getFeedbackTypeMeta(item.type).label }}
                      </button>
                      <span
                        v-else
                        class="type-pill"
                        :style="{
                          color: getFeedbackTypeMeta(item.type).color,
                          backgroundColor: getFeedbackTypeMeta(item.type).bgColor,
                          borderColor: getFeedbackTypeMeta(item.type).borderColor
                        }"
                      >
                        {{ getFeedbackTypeMeta(item.type).label }}
                      </span>

                      <button
                        v-if="canReview"
                        type="button"
                        data-picker-trigger
                        class="pri-pill font-mono-code is-clickable"
                        :style="{
                          color: getFeedbackPriorityMeta(item.priority).color,
                          backgroundColor: getFeedbackPriorityMeta(item.priority).bgColor,
                          borderColor: getFeedbackPriorityMeta(item.priority).borderColor
                        }"
                        title="点击调整优先级"
                        @click.stop="openRowPicker($event, item, 'priority')"
                      >
                        {{ item.priority }}
                      </button>
                      <span
                        v-else
                        class="pri-pill font-mono-code"
                        :style="{
                          color: getFeedbackPriorityMeta(item.priority).color,
                          backgroundColor: getFeedbackPriorityMeta(item.priority).bgColor,
                          borderColor: getFeedbackPriorityMeta(item.priority).borderColor
                        }"
                      >
                        {{ item.priority }}
                      </span>
                    </div>
                  </td>

                  <!-- 4. Pure Feedback Content (Zero metadata clutter!) -->
                  <td class="fb-cell cell-content">
                    <div
                      v-if="isEditingCell(item.id, 'content')"
                      class="inline-rich-editor"
                      :class="{ 'is-drag-over': inlineDragOver }"
                      @dragover.prevent="inlineDragOver = true"
                      @dragleave.self="inlineDragOver = false"
                      @drop.prevent="handleInlineDrop"
                    >
                      <textarea
                        ref="inlineEditorRef"
                        v-model="editingValue"
                        rows="3"
                        class="inline-textarea"
                        placeholder="输入客户需求或问题描述，支持粘贴截图或拖入 Word / PDF / MD 附件..."
                        @blur="handleInlineBlur(item, 'content')"
                        @paste="handleInlinePaste"
                        @keydown.meta.enter.prevent="commitInlineEdit(item, 'content')"
                        @keydown.ctrl.enter.prevent="commitInlineEdit(item, 'content')"
                        @keydown.esc.prevent="cancelInlineEdit"
                      />
                      <div v-if="editingAttachments.length > 0" class="inline-files-bar" @mousedown.prevent>
                        <span
                          v-for="(att, idx) in editingAttachments"
                          :key="`${att.url}-${idx}`"
                          class="inline-file-chip"
                          :title="`点击预览：${att.name}`"
                          @click="openAttachmentPreview(att)"
                        >
                          <span
                            class="inline-file-badge font-mono-code"
                            :style="{
                              color: getAttachmentKindMeta(att.ext).color,
                              backgroundColor: getAttachmentKindMeta(att.ext).bgColor,
                              borderColor: getAttachmentKindMeta(att.ext).borderColor
                            }"
                          >
                            {{ getAttachmentKindMeta(att.ext).badge }}
                          </span>
                          <span class="inline-file-name">{{ att.name }}</span>
                          <button
                            type="button"
                            class="inline-file-del"
                            title="移除附件"
                            @click.stop="removeInlineAttachment(idx)"
                          >
                            <el-icon :size="9"><Close /></el-icon>
                          </button>
                        </span>
                      </div>
                      <div class="inline-rich-bar" @mousedown.prevent>
                        <div class="inline-thumbs">
                          <div
                            v-for="(img, idx) in editingImages"
                            :key="`${img.url}-${idx}`"
                            class="inline-thumb"
                          >
                            <img :src="img.url" :alt="img.alt" class="inline-thumb-img" />
                            <button
                              type="button"
                              class="inline-thumb-del"
                              title="移除截图"
                              @click="removeInlineImage(idx)"
                            >
                              <el-icon :size="9"><Close /></el-icon>
                            </button>
                          </div>
                        </div>
                        <div class="inline-rich-actions">
                          <button
                            type="button"
                            class="inline-upload-btn"
                            :disabled="inlineUploading"
                            @click="triggerInlineImageUpload"
                          >
                            <el-icon v-if="inlineUploading" :size="11" class="is-loading"><Loading /></el-icon>
                            <el-icon v-else :size="11"><Picture /></el-icon>
                            <span>{{ inlineUploading ? '上传中' : '截图' }}</span>
                          </button>
                          <button
                            type="button"
                            class="inline-upload-btn"
                            :disabled="inlineUploading"
                            title="上传 Word / PDF / MD 等附件"
                            @click="triggerInlineAttachmentUpload"
                          >
                            <el-icon :size="11"><Paperclip /></el-icon>
                            <span>附件</span>
                          </button>
                          <button type="button" class="inline-cancel-btn" @click="cancelInlineEdit">
                            取消
                          </button>
                          <button
                            type="button"
                            class="inline-save-btn"
                            :disabled="inlineUploading"
                            title="⌘/Ctrl + Enter 保存"
                            @click="commitInlineEdit(item, 'content')"
                          >
                            保存 ⌘↵
                          </button>
                        </div>
                      </div>
                    </div>

                    <div
                      v-else
                      class="main-body"
                      :class="{ 'is-editable': canEditDraftFields(item) }"
                      :title="canEditDraftFields(item) ? '点击直接行内编辑' : undefined"
                      @click="
                        canEditDraftFields(item)
                          ? startInlineEdit(item, 'content')
                          : openFeedbackDrawer(item)
                      "
                    >
                      <RichCellContent
                        :content="item.content"
                        :max-lines="density === 'compact' ? 2 : 3"
                        :compact="density === 'compact'"
                      />
                      <span v-if="canEditDraftFields(item)" class="edit-hint-ico" aria-hidden="true">
                        <el-icon :size="11"><Edit /></el-icon>
                      </span>
                    </div>
                  </td>

                  <!-- 5. Dedicated Reporter & Reported Date Column -->
                  <td class="fb-cell cell-reporter">
                    <div class="reporter-top">
                      <input
                        v-if="isEditingCell(item.id, 'reporterName')"
                        ref="inlineEditorRef"
                        v-model="editingValue"
                        list="inline-fb-reporters"
                        class="inline-mini-input"
                        placeholder="提出人"
                        @blur="handleInlineBlur(item, 'reporterName')"
                        @keydown.enter="onInlineSingleLineEnter($event, item, 'reporterName')"
                        @keydown.esc.prevent="cancelInlineEdit"
                      />
                      <button
                        v-else-if="canEditDraftFields(item)"
                        type="button"
                        class="reporter-inline-btn"
                        :class="{ 'is-empty': !item.reporterName }"
                        :title="item.reporterName ? `${item.reporterName}（点击编辑）` : '点击填写提出人'"
                        @click="startInlineEdit(item, 'reporterName')"
                      >
                        {{ item.reporterName || '填写提出人' }}
                      </button>
                      <span v-else class="reporter-static" :title="item.reporterName || '客户'">
                        {{ item.reporterName || '客户' }}
                      </span>
                    </div>

                    <div class="reporter-date-row">
                      <span class="font-mono-code reporter-date">
                        {{ formatShortDate(item.reportedAt) }}
                      </span>
                      <span v-if="item.source === 'PUBLIC_FORM'" class="source-mini-tag">
                        提单
                      </span>
                    </div>
                  </td>

                  <!-- 6. Single Focal Status Pill -->
                  <td class="fb-cell cell-status">
                    <button
                      v-if="canReview"
                      type="button"
                      data-picker-trigger
                      class="status-pill is-clickable"
                      :style="{
                        color: getFeedbackStatusMeta(item.status).color,
                        backgroundColor: getFeedbackStatusMeta(item.status).bgColor,
                        borderColor: getFeedbackStatusMeta(item.status).borderColor
                      }"
                      title="点击切换反馈状态"
                      @click.stop="openRowPicker($event, item, 'status')"
                    >
                      <span
                        class="pm-pill-dot"
                        :style="{ background: getFeedbackStatusMeta(item.status).dotColor }"
                      />
                      <span>{{ getFeedbackStatusMeta(item.status).label }}</span>
                    </button>
                    <span
                      v-else
                      class="status-pill"
                      :style="{
                        color: getFeedbackStatusMeta(item.status).color,
                        backgroundColor: getFeedbackStatusMeta(item.status).bgColor,
                        borderColor: getFeedbackStatusMeta(item.status).borderColor
                      }"
                    >
                      <span
                        class="pm-pill-dot"
                        :style="{ background: getFeedbackStatusMeta(item.status).dotColor }"
                      />
                      <span>{{ getFeedbackStatusMeta(item.status).label }}</span>
                    </span>
                  </td>

                  <!-- 7. Unified R&D Linkage + Reply / Internal Note Progress Column -->
                  <td class="fb-cell cell-progress">
                    <!-- Top Slot: R&D WorkItem Chips OR Single Convert Action -->
                    <div class="rd-slot">
                      <div v-if="item.linkedWorkItems.length > 0" class="flex flex-col gap-1">
                        <button
                          v-for="wi in item.linkedWorkItems.slice(0, 2)"
                          :key="wi.workItemId"
                          type="button"
                          class="wi-chip"
                          :title="`${wi.code} · ${wi.projectName} · ${wi.sprintName || '待办池'} · ${getStatusMeta(wi.status).label}`"
                          @click="openLinkedWorkItem(wi.workItemId)"
                        >
                          <span
                            class="pm-pill-dot shrink-0"
                            :style="{ background: getStatusMeta(wi.status).dotColor }"
                          />
                          <span class="truncate flex-1">{{ wi.sprintName || '产品待办' }}</span>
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
                        <span
                          v-if="item.plannedReleaseHint"
                          class="rd-hint truncate"
                          :title="item.plannedReleaseHint"
                        >
                          预计 {{ item.plannedReleaseHint }}
                        </span>
                        <button
                          v-else-if="
                            canConvert &&
                            item.status !== 'REJECTED' &&
                            item.status !== 'RELEASED'
                          "
                          type="button"
                          class="convert-inline-btn"
                          @click="openConvertModal(item, 'create')"
                        >
                          + 转入研发
                        </button>
                        <span v-else class="rd-dash-static">—</span>
                      </div>
                    </div>

                    <!-- Bottom Slot: Inline-Editable Customer Reply & Internal Note Snippet -->
                    <div class="comm-slot">
                      <!-- Customer Reply Editor / Display -->
                      <div
                        v-if="isEditingCell(item.id, 'customerReply')"
                        class="inline-rich-editor"
                        :class="{ 'is-drag-over': inlineDragOver }"
                        @dragover.prevent="inlineDragOver = true"
                        @dragleave.self="inlineDragOver = false"
                        @drop.prevent="handleInlineDrop"
                      >
                        <div class="inline-field-tag">对外答复（客户可见）</div>
                        <textarea
                          ref="inlineEditorRef"
                          v-model="editingValue"
                          rows="2"
                          class="inline-textarea is-sm"
                          placeholder="输入给客户的答复，支持粘贴截图或拖入附件..."
                          @blur="handleInlineBlur(item, 'customerReply')"
                          @paste="handleInlinePaste"
                          @keydown.meta.enter.prevent="commitInlineEdit(item, 'customerReply')"
                          @keydown.ctrl.enter.prevent="commitInlineEdit(item, 'customerReply')"
                          @keydown.esc.prevent="cancelInlineEdit"
                        />
                        <div
                          v-if="editingAttachments.length > 0"
                          class="inline-files-bar"
                          @mousedown.prevent
                        >
                          <span
                            v-for="(att, idx) in editingAttachments"
                            :key="`${att.url}-${idx}`"
                            class="inline-file-chip"
                            :title="`点击预览：${att.name}`"
                            @click="openAttachmentPreview(att)"
                          >
                            <span
                              class="inline-file-badge font-mono-code"
                              :style="{
                                color: getAttachmentKindMeta(att.ext).color,
                                backgroundColor: getAttachmentKindMeta(att.ext).bgColor,
                                borderColor: getAttachmentKindMeta(att.ext).borderColor
                              }"
                            >
                              {{ getAttachmentKindMeta(att.ext).badge }}
                            </span>
                            <span class="inline-file-name">{{ att.name }}</span>
                            <button
                              type="button"
                              class="inline-file-del"
                              title="移除附件"
                              @click.stop="removeInlineAttachment(idx)"
                            >
                              <el-icon :size="9"><Close /></el-icon>
                            </button>
                          </span>
                        </div>
                        <div class="inline-rich-bar" @mousedown.prevent>
                          <div class="inline-thumbs">
                            <div
                              v-for="(img, idx) in editingImages"
                              :key="`${img.url}-${idx}`"
                              class="inline-thumb"
                            >
                              <img :src="img.url" :alt="img.alt" class="inline-thumb-img" />
                              <button
                                type="button"
                                class="inline-thumb-del"
                                title="移除截图"
                                @click="removeInlineImage(idx)"
                              >
                                <el-icon :size="9"><Close /></el-icon>
                              </button>
                            </div>
                          </div>
                          <div class="inline-rich-actions">
                            <button
                              type="button"
                              class="inline-upload-btn"
                              :disabled="inlineUploading"
                              title="上传截图"
                              @click="triggerInlineImageUpload"
                            >
                              <el-icon v-if="inlineUploading" :size="11" class="is-loading"><Loading /></el-icon>
                              <el-icon v-else :size="11"><Picture /></el-icon>
                            </button>
                            <button
                              type="button"
                              class="inline-upload-btn"
                              :disabled="inlineUploading"
                              title="上传文档附件"
                              @click="triggerInlineAttachmentUpload"
                            >
                              <el-icon :size="11"><Paperclip /></el-icon>
                            </button>
                            <button type="button" class="inline-cancel-btn" @click="cancelInlineEdit">
                              取消
                            </button>
                            <button
                              type="button"
                              class="inline-save-btn"
                              :disabled="inlineUploading"
                              @click="commitInlineEdit(item, 'customerReply')"
                            >
                              保存
                            </button>
                          </div>
                        </div>
                      </div>
                      <div
                        v-else-if="item.customerReply || canReview"
                        class="reply-summary-row"
                        :class="{ 'is-editable': canReview, 'is-empty': !item.customerReply }"
                        :title="
                          item.customerReply
                            ? `对外答复：${formatRichTextSummary(item.customerReply, 240)}${canReview ? '\n（点击直接编辑）' : ''}`
                            : '点击填写对外答复'
                        "
                        @click="canReview && startInlineEdit(item, 'customerReply')"
                      >
                        <template v-if="item.customerReply">
                          <span class="reply-dot" />
                          <span class="reply-summary-text">
                            {{ formatRichTextSummary(item.customerReply, 80) }}
                          </span>
                        </template>
                        <span v-else class="reply-placeholder">+ 填写对外答复</span>
                      </div>

                      <!-- Internal Note Editor / Compact Snippet -->
                      <div
                        v-if="isEditingCell(item.id, 'internalNote')"
                        class="inline-rich-editor mt-1"
                        :class="{ 'is-drag-over': inlineDragOver }"
                        @dragover.prevent="inlineDragOver = true"
                        @dragleave.self="inlineDragOver = false"
                        @drop.prevent="handleInlineDrop"
                      >
                        <div class="inline-field-tag is-note">内部备注（仅团队可见）</div>
                        <textarea
                          ref="inlineEditorRef"
                          v-model="editingValue"
                          rows="2"
                          class="inline-textarea is-sm"
                          placeholder="输入内部评估/研发备注，支持粘贴截图或拖入附件..."
                          @blur="handleInlineBlur(item, 'internalNote')"
                          @paste="handleInlinePaste"
                          @keydown.meta.enter.prevent="commitInlineEdit(item, 'internalNote')"
                          @keydown.ctrl.enter.prevent="commitInlineEdit(item, 'internalNote')"
                          @keydown.esc.prevent="cancelInlineEdit"
                        />
                        <div
                          v-if="editingAttachments.length > 0"
                          class="inline-files-bar"
                          @mousedown.prevent
                        >
                          <span
                            v-for="(att, idx) in editingAttachments"
                            :key="`${att.url}-${idx}`"
                            class="inline-file-chip"
                            :title="`点击预览：${att.name}`"
                            @click="openAttachmentPreview(att)"
                          >
                            <span
                              class="inline-file-badge font-mono-code"
                              :style="{
                                color: getAttachmentKindMeta(att.ext).color,
                                backgroundColor: getAttachmentKindMeta(att.ext).bgColor,
                                borderColor: getAttachmentKindMeta(att.ext).borderColor
                              }"
                            >
                              {{ getAttachmentKindMeta(att.ext).badge }}
                            </span>
                            <span class="inline-file-name">{{ att.name }}</span>
                            <button
                              type="button"
                              class="inline-file-del"
                              title="移除附件"
                              @click.stop="removeInlineAttachment(idx)"
                            >
                              <el-icon :size="9"><Close /></el-icon>
                            </button>
                          </span>
                        </div>
                        <div class="inline-rich-bar" @mousedown.prevent>
                          <div class="inline-thumbs">
                            <div
                              v-for="(img, idx) in editingImages"
                              :key="`${img.url}-${idx}`"
                              class="inline-thumb"
                            >
                              <img :src="img.url" :alt="img.alt" class="inline-thumb-img" />
                              <button
                                type="button"
                                class="inline-thumb-del"
                                title="移除截图"
                                @click="removeInlineImage(idx)"
                              >
                                <el-icon :size="9"><Close /></el-icon>
                              </button>
                            </div>
                          </div>
                          <div class="inline-rich-actions">
                            <button
                              type="button"
                              class="inline-upload-btn"
                              :disabled="inlineUploading"
                              title="上传截图"
                              @click="triggerInlineImageUpload"
                            >
                              <el-icon v-if="inlineUploading" :size="11" class="is-loading"><Loading /></el-icon>
                              <el-icon v-else :size="11"><Picture /></el-icon>
                            </button>
                            <button
                              type="button"
                              class="inline-upload-btn"
                              :disabled="inlineUploading"
                              title="上传文档附件"
                              @click="triggerInlineAttachmentUpload"
                            >
                              <el-icon :size="11"><Paperclip /></el-icon>
                            </button>
                            <button type="button" class="inline-cancel-btn" @click="cancelInlineEdit">
                              取消
                            </button>
                            <button
                              type="button"
                              class="inline-save-btn"
                              :disabled="inlineUploading"
                              @click="commitInlineEdit(item, 'internalNote')"
                            >
                              保存
                            </button>
                          </div>
                        </div>
                      </div>
                      <div v-else-if="item.internalNote || canSubmit" class="note-row">
                        <button
                          v-if="item.internalNote"
                          type="button"
                          class="note-snippet-btn"
                          :title="`内部备注：${formatRichTextSummary(item.internalNote, 240)}${canSubmit ? '\n（点击直接编辑）' : ''}`"
                          @click="
                            canSubmit
                              ? startInlineEdit(item, 'internalNote')
                              : openFeedbackDrawer(item)
                          "
                        >
                          <span class="note-tag-prefix">内</span>
                          <span class="truncate">
                            {{ formatRichTextSummary(item.internalNote, 48) || '内部备注' }}
                          </span>
                          <span
                            v-if="getInternalNoteAttachmentCount(item.internalNote) > 0"
                            class="note-attach-badge"
                          >
                            <el-icon :size="10"><Paperclip /></el-icon>
                            {{ getInternalNoteAttachmentCount(item.internalNote) }}
                          </span>
                        </button>
                        <button
                          v-else-if="canSubmit"
                          type="button"
                          class="note-add-trigger"
                          @click="startInlineEdit(item, 'internalNote')"
                        >
                          + 内部备注
                        </button>
                      </div>
                    </div>
                  </td>

                  <!-- 8. Clean Calm Operations (No duplicate Convert button!) -->
                  <td class="fb-cell cell-ops">
                    <div class="row-ops">
                      <button
                        v-if="canReview && item.status === 'PENDING'"
                        type="button"
                        class="op-btn is-confirm"
                        @click="
                          quickPatchItem(item, { status: 'CONFIRMED' }, `已确认 ${item.displayCode}`)
                        "
                      >
                        确认
                      </button>

                      <button type="button" class="op-btn" @click="openFeedbackDrawer(item)">
                        详情
                      </button>

                      <button
                        v-if="hasRowMoreMenu(item)"
                        type="button"
                        data-picker-trigger
                        class="op-more-btn"
                        :class="{ 'is-open': activeRowMenuId === item.id }"
                        title="更多操作"
                        @click.stop="openRowPicker($event, item, 'more', true)"
                      >
                        <el-icon :size="13"><MoreFilled /></el-icon>
                      </button>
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
            <el-dropdown
              v-if="canReview"
              trigger="click"
              placement="top-start"
              :disabled="batchLoading"
              @command="handleBatchStatusCommand"
            >
              <el-button size="small" class="batch-status-btn" :loading="batchLoading">
                <span>批量修改状态</span>
                <el-icon v-if="!batchLoading" class="ml-1" :size="12"><ArrowDown /></el-icon>
              </el-button>
              <template #dropdown>
                <el-dropdown-menu class="batch-status-menu">
                  <el-dropdown-item
                    v-for="st in FEEDBACK_STATUS_LIST"
                    :key="st.value"
                    :command="st.value"
                    :divided="st.value === 'DEFERRED'"
                    :disabled="uniformSelectedStatus === st.value"
                  >
                    <span class="batch-status-opt">
                      <span class="pm-pill-dot" :style="{ background: st.dotColor }" />
                      <span class="flex-1">{{ st.label }}</span>
                      <span v-if="uniformSelectedStatus === st.value" class="batch-status-cur">
                        当前
                      </span>
                    </span>
                  </el-dropdown-item>
                </el-dropdown-menu>
              </template>
            </el-dropdown>
            <el-button
              v-if="canConvert"
              size="small"
              type="primary"
              :disabled="batchLoading"
              @click="batchConvertVisible = true"
            >
              批量转研发
            </el-button>
            <el-button
              v-if="canDeleteFeedback"
              size="small"
              type="danger"
              plain
              :loading="batchLoading"
              @click="batchDelete"
            >
              删除
            </el-button>
            <el-button
              size="small"
              link
              style="color: #cbd5e1"
              :disabled="batchLoading"
              @click="selectedIds = []"
            >
              取消
            </el-button>
          </div>
        </Transition>
      </section>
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
      @work-item-returned="handleWorkItemReturnedToFeedback"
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

    <FeedbackShareOverviewDialog
      v-model="shareOverviewVisible"
      :boards="boards"
      @board-updated="handleBoardShareUpdated"
      @open-board-share-settings="(board) => openEditBoard(board, 'share')"
    />

    <WorkItemDrawer
      v-model="workItemDrawerVisible"
      :item="activeWorkItem"
      @updated="handleWorkItemUpdated"
      @returned-to-feedback="handleWorkItemReturnedToFeedback"
    />

    <!-- Single Shared Floating Menu (Row Pickers + Left Rail Board Menu) -->
    <Teleport to="body">
      <div
        v-if="activePicker"
        class="fb-float-menu"
        :style="{ top: `${activePicker.top}px`, left: `${activePicker.left}px` }"
        @mousedown.stop
      >
        <template v-if="activePicker.kind === 'board'">
          <button
            v-if="canManageShare"
            type="button"
            class="fb-menu-opt"
            @click="pickBoardMenuCommand('share')"
          >
            <el-icon :size="13"><Share /></el-icon>
            <span>对外分享设置</span>
          </button>
          <button
            v-if="canManageBoards"
            type="button"
            class="fb-menu-opt"
            @click="pickBoardMenuCommand('sections')"
          >
            <el-icon :size="13"><Tickets /></el-icon>
            <span>管理业务专题</span>
          </button>
          <button
            v-if="canManageBoards"
            type="button"
            class="fb-menu-opt"
            @click="pickBoardMenuCommand('settings')"
          >
            <el-icon :size="13"><Setting /></el-icon>
            <span>产线基础设置</span>
          </button>
          <div
            v-if="(canManageShare || canManageBoards) && (canManageBoards || canDeleteBoards)"
            class="fb-menu-sep"
          />
          <button
            v-if="canManageBoards"
            type="button"
            class="fb-menu-opt"
            @click="pickBoardMenuCommand('archive')"
          >
            <el-icon :size="13">
              <RefreshLeft v-if="activePicker.board.isArchived" />
              <Box v-else />
            </el-icon>
            <span>{{ activePicker.board.isArchived ? '恢复启用产线' : '归档产线' }}</span>
          </button>
          <button
            v-if="canDeleteBoards"
            type="button"
            class="fb-menu-opt is-danger"
            @click="pickBoardMenuCommand('delete')"
          >
            <el-icon :size="13"><Delete /></el-icon>
            <span>删除客户产线</span>
          </button>
        </template>

        <template v-else-if="activePicker.field === 'section'">
          <button
            type="button"
            class="fb-menu-opt"
            :class="{ 'is-active': !activePicker.item.sectionId }"
            @click="pickSection(null)"
          >
            不归属专题
          </button>
          <button
            v-for="sec in getBoardSections(activePicker.item.boardId)"
            :key="sec.id"
            type="button"
            class="fb-menu-opt"
            :class="{ 'is-active': activePicker.item.sectionId === sec.id }"
            @click="pickSection(sec.id)"
          >
            {{ sec.name }}
          </button>
        </template>

        <template v-else-if="activePicker.field === 'priority'">
          <button
            v-for="p in FEEDBACK_PRIORITY_LIST"
            :key="p.value"
            type="button"
            class="fb-menu-opt"
            :class="{ 'is-active': activePicker.item.priority === p.value }"
            @click="pickPriority(p.value)"
          >
            <span class="pm-pill-dot" :style="{ background: p.color }" />
            <span>{{ p.label }}</span>
          </button>
        </template>

        <template v-else-if="activePicker.field === 'type'">
          <button
            v-for="t in FEEDBACK_TYPE_LIST"
            :key="t.value"
            type="button"
            class="fb-menu-opt"
            :class="{ 'is-active': activePicker.item.type === t.value }"
            @click="pickType(t.value)"
          >
            <span class="pm-pill-dot" :style="{ background: t.dotColor }" />
            <span>{{ t.label }}</span>
          </button>
        </template>

        <template v-else-if="activePicker.field === 'status'">
          <button
            v-for="st in FEEDBACK_STATUS_LIST"
            :key="st.value"
            type="button"
            class="fb-menu-opt"
            :class="{ 'is-active': activePicker.item.status === st.value }"
            @click="pickStatus(st.value)"
          >
            <span class="pm-pill-dot" :style="{ background: st.dotColor }" />
            <span>{{ st.label }}</span>
          </button>
        </template>

        <template v-else-if="activePicker.field === 'more'">
          <button
            v-if="canReview && activePicker.item.status === 'PENDING'"
            type="button"
            class="fb-menu-opt"
            @click="pickRowMoreCommand('confirm')"
          >
            <el-icon :size="13"><Check /></el-icon>
            <span>确认反馈</span>
          </button>
          <button
            v-if="canConvert"
            type="button"
            class="fb-menu-opt"
            @click="pickRowMoreCommand('convert')"
          >
            <el-icon :size="13"><Plus /></el-icon>
            <span>拆分转入研发需求</span>
          </button>
          <button
            v-if="canConvert"
            type="button"
            class="fb-menu-opt"
            @click="pickRowMoreCommand('link')"
          >
            <el-icon :size="13"><Link /></el-icon>
            <span>关联已有研发需求</span>
          </button>
          <div
            v-if="
              canReview &&
              activePicker.item.status !== 'RELEASED' &&
              (canConvert || activePicker.item.status === 'PENDING')
            "
            class="fb-menu-sep"
          />
          <button
            v-if="
              canReview &&
              activePicker.item.status !== 'DEFERRED' &&
              activePicker.item.status !== 'RELEASED'
            "
            type="button"
            class="fb-menu-opt"
            @click="pickRowMoreCommand('defer')"
          >
            <span>移入暂缓池</span>
          </button>
          <button
            v-if="
              canReview &&
              activePicker.item.status !== 'REJECTED' &&
              activePicker.item.status !== 'RELEASED'
            "
            type="button"
            class="fb-menu-opt"
            @click="pickRowMoreCommand('reject')"
          >
            <el-icon :size="13"><Close /></el-icon>
            <span>标记不处理并答复</span>
          </button>
          <div v-if="canDeleteRowItem(activePicker.item)" class="fb-menu-sep" />
          <button
            v-if="canDeleteRowItem(activePicker.item)"
            type="button"
            class="fb-menu-opt is-danger"
            @click="pickRowMoreCommand('delete')"
          >
            <el-icon :size="13"><Delete /></el-icon>
            <span>删除该反馈</span>
          </button>
        </template>
      </div>
    </Teleport>
  </div>
</template>

<style scoped>
.fb-page {
  height: 100%;
  display: flex;
  flex-direction: column;
  overflow: hidden;
  background: var(--surface-canvas);
}

/* ==================== Layer 1: Full-Width Unified Page Header ==================== */
.fb-top-header {
  min-height: 54px;
  padding: 10px 20px;
  background: var(--surface-card);
  border-bottom: 1px solid var(--border-subtle);
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
  flex-shrink: 0;
}

.fb-top-left {
  display: flex;
  align-items: center;
  gap: 10px;
  min-width: 0;
  flex-wrap: wrap;
}

.fb-page-title {
  margin: 0;
  font-size: 18px;
  font-weight: 700;
  line-height: 1.2;
  color: var(--text-primary);
  letter-spacing: -0.02em;
}

.fb-global-chip {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 24px;
  padding: 0 10px;
  border-radius: 999px;
  background: var(--surface-canvas);
  border: 1px solid var(--border-subtle);
  font-size: 11.5px;
  color: var(--text-secondary);
  white-space: nowrap;
}

.chip-sep {
  color: var(--border-strong);
}

.fb-top-actions {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.fb-top-actions > .el-button + .el-button {
  margin-left: 0;
}

.overview-share-btn {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: 24px;
  padding: 0 9px;
  border-radius: 6px;
  border: 1px solid var(--border-default);
  background: var(--surface-card);
  color: var(--text-secondary);
  font-size: 12px;
  font-weight: 500;
  font-family: inherit;
  cursor: pointer;
  transition: all 140ms ease;
}

.overview-share-btn:hover {
  border-color: var(--brand-primary);
  color: var(--brand-primary);
  background: var(--status-info-bg);
}

.overview-share-btn.is-active {
  border-color: var(--status-success-border);
  background: var(--status-success-bg);
  color: var(--status-success-fg);
}

.overview-share-btn.is-active:hover {
  border-color: #4ade80;
  background: var(--status-success-bg);
}

.share-live-dot {
  width: 6px;
  height: 6px;
  border-radius: 999px;
  background: #16a34a;
  box-shadow: 0 0 0 2px rgba(22, 163, 74, 0.2);
  flex-shrink: 0;
}

.overview-share-count {
  font-size: 10.5px;
  font-weight: 700;
  padding: 0 5px;
  border-radius: 999px;
  background: rgba(15, 23, 42, 0.06);
  color: inherit;
}

.overview-share-btn.is-active .overview-share-count {
  background: var(--status-success-bg);
  color: var(--status-success-fg);
}

/* ==================== Layer 2: Below-Header Split Workspace ==================== */
.fb-workspace-split {
  flex: 1;
  min-height: 0;
  display: flex;
  overflow: hidden;
  position: relative;
}

.fb-right-pane {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  overflow: hidden;
  padding: 12px 18px 14px;
  gap: 10px;
  position: relative;
}

/* ==================== Context Bar ==================== */
.fb-ctx-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
  flex-shrink: 0;
}

.fb-ctx-left {
  display: flex;
  align-items: center;
  gap: 9px;
  min-width: 0;
  flex-wrap: wrap;
}

.fb-ctx-title {
  margin: 0;
  font-size: 15.5px;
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
  background: var(--status-warning-bg);
  color: var(--status-warning-fg);
  font-weight: 600;
}

.meta-subtle-text {
  font-size: 12px;
  color: var(--text-muted);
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

.fb-ctx-actions {
  display: flex;
  align-items: center;
  gap: 7px;
  flex-wrap: wrap;
}

.fb-ctx-actions > .el-button + .el-button {
  margin-left: 0;
}

/* Collapsed-Rail Expand Button & Fallback Customer Picker */
.rail-expand-btn {
  width: 28px;
  height: 28px;
  border-radius: 7px;
  border: 1px solid var(--border-subtle);
  background: var(--surface-card);
  color: var(--text-secondary);
  display: inline-grid;
  place-items: center;
  cursor: pointer;
  flex-shrink: 0;
  transition: background-color 120ms ease, border-color 120ms ease, color 120ms ease;
}

.rail-expand-btn:hover {
  background: var(--surface-hover);
  border-color: var(--border-default);
  color: var(--text-primary);
}

.collapsed-picker-btn {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  height: 30px;
  padding: 0 10px;
  border-radius: 8px;
  border: 1px solid var(--border-default);
  background: var(--surface-card);
  color: var(--text-primary);
  font-size: 13px;
  font-weight: 600;
  font-family: inherit;
  cursor: pointer;
  transition: border-color 120ms ease, box-shadow 120ms ease;
}

.collapsed-picker-btn:hover {
  border-color: var(--brand-primary);
  box-shadow: 0 0 0 2px oklch(0.6 0.2 250 / 0.1);
}

.picker-all-dot {
  width: 8px;
  height: 8px;
  border-radius: 2.5px;
  background: linear-gradient(135deg, #2563eb, #0d9488);
  flex-shrink: 0;
}

.collapsed-picker-list {
  max-height: 280px;
  overflow-y: auto;
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.cp-opt {
  width: 100%;
  display: flex;
  align-items: center;
  gap: 7px;
  padding: 6px 8px;
  border: none;
  border-radius: 6px;
  background: transparent;
  color: var(--text-primary);
  font-size: 12.5px;
  font-family: inherit;
  text-align: left;
  cursor: pointer;
}

.cp-opt:hover {
  background: var(--surface-hover);
}

.cp-opt.is-active {
  background: var(--brand-soft);
  color: var(--brand-primary);
  font-weight: 600;
}

.cp-sep {
  height: 1px;
  background: var(--border-subtle);
  margin: 4px 2px;
}

.cp-share-dot {
  width: 6px;
  height: 6px;
  border-radius: 999px;
  background: #16a34a;
  flex-shrink: 0;
}

.cp-warn-badge {
  font-size: 10.5px;
  font-weight: 700;
  padding: 0 5px;
  line-height: 16px;
  border-radius: 999px;
  background: var(--status-warning-bg);
  color: var(--status-warning-fg);
  flex-shrink: 0;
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

/* ==================== Cohesive White Workspace Card ==================== */
.fb-unified-card {
  flex: 1;
  min-height: 0;
  background: var(--surface-card);
  border: 1px solid var(--border-subtle);
  border-radius: 11px;
  display: flex;
  flex-direction: column;
  overflow: hidden;
  box-shadow: 0 1px 3px oklch(0.2 0.02 250 / 0.04);
}

/* Band 1: Unified Pulse Progress & Status Filter Strip */
.card-pulse-band {
  padding: 9px 14px;
  border-bottom: 1px solid var(--border-subtle);
  background: var(--surface-card);
  display: flex;
  align-items: center;
  gap: 11px;
  flex-wrap: wrap;
  flex-shrink: 0;
}

.pulse-total {
  display: inline-flex;
  align-items: baseline;
  gap: 4px;
  font-size: 12px;
  color: var(--text-muted);
  white-space: nowrap;
}

.pulse-total b {
  font-size: 15px;
  color: var(--text-primary);
}

.pulse-bar-wrap {
  width: 124px;
  padding: 5px 0;
  cursor: pointer;
  flex-shrink: 0;
}

.pulse-bar {
  display: flex;
  height: 6px;
  border-radius: 999px;
  overflow: hidden;
  background: var(--surface-track);
  gap: 1.5px;
}

.pulse-seg {
  border: none;
  padding: 0;
  height: 100%;
  flex-basis: 0;
  min-width: 4px;
  cursor: pointer;
  transition: opacity 120ms ease;
}

.pulse-seg:hover {
  opacity: 0.78;
}

.pulse-tabs {
  display: flex;
  align-items: center;
  gap: 3px;
  flex-wrap: wrap;
}

.pulse-chip {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: 25px;
  padding: 0 9px;
  border-radius: 999px;
  border: 1px solid transparent;
  background: transparent;
  color: var(--text-secondary);
  font-size: 12px;
  font-weight: 500;
  font-family: inherit;
  white-space: nowrap;
  cursor: pointer;
  transition: all 120ms ease;
}

.pulse-chip:hover {
  background: var(--surface-hover);
  color: var(--text-primary);
}

.pulse-chip.is-active {
  background: var(--status-info-bg);
  border-color: var(--status-info-border);
  color: var(--status-info-fg);
  font-weight: 600;
}

.pulse-chip.is-warn.is-active {
  background: var(--status-warning-bg);
  border-color: var(--status-warning-border);
  color: var(--status-warning-fg);
}

.pulse-cnt {
  font-size: 11px;
  color: var(--text-muted);
}

.pulse-chip.is-active .pulse-cnt {
  color: inherit;
}

.pulse-warn-num {
  font-size: 10.5px;
  padding: 0 5px;
  line-height: 16px;
  border-radius: 999px;
  background: var(--status-warning-bg);
  color: var(--status-warning-fg);
  font-weight: 700;
}

.pulse-rate {
  margin-left: auto;
  display: inline-flex;
  align-items: center;
  gap: 5px;
  font-size: 12px;
  color: var(--text-muted);
  white-space: nowrap;
}

.pulse-rate b {
  color: var(--status-success-fg);
  font-size: 13px;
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

/* Band 2: Slim Filter & Inline Section Bar */
.card-filter-band {
  padding: 7px 14px;
  border-bottom: 1px solid var(--border-subtle);
  background: var(--surface-subtle);
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  flex-wrap: wrap;
  flex-shrink: 0;
}

.cf-left,
.cf-right {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}

.cf-divider {
  width: 1px;
  height: 15px;
  background: var(--border-default);
  margin: 0 2px;
}

.sec-pill {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  height: 24px;
  padding: 0 8px;
  border-radius: 999px;
  border: 1px solid var(--border-subtle);
  background: var(--surface-card);
  color: var(--text-secondary);
  font-size: 11.5px;
  font-weight: 500;
  font-family: inherit;
  white-space: nowrap;
  cursor: pointer;
  transition: all 110ms ease;
}

.sec-pill:hover {
  border-color: var(--border-strong);
  color: var(--text-primary);
}

.sec-pill.is-active {
  border-color: var(--brand-primary);
  background: var(--brand-soft);
  color: var(--brand-primary);
  font-weight: 600;
}

.sec-warn-dot {
  width: 5px;
  height: 5px;
  border-radius: 999px;
  background: #f59e0b;
}

.sec-add-btn {
  border: none;
  background: transparent;
  color: var(--text-muted);
  font-size: 11.5px;
  padding: 2px 5px;
  cursor: pointer;
  white-space: nowrap;
}

.sec-add-btn:hover {
  color: var(--brand-primary);
}

.fb-search-input {
  width: 196px;
}

.fb-board-select {
  width: 124px;
}

.fb-inline-select {
  width: 100px;
}

.unlinked-toggle-btn {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  height: 24px;
  padding: 0 9px;
  border-radius: 6px;
  border: 1px solid var(--border-default);
  background: var(--surface-card);
  color: var(--text-secondary);
  font-size: 12px;
  font-weight: 500;
  font-family: inherit;
  cursor: pointer;
  white-space: nowrap;
  transition: all 120ms ease;
}

.unlinked-toggle-btn:hover {
  border-color: var(--border-strong);
  color: var(--text-primary);
}

.unlinked-toggle-btn.is-active {
  border-color: var(--brand-primary);
  background: var(--brand-soft);
  color: var(--brand-primary);
  font-weight: 600;
}

.cf-reset-btn {
  border: none;
  background: transparent;
  color: var(--brand-primary);
  font-size: 12px;
  font-family: inherit;
  padding: 0 4px;
  cursor: pointer;
}

.cf-reset-btn:hover {
  text-decoration: underline;
}

/* Global-aligned Density Switch */
.density-switch {
  display: inline-flex;
  padding: 2px;
  border-radius: 7px;
  background: var(--surface-hover);
  border: 1px solid var(--border-subtle);
}

.density-switch button {
  height: 21px;
  padding: 0 8px;
  border: none;
  border-radius: 5px;
  background: transparent;
  color: var(--text-muted);
  font-size: 11.5px;
  font-weight: 500;
  font-family: inherit;
  cursor: pointer;
}

.density-switch button.active {
  background: var(--surface-card);
  color: var(--text-primary);
  font-weight: 600;
  box-shadow: 0 1px 2px rgba(15, 23, 42, 0.08);
}

.toolbar-total {
  font-size: 11.5px;
  color: var(--text-muted);
  white-space: nowrap;
}

/* Filter Chips */
.filter-chips-bar {
  padding: 6px 14px;
  border-bottom: 1px solid var(--border-subtle);
  background: var(--surface-card);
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

/* On-Demand Quick Add Band */
.quick-add-band {
  padding: 9px 14px;
  background: var(--brand-soft);
  border-bottom: 1.5px solid var(--brand-primary);
  display: flex;
  flex-direction: column;
  gap: 6px;
  flex-shrink: 0;
}

.quick-add-bar {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}

.qa-input,
.qa-select {
  height: 28px;
  padding: 0 8px;
  border-radius: 6px;
  border: 1px solid var(--border-default);
  background: var(--surface-card);
  color: var(--text-primary);
  font-size: 12px;
  font-family: inherit;
  outline: none;
}

.qa-input:focus,
.qa-select:focus {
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
  background: rgba(15, 23, 42, 0.06);
  color: var(--text-primary);
}

/* ==================== Golden 8-Column Decoupled Table ==================== */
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
  min-width: 860px;
  border-collapse: separate;
  border-spacing: 0;
  table-layout: fixed;
}

.fb-table thead th {
  position: sticky;
  top: 0;
  z-index: 4;
  height: 36px;
  padding: 0 10px;
  background: var(--surface-hover);
  border-bottom: 1px solid var(--border-default);
  font-size: 11.5px;
  font-weight: 600;
  color: var(--text-secondary);
  text-align: left;
  white-space: nowrap;
  user-select: none;
}

.th-sortable {
  cursor: pointer;
}

.th-sortable:hover {
  color: var(--brand-primary);
}

.sort-icon {
  margin-left: 2px;
  font-size: 10.5px;
  opacity: 0.65;
}

.fb-row {
  background: var(--surface-card);
  transition: background-color 110ms ease;
}

.fb-row:hover {
  background: var(--surface-subtle);
}

.fb-row.is-selected {
  background: var(--surface-selected);
}

.fb-row.is-editing {
  background: var(--surface-card);
}

.fb-row.is-muted .main-body {
  opacity: 0.56;
}

.fb-cell {
  vertical-align: top;
  padding: 11px 10px;
  border-bottom: 1px solid oklch(0.945 0.006 250);
  position: relative;
}

.fb-table.is-compact .fb-cell {
  padding: 7px 9px;
}

.fb-row:last-child .fb-cell {
  border-bottom: none;
}

.cell-check {
  text-align: center;
  padding-top: 13px;
  cursor: pointer;
  user-select: none;
}

.fb-table.is-compact .cell-check {
  padding-top: 9px;
}

.row-checkbox {
  width: 14px;
  height: 14px;
  cursor: pointer;
  accent-color: var(--brand-primary);
}

/* Col 2: Code + Customer / Section & Module */
.origin-code-row {
  display: flex;
  align-items: center;
  gap: 5px;
  flex-wrap: wrap;
}

.code-primary {
  border: none;
  background: transparent;
  padding: 0 3px;
  margin: 0 -3px;
  border-radius: 4px;
  font-size: 12px;
  font-weight: 700;
  color: var(--text-primary);
  cursor: pointer;
  transition: background-color 110ms ease, color 110ms ease;
}

.code-primary:hover {
  background: var(--brand-soft);
  color: var(--brand-primary);
}

.version-mini-tag {
  font-size: 10px;
  font-weight: 600;
  padding: 0 4px;
  line-height: 16px;
  border-radius: 4px;
  background: var(--status-success-bg);
  color: var(--status-success-fg);
}

.board-cell-link {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  max-width: 100%;
  margin-top: 3px;
  border: none;
  background: transparent;
  padding: 1px 4px;
  margin-left: -4px;
  border-radius: 5px;
  font-size: 12px;
  font-weight: 600;
  color: var(--text-secondary);
  font-family: inherit;
  cursor: pointer;
  text-align: left;
}

.board-cell-link:hover {
  background: var(--brand-soft);
  color: var(--brand-primary);
}

.board-cell-dot {
  width: 6px;
  height: 6px;
  border-radius: 999px;
  flex-shrink: 0;
}

.origin-sub-row {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 2px;
  margin-top: 2px;
  min-width: 0;
}

.sub-sep {
  font-size: 10.5px;
  color: var(--border-strong);
  user-select: none;
}

.sub-inline-trigger {
  max-width: 100%;
  border: none;
  background: transparent;
  padding: 1px 4px;
  margin: 0 -2px;
  border-radius: 4px;
  font-size: 11px;
  line-height: 1.35;
  color: var(--text-muted);
  font-family: inherit;
  cursor: pointer;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.sub-inline-trigger:hover {
  background: var(--brand-soft);
  color: var(--brand-primary);
}

.sub-inline-trigger.is-empty {
  color: #94a3b8;
  opacity: 0.55;
}

.fb-row:hover .sub-inline-trigger.is-empty {
  opacity: 1;
}

.sub-static {
  font-size: 11px;
  color: var(--text-muted);
}

/* Col 3: Type & Priority (Single Horizontal Row) */
.attr-stack {
  display: inline-flex;
  flex-direction: row;
  align-items: center;
  gap: 4px;
  flex-wrap: nowrap;
}

.type-pill,
.pri-pill {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  height: 21px;
  padding: 0 6px;
  border-radius: 5px;
  border: 1px solid transparent;
  font-size: 11px;
  font-weight: 600;
  font-family: inherit;
  white-space: nowrap;
}

.pri-pill {
  font-weight: 700;
  padding: 0 5px;
}

.type-pill.is-clickable,
.pri-pill.is-clickable {
  cursor: pointer;
  transition: filter 110ms ease;
}

.type-pill.is-clickable:hover,
.pri-pill.is-clickable:hover {
  filter: brightness(0.95);
}

/* Col 4: Pure Feedback Content */
.main-body {
  position: relative;
  border-radius: 6px;
  padding: 2px 20px 2px 4px;
  margin: -2px -4px;
  transition: background-color 110ms ease;
}

.main-body.is-editable {
  cursor: text;
}

.main-body.is-editable:hover {
  background: var(--surface-hover);
}

.edit-hint-ico {
  position: absolute;
  top: 4px;
  right: 4px;
  color: var(--brand-primary);
  opacity: 0;
  pointer-events: none;
  transition: opacity 110ms ease;
}

.main-body.is-editable:hover .edit-hint-ico {
  opacity: 0.78;
}

/* Col 5: Reporter & Date */
.reporter-top {
  min-width: 0;
}

.reporter-inline-btn {
  display: block;
  max-width: 100%;
  border: none;
  background: transparent;
  padding: 1px 4px;
  margin: -1px -4px;
  border-radius: 4px;
  font-size: 12px;
  font-weight: 500;
  color: var(--text-primary);
  font-family: inherit;
  text-align: left;
  cursor: pointer;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.reporter-inline-btn:hover {
  background: var(--brand-soft);
  color: var(--brand-primary);
}

.reporter-inline-btn.is-empty {
  color: #94a3b8;
  font-weight: 400;
}

.reporter-static {
  display: block;
  font-size: 12px;
  font-weight: 500;
  color: var(--text-primary);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.reporter-date-row {
  display: flex;
  align-items: center;
  gap: 4px;
  margin-top: 3px;
}

.reporter-date {
  font-size: 11px;
  color: var(--text-muted);
}

.source-mini-tag {
  font-size: 9.5px;
  font-weight: 600;
  padding: 0 4px;
  line-height: 15px;
  border-radius: 4px;
  background: var(--status-info-bg);
  color: var(--status-info-fg);
  white-space: nowrap;
}

/* Col 6: Single Focal Status Pill */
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
  font-family: inherit;
  white-space: nowrap;
}

.status-pill.is-clickable {
  cursor: pointer;
  transition: filter 120ms ease;
}

.status-pill.is-clickable:hover {
  filter: brightness(0.95);
}

/* Col 7: Unified R&D Linkage + Reply / Note */
.cell-progress {
  display: table-cell;
}

.rd-slot {
  min-width: 0;
}

.wi-chip {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  width: 100%;
  padding: 3px 7px;
  border-radius: 6px;
  border: 1px solid var(--border-subtle);
  background: var(--surface-card);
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
  min-height: 23px;
}

.rd-hint {
  font-size: 11.5px;
  color: var(--text-secondary);
}

.rd-dash-static {
  font-size: 12px;
  color: #cbd5e1;
}

.convert-inline-btn {
  display: inline-flex;
  align-items: center;
  height: 23px;
  padding: 0 8px;
  border-radius: 6px;
  border: 1px dashed var(--status-info-border);
  background: var(--surface-subtle);
  color: #2563eb;
  font-size: 11.5px;
  font-weight: 500;
  font-family: inherit;
  cursor: pointer;
  transition: all 120ms ease;
}

.convert-inline-btn:hover {
  border-style: solid;
  border-color: var(--brand-primary);
  background: var(--brand-soft);
}

.comm-slot {
  margin-top: 5px;
  display: flex;
  flex-direction: column;
  gap: 3px;
  min-width: 0;
}

.reply-summary-row {
  display: flex;
  align-items: center;
  gap: 5px;
  padding: 1px 4px;
  margin: 0 -4px;
  border-radius: 4px;
  min-width: 0;
  transition: background-color 110ms ease;
}

.reply-summary-row.is-editable {
  cursor: text;
}

.reply-summary-row.is-editable:hover {
  background: var(--surface-hover);
}

.reply-dot {
  width: 5px;
  height: 5px;
  border-radius: 999px;
  background: #2563eb;
  flex-shrink: 0;
}

.reply-summary-text {
  font-size: 11.5px;
  color: var(--text-secondary);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.reply-placeholder {
  font-size: 11px;
  color: #cbd5e1;
  transition: color 110ms ease;
}

.fb-row:hover .reply-placeholder {
  color: #94a3b8;
}

.reply-summary-row.is-editable:hover .reply-placeholder {
  color: var(--brand-primary);
}

.note-row {
  display: flex;
  align-items: center;
  min-width: 0;
}

.note-snippet-btn {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  max-width: 100%;
  border: 1px solid var(--status-warning-border);
  padding: 1px 5px;
  border-radius: 4px;
  background: var(--status-warning-bg);
  color: var(--status-warning-fg);
  font-size: 10.5px;
  font-family: inherit;
  cursor: pointer;
  transition: background-color 110ms ease, border-color 110ms ease;
}

.note-snippet-btn:hover {
  background: var(--status-warning-bg);
  border-color: #f59e0b;
}

.note-tag-prefix {
  font-weight: 700;
  flex-shrink: 0;
}

.note-add-trigger {
  border: none;
  background: transparent;
  padding: 0 3px;
  margin-left: -3px;
  border-radius: 4px;
  font-size: 10.5px;
  color: #cbd5e1;
  font-family: inherit;
  cursor: pointer;
  opacity: 0;
  transition: opacity 110ms ease, color 110ms ease, background-color 110ms ease;
}

.fb-row:hover .note-add-trigger {
  opacity: 1;
  color: #94a3b8;
}

.note-add-trigger:hover {
  color: var(--brand-primary) !important;
  background: var(--brand-soft);
}

/* Inline Editor Widgets */
.inline-mini-input {
  width: 100%;
  max-width: 112px;
  height: 22px;
  padding: 0 6px;
  border-radius: 5px;
  border: 1px solid var(--brand-primary);
  background: var(--surface-card);
  font-size: 11.5px;
  font-family: inherit;
  color: var(--text-primary);
  outline: none;
  box-shadow: var(--focus-ring);
}

.inline-rich-editor {
  display: flex;
  flex-direction: column;
  gap: 5px;
  padding: 6px 8px;
  border-radius: 7px;
  border: 1px solid var(--brand-primary);
  background: var(--surface-card);
  box-shadow: var(--focus-ring);
}

.inline-field-tag {
  font-size: 10.5px;
  font-weight: 600;
  color: var(--brand-primary);
  line-height: 1.2;
}

.inline-field-tag.is-note {
  color: var(--status-warning-fg);
}

.inline-textarea {
  width: 100%;
  border: none;
  outline: none;
  background: transparent;
  font-size: 13px;
  line-height: 1.5;
  font-family: inherit;
  color: var(--text-primary);
  resize: vertical;
  padding: 0;
}

.inline-textarea.is-sm {
  font-size: 12px;
  line-height: 1.45;
}

.inline-rich-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  flex-wrap: wrap;
  padding-top: 4px;
  border-top: 1px dashed var(--border-subtle);
}

.inline-thumbs {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 4px;
}

.inline-thumb {
  position: relative;
  width: 26px;
  height: 26px;
  border-radius: 4px;
  overflow: hidden;
  border: 1px solid var(--border-subtle);
  background: var(--surface-card);
}

.inline-thumb-img {
  width: 100%;
  height: 100%;
  object-fit: cover;
  display: block;
}

.inline-thumb-del {
  position: absolute;
  top: 0;
  right: 0;
  width: 12px;
  height: 12px;
  border: none;
  border-radius: 0 0 0 4px;
  background: rgba(15, 23, 42, 0.72);
  color: #ffffff;
  display: grid;
  place-items: center;
  cursor: pointer;
}

.inline-thumb-del:hover {
  background: #dc2626;
}

.inline-rich-actions {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  margin-left: auto;
}

.inline-upload-btn {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  height: 22px;
  padding: 0 6px;
  border-radius: 5px;
  border: 1px dashed var(--border-strong);
  background: var(--surface-subtle);
  color: var(--text-secondary);
  font-size: 11px;
  font-family: inherit;
  cursor: pointer;
}

.inline-upload-btn:hover:not(:disabled) {
  border-color: var(--brand-primary);
  background: var(--brand-soft);
  color: var(--brand-primary);
}

.inline-cancel-btn,
.inline-save-btn {
  height: 22px;
  padding: 0 7px;
  border-radius: 5px;
  font-size: 11px;
  font-family: inherit;
  cursor: pointer;
}

.inline-cancel-btn {
  border: 1px solid var(--border-default);
  background: var(--surface-card);
  color: var(--text-secondary);
}

.inline-cancel-btn:hover {
  background: var(--surface-hover);
  color: var(--text-primary);
}

.inline-save-btn {
  border: 1px solid var(--brand-primary);
  background: var(--brand-primary);
  color: #ffffff;
  font-weight: 600;
}

.inline-save-btn:hover:not(:disabled) {
  filter: brightness(0.95);
}

/* Col 8: Calm Compact Operations */
.cell-ops {
  text-align: left;
  white-space: nowrap;
}

.row-ops {
  display: inline-flex;
  align-items: center;
  justify-content: flex-start;
  gap: 4px;
}

.op-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  height: 24px;
  padding: 0 8px;
  border-radius: 5px;
  border: 1px solid var(--border-subtle);
  background: var(--surface-card);
  color: var(--text-secondary);
  font-size: 11.5px;
  font-weight: 500;
  font-family: inherit;
  cursor: pointer;
  white-space: nowrap;
  transition: border-color 120ms ease, color 120ms ease, background-color 120ms ease;
}

.op-btn:hover {
  border-color: var(--border-strong);
  color: var(--text-primary);
  background: var(--surface-hover);
}

.op-btn.is-confirm {
  border-color: var(--status-success-border);
  background: var(--status-success-bg);
  color: var(--status-success-fg);
  font-weight: 600;
}

.op-btn.is-confirm:hover {
  border-color: var(--status-success-border);
  background: var(--status-success-bg);
}

.op-more-btn {
  width: 24px;
  height: 24px;
  border-radius: 5px;
  border: 1px solid var(--border-subtle);
  background: var(--surface-card);
  color: var(--text-muted);
  display: inline-grid;
  place-items: center;
  cursor: pointer;
  transition: border-color 120ms ease, color 120ms ease, background-color 120ms ease;
}

.op-more-btn:hover,
.op-more-btn.is-open {
  border-color: var(--border-strong);
  background: var(--surface-hover);
  color: var(--text-primary);
}

.hidden {
  display: none;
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
  background: var(--surface-subtle);
  flex-shrink: 0;
}

/* ==================== Releases ==================== */
.fb-releases-wrap {
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
  gap: 10px;
  overflow: hidden;
}

.release-card {
  padding: 15px 17px;
  border-radius: 10px;
  background: var(--surface-card);
  border: 1px solid var(--border-subtle);
}

.rel-version {
  font-size: 13.5px;
  font-weight: 700;
  padding: 2px 9px;
  border-radius: 6px;
  background: var(--status-info-bg);
  color: var(--status-info-fg);
  border: 1px solid var(--status-info-border);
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
  background: var(--surface-subtle);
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

.batch-bar :deep(.batch-status-btn) {
  background: #1e293b;
  border-color: #334155;
  color: #f8fafc;
}

.batch-bar :deep(.batch-status-btn:hover:not(:disabled)) {
  background: #334155;
  border-color: #475569;
  color: #ffffff;
}

.batch-bar :deep(.el-button--danger.is-plain) {
  background: rgba(239, 68, 68, 0.16);
  border-color: rgba(248, 113, 113, 0.45);
  color: #fecaca;
}

.batch-bar :deep(.el-button--danger.is-plain:hover:not(:disabled)) {
  background: #dc2626;
  border-color: #ef4444;
  color: #ffffff;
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

<style>
.fb-float-menu {
  position: fixed;
  z-index: 3200;
  min-width: 152px;
  max-width: 224px;
  max-height: 296px;
  overflow-y: auto;
  padding: 5px;
  border-radius: 9px;
  background: var(--surface-card);
  border: 1px solid oklch(0.89 0.01 250);
  box-shadow:
    0 12px 28px rgba(15, 23, 42, 0.12),
    0 2px 6px rgba(15, 23, 42, 0.06);
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.fb-menu-opt {
  display: flex;
  align-items: center;
  gap: 7px;
  width: 100%;
  border: none;
  background: transparent;
  padding: 6px 9px;
  border-radius: 6px;
  font-size: 12.5px;
  line-height: 1.35;
  color: var(--text-primary);
  font-family: inherit;
  text-align: left;
  cursor: pointer;
  transition: background-color 90ms ease, color 90ms ease;
}

.fb-menu-opt:hover {
  background: var(--surface-hover);
}

.fb-menu-opt.is-active {
  background: var(--brand-soft);
  color: var(--brand-primary);
  font-weight: 600;
}

.fb-menu-opt.is-danger {
  color: #dc2626;
}

.fb-menu-opt.is-danger:hover {
  background: var(--status-danger-bg);
}

.fb-menu-sep {
  height: 1px;
  margin: 3px 4px;
  background: var(--border-subtle);
}

.batch-status-menu {
  min-width: 156px;
}

.batch-status-opt {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  width: 100%;
}

.batch-status-cur {
  margin-left: auto;
  padding-left: 12px;
  font-size: 11px;
  color: #94a3b8;
}

.qa-attach-btn {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  height: 28px;
  padding: 0 9px;
  border-radius: 6px;
  border: 1px solid var(--border-default);
  background: var(--surface-card);
  color: var(--text-secondary);
  font-size: 12px;
  font-family: inherit;
  cursor: pointer;
  white-space: nowrap;
}

.qa-attach-btn:hover:not(:disabled) {
  border-color: var(--brand-primary);
  color: var(--brand-primary);
  background: var(--brand-soft);
}

.qa-media-strip {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
  padding: 0 4px 2px;
}

.inline-rich-editor.is-drag-over {
  box-shadow: 0 0 0 2px var(--brand-primary);
  border-radius: 6px;
}

.inline-files-bar {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
  margin-top: 5px;
}

.inline-file-chip {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  max-width: 170px;
  height: 22px;
  padding: 0 3px;
  border-radius: 5px;
  border: 1px solid var(--border-subtle);
  background: var(--surface-card);
  font-size: 11px;
  color: var(--text-primary);
  cursor: pointer;
}

.inline-file-chip:hover {
  border-color: var(--brand-primary);
}

.inline-file-badge {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  height: 15px;
  min-width: 18px;
  padding: 0 3px;
  border-radius: 3px;
  border: 1px solid;
  font-size: 9px;
  font-weight: 700;
  flex-shrink: 0;
}

.inline-file-name {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.inline-file-del {
  width: 15px;
  height: 15px;
  border: none;
  border-radius: 999px;
  background: transparent;
  color: var(--text-muted);
  display: inline-grid;
  place-items: center;
  cursor: pointer;
  flex-shrink: 0;
}

.inline-file-del:hover {
  background: var(--status-danger-bg);
  color: #dc2626;
}

.note-attach-badge {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  margin-left: 2px;
  color: var(--status-purple-fg);
  font-family: var(--font-mono);
  font-size: 10px;
  flex-shrink: 0;
}
</style>

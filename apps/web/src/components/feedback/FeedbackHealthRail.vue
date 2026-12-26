<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import {
  ArrowDown,
  CopyDocument,
  Fold,
  Grid,
  List,
  MoreFilled,
  Plus,
  Refresh,
  Search,
  Star,
  StarFilled
} from '@element-plus/icons-vue'
import type { CustomerFeedbackBoardDTO, CustomerFeedbackBoardStatsDTO } from '@proj-manager/shared'

export type RailDrillTab = 'pending' | 'unlinked_confirmed' | 'active' | 'released'

const props = defineProps<{
  boards: CustomerFeedbackBoardDTO[]
  globalStats: CustomerFeedbackBoardStatsDTO
  loading: boolean
  selectedBoardId: number | null
  activeStatusTab: string
  width: number
  includeArchived: boolean
  canManageBoards: boolean
  canDeleteBoards: boolean
  canManageShare: boolean
  canViewArchivedBoards: boolean
  activeBoardMenuId: number | null
}>()

const emit = defineEmits<{
  (e: 'select-board', boardId: number | null): void
  (e: 'drill-metric', boardId: number | null, tab: RailDrillTab): void
  (e: 'copy-share', board: CustomerFeedbackBoardDTO): void
  (e: 'open-board-menu', event: MouseEvent, board: CustomerFeedbackBoardDTO): void
  (e: 'create-board'): void
  (e: 'refresh'): void
  (e: 'collapse'): void
  (e: 'update:includeArchived', val: boolean): void
  (e: 'update:width', val: number): void
}>()

const RAIL_MODE_KEY = 'pm_fb_rail_mode'
const PINNED_BOARDS_KEY = 'pm_fb_pinned_boards'
const OVERVIEW_COLLAPSED_KEY = 'pm_fb_overview_collapsed'

const railSearch = ref('')
const railFilter = ref<'all' | 'pending' | 'shared'>('all')
const railCardMode = ref<'health' | 'compact'>(
  localStorage.getItem(RAIL_MODE_KEY) === 'compact' ? 'compact' : 'health'
)
watch(railCardMode, (v) => localStorage.setItem(RAIL_MODE_KEY, v))

const overviewCollapsed = ref(localStorage.getItem(OVERVIEW_COLLAPSED_KEY) === '1')
watch(overviewCollapsed, (v) => localStorage.setItem(OVERVIEW_COLLAPSED_KEY, v ? '1' : '0'))

function loadPinnedIds(): number[] {
  try {
    const raw = localStorage.getItem(PINNED_BOARDS_KEY)
    if (!raw) return []
    const parsed = JSON.parse(raw)
    return Array.isArray(parsed) ? parsed.filter((id): id is number => Number.isInteger(id)) : []
  } catch {
    return []
  }
}

const pinnedBoardIds = ref<number[]>(loadPinnedIds())
const pinnedSet = computed(() => new Set(pinnedBoardIds.value))

watch(
  pinnedBoardIds,
  (ids) => {
    try {
      localStorage.setItem(PINNED_BOARDS_KEY, JSON.stringify(ids))
    } catch {
      // ignore storage quota errors
    }
  },
  { deep: true }
)

function togglePin(boardId: number) {
  if (pinnedSet.value.has(boardId)) {
    pinnedBoardIds.value = pinnedBoardIds.value.filter((id) => id !== boardId)
  } else {
    pinnedBoardIds.value = [boardId, ...pinnedBoardIds.value]
  }
}

const hasBoardMenuActions = computed(
  () => props.canManageBoards || props.canManageShare || props.canDeleteBoards
)

const pendingBoardCount = computed(() => props.boards.filter((b) => b.stats.pending > 0).length)
const sharedBoardCount = computed(() => props.boards.filter((b) => b.shareEnabled).length)

const filteredBoards = computed(() => {
  const kw = railSearch.value.trim().toLowerCase()
  return props.boards
    .filter((b) => {
      if (kw) {
        const hay = `${b.name} ${b.code} ${b.defaultProject?.name ?? ''}`.toLowerCase()
        if (!hay.includes(kw)) return false
      }
      if (railFilter.value === 'pending' && b.stats.pending === 0) return false
      if (railFilter.value === 'shared' && !b.shareEnabled) return false
      return true
    })
    .sort((a, b) => {
      if (a.isArchived !== b.isArchived) return a.isArchived ? 1 : -1
      const pinDiff = (pinnedSet.value.has(b.id) ? 1 : 0) - (pinnedSet.value.has(a.id) ? 1 : 0)
      if (pinDiff !== 0) return pinDiff
      return a.sortOrder - b.sortOrder
    })
})

function metricItems(stats: CustomerFeedbackBoardStatsDTO) {
  return [
    { key: 'pending' as const, label: '待确认', value: stats.pending, color: '#d97706' },
    { key: 'unlinked_confirmed' as const, label: '待排期', value: stats.confirmed, color: '#2563eb' },
    {
      key: 'active' as const,
      label: '推进中',
      value: stats.scheduled + stats.inProgress,
      color: '#0284c7'
    },
    { key: 'released' as const, label: '已上线', value: stats.released, color: '#15803d' }
  ]
}

// Drag-to-resize right edge
const isResizing = ref(false)
let resizeStartX = 0
let resizeStartWidth = 284

function handleResizeMove(event: MouseEvent) {
  if (!isResizing.value) return
  const next = Math.max(252, Math.min(368, Math.round(resizeStartWidth + (event.clientX - resizeStartX))))
  emit('update:width', next)
}

function stopResize() {
  if (!isResizing.value) return
  isResizing.value = false
  document.body.style.cursor = ''
  document.body.style.userSelect = ''
  window.removeEventListener('mousemove', handleResizeMove)
  window.removeEventListener('mouseup', stopResize)
}

function startResize(event: MouseEvent) {
  event.preventDefault()
  isResizing.value = true
  resizeStartX = event.clientX
  resizeStartWidth = props.width
  document.body.style.cursor = 'col-resize'
  document.body.style.userSelect = 'none'
  window.addEventListener('mousemove', handleResizeMove)
  window.addEventListener('mouseup', stopResize)
}

function resetWidth() {
  emit('update:width', 284)
}

onBeforeUnmount(() => {
  stopResize()
})
</script>

<template>
  <aside class="fb-health-rail" :style="{ width: `${width}px` }">
    <!-- Rail Header (Title + Controls + Collapse Fold Icon aligned with MainLayout) -->
    <div class="rail-header">
      <div class="rail-header-title-wrap">
        <span class="rail-header-title">客户产线</span>
        <span class="rail-header-count font-mono-code">{{ boards.length }}</span>
      </div>
      <div class="rail-header-actions">
        <div class="rail-mode-toggle" role="group" aria-label="客户栏密度模式">
          <button
            type="button"
            class="rail-mode-btn"
            :class="{ 'is-active': railCardMode === 'health' }"
            title="健康卡片模式"
            @click="railCardMode = 'health'"
          >
            <el-icon :size="12"><Grid /></el-icon>
          </button>
          <button
            type="button"
            class="rail-mode-btn"
            :class="{ 'is-active': railCardMode === 'compact' }"
            title="精简双行模式"
            @click="railCardMode = 'compact'"
          >
            <el-icon :size="12"><List /></el-icon>
          </button>
        </div>

        <el-tooltip content="刷新客户产线与统计" placement="top" :show-after="260">
          <button
            type="button"
            class="rail-head-icon-btn"
            aria-label="刷新客户产线"
            @click="emit('refresh')"
          >
            <el-icon :size="13" :class="{ 'is-spin': loading }"><Refresh /></el-icon>
          </button>
        </el-tooltip>

        <el-tooltip content="收起客户产线栏" placement="right" :show-after="220">
          <button
            type="button"
            class="rail-head-icon-btn"
            aria-label="收起客户产线栏"
            @click="emit('collapse')"
          >
            <el-icon :size="15"><Fold /></el-icon>
          </button>
        </el-tooltip>
      </div>
    </div>

    <!-- Fixed Top Dock -->
    <div class="rail-dock">
      <div class="rail-dock-top">
        <div class="rail-search-wrap">
          <el-icon :size="13" class="rail-search-ico"><Search /></el-icon>
          <input
            v-model="railSearch"
            type="text"
            class="rail-search-input"
            placeholder="搜索客户产线 / 编码..."
            @keydown.esc="railSearch = ''"
          />
          <button
            v-if="railSearch"
            type="button"
            class="rail-search-clear"
            title="清空搜索"
            @click="railSearch = ''"
          >
            ×
          </button>
        </div>
      </div>

      <!-- Quick Scope Filters -->
      <div class="rail-filter-pills">
        <button
          type="button"
          class="rf-pill"
          :class="{ 'is-active': railFilter === 'all' }"
          @click="railFilter = 'all'"
        >
          全部 <span class="font-mono-code">{{ boards.length }}</span>
        </button>
        <button
          type="button"
          class="rf-pill"
          :class="{ 'is-active': railFilter === 'pending' }"
          @click="railFilter = 'pending'"
        >
          有待确认 <span class="font-mono-code">{{ pendingBoardCount }}</span>
        </button>
        <button
          type="button"
          class="rf-pill"
          :class="{ 'is-active': railFilter === 'shared' }"
          @click="railFilter = 'shared'"
        >
          已共享 <span class="font-mono-code">{{ sharedBoardCount }}</span>
        </button>
      </div>

      <!-- Pinned Global Overview Summary Card (Collapsible) -->
      <div
        class="all-overview-card"
        :class="{ 'is-active': selectedBoardId === null, 'is-collapsed': overviewCollapsed }"
        @click="emit('select-board', null)"
      >
        <div class="all-overview-top">
          <div class="all-overview-id">
            <span class="rail-all-dot" />
            <span class="all-overview-name">全部客户总览</span>
          </div>
          <div class="all-overview-right">
            <span
              v-if="overviewCollapsed && globalStats.pending > 0"
              class="overview-pending-pill font-mono-code"
              :title="`全局待确认 ${globalStats.pending} 条`"
            >
              {{ globalStats.pending }}待
            </span>
            <span class="all-overview-stat font-mono-code">
              共 {{ globalStats.total }} ·
              <b class="text-emerald-700">{{ globalStats.resolutionRate }}%</b>
            </span>
            <button
              type="button"
              class="overview-fold-btn"
              :class="{ 'is-collapsed': overviewCollapsed }"
              :title="overviewCollapsed ? '展开总览指标' : '折叠总览指标'"
              :aria-expanded="!overviewCollapsed"
              @click.stop="overviewCollapsed = !overviewCollapsed"
            >
              <el-icon :size="12"><ArrowDown /></el-icon>
            </button>
          </div>
        </div>

        <div v-if="!overviewCollapsed" class="rh-metrics is-overview">
          <button
            v-for="m in metricItems(globalStats)"
            :key="m.key"
            type="button"
            class="rh-m-cell"
            :class="{ 'is-targeted': selectedBoardId === null && activeStatusTab === m.key }"
            :title="`直达全部客户 · ${m.label}`"
            @click.stop="emit('drill-metric', null, m.key)"
          >
            <div
              class="rh-m-val font-mono-code"
              :style="{ color: m.value > 0 ? m.color : '#cbd5e1' }"
            >
              {{ m.value }}
            </div>
            <div class="rh-m-lbl">{{ m.label }}</div>
          </button>
        </div>
      </div>
    </div>

    <!-- Scrollable Customer Health Cards -->
    <div class="rail-cards-scroll">
      <div v-if="loading && boards.length === 0" class="p-2">
        <el-skeleton :rows="6" animated />
      </div>

      <div v-else-if="filteredBoards.length === 0" class="rail-empty">
        <div class="text-xs text-slate-400">
          {{ boards.length === 0 ? '暂无客户反馈本' : '没有匹配的客户产线' }}
        </div>
        <el-button
          v-if="boards.length === 0 && canManageBoards"
          link
          type="primary"
          size="small"
          :icon="Plus"
          class="mt-1"
          @click="emit('create-board')"
        >
          新建客户反馈本
        </el-button>
      </div>

      <div
        v-for="b in filteredBoards"
        :key="b.id"
        class="rh-card"
        :class="{
          'is-active': selectedBoardId === b.id,
          'is-archived': b.isArchived,
          'is-compact': railCardMode === 'compact'
        }"
        @click="emit('select-board', b.id)"
      >
        <div class="rh-top">
          <div class="rh-id">
            <span class="rh-color-dot" :style="{ background: b.color }" />
            <span class="rh-name" :title="b.name">{{ b.name }}</span>
            <span class="rh-code font-mono-code">{{ b.code }}</span>
          </div>

          <div class="rh-top-actions" @click.stop>
            <span
              v-if="railCardMode === 'compact'"
              class="rh-compact-badge font-mono-code"
              :class="b.stats.pending > 0 ? 'is-warn' : 'is-muted'"
              :title="b.stats.pending > 0 ? `待确认 ${b.stats.pending} 条` : `共 ${b.stats.total} 条`"
            >
              {{ b.stats.pending > 0 ? b.stats.pending : b.stats.total }}
            </span>

            <button
              v-if="b.shareEnabled && railCardMode === 'health'"
              type="button"
              class="rh-share-chip"
              :title="b.sharePasscode ? '已开启对外分享 · 点击一键复制链接与访问码' : '已开启对外分享 · 点击一键复制链接'"
              @click="emit('copy-share', b)"
            >
              <el-icon :size="10"><CopyDocument /></el-icon>
              <span>共享</span>
            </button>

            <button
              type="button"
              class="rh-icon-act"
              :class="{ 'is-pinned': pinnedSet.has(b.id) }"
              :title="pinnedSet.has(b.id) ? '取消星标置顶' : '星标置顶常用客户'"
              @click="togglePin(b.id)"
            >
              <el-icon :size="12">
                <StarFilled v-if="pinnedSet.has(b.id)" />
                <Star v-else />
              </el-icon>
            </button>

            <button
              v-if="hasBoardMenuActions"
              type="button"
              data-picker-trigger
              class="rh-icon-act"
              :class="{ 'is-open': activeBoardMenuId === b.id }"
              title="产线设置 / 分享 / 归档"
              @click="emit('open-board-menu', $event, b)"
            >
              <el-icon :size="12"><MoreFilled /></el-icon>
            </button>
          </div>
        </div>

        <!-- 4-Column Direct Drill-Down Health Metrics (Card Mode) -->
        <div v-if="railCardMode === 'health'" class="rh-metrics">
          <button
            v-for="m in metricItems(b.stats)"
            :key="m.key"
            type="button"
            class="rh-m-cell"
            :class="{ 'is-targeted': selectedBoardId === b.id && activeStatusTab === m.key }"
            :title="`点击直达「${b.name} · ${m.label}」`"
            @click.stop="emit('drill-metric', b.id, m.key)"
          >
            <div
              class="rh-m-val font-mono-code"
              :style="{ color: m.value > 0 ? m.color : '#cbd5e1' }"
            >
              {{ m.value }}
            </div>
            <div class="rh-m-lbl">{{ m.label }}</div>
          </button>
        </div>

        <!-- Resolution Progress Bar -->
        <div class="rh-prog-row">
          <div class="rh-bar">
            <div
              class="rh-bar-fill"
              :style="{ width: `${b.stats.resolutionRate}%`, background: b.color }"
            />
          </div>
          <span class="rh-pct font-mono-code">{{ b.stats.resolutionRate }}%</span>
          <span
            v-if="railCardMode === 'compact' && b.shareEnabled"
            class="rh-share-dot"
            title="对外共享中"
          />
        </div>

        <!-- Footer Meta (Card Mode) -->
        <div v-if="railCardMode === 'health'" class="rh-foot">
          <span class="rh-foot-proj">
            <span v-if="b.isArchived" class="rh-arch-pill">已归档</span>
            {{ b.defaultProject?.name || '未绑定默认项目' }}
          </span>
          <span class="font-mono-code shrink-0">
            共 {{ b.stats.total }} 项 · {{ b.releaseCount }} 版本
          </span>
        </div>
      </div>
    </div>

    <!-- Subtle Bottom Footer -->
    <div v-if="canViewArchivedBoards || canManageBoards" class="rail-bottom-bar">
      <label v-if="canViewArchivedBoards" class="rail-arch-check">
        <input
          type="checkbox"
          :checked="includeArchived"
          @change="emit('update:includeArchived', ($event.target as HTMLInputElement).checked)"
        />
        <span>显示已归档</span>
      </label>
      <span v-else class="text-[11px] text-slate-400">共 {{ boards.length }} 条产线</span>

      <button
        v-if="canManageBoards"
        type="button"
        class="rail-new-link"
        @click="emit('create-board')"
      >
        <el-icon :size="11"><Plus /></el-icon>
        <span>新建客户本</span>
      </button>
    </div>

    <!-- Drag-to-Resize Handle -->
    <div
      class="rail-resizer"
      :class="{ 'is-dragging': isResizing }"
      title="拖动调整客户栏宽度（双击恢复默认）"
      @mousedown="startResize"
      @dblclick="resetWidth"
    />
  </aside>
</template>

<style scoped>
.fb-health-rail {
  flex-shrink: 0;
  background: var(--surface-hover);
  border-right: 1px solid var(--border-subtle);
  display: flex;
  flex-direction: column;
  overflow: hidden;
  position: relative;
}

.rail-header {
  padding: 10px 10px 6px 12px;
  background: var(--surface-card);
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex-shrink: 0;
}

.rail-header-title-wrap {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}

.rail-header-title {
  font-size: 13px;
  font-weight: 700;
  color: var(--text-primary);
  letter-spacing: -0.01em;
}

.rail-header-count {
  font-size: 11px;
  font-weight: 600;
  padding: 0 6px;
  line-height: 18px;
  border-radius: 999px;
  background: var(--surface-hover);
  color: var(--text-muted);
}

.rail-header-actions {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  flex-shrink: 0;
}

.rail-head-icon-btn {
  width: 26px;
  height: 26px;
  border: none;
  border-radius: 6px;
  background: transparent;
  color: var(--text-secondary);
  display: inline-grid;
  place-items: center;
  cursor: pointer;
  flex-shrink: 0;
  transition: background-color 120ms ease, color 120ms ease;
}

.rail-head-icon-btn:hover {
  background: var(--surface-track);
  color: var(--text-primary);
}

.rail-dock {
  padding: 4px 10px 9px;
  background: var(--surface-card);
  border-bottom: 1px solid var(--border-subtle);
  display: flex;
  flex-direction: column;
  gap: 8px;
  flex-shrink: 0;
}

.rail-dock-top {
  display: flex;
  align-items: center;
  gap: 5px;
}

.rail-search-wrap {
  position: relative;
  flex: 1;
  min-width: 0;
  display: flex;
  align-items: center;
}

.rail-search-ico {
  position: absolute;
  left: 8px;
  color: var(--text-muted);
  pointer-events: none;
}

.rail-search-input {
  width: 100%;
  height: 28px;
  padding: 0 22px 0 26px;
  border-radius: 7px;
  border: 1px solid var(--border-subtle);
  background: var(--surface-hover);
  color: var(--text-primary);
  font-size: 12px;
  font-family: inherit;
  outline: none;
  transition: border-color 120ms ease, background-color 120ms ease;
}

.rail-search-input:focus {
  background: var(--surface-card);
  border-color: var(--brand-primary);
  box-shadow: 0 0 0 2px oklch(0.6 0.2 250 / 0.14);
}

.rail-search-clear {
  position: absolute;
  right: 5px;
  width: 16px;
  height: 16px;
  border: none;
  border-radius: 999px;
  background: transparent;
  color: var(--text-muted);
  font-size: 13px;
  line-height: 1;
  display: grid;
  place-items: center;
  cursor: pointer;
}

.rail-search-clear:hover {
  background: var(--surface-hover);
  color: var(--text-primary);
}

.rail-mode-toggle {
  display: inline-flex;
  padding: 2px;
  border-radius: 6px;
  background: var(--surface-hover);
  border: 1px solid var(--border-subtle);
  flex-shrink: 0;
}

.rail-mode-btn {
  width: 23px;
  height: 22px;
  border: none;
  border-radius: 4px;
  background: transparent;
  color: var(--text-muted);
  display: grid;
  place-items: center;
  cursor: pointer;
  transition: all 120ms ease;
}

.rail-mode-btn.is-active {
  background: var(--surface-card);
  color: var(--brand-primary);
  box-shadow: 0 1px 2px rgba(15, 23, 42, 0.08);
}

.is-spin {
  animation: fb-spin 0.9s linear infinite;
}

@keyframes fb-spin {
  to {
    transform: rotate(360deg);
  }
}

.rail-filter-pills {
  display: flex;
  align-items: center;
  gap: 4px;
}

.rf-pill {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  height: 22px;
  padding: 0 8px;
  border-radius: 999px;
  border: 1px solid transparent;
  background: var(--surface-hover);
  color: var(--text-secondary);
  font-size: 11px;
  font-weight: 500;
  font-family: inherit;
  cursor: pointer;
  white-space: nowrap;
  transition: all 110ms ease;
}

.rf-pill:hover {
  color: var(--text-primary);
  background: var(--surface-track);
}

.rf-pill.is-active {
  background: var(--brand-soft);
  border-color: var(--status-info-border);
  color: var(--brand-primary);
  font-weight: 600;
}

/* Global Summary Card */
.all-overview-card {
  padding: 9px 10px 8px;
  border-radius: 9px;
  border: 1px solid var(--border-subtle);
  background: var(--surface-card);
  cursor: pointer;
  transition: all 130ms var(--ease-out-expo);
}

.all-overview-card.is-collapsed {
  padding: 7px 10px;
}

.all-overview-card:hover {
  border-color: var(--status-info-border);
}

.all-overview-card.is-active {
  border-color: var(--brand-primary);
  background: var(--brand-soft);
  box-shadow:
    0 0 0 1px oklch(0.54 0.21 258 / 0.14),
    0 4px 12px oklch(0.54 0.21 258 / 0.08);
}

.all-overview-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  margin-bottom: 6px;
}

.all-overview-card.is-collapsed .all-overview-top {
  margin-bottom: 0;
}

.all-overview-id {
  display: flex;
  align-items: center;
  gap: 7px;
  min-width: 0;
}

.all-overview-right {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  flex-shrink: 0;
}

.overview-pending-pill {
  font-size: 10px;
  font-weight: 700;
  padding: 0 5px;
  line-height: 16px;
  border-radius: 999px;
  background: var(--status-warning-bg);
  color: var(--status-warning-fg);
}

.overview-fold-btn {
  width: 20px;
  height: 20px;
  border: none;
  border-radius: 5px;
  background: transparent;
  color: var(--text-muted);
  display: grid;
  place-items: center;
  cursor: pointer;
  transition: background-color 120ms ease, color 120ms ease, transform 160ms var(--ease-out-expo);
}

.overview-fold-btn:hover {
  background: var(--surface-hover);
  color: var(--text-primary);
}

.overview-fold-btn.is-collapsed {
  transform: rotate(-90deg);
}

.rail-all-dot {
  width: 8px;
  height: 8px;
  border-radius: 2.5px;
  background: linear-gradient(135deg, #2563eb, #0d9488);
  flex-shrink: 0;
}

.all-overview-name {
  font-size: 12.5px;
  font-weight: 700;
  color: var(--text-primary);
}

.all-overview-card.is-active .all-overview-name {
  color: var(--brand-primary);
}

.all-overview-stat {
  font-size: 11px;
  color: var(--text-muted);
  white-space: nowrap;
}

/* Scrollable Health Cards */
.rail-cards-scroll {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  padding: 9px 10px 12px;
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.rail-empty {
  padding: 36px 12px;
  text-align: center;
}

.rh-card {
  background: var(--surface-card);
  border: 1px solid var(--border-subtle);
  border-radius: 10px;
  padding: 10px 11px 9px;
  cursor: pointer;
  position: relative;
  transition:
    border-color 130ms var(--ease-out-expo),
    box-shadow 130ms var(--ease-out-expo);
}

.rh-card:hover {
  border-color: #b7c8e6;
  box-shadow: 0 4px 12px rgba(15, 23, 42, 0.05);
}

.rh-card.is-active {
  border-color: var(--brand-primary);
  box-shadow:
    0 0 0 1px oklch(0.54 0.21 258 / 0.14),
    0 6px 16px oklch(0.54 0.21 258 / 0.09);
}

.rh-card.is-active::before {
  content: '';
  position: absolute;
  left: 0;
  top: 10px;
  bottom: 10px;
  width: 3px;
  border-radius: 0 3px 3px 0;
  background: var(--brand-primary);
}

.rh-card.is-archived {
  opacity: 0.65;
}

.rh-card.is-compact {
  padding: 8px 10px;
}

.rh-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  margin-bottom: 8px;
}

.rh-card.is-compact .rh-top {
  margin-bottom: 5px;
}

.rh-id {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
  flex: 1;
}

.rh-color-dot {
  width: 8px;
  height: 8px;
  border-radius: 999px;
  flex-shrink: 0;
}

.rh-name {
  font-size: 13px;
  font-weight: 700;
  color: var(--text-primary);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.rh-card.is-active .rh-name {
  color: var(--brand-primary);
}

.rh-code {
  font-size: 10px;
  font-weight: 600;
  padding: 0 5px;
  line-height: 16px;
  border-radius: 4px;
  background: var(--surface-hover);
  color: var(--text-muted);
  flex-shrink: 0;
}

.rh-top-actions {
  display: flex;
  align-items: center;
  gap: 2px;
  flex-shrink: 0;
}

.rh-compact-badge {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 18px;
  height: 17px;
  padding: 0 5px;
  border-radius: 999px;
  font-size: 10.5px;
  font-weight: 700;
  margin-right: 2px;
}

.rh-compact-badge.is-warn {
  background: var(--status-warning-bg);
  color: var(--status-warning-fg);
}

.rh-compact-badge.is-muted {
  background: var(--surface-hover);
  color: var(--text-muted);
}

.rh-share-chip {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  height: 20px;
  padding: 0 6px;
  border-radius: 5px;
  border: 1px solid var(--status-success-border);
  background: var(--status-success-bg);
  color: var(--status-success-fg);
  font-size: 10.5px;
  font-weight: 600;
  font-family: inherit;
  cursor: pointer;
  transition: background-color 110ms ease, border-color 110ms ease;
}

.rh-share-chip:hover {
  background: var(--status-success-bg);
  border-color: var(--status-success-border);
}

.rh-icon-act {
  width: 20px;
  height: 20px;
  border: none;
  border-radius: 5px;
  background: transparent;
  color: #94a3b8;
  display: grid;
  place-items: center;
  cursor: pointer;
  opacity: 0;
  transition: opacity 110ms ease, background-color 110ms ease, color 110ms ease;
}

.rh-card:hover .rh-icon-act,
.rh-icon-act.is-pinned,
.rh-icon-act.is-open {
  opacity: 1;
}

.rh-icon-act:hover {
  background: var(--surface-hover);
  color: var(--text-primary);
}

.rh-icon-act.is-pinned {
  color: #f59e0b;
}

/* 4-Column Health Metrics Strip */
.rh-metrics {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 4px;
  padding: 5px 4px;
  border-radius: 7px;
  background: var(--surface-subtle);
  border: 1px solid oklch(0.94 0.008 250);
  margin-bottom: 8px;
}

.rh-metrics.is-overview {
  margin-bottom: 0;
  padding: 4px 3px;
}

.rh-card.is-active .rh-metrics {
  background: var(--brand-soft);
  border-color: var(--status-info-border);
}

.rh-m-cell {
  border: 1px solid transparent;
  background: transparent;
  border-radius: 5px;
  padding: 2px 1px;
  text-align: center;
  font-family: inherit;
  cursor: pointer;
  transition:
    background-color 110ms ease,
    border-color 110ms ease,
    box-shadow 110ms ease;
}

.rh-m-cell:hover {
  background: var(--surface-card);
  border-color: var(--border-default);
  box-shadow: 0 1px 3px rgba(15, 23, 42, 0.06);
}

.rh-m-cell.is-targeted {
  background: var(--surface-card);
  border-color: var(--brand-primary);
  box-shadow: 0 0 0 1px oklch(0.54 0.21 258 / 0.16);
}

.rh-m-val {
  font-size: 13.5px;
  font-weight: 700;
  line-height: 1.25;
}

.rh-m-lbl {
  font-size: 10px;
  color: var(--text-muted);
  line-height: 1.25;
  margin-top: 1px;
  white-space: nowrap;
}

/* Progress Row */
.rh-prog-row {
  display: flex;
  align-items: center;
  gap: 7px;
  margin-bottom: 6px;
}

.rh-card.is-compact .rh-prog-row {
  margin-bottom: 0;
  padding-left: 14px;
}

.rh-bar {
  flex: 1;
  height: 4.5px;
  border-radius: 999px;
  background: var(--surface-track);
  overflow: hidden;
}

.rh-bar-fill {
  height: 100%;
  border-radius: 999px;
  transition: width 260ms var(--ease-out-expo);
}

.rh-pct {
  font-size: 11px;
  font-weight: 600;
  color: var(--text-secondary);
  flex-shrink: 0;
}

.rh-share-dot {
  width: 6px;
  height: 6px;
  border-radius: 999px;
  background: #16a34a;
  flex-shrink: 0;
}

/* Footer Meta inside Card */
.rh-foot {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  font-size: 10.5px;
  color: var(--text-muted);
  padding-top: 6px;
  border-top: 1px solid oklch(0.955 0.005 250);
}

.rh-foot-proj {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.rh-arch-pill {
  font-size: 9.5px;
  font-weight: 600;
  padding: 0 4px;
  border-radius: 4px;
  background: var(--status-warning-bg);
  color: var(--status-warning-fg);
  flex-shrink: 0;
}

/* Rail Bottom Footer */
.rail-bottom-bar {
  padding: 8px 11px;
  border-top: 1px solid var(--border-subtle);
  background: var(--surface-card);
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex-shrink: 0;
}

.rail-arch-check {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  font-size: 11.5px;
  color: var(--text-muted);
  cursor: pointer;
}

.rail-arch-check input {
  accent-color: var(--brand-primary);
}

.rail-new-link {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  border: none;
  background: transparent;
  color: var(--brand-primary);
  font-size: 11.5px;
  font-weight: 600;
  font-family: inherit;
  padding: 2px 5px;
  border-radius: 5px;
  cursor: pointer;
}

.rail-new-link:hover {
  background: var(--brand-soft);
}

/* Drag-to-resize right border */
.rail-resizer {
  position: absolute;
  top: 0;
  right: -3px;
  bottom: 0;
  width: 6px;
  cursor: col-resize;
  z-index: 15;
}

.rail-resizer::after {
  content: '';
  position: absolute;
  top: 0;
  bottom: 0;
  left: 2px;
  width: 2px;
  background: transparent;
  transition: background-color 140ms ease;
}

.rail-resizer:hover::after,
.rail-resizer.is-dragging::after {
  background: var(--brand-primary);
}
</style>

<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue'
import { ElMessage } from 'element-plus'
import { ArrowDown, ArrowRight } from '@element-plus/icons-vue'
import {
  canEditWorkItem,
  getStatusMeta,
  KANBAN_STATUS_ORDER,
  type WorkItemDTO,
  type WorkItemStatus
} from '@proj-manager/shared'
import { workItemApi } from '@/api'
import { useAuthStore } from '@/stores/auth'
import { useWorkspaceStore } from '@/stores/workspace'
import KanbanCard from './KanbanCard.vue'
import {
  buildKanbanColumns,
  buildKanbanSwimlanes,
  resolveKanbanColumnStatus,
  type KanbanGroupMode,
  type KanbanSortMode
} from './kanban-layout'

const props = withDefaults(
  defineProps<{
    items: WorkItemDTO[]
    loading?: boolean
    readonly?: boolean
    groupMode?: KanbanGroupMode
    sortMode?: KanbanSortMode
  }>(),
  {
    loading: false,
    readonly: false,
    groupMode: 'project',
    sortMode: 'urgency'
  }
)

const emit = defineEmits<{
  (e: 'item-updated', item: WorkItemDTO): void
  (e: 'open-detail', item: WorkItemDTO): void
  (e: 'update:all-collapsed', collapsed: boolean): void
  (e: 'update:has-groups', hasGroups: boolean): void
}>()

const auth = useAuthStore()
const workspace = useWorkspaceStore()
const boardRootRef = ref<HTMLElement | null>(null)

function canDragItem(item: WorkItemDTO) {
  return !props.readonly && canEditWorkItem(item, auth.user)
}

const draggingItem = ref<WorkItemDTO | null>(null)
const dragOverStatus = ref<WorkItemStatus | null>(null)
const dragOverCell = ref<{ projectId: number; status: WorkItemStatus } | null>(null)
const optimisticStatus = ref<Record<number, WorkItemStatus>>({})

const highlightedCardId = ref<number | null>(null)
let highlightTimer: ReturnType<typeof setTimeout> | null = null

function clearHighlight() {
  if (highlightTimer) {
    clearTimeout(highlightTimer)
    highlightTimer = null
  }
  highlightedCardId.value = null
}

function flashCard(itemId: number) {
  clearHighlight()
  highlightedCardId.value = itemId
  highlightTimer = setTimeout(() => {
    if (highlightedCardId.value === itemId) highlightedCardId.value = null
    highlightTimer = null
  }, 1600)

  nextTick(() => {
    const el = boardRootRef.value?.querySelector<HTMLElement>(
      `[data-kanban-card-id="${itemId}"]`
    )
    el?.scrollIntoView({ behavior: 'smooth', block: 'nearest', inline: 'nearest' })
  })
}

onBeforeUnmount(() => {
  clearHighlight()
})

function effectiveStatus(item: WorkItemDTO): WorkItemStatus {
  return optimisticStatus.value[item.id] ?? item.status
}

const columns = computed(() =>
  buildKanbanColumns(props.items, {
    projects: workspace.projects,
    sortMode: props.sortMode,
    getEffectiveStatus: effectiveStatus
  })
)

const swimlanes = computed(() =>
  buildKanbanSwimlanes(props.items, {
    projects: workspace.projects,
    sortMode: props.sortMode,
    getEffectiveStatus: effectiveStatus
  })
)

const statusHeaderSummary = computed(() =>
  KANBAN_STATUS_ORDER.map((status) => {
    const col = columns.value.find((c) => c.status === status)
    return {
      status,
      meta: getStatusMeta(status),
      totalCount: col?.totalCount ?? 0
    }
  })
)

// 分组折叠状态：列内按项目分组 & 横向项目泳道各自独立记忆
const collapsedProjectGroups = ref<Set<string>>(new Set())
const collapsedSwimlanes = ref<Set<number>>(new Set())

function isProjectGroupCollapsed(groupKey: string) {
  return collapsedProjectGroups.value.has(groupKey)
}

function toggleProjectGroup(groupKey: string) {
  const next = new Set(collapsedProjectGroups.value)
  if (next.has(groupKey)) next.delete(groupKey)
  else next.add(groupKey)
  collapsedProjectGroups.value = next
}

function isSwimlaneCollapsed(projectId: number) {
  return collapsedSwimlanes.value.has(projectId)
}

function toggleSwimlane(projectId: number) {
  const next = new Set(collapsedSwimlanes.value)
  if (next.has(projectId)) next.delete(projectId)
  else next.add(projectId)
  collapsedSwimlanes.value = next
}

function ensureTargetExpanded(projectId: number, targetStatus: WorkItemStatus) {
  const groupKey = `${targetStatus}-p-${projectId}`
  if (collapsedProjectGroups.value.has(groupKey)) {
    const next = new Set(collapsedProjectGroups.value)
    next.delete(groupKey)
    collapsedProjectGroups.value = next
  }
  if (collapsedSwimlanes.value.has(projectId)) {
    const next = new Set(collapsedSwimlanes.value)
    next.delete(projectId)
    collapsedSwimlanes.value = next
  }
}

const allProjectGroupKeys = computed(() =>
  columns.value.flatMap((col) => col.projectGroups.map((g) => g.key))
)

const allSwimlaneProjectIds = computed(() => swimlanes.value.map((lane) => lane.projectId))

const hasCollapsibleGroups = computed(() => {
  if (props.groupMode === 'project') return allProjectGroupKeys.value.length > 0
  if (props.groupMode === 'swimlane') return allSwimlaneProjectIds.value.length > 0
  return false
})

const allGroupsCollapsed = computed(() => {
  if (props.groupMode === 'project') {
    return (
      allProjectGroupKeys.value.length > 0 &&
      allProjectGroupKeys.value.every((key) => collapsedProjectGroups.value.has(key))
    )
  }
  if (props.groupMode === 'swimlane') {
    return (
      allSwimlaneProjectIds.value.length > 0 &&
      allSwimlaneProjectIds.value.every((id) => collapsedSwimlanes.value.has(id))
    )
  }
  return false
})

function toggleAllGroups() {
  if (props.groupMode === 'project') {
    collapsedProjectGroups.value = allGroupsCollapsed.value
      ? new Set()
      : new Set(allProjectGroupKeys.value)
  } else if (props.groupMode === 'swimlane') {
    collapsedSwimlanes.value = allGroupsCollapsed.value
      ? new Set()
      : new Set(allSwimlaneProjectIds.value)
  }
}

watch(
  allGroupsCollapsed,
  (val) => emit('update:all-collapsed', val),
  { immediate: true }
)

watch(
  hasCollapsibleGroups,
  (val) => emit('update:has-groups', val),
  { immediate: true }
)

defineExpose({
  toggleAllGroups,
  allGroupsCollapsed,
  hasCollapsibleGroups
})

function onDragStart(item: WorkItemDTO, event: DragEvent) {
  if (!canDragItem(item)) {
    event.preventDefault()
    return
  }
  draggingItem.value = item
  if (event.dataTransfer) {
    event.dataTransfer.effectAllowed = 'move'
    event.dataTransfer.setData('text/plain', String(item.id))
  }
}

function onDragEnd() {
  draggingItem.value = null
  dragOverStatus.value = null
  dragOverCell.value = null
}

function onColumnDragOver(colStatus: WorkItemStatus, event: DragEvent) {
  if (!draggingItem.value || !canDragItem(draggingItem.value)) return
  event.preventDefault()
  if (event.dataTransfer) event.dataTransfer.dropEffect = 'move'
  dragOverStatus.value = colStatus
}

function onColumnDragLeave(colStatus: WorkItemStatus, event: DragEvent) {
  const container = event.currentTarget as HTMLElement | null
  const nextTarget = event.relatedTarget as Node | null
  if (container && nextTarget && container.contains(nextTarget)) return
  if (dragOverStatus.value === colStatus) {
    dragOverStatus.value = null
  }
}

function canDropIntoSwimlaneCell(projectId: number, targetStatus: WorkItemStatus): boolean {
  const item = draggingItem.value
  if (!item || !canDragItem(item)) return false
  if (item.projectId !== projectId) return false
  return resolveKanbanColumnStatus(effectiveStatus(item)) !== targetStatus
}

function onSwimlaneDragOver(projectId: number, targetStatus: WorkItemStatus, event: DragEvent) {
  const item = draggingItem.value
  if (!item || !canDragItem(item)) return

  if (item.projectId !== projectId) {
    if (event.dataTransfer) event.dataTransfer.dropEffect = 'none'
    if (dragOverCell.value?.projectId === projectId && dragOverCell.value?.status === targetStatus) {
      dragOverCell.value = null
    }
    return
  }

  event.preventDefault()
  if (event.dataTransfer) event.dataTransfer.dropEffect = 'move'
  if (resolveKanbanColumnStatus(effectiveStatus(item)) !== targetStatus) {
    dragOverCell.value = { projectId, status: targetStatus }
  } else {
    dragOverCell.value = null
  }
}

function onSwimlaneDragLeave(projectId: number, targetStatus: WorkItemStatus, event: DragEvent) {
  const container = event.currentTarget as HTMLElement | null
  const nextTarget = event.relatedTarget as Node | null
  if (container && nextTarget && container.contains(nextTarget)) return
  if (dragOverCell.value?.projectId === projectId && dragOverCell.value?.status === targetStatus) {
    dragOverCell.value = null
  }
}

async function commitStatusDrop(item: WorkItemDTO, targetStatus: WorkItemStatus) {
  if (!canDragItem(item)) return
  if (resolveKanbanColumnStatus(effectiveStatus(item)) === targetStatus) return

  // 乐观更新 + 立即展开目标分组 + 落点卡片高亮定位
  optimisticStatus.value = { ...optimisticStatus.value, [item.id]: targetStatus }
  ensureTargetExpanded(item.projectId, targetStatus)
  flashCard(item.id)

  try {
    const updated = await workItemApi.update(item.id, { status: targetStatus })
    const next = { ...optimisticStatus.value }
    delete next[item.id]
    optimisticStatus.value = next
    emit('item-updated', updated)
    ElMessage.success(`已移至「${getStatusMeta(targetStatus).label}」`)
  } catch {
    const next = { ...optimisticStatus.value }
    delete next[item.id]
    optimisticStatus.value = next
    if (highlightedCardId.value === item.id) clearHighlight()
    // error toast handled by interceptor
  }
}

async function onColumnDrop(targetStatus: WorkItemStatus) {
  const item = draggingItem.value
  dragOverStatus.value = null
  draggingItem.value = null
  if (!item) return
  await commitStatusDrop(item, targetStatus)
}

async function onSwimlaneDrop(projectId: number, targetStatus: WorkItemStatus) {
  const item = draggingItem.value
  dragOverCell.value = null
  draggingItem.value = null
  if (!item || item.projectId !== projectId) return
  await commitStatusDrop(item, targetStatus)
}

function isSwimlaneCellDragOver(projectId: number, status: WorkItemStatus) {
  return dragOverCell.value?.projectId === projectId && dragOverCell.value?.status === status
}
</script>

<template>
  <div ref="boardRootRef" class="kanban-root">
    <div v-if="loading && items.length === 0" class="p-6">
      <el-skeleton :rows="6" animated />
    </div>

    <!-- 模式一 & 模式三：5 状态列（列内按项目分组 / 平铺） -->
    <div v-else-if="groupMode !== 'swimlane'" class="kanban-wrap">
      <div class="kanban-track">
        <section
          v-for="col in columns"
          :key="col.status"
          class="kanban-col"
          :class="{ 'is-drag-over': dragOverStatus === col.status }"
          :data-kanban-col="col.status"
          @dragover="onColumnDragOver(col.status, $event)"
          @dragleave="onColumnDragLeave(col.status, $event)"
          @drop.prevent="onColumnDrop(col.status)"
        >
          <header class="kanban-col-head">
            <div class="flex items-center gap-2 min-w-0">
              <span class="pm-pill-dot flex-shrink-0" :style="{ background: col.meta.dotColor }" />
              <span class="font-semibold text-sm text-slate-800 truncate">{{ col.meta.label }}</span>
              <span
                v-if="groupMode === 'project' && col.projectGroups.length > 0"
                class="kanban-col-sub font-mono-code"
              >
                {{ col.projectGroups.length }} 项目
              </span>
            </div>
            <span class="kanban-col-count font-mono-code">{{ col.totalCount }}</span>
          </header>

          <div class="kanban-col-body">
            <!-- 列内按项目分组 -->
            <template v-if="groupMode === 'project'">
              <section
                v-for="group in col.projectGroups"
                :key="group.key"
                class="kanban-project-group"
                :class="{ 'is-collapsed': isProjectGroupCollapsed(group.key) }"
                :data-project-group="group.key"
              >
                <button
                  type="button"
                  class="kanban-project-head"
                  :aria-expanded="!isProjectGroupCollapsed(group.key)"
                  @click="toggleProjectGroup(group.key)"
                >
                  <span class="kanban-project-head-left">
                    <el-icon :size="12" class="text-slate-400 flex-shrink-0">
                      <ArrowRight v-if="isProjectGroupCollapsed(group.key)" />
                      <ArrowDown v-else />
                    </el-icon>
                    <span
                      class="kanban-project-dot"
                      :style="{ background: group.projectColor }"
                    />
                    <span class="kanban-project-name" :title="group.projectName">
                      {{ group.projectName }}
                    </span>
                  </span>
                  <span class="kanban-project-head-right">
                    <span
                      v-if="group.overdueCount > 0"
                      class="kanban-overdue-chip font-mono-code"
                      :title="`本项目在此状态下有 ${group.overdueCount} 项已逾期`"
                    >
                      逾{{ group.overdueCount }}
                    </span>
                    <span class="kanban-project-count font-mono-code">
                      {{ group.items.length }}
                    </span>
                  </span>
                </button>

                <div v-if="!isProjectGroupCollapsed(group.key)" class="kanban-project-cards">
                  <KanbanCard
                    v-for="item in group.items"
                    :key="item.id"
                    :item="item"
                    :effective-status="effectiveStatus(item)"
                    grouped-by-project
                    :draggable="canDragItem(item)"
                    :is-dragging="draggingItem?.id === item.id"
                    :is-pending="Boolean(optimisticStatus[item.id])"
                    :is-highlighted="highlightedCardId === item.id"
                    @dragstart="onDragStart(item, $event)"
                    @dragend="onDragEnd"
                    @open-detail="emit('open-detail', item)"
                  />
                </div>
              </section>
            </template>

            <!-- 经典平铺模式 -->
            <template v-else>
              <KanbanCard
                v-for="item in col.flatItems"
                :key="item.id"
                :item="item"
                :effective-status="effectiveStatus(item)"
                :grouped-by-project="false"
                :draggable="canDragItem(item)"
                :is-dragging="draggingItem?.id === item.id"
                :is-pending="Boolean(optimisticStatus[item.id])"
                :is-highlighted="highlightedCardId === item.id"
                @dragstart="onDragStart(item, $event)"
                @dragend="onDragEnd"
                @open-detail="emit('open-detail', item)"
              />
            </template>

            <div v-if="col.totalCount === 0" class="kanban-empty">
              {{ readonly ? '暂无需求' : '拖拽卡片到此列' }}
            </div>
          </div>
        </section>
      </div>
    </div>

    <!-- 模式二：横向项目泳道（项目为行 × 5 状态为列） -->
    <div v-else class="swimlane-wrap">
      <div v-if="swimlanes.length === 0" class="swimlane-empty-state">
        当前筛选条件下暂无需求
      </div>

      <div v-else class="swimlane-board">
        <!-- 吸顶 5 状态列头 -->
        <div class="swimlane-col-headers">
          <div
            v-for="col in statusHeaderSummary"
            :key="col.status"
            class="swimlane-col-header"
          >
            <div class="flex items-center gap-2 min-w-0">
              <span class="pm-pill-dot flex-shrink-0" :style="{ background: col.meta.dotColor }" />
              <span class="font-semibold text-sm text-slate-800 truncate">{{ col.meta.label }}</span>
            </div>
            <span class="kanban-col-count font-mono-code">{{ col.totalCount }}</span>
          </div>
        </div>

        <!-- 项目泳道列表 -->
        <section
          v-for="lane in swimlanes"
          :key="lane.key"
          class="swimlane-section"
          :class="{
            'is-collapsed': isSwimlaneCollapsed(lane.projectId),
            'is-drag-source': draggingItem?.projectId === lane.projectId,
            'is-drag-dimmed': Boolean(draggingItem && draggingItem.projectId !== lane.projectId)
          }"
          :data-swimlane-project="lane.projectId"
        >
          <button
            type="button"
            class="swimlane-head"
            :aria-expanded="!isSwimlaneCollapsed(lane.projectId)"
            @click="toggleSwimlane(lane.projectId)"
          >
            <div class="swimlane-head-left">
              <el-icon :size="13" class="text-slate-400 flex-shrink-0">
                <ArrowRight v-if="isSwimlaneCollapsed(lane.projectId)" />
                <ArrowDown v-else />
              </el-icon>
              <span
                class="swimlane-accent"
                :style="{ background: lane.projectColor }"
              />
              <span class="swimlane-title" :title="lane.projectName">
                {{ lane.projectName }}
              </span>
              <span class="swimlane-stat font-mono-code">
                共 {{ lane.total }} 项 · 已上线 {{ lane.released }} ({{ lane.rate }}%)
              </span>

              <span
                class="swimlane-progress"
                :title="`已上线 ${lane.released} · 待上线 ${lane.pendingRelease} · 进行中 ${lane.inProgress} · 待办 ${lane.notStarted}`"
              >
                <span
                  v-if="lane.released > 0"
                  class="swimlane-progress-seg"
                  :style="{ flexGrow: lane.released, background: '#16a34a' }"
                />
                <span
                  v-if="lane.pendingRelease > 0"
                  class="swimlane-progress-seg"
                  :style="{ flexGrow: lane.pendingRelease, background: '#d97706' }"
                />
                <span
                  v-if="lane.inProgress > 0"
                  class="swimlane-progress-seg"
                  :style="{ flexGrow: lane.inProgress, background: '#2563eb' }"
                />
                <span
                  v-if="lane.notStarted > 0"
                  class="swimlane-progress-seg"
                  :style="{ flexGrow: lane.notStarted, background: '#cbd5e1' }"
                />
              </span>

              <span
                v-if="lane.overdueCount > 0"
                class="kanban-overdue-chip font-mono-code"
                :title="`本项目有 ${lane.overdueCount} 项已逾期`"
              >
                逾期 {{ lane.overdueCount }}
              </span>
            </div>

            <div class="swimlane-head-right">
              <template v-for="col in statusHeaderSummary" :key="col.status">
                <span
                  v-if="lane.columns[col.status].length > 0"
                  class="swimlane-mini-pill"
                  :style="{
                    color: col.meta.color,
                    backgroundColor: col.meta.bgColor,
                    borderColor: col.meta.borderColor
                  }"
                >
                  {{ col.meta.label }}
                  <b class="font-mono-code">{{ lane.columns[col.status].length }}</b>
                </span>
              </template>
            </div>
          </button>

          <div v-if="!isSwimlaneCollapsed(lane.projectId)" class="swimlane-grid">
            <div
              v-for="col in statusHeaderSummary"
              :key="col.status"
              class="swimlane-cell"
              :class="{
                'is-drag-over': isSwimlaneCellDragOver(lane.projectId, col.status),
                'is-drop-ready': canDropIntoSwimlaneCell(lane.projectId, col.status)
              }"
              :data-swimlane-cell="`${lane.projectId}-${col.status}`"
              @dragover="onSwimlaneDragOver(lane.projectId, col.status, $event)"
              @dragleave="onSwimlaneDragLeave(lane.projectId, col.status, $event)"
              @drop.prevent="onSwimlaneDrop(lane.projectId, col.status)"
            >
              <KanbanCard
                v-for="item in lane.columns[col.status]"
                :key="item.id"
                :item="item"
                :effective-status="effectiveStatus(item)"
                grouped-by-project
                :draggable="canDragItem(item)"
                :is-dragging="draggingItem?.id === item.id"
                :is-pending="Boolean(optimisticStatus[item.id])"
                :is-highlighted="highlightedCardId === item.id"
                @dragstart="onDragStart(item, $event)"
                @dragend="onDragEnd"
                @open-detail="emit('open-detail', item)"
              />

              <div
                v-if="lane.columns[col.status].length === 0 && canDropIntoSwimlaneCell(lane.projectId, col.status)"
                class="swimlane-drop-hint"
              >
                拖至「{{ col.meta.label }}」
              </div>
            </div>
          </div>
        </section>
      </div>
    </div>
  </div>
</template>

<style scoped>
.kanban-root {
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
  overflow: hidden;
}

/* ==================== 列视图（列内按项目分组 & 平铺） ==================== */
.kanban-wrap {
  flex: 1;
  min-height: 0;
  overflow-x: auto;
  overflow-y: hidden;
}

.kanban-track {
  display: grid;
  grid-template-columns: repeat(5, minmax(0, 1fr));
  gap: 10px;
  height: 100%;
  min-width: 1180px;
  width: 100%;
  padding-bottom: 4px;
}

.kanban-col {
  min-width: 0;
  height: 100%;
  display: flex;
  flex-direction: column;
  background: oklch(0.968 0.006 250);
  border: 1px solid var(--border-subtle);
  border-radius: 12px;
  overflow: hidden;
  transition:
    border-color 140ms var(--ease-out-expo),
    background-color 140ms var(--ease-out-expo);
}

.kanban-col.is-drag-over {
  border-color: var(--brand-primary);
  background: var(--brand-soft);
}

.kanban-col-head {
  padding: 10px 12px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  border-bottom: 1px solid var(--border-subtle);
  flex-shrink: 0;
}

.kanban-col-sub {
  font-size: 11px;
  color: var(--text-muted);
  white-space: nowrap;
}

.kanban-col-count {
  font-size: 12px;
  padding: 1px 8px;
  border-radius: 999px;
  background: #ffffff;
  color: var(--text-secondary);
  border: 1px solid var(--border-subtle);
  flex-shrink: 0;
}

.kanban-col-body {
  flex: 1;
  overflow-y: auto;
  padding: 9px;
  display: flex;
  flex-direction: column;
  gap: 8px;
}

/* 列内项目分组块 */
.kanban-project-group {
  min-width: 0;
  display: flex;
  flex-direction: column;
  border: 1px solid oklch(0.925 0.007 250);
  border-radius: 10px;
  background: oklch(0.985 0.004 250);
  padding: 6px;
  gap: 6px;
  transition: border-color 140ms var(--ease-out-expo);
}

.kanban-project-group.is-collapsed {
  padding-bottom: 5px;
  gap: 0;
}

.kanban-project-head {
  position: sticky;
  top: -1px;
  z-index: 2;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  width: 100%;
  padding: 3px 4px;
  border: 0;
  border-radius: 6px;
  background: oklch(0.985 0.004 250 / 0.96);
  backdrop-filter: blur(4px);
  cursor: pointer;
  text-align: left;
  font-family: inherit;
  transition: background-color 120ms var(--ease-out-expo);
}

.kanban-project-head:hover {
  background: oklch(0.955 0.009 250);
}

.kanban-project-head-left {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}

.kanban-project-dot {
  width: 8px;
  height: 8px;
  border-radius: 999px;
  flex-shrink: 0;
}

.kanban-project-name {
  font-size: 12px;
  font-weight: 600;
  color: var(--text-primary);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.kanban-project-head-right {
  display: flex;
  align-items: center;
  gap: 5px;
  flex-shrink: 0;
}

.kanban-project-count {
  font-size: 11px;
  font-weight: 600;
  padding: 0 6px;
  line-height: 18px;
  border-radius: 999px;
  background: #ffffff;
  color: var(--text-secondary);
  border: 1px solid var(--border-subtle);
}

.kanban-project-cards {
  display: flex;
  flex-direction: column;
  gap: 7px;
}

.kanban-overdue-chip {
  font-size: 10.5px;
  font-weight: 600;
  padding: 0 5px;
  line-height: 17px;
  border-radius: 999px;
  background: var(--status-danger-bg);
  color: var(--status-danger-fg);
  border: 1px solid var(--status-danger-border);
  white-space: nowrap;
}

.kanban-empty {
  border: 1px dashed var(--border-default);
  border-radius: 8px;
  padding: 20px 12px;
  text-align: center;
  font-size: 12px;
  color: var(--text-muted);
}

/* ==================== 横向项目泳道视图 ==================== */
.swimlane-wrap {
  flex: 1;
  min-height: 0;
  overflow: auto;
  padding-bottom: 10px;
}

.swimlane-empty-state {
  padding: 48px 16px;
  text-align: center;
  font-size: 13px;
  color: var(--text-muted);
  background: var(--surface-card);
  border: 1px solid var(--border-subtle);
  border-radius: 12px;
}

.swimlane-board {
  display: flex;
  flex-direction: column;
  gap: 10px;
  min-width: 1180px;
  width: 100%;
}

.swimlane-col-headers {
  position: sticky;
  top: 0;
  z-index: 10;
  display: grid;
  grid-template-columns: repeat(5, minmax(0, 1fr));
  gap: 10px;
  padding: 2px 11px 4px;
  background: var(--surface-canvas);
}

.swimlane-col-header {
  min-width: 0;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 8px 12px;
  background: oklch(0.968 0.006 250);
  border: 1px solid var(--border-subtle);
  border-radius: 10px;
}

.swimlane-section {
  background: var(--surface-card);
  border: 1px solid var(--border-subtle);
  border-radius: 12px;
  overflow: clip;
  transition:
    opacity 140ms var(--ease-out-expo),
    border-color 140ms var(--ease-out-expo),
    box-shadow 140ms var(--ease-out-expo);
}

.swimlane-section.is-drag-source {
  border-color: oklch(0.72 0.1 255);
  box-shadow: 0 4px 14px oklch(0.5 0.15 255 / 0.08);
}

.swimlane-section.is-drag-dimmed {
  opacity: 0.56;
}

.swimlane-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 14px;
  width: 100%;
  padding: 9px 12px;
  border: 0;
  border-bottom: 1px solid var(--border-subtle);
  background: oklch(0.982 0.005 250);
  cursor: pointer;
  text-align: left;
  font-family: inherit;
  transition: background-color 120ms var(--ease-out-expo);
}

.swimlane-section.is-collapsed .swimlane-head {
  border-bottom-color: transparent;
}

.swimlane-head:hover {
  background: oklch(0.965 0.009 250);
}

.swimlane-head-left {
  position: sticky;
  left: 12px;
  z-index: 1;
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
  flex-wrap: wrap;
  padding-right: 12px;
  background: inherit;
}

.swimlane-accent {
  width: 4px;
  height: 15px;
  border-radius: 999px;
  flex-shrink: 0;
}

.swimlane-title {
  font-size: 13px;
  font-weight: 700;
  color: var(--text-primary);
  white-space: nowrap;
}

.swimlane-stat {
  font-size: 11.5px;
  color: var(--text-muted);
  white-space: nowrap;
}

.swimlane-progress {
  display: inline-flex;
  width: 96px;
  height: 6px;
  border-radius: 999px;
  overflow: hidden;
  background: oklch(0.93 0.008 250);
  flex-shrink: 0;
}

.swimlane-progress-seg {
  height: 100%;
  flex-basis: 0;
}

.swimlane-head-right {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
  justify-content: flex-end;
}

.swimlane-mini-pill {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 1px 7px;
  border-radius: 999px;
  border: 1px solid transparent;
  font-size: 11px;
  line-height: 1.45;
  white-space: nowrap;
}

.swimlane-grid {
  display: grid;
  grid-template-columns: repeat(5, minmax(0, 1fr));
  gap: 10px;
  padding: 10px;
  background: oklch(0.976 0.005 250);
}

.swimlane-cell {
  min-width: 0;
  min-height: 56px;
  max-height: 440px;
  overflow-y: auto;
  padding: 6px;
  border-radius: 9px;
  border: 1px solid transparent;
  background: oklch(0.958 0.006 250 / 0.55);
  display: flex;
  flex-direction: column;
  gap: 7px;
  transition:
    border-color 140ms var(--ease-out-expo),
    background-color 140ms var(--ease-out-expo);
}

.swimlane-cell.is-drop-ready {
  border-color: oklch(0.84 0.05 255);
  border-style: dashed;
  background: oklch(0.975 0.015 255 / 0.65);
}

.swimlane-cell.is-drag-over {
  border-color: var(--brand-primary);
  border-style: solid;
  background: var(--brand-soft);
}

.swimlane-drop-hint {
  flex: 1;
  min-height: 40px;
  display: grid;
  place-items: center;
  font-size: 11.5px;
  color: var(--brand-primary);
  opacity: 0.85;
}
</style>

<script setup lang="ts">
import { computed, ref } from 'vue'
import {
  Clock,
  Collection,
  Fold,
  Folder,
  Refresh,
  Search,
  StarFilled
} from '@element-plus/icons-vue'
import type { YunxiaoPipelineGroupDTO } from '@proj-manager/shared'

export type DeployScopeKey = 'recent' | 'pinned' | 'all' | number

const props = defineProps<{
  groups: YunxiaoPipelineGroupDTO[]
  loading: boolean
  error: string
  selectedScope: DeployScopeKey
  recentCount: number | null
  runningCount: number
  pinnedCount: number
  allCount: number | null
}>()

const emit = defineEmits<{
  (e: 'select', scope: DeployScopeKey): void
  (e: 'refresh'): void
  (e: 'collapse'): void
}>()

const groupSearch = ref('')

const GROUP_PALETTES = [
  { bg: 'var(--status-info-bg)', color: 'var(--status-info-fg)', border: 'var(--status-info-border)' },
  { bg: 'var(--status-teal-bg)', color: 'var(--status-teal-fg)', border: 'var(--status-teal-border)' },
  { bg: 'var(--status-purple-bg)', color: 'var(--status-purple-fg)', border: 'var(--status-purple-border)' },
  { bg: 'var(--status-warning-bg)', color: 'var(--status-warning-fg)', border: 'var(--status-warning-border)' },
  { bg: 'var(--status-success-bg)', color: 'var(--status-success-fg)', border: 'var(--status-success-border)' },
  { bg: 'var(--status-pink-bg)', color: 'var(--status-pink-fg)', border: 'var(--status-pink-border)' },
  { bg: 'var(--status-danger-bg)', color: 'var(--status-danger-fg)', border: 'var(--status-danger-border)' },
  { bg: 'var(--brand-soft)', color: 'var(--brand-primary)', border: 'var(--surface-sidebar-active-border)' }
] as const

function getGroupBadgeStyle(name: string) {
  let hash = 0
  for (let i = 0; i < name.length; i++) {
    hash = (hash * 31 + name.charCodeAt(i)) >>> 0
  }
  return GROUP_PALETTES[hash % GROUP_PALETTES.length]
}

function getGroupInitial(name: string) {
  const cleaned = name.trim()
  return cleaned ? cleaned.slice(0, 1).toUpperCase() : 'P'
}

const filteredGroups = computed(() => {
  const kw = groupSearch.value.trim().toLowerCase()
  if (!kw) return props.groups
  return props.groups.filter((g) => g.name.toLowerCase().includes(kw) || String(g.id).includes(kw))
})

function resetSearch() {
  groupSearch.value = ''
}

defineExpose({ resetSearch })
</script>

<template>
  <aside class="group-rail">
    <div class="rail-header">
      <div class="rail-header-title-wrap">
        <span class="rail-header-title">流水线分组</span>
        <span class="rail-header-count font-mono-code">{{ groups.length }}</span>
      </div>
      <div class="rail-header-actions">
        <el-tooltip content="强制刷新流水线组" placement="top" :show-after="260">
          <button
            type="button"
            class="rail-icon-btn"
            aria-label="刷新流水线组"
            @click="emit('refresh')"
          >
            <el-icon :size="13" :class="{ 'is-spin': loading }"><Refresh /></el-icon>
          </button>
        </el-tooltip>

        <el-tooltip content="收起流水线分组栏" placement="right" :show-after="220">
          <button
            type="button"
            class="rail-icon-btn"
            aria-label="收起流水线分组栏"
            @click="emit('collapse')"
          >
            <el-icon :size="15"><Fold /></el-icon>
          </button>
        </el-tooltip>
      </div>
    </div>

    <div class="rail-search-wrap">
      <div class="rail-search-box">
        <el-icon :size="14" class="rail-search-icon"><Search /></el-icon>
        <input
          v-model="groupSearch"
          type="text"
          class="rail-search-input"
          placeholder="快速定位流水线组..."
          @keydown.esc="groupSearch = ''"
        />
        <button
          v-if="groupSearch"
          type="button"
          class="rail-search-clear"
          title="清除"
          @click="groupSearch = ''"
        >
          ×
        </button>
      </div>
    </div>

    <div class="rail-section-quick">
      <button
        type="button"
        class="rail-row"
        :class="{ 'is-active': selectedScope === 'recent' }"
        @click="emit('select', 'recent')"
      >
        <span class="rail-quick-icon is-recent">
          <el-icon :size="14"><Clock /></el-icon>
        </span>
        <span class="rail-row-title">最近执行</span>
        <span v-if="runningCount > 0" class="rail-running-dot" title="有流水线正在运行" />
        <span v-if="recentCount !== null" class="rail-badge">{{ recentCount }}</span>
      </button>

      <button
        type="button"
        class="rail-row"
        :class="{ 'is-active': selectedScope === 'pinned' }"
        @click="emit('select', 'pinned')"
      >
        <span class="rail-quick-icon is-pinned">
          <el-icon :size="14"><StarFilled /></el-icon>
        </span>
        <span class="rail-row-title">常用置顶</span>
        <span v-if="pinnedCount > 0" class="rail-badge">{{ pinnedCount }}</span>
      </button>

      <button
        type="button"
        class="rail-row"
        :class="{ 'is-active': selectedScope === 'all' }"
        @click="emit('select', 'all')"
      >
        <span class="rail-overview-icon">
          <el-icon :size="14"><Collection /></el-icon>
        </span>
        <span class="rail-row-title">全部流水线</span>
        <span v-if="allCount !== null" class="rail-badge">{{ allCount }}</span>
      </button>

      <button
        type="button"
        class="rail-row"
        :class="{ 'is-active': selectedScope === 0 }"
        @click="emit('select', 0)"
      >
        <span class="rail-sub-icon">
          <el-icon :size="14"><Folder /></el-icon>
        </span>
        <span class="rail-row-title">未分组</span>
      </button>
    </div>

    <div class="rail-section-head">
      <span class="rail-section-title">分组列表</span>
    </div>

    <div v-loading="loading && groups.length === 0" class="rail-tree-scroll">
      <div v-if="error" class="group-err-box">
        <div>{{ error }}</div>
      </div>

      <div v-else-if="!loading && filteredGroups.length === 0" class="rail-empty">
        {{ groupSearch ? '没有匹配的流水线组' : '暂无可见的流水线组' }}
      </div>

      <button
        v-for="g in filteredGroups"
        :key="g.id"
        type="button"
        class="rail-row"
        :class="{ 'is-active': selectedScope === g.id }"
        :title="g.derived ? `根据可见流水线名称生成，云效分组 #${g.id}` : `${g.name} · #${g.id}`"
        @click="emit('select', g.id)"
      >
        <span
          class="group-avatar"
          :style="{
            background: getGroupBadgeStyle(g.name).bg,
            color: getGroupBadgeStyle(g.name).color,
            borderColor: getGroupBadgeStyle(g.name).border
          }"
        >
          {{ getGroupInitial(g.name) }}
        </span>
        <span class="rail-row-title">{{ g.name }}</span>
        <span class="rail-badge">{{ g.pipelineCount }}</span>
      </button>
    </div>
  </aside>
</template>

<style scoped>
.group-rail {
  width: 268px;
  flex-shrink: 0;
  border-right: 1px solid var(--border-subtle);
  background: var(--surface-card);
  display: flex;
  flex-direction: column;
  min-height: 0;
}

.rail-header {
  height: 44px;
  padding: 0 12px 0 16px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  border-bottom: 1px solid var(--border-subtle);
  flex-shrink: 0;
}

.rail-header-title-wrap {
  display: flex;
  align-items: center;
  gap: 7px;
  min-width: 0;
}

.rail-header-title {
  font-size: 13px;
  font-weight: 600;
  color: var(--text-primary);
}

.rail-header-count {
  font-size: 11px;
  padding: 1px 6px;
  border-radius: 999px;
  background: var(--surface-track);
  color: var(--text-muted);
}

.rail-header-actions {
  display: flex;
  align-items: center;
  gap: 4px;
}

.rail-icon-btn {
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

.rail-icon-btn:hover {
  background: var(--surface-hover);
  color: var(--text-primary);
}

.rail-search-wrap {
  padding: 10px 12px 8px;
  flex-shrink: 0;
}

.rail-search-box {
  display: flex;
  align-items: center;
  gap: 6px;
  height: 32px;
  padding: 0 9px;
  border-radius: 8px;
  border: 1px solid var(--border-subtle);
  background: var(--surface-subtle);
  transition: border-color 120ms ease, background-color 120ms ease;
}

.rail-search-box:focus-within {
  border-color: var(--brand-primary);
  background: var(--surface-card);
}

.rail-search-icon {
  color: var(--text-muted);
  flex-shrink: 0;
}

.rail-search-input {
  flex: 1;
  min-width: 0;
  border: none;
  outline: none;
  background: transparent;
  font-size: 12.5px;
  color: var(--text-primary);
  font-family: inherit;
}

.rail-search-input::placeholder {
  color: var(--text-muted);
}

.rail-search-clear {
  border: none;
  background: transparent;
  color: var(--text-muted);
  font-size: 15px;
  line-height: 1;
  cursor: pointer;
  padding: 0 2px;
}

.rail-search-clear:hover {
  color: var(--text-primary);
}

.rail-section-quick {
  padding: 0 10px 8px;
  display: flex;
  flex-direction: column;
  gap: 2px;
  border-bottom: 1px solid var(--border-subtle);
  flex-shrink: 0;
}

.rail-section-head {
  padding: 9px 16px 5px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-shrink: 0;
}

.rail-section-title {
  font-size: 11px;
  font-weight: 600;
  color: var(--text-muted);
  letter-spacing: 0.04em;
}

.rail-tree-scroll {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  padding: 2px 10px 14px;
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.rail-row {
  position: relative;
  width: 100%;
  min-height: 36px;
  padding: 6px 10px;
  border: none;
  border-radius: 8px;
  background: transparent;
  color: var(--text-secondary);
  font-size: 13px;
  font-weight: 500;
  display: flex;
  align-items: center;
  gap: 8px;
  cursor: pointer;
  text-align: left;
  transition:
    background-color 120ms var(--ease-out-expo),
    color 120ms var(--ease-out-expo);
}

.rail-row:hover {
  background: var(--surface-hover);
  color: var(--text-primary);
}

.rail-row.is-active {
  background: var(--brand-soft);
  color: var(--brand-primary);
  font-weight: 600;
}

.rail-row.is-active::before {
  content: '';
  position: absolute;
  left: 0;
  top: 7px;
  bottom: 7px;
  width: 3px;
  border-radius: 0 3px 3px 0;
  background: var(--brand-primary);
}

.rail-quick-icon,
.rail-overview-icon {
  width: 22px;
  height: 22px;
  border-radius: 6px;
  background: var(--surface-track);
  color: var(--text-secondary);
  display: grid;
  place-items: center;
  flex-shrink: 0;
}

.rail-quick-icon.is-recent {
  background: var(--status-info-bg);
  color: var(--status-info-fg);
}

.rail-quick-icon.is-pinned {
  background: var(--status-warning-bg);
  color: var(--status-warning-fg);
}

.rail-row.is-active .rail-quick-icon,
.rail-row.is-active .rail-overview-icon {
  background: var(--brand-primary);
  color: #ffffff;
}

.rail-running-dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: #2563eb;
  flex-shrink: 0;
  animation: rail-pulse 1.4s ease-in-out infinite;
}

@keyframes rail-pulse {
  0%,
  100% {
    opacity: 1;
    transform: scale(1);
  }
  50% {
    opacity: 0.4;
    transform: scale(1.25);
  }
}

.group-avatar {
  width: 22px;
  height: 22px;
  border-radius: 6px;
  border: 1px solid transparent;
  font-size: 11.5px;
  font-weight: 700;
  display: grid;
  place-items: center;
  flex-shrink: 0;
}

.rail-sub-icon {
  width: 22px;
  height: 22px;
  display: grid;
  place-items: center;
  color: var(--text-muted);
  flex-shrink: 0;
}

.rail-row.is-active .rail-sub-icon {
  color: var(--brand-primary);
}

.rail-row-title {
  flex: 1;
  min-width: 0;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.rail-badge {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 20px;
  height: 18px;
  padding: 0 6px;
  border-radius: 999px;
  background: var(--surface-track);
  color: var(--text-muted);
  font-size: 11px;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
  flex-shrink: 0;
}

.rail-row.is-active .rail-badge {
  background: var(--surface-card);
  color: var(--brand-primary);
}

.rail-empty {
  padding: 28px 12px;
  text-align: center;
  font-size: 12.5px;
  color: var(--text-muted);
}

.group-err-box {
  margin: 4px;
  padding: 8px 10px;
  border-radius: 8px;
  background: var(--status-warning-bg);
  border: 1px solid var(--status-warning-border);
  color: var(--status-warning-fg);
  font-size: 12px;
  line-height: 1.5;
}

.is-spin {
  animation: spin 0.9s linear infinite;
}

@keyframes spin {
  to {
    transform: rotate(360deg);
  }
}
</style>

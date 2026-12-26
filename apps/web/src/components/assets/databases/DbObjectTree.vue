<script setup lang="ts">
import { computed, ref } from 'vue'
import { Download, Grid, Promotion, Refresh, Search, View } from '@element-plus/icons-vue'
import type { DatabaseSchemaInfoDTO, DatabaseTableInfoDTO } from '@proj-manager/shared'
import { useAuthStore } from '@/stores/auth'

const props = defineProps<{
  canExport: boolean
  schemas: DatabaseSchemaInfoDTO[]
  activeSchema: string
  tables: DatabaseTableInfoDTO[]
  selectedTable: string | null
  loadingSchemas: boolean
  loadingTables: boolean
  exportingDict: boolean
}>()

const emit = defineEmits<{
  'update:activeSchema': [schema: string]
  refresh: []
  selectTable: [table: DatabaseTableInfoDTO]
  quickSelectSql: [table: DatabaseTableInfoDTO]
  exportDict: [format: 'markdown' | 'xlsx']
}>()

const auth = useAuthStore()
const searchText = ref('')
const showSystemSchemas = ref(false)

const visibleSchemas = computed(() =>
  showSystemSchemas.value ? props.schemas : props.schemas.filter((s) => !s.isSystem || s.name === props.activeSchema)
)

const filteredTables = computed(() => {
  const kw = searchText.value.trim().toLowerCase()
  if (!kw) return props.tables
  return props.tables.filter(
    (t) => t.name.toLowerCase().includes(kw) || (t.comment && t.comment.toLowerCase().includes(kw))
  )
})

function formatBytes(bytes: number | null): string {
  if (bytes == null || bytes <= 0) return ''
  if (bytes < 1024) return `${bytes}B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)}KB`
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1)}MB`
  return `${(bytes / 1024 / 1024 / 1024).toFixed(2)}GB`
}
</script>

<template>
  <aside class="obj-tree">
    <div class="tree-head">
      <el-select
        :model-value="activeSchema"
        size="small"
        filterable
        placeholder="选择数据库 / Schema"
        :loading="loadingSchemas"
        class="schema-select"
        @update:model-value="emit('update:activeSchema', String($event || ''))"
      >
        <el-option
          v-for="s in visibleSchemas"
          :key="s.name"
          :value="s.name"
          :label="s.name"
        >
          <div class="schema-opt">
            <span class="font-mono-code truncate">{{ s.name }}</span>
            <span class="schema-opt-cnt font-mono-code">{{ s.tableCount }}</span>
          </div>
        </el-option>
      </el-select>

      <el-tooltip content="刷新库表列表" placement="top">
        <button type="button" class="icon-btn" :disabled="loadingTables" @click="emit('refresh')">
          <el-icon :size="13" :class="{ 'is-spinning': loadingTables }"><Refresh /></el-icon>
        </button>
      </el-tooltip>

      <el-dropdown
        v-if="canExport && auth.can('asset:database:export') && activeSchema"
        trigger="click"
        @command="(cmd: string) => emit('exportDict', cmd as 'markdown' | 'xlsx')"
      >
        <button type="button" class="icon-btn" :disabled="exportingDict" title="导出整库数据字典">
          <el-icon :size="13"><Download /></el-icon>
        </button>
        <template #dropdown>
          <el-dropdown-menu>
            <el-dropdown-item command="markdown">导出整库数据字典 (Markdown)</el-dropdown-item>
            <el-dropdown-item command="xlsx">导出整库数据字典 (Excel)</el-dropdown-item>
          </el-dropdown-menu>
        </template>
      </el-dropdown>
    </div>

    <div class="tree-search">
      <el-input
        v-model="searchText"
        size="small"
        clearable
        :prefix-icon="Search"
        placeholder="筛选表名或中文注释..."
      />
      <div class="tree-meta-bar">
        <span class="font-mono-code">{{ filteredTables.length }} / {{ tables.length }} 张对象</span>
        <el-checkbox v-model="showSystemSchemas" size="small">系统库</el-checkbox>
      </div>
    </div>

    <div class="tree-list">
      <div v-if="loadingTables" class="p-3">
        <el-skeleton :rows="8" animated />
      </div>
      <div v-else-if="!activeSchema" class="tree-empty">请先在上方选择一个数据库</div>
      <div v-else-if="filteredTables.length === 0" class="tree-empty">
        {{ searchText ? '没有匹配的数据表' : '当前库暂无数据表或视图' }}
      </div>
      <template v-else>
        <div
          v-for="tbl in filteredTables"
          :key="tbl.name"
          class="tbl-row"
          :class="{ 'is-active': selectedTable === tbl.name }"
          @click="emit('selectTable', tbl)"
        >
          <el-icon :size="13" class="tbl-icon" :class="tbl.type === 'VIEW' ? 'is-view' : 'is-table'">
            <View v-if="tbl.type === 'VIEW'" />
            <Grid v-else />
          </el-icon>
          <div class="tbl-info">
            <div class="tbl-name font-mono-code truncate" :title="tbl.name">{{ tbl.name }}</div>
            <div class="tbl-sub">
              <span v-if="tbl.comment" class="truncate" :title="tbl.comment">{{ tbl.comment }}</span>
              <span v-else-if="tbl.rows != null" class="font-mono-code">~{{ tbl.rows }} 行</span>
              <span v-if="tbl.dataLength" class="tbl-size font-mono-code">{{ formatBytes(tbl.dataLength) }}</span>
            </div>
          </div>
          <button
            type="button"
            class="tbl-quick-btn"
            title="生成 SELECT 查询到编辑器"
            @click.stop="emit('quickSelectSql', tbl)"
          >
            <el-icon :size="12"><Promotion /></el-icon>
          </button>
        </div>
      </template>
    </div>
  </aside>
</template>

<style scoped>
.obj-tree {
  width: 276px;
  min-width: 240px;
  height: 100%;
  display: flex;
  flex-direction: column;
  border-right: 1px solid var(--border-subtle);
  background: var(--surface-card);
  flex-shrink: 0;
}

.tree-head {
  padding: 10px;
  display: flex;
  align-items: center;
  gap: 6px;
  border-bottom: 1px solid var(--border-subtle);
}

.schema-select {
  flex: 1;
  min-width: 0;
}

.schema-opt {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.schema-opt-cnt {
  font-size: 11px;
  color: var(--text-muted);
}

.icon-btn {
  width: 26px;
  height: 26px;
  border-radius: 6px;
  border: 1px solid var(--border-subtle);
  background: var(--surface-card);
  color: var(--text-secondary);
  display: inline-grid;
  place-items: center;
  cursor: pointer;
  flex-shrink: 0;
}

.icon-btn:hover:not(:disabled) {
  border-color: var(--brand-primary);
  color: var(--brand-primary);
}

.tree-search {
  padding: 8px 10px 6px;
  display: flex;
  flex-direction: column;
  gap: 6px;
  border-bottom: 1px solid var(--border-subtle);
}

.tree-meta-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  font-size: 11px;
  color: var(--text-muted);
}

.tree-meta-bar :deep(.el-checkbox) {
  height: auto;
}

.tree-meta-bar :deep(.el-checkbox__label) {
  font-size: 11px;
  padding-left: 4px;
}

.tree-list {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  padding: 6px;
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.tree-empty {
  padding: 28px 12px;
  text-align: center;
  font-size: 12px;
  color: var(--text-muted);
}

.tbl-row {
  display: flex;
  align-items: center;
  gap: 7px;
  padding: 6px 8px;
  border-radius: 7px;
  cursor: pointer;
  transition: background-color 110ms ease;
}

.tbl-row:hover {
  background: var(--surface-hover);
}

.tbl-row.is-active {
  background: var(--brand-soft);
}

.tbl-icon {
  flex-shrink: 0;
}

.tbl-icon.is-table {
  color: #2563eb;
}

.tbl-icon.is-view {
  color: #7c3aed;
}

.tbl-info {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 1px;
}

.tbl-name {
  font-size: 12px;
  font-weight: 600;
  color: var(--text-primary);
}

.tbl-row.is-active .tbl-name {
  color: var(--brand-primary);
}

.tbl-sub {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  font-size: 11px;
  color: var(--text-muted);
}

.tbl-size {
  flex-shrink: 0;
  opacity: 0.78;
}

.tbl-quick-btn {
  opacity: 0;
  width: 22px;
  height: 22px;
  border-radius: 5px;
  border: 1px solid var(--border-subtle);
  background: var(--surface-card);
  color: var(--brand-primary);
  display: inline-grid;
  place-items: center;
  cursor: pointer;
  flex-shrink: 0;
  transition: opacity 110ms ease;
}

.tbl-row:hover .tbl-quick-btn,
.tbl-row.is-active .tbl-quick-btn {
  opacity: 1;
}

.is-spinning {
  animation: obj-spin 0.8s linear infinite;
}

@keyframes obj-spin {
  from {
    transform: rotate(0deg);
  }
  to {
    transform: rotate(360deg);
  }
}
</style>

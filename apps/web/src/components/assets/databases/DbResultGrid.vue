<script setup lang="ts">
import { computed, ref } from 'vue'
import { ElMessage } from 'element-plus'
import { CopyDocument, Download, View, Warning } from '@element-plus/icons-vue'
import type { DatabaseQueryColumnDTO, DatabaseStatementType } from '@proj-manager/shared'
import { useAuthStore } from '@/stores/auth'
import { copyText } from '@/utils/clipboard'

const props = defineProps<{
  columns: DatabaseQueryColumnDTO[]
  rows: Array<Record<string, unknown>>
  durationMs?: number | null
  rowCount?: number | null
  affectedRows?: number | null
  truncated?: boolean
  maxRows?: number | null
  statementType?: DatabaseStatementType | null
  warnings?: string[]
  canExport?: boolean
  exporting?: boolean
  emptyText?: string
  tableNameHint?: string | null
  sortable?: boolean
  orderBy?: string | null
  orderDir?: 'ASC' | 'DESC'
}>()

const emit = defineEmits<{
  export: [format: 'csv' | 'xlsx' | 'json']
  sort: [colName: string]
}>()

const auth = useAuthStore()
const inspectorOpen = ref(false)
const inspectorTitle = ref('')
const inspectorContent = ref('')
const inspectorIsJson = ref(false)

const showExportMenu = computed(
  () => Boolean(props.canExport && auth.can('asset:database:export') && props.columns.length > 0)
)

function displayCell(val: unknown): string {
  if (val === null || val === undefined) return 'NULL'
  if (typeof val === 'object') {
    try {
      return JSON.stringify(val)
    } catch {
      return String(val)
    }
  }
  return String(val)
}

function isLongOrJson(val: unknown): boolean {
  if (val === null || val === undefined) return false
  if (typeof val === 'object') return true
  const s = String(val)
  return s.length > 60 || s.includes('\n') || ((s.startsWith('{') || s.startsWith('[')) && s.length > 10)
}

function openCellInspector(colName: string, val: unknown) {
  inspectorTitle.value = `字段：${colName}`
  if (val === null || val === undefined) {
    inspectorContent.value = 'NULL'
    inspectorIsJson.value = false
  } else if (typeof val === 'object') {
    inspectorContent.value = JSON.stringify(val, null, 2)
    inspectorIsJson.value = true
  } else {
    const str = String(val)
    try {
      const parsed = JSON.parse(str)
      if (parsed && typeof parsed === 'object') {
        inspectorContent.value = JSON.stringify(parsed, null, 2)
        inspectorIsJson.value = true
      } else {
        inspectorContent.value = str
        inspectorIsJson.value = false
      }
    } catch {
      inspectorContent.value = str
      inspectorIsJson.value = false
    }
  }
  inspectorOpen.value = true
}

async function copyCell(val: unknown) {
  const txt = val === null || val === undefined ? '' : displayCell(val)
  await copyText(txt)
  ElMessage.success('已复制单元格内容')
}

async function copyRowJson(row: Record<string, unknown>) {
  await copyText(JSON.stringify(row, null, 2))
  ElMessage.success('已复制整行 JSON')
}

function sqlLiteral(val: unknown): string {
  if (val === null || val === undefined) return 'NULL'
  if (typeof val === 'number') return String(val)
  if (typeof val === 'boolean') return val ? '1' : '0'
  const str = typeof val === 'object' ? JSON.stringify(val) : String(val)
  return `'${str.replace(/\\/g, '\\\\').replace(/'/g, "''")}'`
}

async function copyRowInsert(row: Record<string, unknown>) {
  const tbl = props.tableNameHint || 'table_name'
  const cols = props.columns.map((c) => `\`${c.name}\``).join(', ')
  const vals = props.columns.map((c) => sqlLiteral(row[c.name])).join(', ')
  await copyText(`INSERT INTO \`${tbl}\` (${cols}) VALUES (${vals});`)
  ElMessage.success('已复制 INSERT 语句')
}

async function copyInspector() {
  await copyText(inspectorContent.value)
  ElMessage.success('已复制完整内容')
}
</script>

<template>
  <div class="result-wrap">
    <!-- Status Bar -->
    <div class="result-bar">
      <div class="bar-left">
        <span v-if="statementType" class="stmt-pill font-mono-code">{{ statementType }}</span>
        <span v-if="durationMs != null" class="stat-item font-mono-code">耗时 {{ durationMs }}ms</span>
        <span v-if="columns.length > 0" class="stat-item font-mono-code">
          返回 <strong>{{ rowCount ?? rows.length }}</strong> 行
        </span>
        <span v-else-if="affectedRows != null" class="stat-item font-mono-code">
          影响 <strong>{{ affectedRows }}</strong> 行
        </span>
        <span v-if="truncated" class="trunc-pill">
          <el-icon :size="12"><Warning /></el-icon>
          <span>已达上限 {{ maxRows }} 行并自动截断</span>
        </span>
      </div>

      <div class="bar-right">
        <el-dropdown
          v-if="showExportMenu"
          trigger="click"
          @command="(cmd: string) => emit('export', cmd as 'csv' | 'xlsx' | 'json')"
        >
          <el-button size="small" plain :icon="Download" :loading="exporting">
            导出结果
          </el-button>
          <template #dropdown>
            <el-dropdown-menu>
              <el-dropdown-item command="xlsx">导出为 Excel (.xlsx)</el-dropdown-item>
              <el-dropdown-item command="csv">导出为 CSV (.csv)</el-dropdown-item>
              <el-dropdown-item command="json">导出为 JSON (.json)</el-dropdown-item>
            </el-dropdown-menu>
          </template>
        </el-dropdown>
      </div>
    </div>

    <div v-if="warnings && warnings.length > 0 && !truncated" class="warn-strip">
      {{ warnings.join('；') }}
    </div>

    <!-- Non-tabular write execution result -->
    <div v-if="columns.length === 0 && affectedRows != null" class="ok-result-box">
      <div class="ok-title">语句执行成功</div>
      <div class="ok-sub font-mono-code">
        影响行数：{{ affectedRows }} · 耗时：{{ durationMs ?? 0 }}ms
      </div>
    </div>

    <!-- Empty State -->
    <div v-else-if="columns.length === 0" class="empty-result-box">
      {{ emptyText || '运行 SQL 查询后，结果集将展示在这里' }}
    </div>

    <!-- High-Density Data Table -->
    <div v-else class="grid-scroll">
      <table class="sql-table">
        <thead>
          <tr>
            <th class="col-idx">#</th>
            <th
              v-for="col in columns"
              :key="col.name"
              :class="{ 'is-sortable': sortable }"
              @click="sortable && emit('sort', col.name)"
            >
              <div class="th-inner">
                <span class="th-name font-mono-code">{{ col.name }}</span>
                <span class="th-type font-mono-code">{{ col.type }}</span>
                <span v-if="sortable && orderBy === col.name" class="th-sort-arrow">
                  {{ orderDir === 'DESC' ? '↓' : '↑' }}
                </span>
              </div>
            </th>
            <th class="col-act">行操作</th>
          </tr>
        </thead>
        <tbody>
          <tr v-if="rows.length === 0">
            <td :colspan="columns.length + 2" class="empty-td">查询执行成功，但未返回任何记录（0 行）</td>
          </tr>
          <tr v-for="(row, rIdx) in rows" :key="rIdx">
            <td class="col-idx font-mono-code">{{ rIdx + 1 }}</td>
            <td v-for="col in columns" :key="col.name" class="data-td">
              <div class="cell-inner">
                <span
                  v-if="row[col.name] === null || row[col.name] === undefined"
                  class="null-tag font-mono-code"
                >
                  NULL
                </span>
                <span
                  v-else
                  class="cell-text font-mono-code"
                  :title="displayCell(row[col.name])"
                  @dblclick="copyCell(row[col.name])"
                >
                  {{ displayCell(row[col.name]) }}
                </span>
                <button
                  v-if="isLongOrJson(row[col.name])"
                  type="button"
                  class="cell-inspect-btn"
                  title="展开查看完整文本 / JSON 格式化"
                  @click.stop="openCellInspector(col.name, row[col.name])"
                >
                  <el-icon :size="11"><View /></el-icon>
                </button>
              </div>
            </td>
            <td class="col-act">
              <div class="row-acts">
                <button type="button" class="row-act-btn" title="复制整行 JSON" @click="copyRowJson(row)">
                  JSON
                </button>
                <button type="button" class="row-act-btn" title="复制 INSERT 语句" @click="copyRowInsert(row)">
                  SQL
                </button>
              </div>
            </td>
          </tr>
        </tbody>
      </table>
    </div>

    <!-- Cell Inspector Modal -->
    <el-dialog v-model="inspectorOpen" :title="inspectorTitle" width="660px" append-to-body>
      <div class="inspect-head">
        <span class="text-xs text-slate-500">
          {{ inspectorIsJson ? '已自动格式化 JSON' : '原始长文本内容' }}
        </span>
        <el-button size="small" link type="primary" :icon="CopyDocument" @click="copyInspector">
          复制全文
        </el-button>
      </div>
      <pre class="inspect-pre font-mono-code">{{ inspectorContent }}</pre>
    </el-dialog>
  </div>
</template>

<style scoped>
.result-wrap {
  height: 100%;
  display: flex;
  flex-direction: column;
  min-height: 0;
  background: var(--surface-card);
}

.result-bar {
  padding: 6px 12px;
  border-bottom: 1px solid var(--border-subtle);
  background: var(--surface-subtle);
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex-shrink: 0;
}

.bar-left,
.bar-right {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.stmt-pill {
  padding: 1px 6px;
  border-radius: 4px;
  background: var(--brand-soft);
  color: var(--brand-primary);
  font-size: 11px;
  font-weight: 700;
}

.stat-item {
  font-size: 11.5px;
  color: var(--text-secondary);
}

.trunc-pill {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 1px 7px;
  border-radius: 999px;
  background: var(--status-warning-bg);
  border: 1px solid var(--status-warning-border);
  color: var(--status-warning-fg);
  font-size: 11px;
  font-weight: 600;
}

.warn-strip {
  padding: 5px 12px;
  background: var(--status-warning-bg);
  border-bottom: 1px solid var(--status-warning-border);
  color: var(--status-warning-fg);
  font-size: 11.5px;
}

.ok-result-box,
.empty-result-box {
  flex: 1;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 6px;
  color: var(--text-muted);
  font-size: 12.5px;
  padding: 24px;
}

.ok-title {
  font-size: 14px;
  font-weight: 700;
  color: var(--status-success-fg);
}

.ok-sub {
  font-size: 12px;
  color: var(--text-secondary);
}

.grid-scroll {
  flex: 1;
  min-height: 0;
  overflow: auto;
}

.sql-table {
  width: max-content;
  min-width: 100%;
  border-collapse: collapse;
  font-size: 12px;
}

.sql-table thead th {
  position: sticky;
  top: 0;
  z-index: 2;
  background: var(--surface-hover);
  border-bottom: 1px solid var(--border-default);
  border-right: 1px solid var(--border-subtle);
  padding: 6px 10px;
  text-align: left;
  white-space: nowrap;
}

.sql-table thead th.is-sortable {
  cursor: pointer;
}

.sql-table thead th.is-sortable:hover {
  background: var(--surface-track);
}

.th-inner {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}

.th-name {
  font-weight: 700;
  color: var(--text-primary);
}

.th-type {
  font-size: 10px;
  font-weight: 500;
  color: var(--text-muted);
}

.th-sort-arrow {
  color: var(--brand-primary);
  font-weight: 700;
}

.sql-table tbody td {
  border-bottom: 1px solid var(--border-subtle);
  border-right: 1px solid var(--border-subtle);
  padding: 5px 10px;
  max-width: 340px;
  vertical-align: middle;
}

.sql-table tbody tr:hover td {
  background: var(--surface-subtle);
}

.col-idx {
  width: 44px;
  text-align: center !important;
  color: var(--text-muted);
  background: var(--surface-subtle);
}

.col-act {
  width: 82px;
  text-align: center !important;
  white-space: nowrap;
}

.cell-inner {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  min-width: 0;
}

.cell-text {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--text-primary);
  font-size: 12px;
}

.null-tag {
  font-style: italic;
  font-size: 11px;
  color: var(--text-muted);
  background: var(--surface-track);
  padding: 0 5px;
  border-radius: 3px;
}

.cell-inspect-btn {
  width: 20px;
  height: 20px;
  border-radius: 4px;
  border: 1px solid var(--border-subtle);
  background: var(--surface-card);
  color: var(--brand-primary);
  display: inline-grid;
  place-items: center;
  cursor: pointer;
  flex-shrink: 0;
}

.row-acts {
  display: inline-flex;
  align-items: center;
  gap: 4px;
}

.row-act-btn {
  padding: 1px 5px;
  border-radius: 4px;
  border: 1px solid var(--border-subtle);
  background: var(--surface-card);
  color: var(--text-secondary);
  font-size: 10.5px;
  font-weight: 600;
  cursor: pointer;
}

.row-act-btn:hover {
  border-color: var(--brand-primary);
  color: var(--brand-primary);
}

.empty-td {
  text-align: center;
  padding: 28px !important;
  color: var(--text-muted);
}

.inspect-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 8px;
}

.inspect-pre {
  margin: 0;
  max-height: 62vh;
  overflow: auto;
  padding: 12px;
  border-radius: 8px;
  background: #0f172a;
  color: #e2e8f0;
  font-size: 12px;
  line-height: 1.55;
  white-space: pre-wrap;
  word-break: break-all;
}
</style>

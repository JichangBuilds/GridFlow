<script setup lang="ts">
import { reactive, ref, watch } from 'vue'
import { ElMessage } from 'element-plus'
import { Back, CopyDocument, Download, Promotion, Refresh, Search } from '@element-plus/icons-vue'
import type { DatabaseTableMetaDTO, DatabaseTablePreviewResultDTO } from '@proj-manager/shared'
import { databaseApi } from '@/api'
import { useAuthStore } from '@/stores/auth'
import { copyText } from '@/utils/clipboard'
import DbResultGrid from './DbResultGrid.vue'

const props = defineProps<{
  canExport: boolean
  databaseId: number
  schema: string
  table: string
  meta: DatabaseTableMetaDTO | null
  loadingMeta: boolean
}>()

const emit = defineEmits<{
  backToEditor: []
  insertSelect: [sql: string]
  exportTableDict: [tableName: string, format: 'markdown' | 'xlsx']
}>()

const auth = useAuthStore()
const activeTab = ref<'data' | 'columns' | 'indexes' | 'ddl'>('data')
const loadingPreview = ref(false)
const previewData = ref<DatabaseTablePreviewResultDTO | null>(null)
const previewError = ref('')

const query = reactive({
  page: 1,
  pageSize: 50,
  orderBy: '' as string,
  orderDir: 'ASC' as 'ASC' | 'DESC',
  filterColumn: '' as string,
  filterOp: 'CONTAINS' as 'CONTAINS' | 'EQUALS' | 'IS_NULL' | 'NOT_NULL',
  filterValue: ''
})

async function loadPreview() {
  loadingPreview.value = true
  previewError.value = ''
  try {
    previewData.value = await databaseApi.previewTable(props.databaseId, props.table, {
      schema: props.schema,
      page: query.page,
      pageSize: query.pageSize,
      orderBy: query.orderBy || undefined,
      orderDir: query.orderDir,
      filterColumn: query.filterColumn || undefined,
      filterOp: query.filterOp,
      filterValue: query.filterValue || undefined
    })
  } catch (err) {
    previewError.value = err instanceof Error ? err.message : '加载表数据失败'
  } finally {
    loadingPreview.value = false
  }
}

watch(
  () => [props.databaseId, props.schema, props.table],
  () => {
    query.page = 1
    query.orderBy = ''
    query.orderDir = 'ASC'
    query.filterColumn = ''
    query.filterValue = ''
    activeTab.value = 'data'
    void loadPreview()
  },
  { immediate: true }
)

function handleSort(colName: string) {
  if (query.orderBy === colName) {
    query.orderDir = query.orderDir === 'ASC' ? 'DESC' : 'ASC'
  } else {
    query.orderBy = colName
    query.orderDir = 'ASC'
  }
  query.page = 1
  void loadPreview()
}

function handleSearch() {
  query.page = 1
  void loadPreview()
}

function handlePageChange(nextPage: number) {
  query.page = nextPage
  void loadPreview()
}

async function copyDdl() {
  if (!props.meta?.ddl) return
  await copyText(props.meta.ddl)
  ElMessage.success('已复制建表 DDL')
}

function openInSqlEditor() {
  emit('insertSelect', `SELECT * FROM \`${props.schema}\`.\`${props.table}\` LIMIT 50;`)
}
</script>

<template>
  <div class="tbl-panel">
    <!-- Top Header -->
    <div class="tbl-head">
      <div class="tbl-head-left">
        <el-button size="small" plain :icon="Back" @click="emit('backToEditor')">
          SQL 编辑器
        </el-button>
        <div class="tbl-title-group">
          <span class="font-mono-code font-bold text-slate-800 text-sm">{{ schema }}.{{ table }}</span>
          <span v-if="meta?.comment" class="text-xs text-slate-500 truncate">{{ meta.comment }}</span>
        </div>
      </div>

      <div class="tbl-head-right">
        <el-button size="small" plain :icon="Promotion" @click="openInSqlEditor">
          在 SQL 中打开
        </el-button>
        <el-dropdown
          v-if="canExport && auth.can('asset:database:export')"
          trigger="click"
          @command="(cmd: string) => emit('exportTableDict', table, cmd as 'markdown' | 'xlsx')"
        >
          <el-button size="small" plain :icon="Download">导出本表字典</el-button>
          <template #dropdown>
            <el-dropdown-menu>
              <el-dropdown-item command="markdown">导出 Markdown 字典</el-dropdown-item>
              <el-dropdown-item command="xlsx">导出 Excel 字典</el-dropdown-item>
            </el-dropdown-menu>
          </template>
        </el-dropdown>
      </div>
    </div>

    <!-- Sub Tabs -->
    <div class="sub-tabs-bar">
      <div class="sub-tabs">
        <button type="button" class="sub-tab" :class="{ 'is-active': activeTab === 'data' }" @click="activeTab = 'data'">
          数据预览
        </button>
        <button type="button" class="sub-tab" :class="{ 'is-active': activeTab === 'columns' }" @click="activeTab = 'columns'">
          字段结构 ({{ meta?.columns.length ?? 0 }})
        </button>
        <button type="button" class="sub-tab" :class="{ 'is-active': activeTab === 'indexes' }" @click="activeTab = 'indexes'">
          索引 ({{ meta?.indexes.length ?? 0 }})
        </button>
        <button type="button" class="sub-tab" :class="{ 'is-active': activeTab === 'ddl' }" @click="activeTab = 'ddl'">
          建表 DDL
        </button>
      </div>
      <span v-if="meta?.engine" class="text-xs text-slate-400 font-mono-code">
        {{ meta.tableType === 'VIEW' ? 'VIEW' : meta.engine }}
      </span>
    </div>

    <!-- Tab 1: Data Preview -->
    <div v-if="activeTab === 'data'" class="tab-body">
      <div class="preview-filter-bar">
        <el-select v-model="query.filterColumn" size="small" clearable filterable placeholder="按列筛选" style="width: 150px">
          <el-option v-for="c in meta?.columns ?? []" :key="c.name" :value="c.name" :label="c.name" />
        </el-select>
        <el-select v-if="query.filterColumn" v-model="query.filterOp" size="small" style="width: 96px">
          <el-option value="CONTAINS" label="包含" />
          <el-option value="EQUALS" label="等于" />
          <el-option value="IS_NULL" label="为 NULL" />
          <el-option value="NOT_NULL" label="非 NULL" />
        </el-select>
        <el-input
          v-if="query.filterColumn && query.filterOp !== 'IS_NULL' && query.filterOp !== 'NOT_NULL'"
          v-model="query.filterValue"
          size="small"
          clearable
          placeholder="输入筛选值..."
          style="width: 180px"
          @keyup.enter="handleSearch"
        />
        <el-button size="small" type="primary" plain :icon="Search" :loading="loadingPreview" @click="handleSearch">
          查询
        </el-button>
        <el-button size="small" plain :icon="Refresh" :loading="loadingPreview" @click="loadPreview" />

        <div class="pager-right">
          <span v-if="previewData?.total != null" class="text-xs text-slate-500 font-mono-code">
            共约 {{ previewData.total }} 行
          </span>
          <el-pagination
            :current-page="query.page"
            :page-size="query.pageSize"
            :total="previewData?.total ?? previewData?.rows.length ?? 0"
            small
            background
            layout="prev, pager, next"
            @current-change="handlePageChange"
          />
        </div>
      </div>

      <el-alert v-if="previewError" :title="previewError" type="error" show-icon :closable="false" class="m-2" />

      <div v-loading="loadingPreview" class="preview-grid-box">
        <DbResultGrid
          :columns="previewData?.columns ?? []"
          :rows="previewData?.rows ?? []"
          :duration-ms="previewData?.durationMs"
          :row-count="previewData?.rows.length"
          :table-name-hint="table"
          :sortable="true"
          :order-by="query.orderBy"
          :order-dir="query.orderDir"
          empty-text="正在加载表数据..."
          @sort="handleSort"
        />
      </div>
    </div>

    <!-- Tab 2: Columns -->
    <div v-else-if="activeTab === 'columns'" v-loading="loadingMeta" class="tab-scroll">
      <table class="meta-table">
        <thead>
          <tr>
            <th style="width: 48px">#</th>
            <th>字段名</th>
            <th>数据类型</th>
            <th style="width: 72px">可空</th>
            <th style="width: 78px">键</th>
            <th>默认值</th>
            <th>附加属性</th>
            <th>注释说明</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="col in meta?.columns ?? []" :key="col.name">
            <td class="font-mono-code text-slate-400">{{ col.ordinalPosition }}</td>
            <td class="font-mono-code font-semibold text-slate-800">{{ col.name }}</td>
            <td class="font-mono-code text-blue-700">{{ col.type }}</td>
            <td>
              <span class="yn-tag" :class="col.nullable ? 'is-yes' : 'is-no'">
                {{ col.nullable ? 'YES' : 'NO' }}
              </span>
            </td>
            <td>
              <span v-if="col.key" class="key-tag font-mono-code">{{ col.key }}</span>
              <span v-else class="text-slate-300">—</span>
            </td>
            <td class="font-mono-code text-slate-600">{{ col.defaultValue ?? '—' }}</td>
            <td class="font-mono-code text-slate-500">{{ col.extra || '—' }}</td>
            <td class="text-slate-700">{{ col.comment || '—' }}</td>
          </tr>
        </tbody>
      </table>
    </div>

    <!-- Tab 3: Indexes -->
    <div v-else-if="activeTab === 'indexes'" v-loading="loadingMeta" class="tab-scroll">
      <table class="meta-table">
        <thead>
          <tr>
            <th>索引名</th>
            <th style="width: 100px">唯一性</th>
            <th style="width: 100px">索引类型</th>
            <th>包含字段</th>
            <th>注释</th>
          </tr>
        </thead>
        <tbody>
          <tr v-if="!meta?.indexes.length">
            <td colspan="5" class="text-center text-slate-400 py-8">无索引记录</td>
          </tr>
          <tr v-for="ix in meta?.indexes ?? []" :key="ix.name">
            <td class="font-mono-code font-semibold text-slate-800">{{ ix.name }}</td>
            <td>
              <span class="yn-tag" :class="ix.unique ? 'is-no' : 'is-yes'">
                {{ ix.unique ? 'UNIQUE' : 'NORMAL' }}
              </span>
            </td>
            <td class="font-mono-code text-slate-600">{{ ix.type }}</td>
            <td class="font-mono-code text-blue-700">{{ ix.columns.join(', ') }}</td>
            <td class="text-slate-600">{{ ix.comment || '—' }}</td>
          </tr>
        </tbody>
      </table>
    </div>

    <!-- Tab 4: DDL -->
    <div v-else v-loading="loadingMeta" class="ddl-body">
      <div class="ddl-bar">
        <span class="text-xs text-slate-500">SHOW CREATE TABLE 输出</span>
        <el-button size="small" link type="primary" :icon="CopyDocument" @click="copyDdl">复制 DDL</el-button>
      </div>
      <pre class="ddl-pre font-mono-code">{{ meta?.ddl || '暂无法获取该对象的建表语句' }}</pre>
    </div>
  </div>
</template>

<style scoped>
.tbl-panel {
  height: 100%;
  display: flex;
  flex-direction: column;
  min-height: 0;
  background: var(--surface-card);
}

.tbl-head {
  padding: 8px 12px;
  border-bottom: 1px solid var(--border-subtle);
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  flex-wrap: wrap;
}

.tbl-head-left,
.tbl-head-right {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}

.tbl-title-group {
  display: flex;
  align-items: baseline;
  gap: 8px;
  min-width: 0;
}

.sub-tabs-bar {
  padding: 0 12px;
  border-bottom: 1px solid var(--border-subtle);
  background: var(--surface-subtle);
  display: flex;
  align-items: center;
  justify-content: space-between;
}

.sub-tabs {
  display: inline-flex;
  gap: 4px;
}

.sub-tab {
  height: 34px;
  padding: 0 12px;
  border: none;
  border-bottom: 2px solid transparent;
  background: transparent;
  color: var(--text-secondary);
  font-size: 12px;
  font-weight: 500;
  cursor: pointer;
}

.sub-tab.is-active {
  color: var(--brand-primary);
  border-bottom-color: var(--brand-primary);
  font-weight: 700;
}

.tab-body {
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
}

.preview-filter-bar {
  padding: 7px 12px;
  border-bottom: 1px solid var(--border-subtle);
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}

.pager-right {
  margin-left: auto;
  display: inline-flex;
  align-items: center;
  gap: 8px;
}

.preview-grid-box {
  flex: 1;
  min-height: 0;
}

.tab-scroll {
  flex: 1;
  min-height: 0;
  overflow: auto;
  padding: 10px 12px;
}

.meta-table {
  width: 100%;
  border-collapse: collapse;
  font-size: 12px;
}

.meta-table th {
  text-align: left;
  padding: 7px 10px;
  background: var(--surface-hover);
  border-bottom: 1px solid var(--border-default);
  color: var(--text-secondary);
  font-weight: 700;
}

.meta-table td {
  padding: 7px 10px;
  border-bottom: 1px solid var(--border-subtle);
  vertical-align: top;
}

.yn-tag {
  padding: 1px 6px;
  border-radius: 4px;
  font-size: 10.5px;
  font-weight: 700;
}

.yn-tag.is-yes {
  background: var(--surface-track);
  color: var(--text-secondary);
}

.yn-tag.is-no {
  background: var(--status-info-bg);
  color: var(--status-info-fg);
}

.key-tag {
  padding: 1px 6px;
  border-radius: 4px;
  background: var(--status-warning-bg);
  border: 1px solid var(--status-warning-border);
  color: var(--status-warning-fg);
  font-size: 10.5px;
  font-weight: 700;
}

.ddl-body {
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
  padding: 12px;
  gap: 8px;
}

.ddl-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
}

.ddl-pre {
  flex: 1;
  min-height: 0;
  margin: 0;
  padding: 14px;
  border-radius: 8px;
  background: #0f172a;
  color: #e2e8f0;
  font-size: 12px;
  line-height: 1.6;
  overflow: auto;
}
</style>

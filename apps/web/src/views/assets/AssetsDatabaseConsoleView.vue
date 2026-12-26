<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { ElMessage } from 'element-plus'
import { ArrowLeft, Connection, Lock, Unlock, Warning } from '@element-plus/icons-vue'
import { isAxiosError } from 'axios'
import {
  DATABASE_ENGINE_META,
  type AssetDatabaseDTO,
  type DatabaseQueryResultDTO,
  type DatabaseSchemaInfoDTO,
  type DatabaseSnippetScope,
  type DatabaseTableInfoDTO,
  type DatabaseTableMetaDTO
} from '@proj-manager/shared'
import { databaseApi } from '@/api'
import { useAuthStore } from '@/stores/auth'
import TopbarPortal from '@/components/layout/TopbarPortal.vue'
import DbObjectTree from '@/components/assets/databases/DbObjectTree.vue'
import DbSqlEditorPanel, { type SqlTabItem } from '@/components/assets/databases/DbSqlEditorPanel.vue'
import DbResultGrid from '@/components/assets/databases/DbResultGrid.vue'
import DbTableStructurePanel from '@/components/assets/databases/DbTableStructurePanel.vue'
import DbHistorySnippetDrawer from '@/components/assets/databases/DbHistorySnippetDrawer.vue'
import { ENV_META } from '@/components/assets/ui'

const route = useRoute()
const router = useRouter()
const auth = useAuthStore()

const databaseId = computed(() => Number(route.params.id))
const allDatabases = ref<AssetDatabaseDTO[]>([])
const currentDb = ref<AssetDatabaseDTO | null>(null)
const loadingDb = ref(false)
const testing = ref(false)

const schemas = ref<DatabaseSchemaInfoDTO[]>([])
const activeSchema = ref('')
const tables = ref<DatabaseTableInfoDTO[]>([])
const loadingSchemas = ref(false)
const loadingTables = ref(false)
const connectionError = ref('')

// Right side view: either SQL editor or Table structure/preview
const activeTableName = ref<string | null>(null)
const activeTableMeta = ref<DatabaseTableMetaDTO | null>(null)
const loadingTableMeta = ref(false)
const schemaCompletion = ref<Record<string, string[]>>({})

// Multi-tab SQL workspace
let tabSeq = 1
const tabs = ref<SqlTabItem[]>([{ id: 'tab-1', title: '查询 1', sql: '' }])
const activeTabId = ref('tab-1')
const tabResults = ref<Record<string, DatabaseQueryResultDTO | null>>({})
const tabErrors = ref<Record<string, string>>({})
const maxRows = ref(500)

const running = ref(false)
const explaining = ref(false)
const exporting = ref(false)
const exportingDict = ref(false)
let activeAbort: AbortController | null = null
let activeQueryId: string | null = null

// History & snippets drawer + quick save snippet dialog
const drawerOpen = ref(false)
const drawerTab = ref<'history' | 'snippets'>('history')
const quickSaveOpen = ref(false)
const quickSaveTitle = ref('')
const quickSaveScope = ref<DatabaseSnippetScope>('PERSONAL')
const quickSaveSql = ref('')
const quickSaving = ref(false)

// Dangerous write confirmation dialog
const confirmWriteOpen = ref(false)
const confirmWriteSql = ref('')
const confirmWriteMessage = ref('')
const confirmRequireName = ref(false)
const confirmTypedName = ref('')

const canWrite = computed(() => auth.can('asset:database:execute'))
const activeResult = computed(() => tabResults.value[activeTabId.value] ?? null)
const activeError = computed(() => tabErrors.value[activeTabId.value] ?? '')

function getCurrentTab(): SqlTabItem {
  return tabs.value.find((t) => t.id === activeTabId.value) ?? tabs.value[0]
}

async function loadAllOnlineDatabases() {
  try {
    allDatabases.value = await databaseApi.list({ onlyOnlineSupported: 'true' })
  } catch {
    // ignore
  }
}

async function loadDatabaseAndSchemas(id: number) {
  activeAbort?.abort()
  activeAbort = null
  running.value = explaining.value = false
  currentDb.value = null
  drawerOpen.value = quickSaveOpen.value = confirmWriteOpen.value = false
  quickSaveSql.value = confirmWriteSql.value = ''
  tabResults.value = {}
  tabErrors.value = {}
  tabs.value = [{ id: `tab-${++tabSeq}`, title: '查询 1', sql: '' }]
  activeTabId.value = tabs.value[0].id
  loadingDb.value = true
  connectionError.value = ''
  schemas.value = []
  tables.value = []
  activeSchema.value = ''
  activeTableName.value = null
  activeTableMeta.value = null
  schemaCompletion.value = {}
  if (!Number.isInteger(id) || id <= 0) {
    loadingDb.value = false
    connectionError.value = '数据库连接无效'
    return
  }

  try {
    const nextDb = await databaseApi.detail(id)
    if (id !== databaseId.value) return
    currentDb.value = nextDb
    maxRows.value = currentDb.value.maxQueryRows || 500
    if (!currentDb.value.onlineSupported) {
      connectionError.value = `当前引擎（${DATABASE_ENGINE_META[currentDb.value.engine].label}）暂不支持在线 SQL 工作台`
      return
    }
    await fetchSchemas()
  } catch (err) {
    connectionError.value = isAxiosError(err) ? err.response?.data?.message || '加载数据库信息失败' : '加载数据库信息失败'
  } finally {
    loadingDb.value = false
  }
}

async function fetchSchemas() {
  if (!currentDb.value) return
  loadingSchemas.value = true
  connectionError.value = ''
  try {
    const requestedId = currentDb.value.id
    const list = await databaseApi.listSchemas(requestedId)
    if (requestedId !== currentDb.value?.id) return
    schemas.value = list
    const preferred =
      (currentDb.value.databaseName && list.find((s) => s.name === currentDb.value?.databaseName)?.name) ||
      list.find((s) => !s.isSystem)?.name ||
      list[0]?.name ||
      ''
    activeSchema.value = preferred
    if (preferred) {
      await fetchTables(preferred)
    }
  } catch (err) {
    connectionError.value = isAxiosError(err) ? err.response?.data?.message || '无法连接目标数据库获取库列表' : '连接失败'
  } finally {
    loadingSchemas.value = false
  }
}

async function fetchTables(schema: string) {
  if (!currentDb.value || !schema) return
  loadingTables.value = true
  try {
    const requestedId = currentDb.value.id
    const list = await databaseApi.listTables(requestedId, schema)
    if (requestedId !== currentDb.value?.id || schema !== activeSchema.value) return
    tables.value = list
    const nextComp: Record<string, string[]> = {}
    for (const t of list) {
      nextComp[t.name] = schemaCompletion.value[t.name] ?? []
    }
    schemaCompletion.value = nextComp
  } catch (err) {
    const msg = isAxiosError(err) ? err.response?.data?.message || '加载数据表列表失败' : '加载数据表列表失败'
    ElMessage.error(msg)
  } finally {
    loadingTables.value = false
  }
}

watch(databaseId, (id) => {
  void loadDatabaseAndSchemas(id)
}, { immediate: true })

onMounted(() => {
  void loadAllOnlineDatabases()
})

onBeforeUnmount(() => {
  activeAbort?.abort()
})

function handleSwitchDatabase(nextId: number) {
  if (nextId === databaseId.value) return
  router.push({ name: 'assets-database-console', params: { id: nextId } })
}

async function handleSchemaChange(nextSchema: string) {
  activeSchema.value = nextSchema
  activeTableName.value = null
  activeTableMeta.value = null
  await fetchTables(nextSchema)
}

async function handleSelectTable(tbl: DatabaseTableInfoDTO) {
  if (!currentDb.value || !activeSchema.value) return
  activeTableName.value = tbl.name
  loadingTableMeta.value = true
  try {
    const database = currentDb.value
    const schema = activeSchema.value
    activeTableMeta.value = null
    const meta = await databaseApi.getTableMeta(database.id, schema, tbl.name)
    if (database !== currentDb.value || schema !== activeSchema.value || tbl.name !== activeTableName.value) return
    activeTableMeta.value = meta
    schemaCompletion.value = {
      ...schemaCompletion.value,
      [tbl.name]: meta.columns.map((c) => c.name)
    }
  } catch (err) {
    const msg = isAxiosError(err) ? err.response?.data?.message || '获取表结构失败' : '获取表结构失败'
    ElMessage.error(msg)
  } finally {
    loadingTableMeta.value = false
  }
}

function insertSqlIntoActiveTab(sqlText: string) {
  activeTableName.value = null
  const tab = getCurrentTab()
  tab.sql = sqlText
}

function handleQuickSelectSql(tbl: DatabaseTableInfoDTO) {
  insertSqlIntoActiveTab(`SELECT * FROM \`${activeSchema.value}\`.\`${tbl.name}\` LIMIT 50;`)
}

function handleAddTab() {
  tabSeq++
  const id = `tab-${tabSeq}`
  tabs.value.push({ id, title: `查询 ${tabSeq}`, sql: '' })
  activeTabId.value = id
}

function handleCloseTab(tabId: string) {
  if (tabs.value.length <= 1) return
  const idx = tabs.value.findIndex((t) => t.id === tabId)
  tabs.value = tabs.value.filter((t) => t.id !== tabId)
  delete tabResults.value[tabId]
  delete tabErrors.value[tabId]
  if (activeTabId.value === tabId) {
    activeTabId.value = tabs.value[Math.max(0, idx - 1)].id
  }
}

function handleUpdateTabSql(tabId: string, nextSql: string) {
  const found = tabs.value.find((t) => t.id === tabId)
  if (found) found.sql = nextSql
}

async function executeSql(
  sqlText: string,
  extra?: { confirmed?: boolean; confirmDatabaseName?: string }
) {
  if (!currentDb.value) return
  const trimmed = sqlText.trim()
  if (!trimmed) {
    ElMessage.warning('请先输入要执行的 SQL 语句')
    return
  }

  const tabId = activeTabId.value
  running.value = true
  tabErrors.value[tabId] = ''
  const controller = new AbortController()
  activeAbort = controller
  activeQueryId = null

  try {
    const res = await databaseApi.executeQuery(
      currentDb.value.id,
      {
        schema: activeSchema.value || undefined,
        sql: trimmed,
        maxRows: maxRows.value,
        confirmed: extra?.confirmed,
        confirmDatabaseName: extra?.confirmDatabaseName
      },
      controller.signal
    )
    if (activeAbort !== controller) return
    activeQueryId = res.queryId
    tabResults.value[tabId] = res
    if (res.columns.length === 0 && res.affectedRows != null) {
      ElMessage.success(`执行成功，影响 ${res.affectedRows} 行（${res.durationMs}ms）`)
    }
  } catch (err) {
    if (activeAbort !== controller) return
    if (isAxiosError(err) && err.code === 'ERR_CANCELED') {
      tabErrors.value[tabId] = '已取消执行'
      return
    }
    if (
      isAxiosError(err) &&
      err.response?.status === 409 &&
      err.response?.data?.code === 'SQL_CONFIRM_REQUIRED'
    ) {
      confirmWriteSql.value = trimmed
      confirmWriteMessage.value = err.response.data.message || '该操作会修改数据或表结构，请确认后继续'
      confirmRequireName.value = Boolean(err.response.data.meta?.requireNameMatch)
      confirmTypedName.value = ''
      confirmWriteOpen.value = true
      return
    }
    tabErrors.value[tabId] = isAxiosError(err) ? err.response?.data?.message || 'SQL 执行失败' : 'SQL 执行失败'
  } finally {
    if (activeAbort === controller) {
      running.value = false
      activeAbort = null
      activeQueryId = null
    }
  }
}

async function handleCancelRun() {
  if (activeQueryId && currentDb.value) {
    await databaseApi.cancelQuery(currentDb.value.id, activeQueryId).catch(() => {})
  }
  activeAbort?.abort()
  ElMessage.info('已发送取消指令')
}

async function handleConfirmWrite() {
  if (confirmRequireName.value && confirmTypedName.value.trim() !== currentDb.value?.name) {
    ElMessage.warning(`请准确输入数据库连接名称「${currentDb.value?.name}」`)
    return
  }
  const sqlToRun = confirmWriteSql.value
  const typed = confirmTypedName.value.trim()
  confirmWriteOpen.value = false
  await executeSql(sqlToRun, { confirmed: true, confirmDatabaseName: typed || undefined })
}

async function handleExplain(sqlText: string) {
  if (!currentDb.value || !sqlText.trim()) return
  const tabId = activeTabId.value
  const database = currentDb.value
  explaining.value = true
  tabErrors.value[tabId] = ''
  try {
    const result = await databaseApi.explainQuery(database.id, {
      schema: activeSchema.value || undefined,
      sql: sqlText.trim()
    })
    if (database === currentDb.value) tabResults.value[tabId] = result
  } catch (err) {
    if (database !== currentDb.value) return
    tabErrors.value[tabId] = isAxiosError(err) ? err.response?.data?.message || 'EXPLAIN 执行失败' : 'EXPLAIN 失败'
  } finally {
    if (database === currentDb.value) explaining.value = false
  }
}

async function handleExportResult(format: 'csv' | 'xlsx' | 'json') {
  if (!currentDb.value) return
  const sqlText = getCurrentTab().sql.trim()
  if (!sqlText) return
  exporting.value = true
  try {
    await databaseApi.exportQuery(currentDb.value.id, {
      schema: activeSchema.value || undefined,
      sql: sqlText,
      format,
      maxRows: Math.max(maxRows.value, 2000),
      fileName: `${currentDb.value.name}-${activeSchema.value || 'query'}`
    })
    ElMessage.success(`已导出 ${format.toUpperCase()} 文件`)
  } finally {
    exporting.value = false
  }
}

async function handleExportDict(format: 'markdown' | 'xlsx', tableName?: string) {
  if (!currentDb.value || !activeSchema.value) return
  exportingDict.value = true
  try {
    await databaseApi.exportDataDict(currentDb.value.id, {
      schema: activeSchema.value,
      tables: tableName ? [tableName] : undefined,
      format
    })
    ElMessage.success('数据字典导出成功')
  } finally {
    exportingDict.value = false
  }
}

function handleOpenSaveSnippet(sqlText: string) {
  quickSaveTitle.value = ''
  quickSaveScope.value = 'PERSONAL'
  quickSaveSql.value = sqlText.trim()
  quickSaveOpen.value = true
}

async function handleSaveQuickSnippet() {
  if (!quickSaveTitle.value.trim() || !quickSaveSql.value.trim()) {
    ElMessage.warning('请填写片段标题和 SQL 内容')
    return
  }
  quickSaving.value = true
  try {
    await databaseApi.createSnippet({
      title: quickSaveTitle.value.trim(),
      databaseId: currentDb.value?.id ?? null,
      projectId: currentDb.value?.projectId ?? null,
      sqlText: quickSaveSql.value.trim(),
      scope: quickSaveScope.value
    })
    ElMessage.success('已收藏为常用 SQL 片段')
    quickSaveOpen.value = false
  } finally {
    quickSaving.value = false
  }
}

async function handleTestCurrent() {
  if (!currentDb.value) return
  testing.value = true
  try {
    const res = await databaseApi.testConnection(currentDb.value.id)
    if (res.ok) {
      ElMessage.success(res.message)
      if (schemas.value.length === 0) await fetchSchemas()
    } else {
      ElMessage.error(res.message)
    }
  } finally {
    testing.value = false
  }
}
</script>

<template>
  <div class="console-page">
    <TopbarPortal target="context">
      <div v-if="currentDb" class="topbar-db-ctx">
        <el-button size="small" link :icon="ArrowLeft" @click="router.push({ name: 'assets-databases' })">
          台账
        </el-button>
        <el-select
          :model-value="currentDb.id"
          size="small"
          filterable
          style="width: 210px"
          @update:model-value="handleSwitchDatabase(Number($event))"
        >
          <el-option
            v-for="d in allDatabases"
            :key="d.id"
            :value="d.id"
            :label="`${d.name} (${ENV_META[d.env].label})`"
          />
        </el-select>
        <span
          class="pm-pill compact-pill"
          :style="{
            color: ENV_META[currentDb.env].color,
            backgroundColor: ENV_META[currentDb.env].bg,
            borderColor: ENV_META[currentDb.env].border
          }"
        >
          <span class="pm-pill-dot" :style="{ background: ENV_META[currentDb.env].dot }" />
          <span>{{ ENV_META[currentDb.env].label }}</span>
        </span>
        <span class="ro-chip" :class="currentDb.isReadOnly ? 'is-ro' : 'is-rw'">
          <el-icon :size="11">
            <Lock v-if="currentDb.isReadOnly" />
            <Unlock v-else />
          </el-icon>
          <span>{{ currentDb.isReadOnly ? '只读锁' : '允许读写' }}</span>
        </span>
      </div>
    </TopbarPortal>

    <TopbarPortal target="actions">
      <div class="pm-topbar-btn-group">
        <el-button size="small" plain :icon="Connection" :loading="testing" @click="handleTestCurrent">
          连通测试
        </el-button>
      </div>
    </TopbarPortal>

    <!-- Main Split Workspace -->
    <div v-loading="loadingDb" class="console-workspace">
      <DbObjectTree
        :schemas="schemas"
        :active-schema="activeSchema"
        :tables="tables"
        :selected-table="activeTableName"
        :loading-schemas="loadingSchemas"
        :loading-tables="loadingTables"
        :can-export="Boolean(currentDb?.canExport)"
        :exporting-dict="exportingDict"
        @update:active-schema="handleSchemaChange"
        @refresh="activeSchema ? fetchTables(activeSchema) : fetchSchemas()"
        @select-table="handleSelectTable"
        @quick-select-sql="handleQuickSelectSql"
        @export-dict="(fmt) => handleExportDict(fmt)"
      />

      <main class="console-main">
        <el-alert
          v-if="connectionError"
          :title="connectionError"
          type="error"
          show-icon
          :closable="false"
          class="m-3"
        />

        <!-- Mode A: Table Structure & Data Preview -->
        <DbTableStructurePanel
          :key="[databaseId, activeSchema, activeTableName].join('/')"
          v-if="activeTableName && currentDb && activeSchema"
          :can-export="currentDb.canExport"
          :database-id="currentDb.id"
          :schema="activeSchema"
          :table="activeTableName"
          :meta="activeTableMeta"
          :loading-meta="loadingTableMeta"
          @back-to-editor="activeTableName = null"
          @insert-select="insertSqlIntoActiveTab"
          @export-table-dict="(tbl, fmt) => handleExportDict(fmt, tbl)"
        />

        <!-- Mode B: Multi-Tab SQL Editor + Result Grid -->
        <div v-else class="sql-split">
          <div class="sql-top-pane">
            <DbSqlEditorPanel
              :key="databaseId"
              :tabs="tabs"
              :active-tab-id="activeTabId"
              :running="running"
              :explaining="explaining"
              :is-read-only="currentDb?.isReadOnly ?? true"
              :can-write="canWrite"
              :max-rows="maxRows"
              :schema-completion="schemaCompletion"
              @update:active-tab-id="activeTabId = $event"
              @update:max-rows="maxRows = $event"
              @update:tab-sql="handleUpdateTabSql"
              @add-tab="handleAddTab"
              @close-tab="handleCloseTab"
              @run="(s) => executeSql(s)"
              @cancel="handleCancelRun"
              @explain="handleExplain"
              @save-snippet="handleOpenSaveSnippet"
              @open-history="
                () => {
                  drawerTab = 'history'
                  drawerOpen = true
                }
              "
            />
          </div>

          <div class="sql-bottom-pane">
            <div v-if="activeError" class="sql-error-panel">
              <div class="sql-error-title">
                <el-icon :size="15"><Warning /></el-icon>
                <span>SQL 执行未通过 / 报错</span>
              </div>
              <pre class="sql-error-msg font-mono-code">{{ activeError }}</pre>
            </div>
            <DbResultGrid
              v-else
              :columns="activeResult?.columns ?? []"
              :rows="activeResult?.rows ?? []"
              :duration-ms="activeResult?.durationMs"
              :row-count="activeResult?.rowCount"
              :affected-rows="activeResult?.affectedRows"
              :truncated="activeResult?.truncated"
              :max-rows="activeResult?.maxRows"
              :statement-type="activeResult?.statementType"
              :warnings="activeResult?.warnings"
              :can-export="Boolean(currentDb?.canExport && activeResult && ['SELECT', 'SHOW', 'EXPLAIN'].includes(activeResult.statementType))"
              :exporting="exporting"
              @export="handleExportResult"
            />
          </div>
        </div>
      </main>
    </div>

    <!-- History & Snippets Drawer -->
    <DbHistorySnippetDrawer
      v-if="currentDb"
      :open="drawerOpen"
      :database-id="currentDb.id"
      :initial-tab="drawerTab"
      @close="drawerOpen = false"
      @apply-sql="insertSqlIntoActiveTab"
    />

    <!-- Quick Save Snippet Dialog -->
    <el-dialog v-model="quickSaveOpen" title="收藏为常用 SQL 片段" width="520px" append-to-body>
      <el-form label-position="top">
        <el-form-item label="片段标题" required>
          <el-input v-model="quickSaveTitle" placeholder="如：查询近 7 天异常单据" />
        </el-form-item>
        <el-form-item label="可见范围">
          <el-radio-group v-model="quickSaveScope" size="small">
            <el-radio-button value="PERSONAL">个人收藏</el-radio-button>
            <el-radio-button value="TEAM">团队共享</el-radio-button>
          </el-radio-group>
        </el-form-item>
        <el-form-item label="SQL 语句" required>
          <p class="text-xs text-slate-500">正文加密保存。共享后该库有查询权限的成员可查看，切勿填写真实密码或令牌。</p>
          <el-input v-model="quickSaveSql" type="textarea" :rows="5" class="font-mono-code" />
        </el-form-item>
      </el-form>
      <template #footer>
        <el-button @click="quickSaveOpen = false">取消</el-button>
        <el-button type="primary" :loading="quickSaving" @click="handleSaveQuickSnippet">保存片段</el-button>
      </template>
    </el-dialog>

    <!-- Dangerous Write Operation Confirmation Modal -->
    <el-dialog v-model="confirmWriteOpen" title="高危 SQL 变更二次确认" width="560px" append-to-body>
      <el-alert :title="confirmWriteMessage" type="warning" show-icon :closable="false" class="mb-3" />
      <div class="text-xs font-semibold text-slate-600 mb-1">即将执行的 SQL：</div>
      <pre class="confirm-sql-pre font-mono-code">{{ confirmWriteSql }}</pre>
      <div v-if="confirmRequireName && currentDb" class="mt-3">
        <div class="text-xs text-red-700 font-medium mb-1">
          当前为生产库，请输入完整连接名称 <strong class="font-mono-code">{{ currentDb.name }}</strong> 以确认执行：
        </div>
        <el-input v-model="confirmTypedName" :placeholder="currentDb.name" />
      </div>
      <template #footer>
        <el-button @click="confirmWriteOpen = false">取消</el-button>
        <el-button
          type="danger"
          :disabled="confirmRequireName && confirmTypedName.trim() !== currentDb?.name"
          @click="handleConfirmWrite"
        >
          确认执行变更
        </el-button>
      </template>
    </el-dialog>
  </div>
</template>

<style scoped>
.console-page {
  height: 100%;
  display: flex;
  flex-direction: column;
  overflow: hidden;
  background: var(--surface-canvas);
}

.topbar-db-ctx {
  display: inline-flex;
  align-items: center;
  gap: 8px;
}

.ro-chip {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  height: 22px;
  padding: 0 8px;
  border-radius: 999px;
  font-size: 11px;
  font-weight: 600;
}

.ro-chip.is-ro {
  background: var(--status-info-bg);
  color: var(--status-info-fg);
  border: 1px solid var(--status-info-border);
}

.ro-chip.is-rw {
  background: var(--status-warning-bg);
  color: var(--status-warning-fg);
  border: 1px solid var(--status-warning-border);
}

.console-workspace {
  flex: 1;
  min-height: 0;
  display: flex;
  overflow: hidden;
}

.console-main {
  flex: 1;
  min-width: 0;
  min-height: 0;
  display: flex;
  flex-direction: column;
  overflow: hidden;
}

.sql-split {
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
  overflow: hidden;
}

.sql-top-pane {
  height: 44%;
  min-height: 200px;
  border-bottom: 2px solid var(--border-default);
  display: flex;
  flex-direction: column;
  overflow: hidden;
}

.sql-bottom-pane {
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
  overflow: hidden;
}

.sql-error-panel {
  padding: 16px;
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.sql-error-title {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 13px;
  font-weight: 700;
  color: var(--status-danger-fg);
}

.sql-error-msg {
  margin: 0;
  padding: 12px;
  border-radius: 8px;
  background: var(--status-danger-bg);
  border: 1px solid var(--status-danger-border);
  color: var(--status-danger-fg);
  font-size: 12px;
  line-height: 1.55;
  white-space: pre-wrap;
  word-break: break-word;
}

.confirm-sql-pre {
  margin: 0;
  padding: 10px 12px;
  border-radius: 8px;
  background: #0f172a;
  color: #f8fafc;
  font-size: 12px;
  line-height: 1.55;
  max-height: 200px;
  overflow: auto;
  white-space: pre-wrap;
  word-break: break-all;
}
</style>

<script setup lang="ts">
import { computed, onBeforeUnmount, reactive, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { ElMessage, ElMessageBox } from 'element-plus'
import {
  Connection,
  Lock,
  Monitor,
  Plus,
  Refresh,
  Search,
  Unlock,
  Warning
} from '@element-plus/icons-vue'
import { isAxiosError } from 'axios'
import {
  ASSET_ENV_LIST,
  DATABASE_ENGINE_LIST,
  DATABASE_ENGINE_META,
  assetEnvLabels,
  serviceDatabaseRoleLabels,
  type AssetDatabaseDTO,
  type AssetEnv,
  type DatabaseEngine
} from '@proj-manager/shared'
import { databaseApi } from '@/api'
import { useAssetsStore } from '@/stores/assets'
import { useAuthStore } from '@/stores/auth'
import { useWorkspaceStore } from '@/stores/workspace'
import { useProjectColor } from '@/composables/useProjectColor'
import AssetsHeaderBar from '@/components/assets/AssetsHeaderBar.vue'
import CopyValue from '@/components/assets/CopyValue.vue'
import SecretCell from '@/components/assets/SecretCell.vue'
import DatabaseEditDialog from '@/components/assets/databases/DatabaseEditDialog.vue'
import DatabaseDetailDrawer from '@/components/assets/databases/DatabaseDetailDrawer.vue'
import { ENV_META } from '@/components/assets/ui'

const route = useRoute()
const router = useRouter()
const auth = useAuthStore()
const assets = useAssetsStore()
const workspace = useWorkspaceStore()
const { projectColor } = useProjectColor()

const rows = ref<AssetDatabaseDTO[]>([])
const loading = ref(false)
const initialLoaded = ref(false)
const batchTesting = ref(false)
const testingId = ref<number | null>(null)

const editingDb = ref<AssetDatabaseDTO | null>(null)
const editOpen = ref(false)
const detailDb = ref<AssetDatabaseDTO | null>(null)

const filters = reactive({
  keyword: typeof route.query.keyword === 'string' ? route.query.keyword : '',
  env: (typeof route.query.env === 'string' ? route.query.env : '') as '' | AssetEnv,
  engine: (typeof route.query.engine === 'string' ? route.query.engine : '') as '' | DatabaseEngine,
  projectId: typeof route.query.projectId === 'string' ? route.query.projectId : '',
  health: '' as '' | 'ONLINE' | 'FAILED' | 'UNCHECKED'
})

const canManage = computed(() => auth.can('asset:database:manage'))
const canQuery = computed(() => auth.can('asset:database:query'))

const hasActiveFilters = computed(() =>
  Boolean(filters.keyword.trim() || filters.env || filters.engine || filters.projectId || filters.health)
)

const totalCount = computed(() => assets.summary?.databases?.total ?? rows.value.length)

let seq = 0
let timer: ReturnType<typeof setTimeout> | undefined

async function fetchList(immediate = false) {
  const current = ++seq
  const run = async () => {
    loading.value = true
    try {
      const params: Record<string, unknown> = {}
      if (filters.keyword.trim()) params.keyword = filters.keyword.trim()
      if (filters.env) params.env = filters.env
      if (filters.engine) params.engine = filters.engine
      if (filters.projectId) params.projectId = Number(filters.projectId)
      if (filters.health) params.health = filters.health
      const list = await databaseApi.list(params)
      if (current === seq) {
        rows.value = list
        initialLoaded.value = true
        if (detailDb.value) {
          const refreshed = list.find((d) => d.id === detailDb.value?.id)
          detailDb.value = refreshed ?? null
        }
      }
    } finally {
      if (current === seq) loading.value = false
    }
  }
  if (timer) clearTimeout(timer)
  if (immediate || !initialLoaded.value) {
    await run()
  } else {
    timer = setTimeout(() => void run(), 150)
  }
}

watch([filters, () => assets.revision], () => {
  void fetchList(false)
}, { immediate: true, deep: true })

onBeforeUnmount(() => {
  seq++
  if (timer) clearTimeout(timer)
})

function resetFilters() {
  filters.keyword = ''
  filters.env = ''
  filters.engine = ''
  filters.projectId = ''
  filters.health = ''
}

function openCreate() {
  editingDb.value = null
  editOpen.value = true
}

function openEdit(row: AssetDatabaseDTO) {
  detailDb.value = null
  editingDb.value = row
  editOpen.value = true
}

function openConsole(row: AssetDatabaseDTO) {
  if (!row.onlineSupported) {
    ElMessage.info(`当前引擎（${DATABASE_ENGINE_META[row.engine].label}）暂仅支持台账托管，在线 SQL 工作台目前支持 MySQL / MariaDB`)
    return
  }
  detailDb.value = null
  router.push({ name: 'assets-database-console', params: { id: row.id } })
}

function jumpToServer(ip: string) {
  detailDb.value = null
  router.push({ name: 'assets-servers', query: { keyword: ip } })
}

function jumpToService(serviceName: string) {
  detailDb.value = null
  router.push({ name: 'assets-services', query: { keyword: serviceName } })
}

async function handleTestOne(row: AssetDatabaseDTO) {
  if (!row.onlineSupported) return
  testingId.value = row.id
  try {
    const res = await databaseApi.testConnection(row.id)
    if (res.ok) ElMessage.success(`${row.name}：${res.message}`)
    else ElMessage.error(`${row.name}：${res.message}`)
    await Promise.all([fetchList(true), assets.refreshSummary()])
  } finally {
    testingId.value = null
  }
}

async function handleBatchTest() {
  batchTesting.value = true
  try {
    const res = await databaseApi.testBatch()
    ElMessage.success(`批量探活完成：共 ${res.total} 个，在线 ${res.online} 个，异常 ${res.failed} 个`)
    await Promise.all([fetchList(true), assets.refreshSummary()])
  } finally {
    batchTesting.value = false
  }
}

async function handleDelete(row: AssetDatabaseDTO) {
  try {
    await ElMessageBox.confirm(`确认删除数据库连接「${row.name}」吗？删除后将无法恢复。`, '删除数据库', {
      type: 'warning',
      confirmButtonText: '确认删除',
      cancelButtonText: '取消',
      confirmButtonClass: 'el-button--danger'
    })
  } catch {
    return
  }

  try {
    await databaseApi.remove(row.id, false)
    ElMessage.success('数据库连接已删除')
    await assets.changed()
  } catch (e) {
    if (isAxiosError(e) && e.response?.status === 409 && e.response?.data?.code === 'DB_IN_USE') {
      const msg = e.response.data.message || '该数据库仍被服务关联，确认解除关联并删除吗？'
      try {
        await ElMessageBox.confirm(msg, '存在关联服务', {
          type: 'warning',
          confirmButtonText: '解除关联并删除',
          cancelButtonText: '取消',
          confirmButtonClass: 'el-button--danger'
        })
        await databaseApi.remove(row.id, true)
        ElMessage.success('已解除服务关联并删除数据库')
        await assets.changed()
      } catch {
        // user cancelled
      }
      return
    }
    const msg = isAxiosError(e) ? e.response?.data?.message || '删除失败' : '删除失败'
    ElMessage.error(msg)
  }
}

async function handleRefresh() {
  await Promise.all([fetchList(true), assets.refreshSummary()])
}
</script>

<template>
  <div class="asset-page">
    <AssetsHeaderBar kind="databases" :loading="loading" @refresh="handleRefresh">
      <template #actions>
        <el-button
          v-if="canManage"
          size="small"
          plain
          :icon="Connection"
          :loading="batchTesting"
          @click="handleBatchTest"
        >
          批量探活
        </el-button>
        <el-button v-if="canManage" size="small" type="primary" :icon="Plus" @click="openCreate">
          新增数据库
        </el-button>
      </template>
    </AssetsHeaderBar>

    <div class="asset-body">
      <!-- Quick Env Switcher + Health Pills -->
      <div class="db-perspective-bar">
        <div class="asset-segmented" role="tablist" aria-label="按环境筛选数据库">
          <button
            type="button"
            class="asset-seg-btn"
            :class="{ 'is-active': !filters.env }"
            @click="filters.env = ''"
          >
            全部环境
          </button>
          <button
            v-for="env in ASSET_ENV_LIST"
            :key="env"
            type="button"
            class="asset-seg-btn"
            :class="{ 'is-active': filters.env === env }"
            @click="filters.env = filters.env === env ? '' : env"
          >
            <span class="seg-dot" :style="{ background: ENV_META[env].dot }" />
            <span>{{ assetEnvLabels[env] }}</span>
          </button>
        </div>

        <div class="asset-quick-strip">
          <button
            type="button"
            class="asset-quick-pill"
            :class="{ 'is-active': filters.health === 'ONLINE' }"
            @click="filters.health = filters.health === 'ONLINE' ? '' : 'ONLINE'"
          >
            <span class="dot-inline is-ok" />
            <span>在线</span>
          </button>
          <button
            type="button"
            class="asset-quick-pill"
            :class="{ 'is-active': filters.health === 'FAILED' }"
            @click="filters.health = filters.health === 'FAILED' ? '' : 'FAILED'"
          >
            <span class="dot-inline is-err" />
            <span>连接异常</span>
          </button>
        </div>
      </div>

      <!-- Filter Bar -->
      <div class="asset-filter-bar">
        <el-input
          v-model="filters.keyword"
          size="small"
          clearable
          :prefix-icon="Search"
          placeholder="搜索连接名、主机、库名、账号或关联服务..."
          class="filter-search"
        />
        <el-select v-model="filters.engine" size="small" clearable filterable placeholder="数据库引擎" style="width: 132px">
          <el-option
            v-for="eng in DATABASE_ENGINE_LIST"
            :key="eng"
            :value="eng"
            :label="DATABASE_ENGINE_META[eng].label"
          />
        </el-select>
        <el-select v-model="filters.projectId" size="small" clearable filterable placeholder="关联项目" style="width: 142px">
          <el-option v-for="p in workspace.projects" :key="p.id" :value="String(p.id)" :label="p.name" />
        </el-select>
        <el-button v-if="hasActiveFilters" size="small" link type="primary" @click="resetFilters">
          重置筛选
        </el-button>
        <div class="filter-right">
          <span class="filter-count">
            <template v-if="rows.length !== totalCount">
              当前 <strong class="font-mono-code text-slate-800">{{ rows.length }}</strong> /
              <span class="font-mono-code">{{ totalCount }}</span> 条
            </template>
            <template v-else>
              共 <strong class="font-mono-code text-slate-800">{{ rows.length }}</strong> 条
            </template>
          </span>
        </div>
      </div>

      <!-- Ledger Table -->
      <div class="ledger-card">
        <div v-if="!initialLoaded && loading" class="p-6">
          <el-skeleton :rows="8" animated />
        </div>

        <div v-else class="ledger-scroll" :class="{ 'is-dimmed': loading }">
          <table class="pm-grid-table asset-ledger-table pm-table-sticky-left pm-table-sticky-right" style="min-width: 1180px">
            <colgroup>
              <col style="width: 210px" />
              <col style="width: 122px" />
              <col style="width: 102px" />
              <col style="width: 224px" />
              <col style="width: 168px" />
              <col style="width: 186px" />
              <col style="width: 112px" />
              <col style="width: 148px" />
            </colgroup>
            <thead>
              <tr>
                <th>数据库名称</th>
                <th>引擎 / 版本</th>
                <th>环境 / 权限</th>
                <th>连接地址与库名</th>
                <th>账号与加密凭据</th>
                <th>关联服务</th>
                <th>连通状态</th>
                <th>操作</th>
              </tr>
            </thead>
            <tbody>
              <tr v-if="rows.length === 0">
                <td colspan="8" class="asset-empty-td">
                  <div class="text-sm font-medium text-slate-600">
                    {{ hasActiveFilters ? '当前筛选条件下没有匹配的数据库记录' : '暂未登记数据库连接' }}
                  </div>
                  <div class="mt-2">
                    <el-button v-if="hasActiveFilters" size="small" link type="primary" @click="resetFilters">
                      重置筛选条件
                    </el-button>
                    <el-button v-else-if="canManage" size="small" type="primary" @click="openCreate">
                      登记第一个数据库
                    </el-button>
                  </div>
                </td>
              </tr>

              <tr v-for="row in rows" :key="row.id" class="pm-grid-row">
                <!-- 1. Name & Project -->
                <td class="pm-grid-cell">
                  <div class="asset-cell-stack">
                    <button type="button" class="db-name-btn truncate" title="点击查看详情与连接串" @click="detailDb = row">
                      {{ row.name }}
                    </button>
                    <div class="sub-meta-row">
                      <span v-if="row.project" class="asset-project-chip compact-chip" :title="row.project.name">
                        <span class="asset-project-dot" :style="{ background: projectColor(row.project.id) }" />
                        <span class="truncate">{{ row.project.name }}</span>
                      </span>
                      <span v-else-if="row.remark" class="asset-secondary-text truncate" :title="row.remark">
                        {{ row.remark }}
                      </span>
                    </div>
                  </div>
                </td>

                <!-- 2. Engine & Version -->
                <td class="pm-grid-cell">
                  <div class="asset-cell-stack">
                    <span
                      class="pm-pill compact-pill"
                      :style="{
                        color: DATABASE_ENGINE_META[row.engine].color,
                        backgroundColor: DATABASE_ENGINE_META[row.engine].bg,
                        borderColor: DATABASE_ENGINE_META[row.engine].border
                      }"
                    >
                      <span class="pm-pill-dot" :style="{ background: DATABASE_ENGINE_META[row.engine].dot }" />
                      <span>{{ DATABASE_ENGINE_META[row.engine].shortLabel }}</span>
                    </span>
                    <span v-if="row.lastCheckVersion" class="asset-secondary-text font-mono-code truncate" :title="row.lastCheckVersion">
                      {{ row.lastCheckVersion }}
                    </span>
                    <span v-else-if="!row.onlineSupported" class="asset-secondary-text">仅台账托管</span>
                  </div>
                </td>

                <!-- 3. Env & ReadOnly -->
                <td class="pm-grid-cell">
                  <div class="asset-cell-stack">
                    <span class="asset-dot-label">
                      <span class="dot" :style="{ background: ENV_META[row.env].dot }" />
                      <span :style="{ color: row.env === 'PROD' ? ENV_META.PROD.color : undefined }">
                        {{ ENV_META[row.env].label }}
                      </span>
                    </span>
                    <span class="ro-mini" :class="row.isReadOnly ? 'is-ro' : 'is-rw'">
                      <el-icon :size="10">
                        <Lock v-if="row.isReadOnly" />
                        <Unlock v-else />
                      </el-icon>
                      <span>{{ row.isReadOnly ? '只读锁' : '可读写' }}</span>
                    </span>
                  </div>
                </td>

                <!-- 4. Endpoint & Schema -->
                <td class="pm-grid-cell">
                  <div class="asset-cell-stack">
                    <CopyValue :value="`${row.host}:${row.port}`" click-to-copy />
                    <div class="sub-meta-row">
                      <span v-if="row.databaseName" class="schema-chip font-mono-code" :title="`默认库：${row.databaseName}`">
                        {{ row.databaseName }}
                      </span>
                      <span v-if="row.connectionMode !== 'DIRECT'" class="tunnel-chip" title="通过 SSH 隧道穿透连接">
                        SSH 隧道
                      </span>
                    </div>
                  </div>
                </td>

                <!-- 5. Account & Secret -->
                <td class="pm-grid-cell">
                  <div class="asset-cell-stack">
                    <CopyValue :value="row.username" subtle click-to-copy />
                    <SecretCell
                      :key="`list-db-${row.id}`"
                      kind="databases"
                      :id="row.id"
                      field="password"
                      :mask="row.passwordMask"
                      compact
                      label="密码"
                    />
                  </div>
                </td>

                <!-- 6. Linked Services -->
                <td class="pm-grid-cell">
                  <div v-if="row.services.length > 0" class="svc-chips">
                    <button
                      v-for="svc in row.services.slice(0, 2)"
                      :key="svc.serviceId"
                      type="button"
                      class="svc-chip"
                      :class="{ 'is-mismatch': svc.envMismatch }"
                      :title="`${svc.name} (${svc.hostIp}:${svc.port} · ${serviceDatabaseRoleLabels[svc.usageRole]})${svc.envMismatch ? ' · 跨环境连接告警' : ''}`"
                      @click="jumpToService(svc.name)"
                    >
                      <span class="truncate">{{ svc.name }}</span>
                      <span class="svc-role-mini">{{ serviceDatabaseRoleLabels[svc.usageRole].slice(0, 1) }}</span>
                    </button>
                    <button
                      v-if="row.services.length > 2"
                      type="button"
                      class="svc-more-chip font-mono-code"
                      @click="detailDb = row"
                    >
                      +{{ row.services.length - 2 }}
                    </button>
                    <el-tooltip
                      v-if="row.envMismatchCount > 0"
                      :content="`${row.envMismatchCount} 个关联服务与数据库环境不一致`"
                      placement="top"
                    >
                      <el-icon :size="13" class="text-amber-600"><Warning /></el-icon>
                    </el-tooltip>
                  </div>
                  <span v-else class="cell-empty">—</span>
                </td>

                <!-- 7. Health -->
                <td class="pm-grid-cell">
                  <div class="health-cell">
                    <el-tooltip
                      :content="row.lastCheckError || (row.lastCheckOk ? `在线 · 延迟 ${row.lastCheckLatencyMs ?? 0}ms` : '尚未测试连接')"
                      placement="top"
                    >
                      <span
                        class="health-badge"
                        :class="
                          row.lastCheckOk === true
                            ? 'is-ok'
                            : row.lastCheckOk === false
                              ? 'is-err'
                              : 'is-idle'
                        "
                      >
                        <span class="dot-inline" :class="row.lastCheckOk === true ? 'is-ok' : row.lastCheckOk === false ? 'is-err' : 'is-idle'" />
                        <span class="font-mono-code">
                          {{
                            row.lastCheckOk === true
                              ? `${row.lastCheckLatencyMs ?? 0}ms`
                              : row.lastCheckOk === false
                                ? '异常'
                                : '未测'
                          }}
                        </span>
                      </span>
                    </el-tooltip>
                    <button
                      v-if="row.onlineSupported && (canManage || canQuery)"
                      type="button"
                      class="mini-test-btn"
                      :disabled="testingId === row.id"
                      title="测试连接"
                      @click="handleTestOne(row)"
                    >
                      <el-icon :size="12" :class="{ 'is-spinning': testingId === row.id }"><Refresh /></el-icon>
                    </button>
                  </div>
                </td>

                <!-- 8. Actions -->
                <td class="pm-grid-cell">
                  <div class="asset-action-group">
                    <el-button
                      v-if="canQuery && row.onlineSupported"
                      link
                      type="primary"
                      size="small"
                      :icon="Monitor"
                      @click="openConsole(row)"
                    >
                      查询
                    </el-button>
                    <el-button v-if="canManage" link type="primary" size="small" @click="openEdit(row)">
                      编辑
                    </el-button>
                    <el-button v-if="canManage" link type="danger" size="small" @click="handleDelete(row)">
                      删除
                    </el-button>
                    <el-button v-if="!canManage && (!canQuery || !row.onlineSupported)" link type="primary" size="small" @click="detailDb = row">
                      详情
                    </el-button>
                  </div>
                </td>
              </tr>
            </tbody>
          </table>
        </div>

        <footer class="ledger-footer">
          <span class="footer-hint">
            密码采用 AES-256-GCM 加密存库 · 生产库默认启用应用层 + 会话层双重只读锁 · 点击「查询」进入沉浸式 SQL 工作台
          </span>
          <span class="footer-count font-mono-code">
            {{ rows.length !== totalCount ? `${rows.length} / ${totalCount} 条` : `共 ${rows.length} 条` }}
          </span>
        </footer>
      </div>
    </div>

    <DatabaseEditDialog
      v-if="editOpen"
      :initial="editingDb"
      @close="editOpen = false"
      @saved="fetchList(true)"
    />

    <DatabaseDetailDrawer
      :database="detailDb"
      :testing="detailDb ? testingId === detailDb.id : false"
      @close="detailDb = null"
      @edit="openEdit"
      @test="handleTestOne"
      @open-console="openConsole"
      @jump-server="jumpToServer"
      @jump-service="jumpToService"
    />
  </div>
</template>

<style scoped>
.asset-page {
  height: 100%;
  display: flex;
  flex-direction: column;
  overflow: hidden;
  background: var(--surface-canvas);
}

.asset-body {
  flex: 1;
  min-height: 0;
  padding: 12px 16px 14px;
  display: flex;
  flex-direction: column;
  gap: 10px;
  overflow: hidden;
}

.db-perspective-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  flex-wrap: wrap;
  flex-shrink: 0;
}

.seg-dot,
.dot-inline {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  flex-shrink: 0;
}

.dot-inline.is-ok {
  background: #16a34a;
}

.dot-inline.is-err {
  background: #dc2626;
}

.dot-inline.is-idle {
  background: #94a3b8;
}

.asset-filter-bar {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
  flex-shrink: 0;
}

.filter-search {
  width: 270px;
}

.filter-right {
  margin-left: auto;
  display: inline-flex;
  align-items: center;
  gap: 10px;
}

.filter-count {
  font-size: 12px;
  color: var(--text-muted);
}

.ledger-card {
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
  background: var(--surface-card);
  border: 1px solid var(--border-subtle);
  border-radius: 10px;
  overflow: hidden;
}

.ledger-scroll {
  flex: 1;
  min-height: 0;
  overflow: auto;
  transition: opacity 140ms ease;
}

.ledger-scroll.is-dimmed {
  opacity: 0.6;
}

.ledger-footer {
  padding: 8px 16px;
  border-top: 1px solid var(--border-subtle);
  background: var(--surface-subtle);
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  flex-shrink: 0;
}

.footer-hint {
  font-size: 11.5px;
  color: var(--text-muted);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.footer-count {
  font-size: 12px;
  color: var(--text-secondary);
  flex-shrink: 0;
}

.db-name-btn {
  border: none;
  background: transparent;
  padding: 0;
  font-size: 13px;
  font-weight: 600;
  color: var(--text-primary);
  text-align: left;
  cursor: pointer;
  max-width: 100%;
}

.db-name-btn:hover {
  color: var(--brand-primary);
}

.sub-meta-row {
  display: flex;
  align-items: center;
  gap: 5px;
  min-width: 0;
}

.compact-chip {
  max-width: 170px;
  font-size: 11px;
}

.ro-mini {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  font-size: 10.5px;
  font-weight: 600;
}

.ro-mini.is-ro {
  color: var(--status-info-fg);
}

.ro-mini.is-rw {
  color: var(--status-warning-fg);
}

.schema-chip {
  display: inline-flex;
  align-items: center;
  max-width: 130px;
  padding: 0 5px;
  height: 18px;
  border-radius: 4px;
  background: var(--surface-hover);
  color: var(--text-secondary);
  font-size: 11px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.tunnel-chip {
  display: inline-flex;
  align-items: center;
  padding: 0 5px;
  height: 18px;
  border-radius: 4px;
  background: var(--status-purple-bg);
  border: 1px solid var(--status-purple-border);
  color: var(--status-purple-fg);
  font-size: 10.5px;
  font-weight: 600;
  white-space: nowrap;
}

.svc-chips {
  display: flex;
  align-items: center;
  gap: 4px;
  flex-wrap: wrap;
}

.svc-chip {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  max-width: 130px;
  height: 21px;
  padding: 0 6px;
  border-radius: 5px;
  border: 1px solid var(--border-subtle);
  background: var(--surface-card);
  color: var(--text-secondary);
  font-size: 11px;
  cursor: pointer;
}

.svc-chip:hover {
  border-color: var(--brand-primary);
  color: var(--brand-primary);
}

.svc-chip.is-mismatch {
  border-color: var(--status-warning-border);
  background: var(--status-warning-bg);
  color: var(--status-warning-fg);
}

.svc-role-mini {
  padding: 0 3px;
  border-radius: 3px;
  background: var(--surface-track);
  font-size: 10px;
  font-weight: 700;
  flex-shrink: 0;
}

.svc-more-chip {
  height: 21px;
  padding: 0 6px;
  border-radius: 5px;
  border: 1px dashed var(--border-default);
  background: transparent;
  color: var(--text-muted);
  font-size: 11px;
  cursor: pointer;
}

.cell-empty {
  font-size: 12px;
  color: var(--text-muted);
  opacity: 0.55;
}

.health-cell {
  display: inline-flex;
  align-items: center;
  gap: 5px;
}

.health-badge {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  height: 21px;
  padding: 0 7px;
  border-radius: 999px;
  font-size: 11px;
  font-weight: 600;
}

.health-badge.is-ok {
  background: var(--status-success-bg);
  color: var(--status-success-fg);
  border: 1px solid var(--status-success-border);
}

.health-badge.is-err {
  background: var(--status-danger-bg);
  color: var(--status-danger-fg);
  border: 1px solid var(--status-danger-border);
}

.health-badge.is-idle {
  background: var(--surface-subtle);
  color: var(--text-muted);
  border: 1px solid var(--border-subtle);
}

.mini-test-btn {
  width: 22px;
  height: 22px;
  border-radius: 5px;
  border: 1px solid transparent;
  background: transparent;
  color: var(--text-muted);
  display: inline-grid;
  place-items: center;
  cursor: pointer;
}

.mini-test-btn:hover:not(:disabled) {
  background: var(--brand-soft);
  color: var(--brand-primary);
}

.is-spinning {
  animation: db-spin 0.8s linear infinite;
}

@keyframes db-spin {
  from {
    transform: rotate(0deg);
  }
  to {
    transform: rotate(360deg);
  }
}
</style>

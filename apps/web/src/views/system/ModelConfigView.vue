<script setup lang="ts">
import { computed, onMounted, reactive, ref } from 'vue'
import dayjs from 'dayjs'
import { ElMessage, ElMessageBox } from 'element-plus'
import {
  CopyDocument,
  Document,
  Lock,
  Plus,
  Refresh,
  Search,
  StarFilled
} from '@element-plus/icons-vue'
import {
  BAILIAN_REGIONS,
  BAILIAN_REGION_NAMES,
  MODEL_PROVIDER_NAMES,
  type BailianRegion,
  type ModelConfigItemDTO,
  type ModelProvider
} from '@proj-manager/shared'
import { modelApi } from '@/api/model'
import { copyText } from '@/utils/clipboard'
import ModelConfigDrawer from '@/components/system/ModelConfigDrawer.vue'
import ModelGuideDrawer from '@/components/system/ModelGuideDrawer.vue'

const configs = ref<ModelConfigItemDTO[]>([])
const environmentModel = ref('')
const loading = ref(false)
const settingPrimaryId = ref<number | null>(null)
const testingRowId = ref<number | null>(null)

const filters = reactive({
  status: '' as '' | 'enabled' | 'disabled',
  provider: '' as '' | ModelProvider,
  region: '' as '' | BailianRegion,
  keyword: ''
})

const drawerVisible = ref(false)
const editingItem = ref<ModelConfigItemDTO | null>(null)
const guideDrawerVisible = ref(false)

const primaryConfig = computed(() => configs.value.find((c) => c.isPrimary) ?? null)

function isRowComplete(row: ModelConfigItemDTO): boolean {
  if (row.provider === 'environment') return Boolean(environmentModel.value)
  return Boolean(row.model.trim() && row.baseUrl && row.hasKey)
}

const primaryReady = computed(() =>
  Boolean(primaryConfig.value && primaryConfig.value.enabled && isRowComplete(primaryConfig.value))
)

const activeModelLabel = computed(() => {
  if (primaryReady.value && primaryConfig.value) {
    return primaryConfig.value.provider === 'environment'
      ? environmentModel.value || '服务端环境变量'
      : primaryConfig.value.model
  }
  if (configs.value.length === 0 && environmentModel.value) {
    return `${environmentModel.value}（环境变量）`
  }
  return ''
})

type PillTone = 'success' | 'warning' | 'info' | 'neutral'

const headerPill = computed<{ text: string; tone: PillTone }>(() => {
  if (primaryReady.value && primaryConfig.value) {
    return { text: `主配置生效中：${primaryConfig.value.name}`, tone: 'success' }
  }
  if (primaryConfig.value) {
    const prefix = !isRowComplete(primaryConfig.value) ? '主配置未就绪' : '主配置已停用'
    return { text: `${prefix}：${primaryConfig.value.name}`, tone: 'warning' }
  }
  if (configs.value.length === 0 && environmentModel.value) {
    return { text: `使用环境变量：${environmentModel.value}`, tone: 'info' }
  }
  return { text: '尚未设置主配置（本地规则）', tone: 'neutral' }
})

const stats = computed(() => {
  const list = configs.value
  return {
    total: list.length,
    enabled: list.filter((c) => c.enabled).length,
    disabled: list.filter((c) => !c.enabled).length,
    bailian: list.filter((c) => c.provider === 'bailian').length,
    environment: list.filter((c) => c.provider === 'environment').length
  }
})

const hasActiveFilters = computed(
  () =>
    Boolean(filters.status) ||
    Boolean(filters.provider) ||
    Boolean(filters.region) ||
    Boolean(filters.keyword.trim())
)

const filteredConfigs = computed(() => {
  const kw = filters.keyword.trim().toLowerCase()
  return configs.value.filter((c) => {
    if (filters.status === 'enabled' && !c.enabled) return false
    if (filters.status === 'disabled' && c.enabled) return false
    if (filters.provider && c.provider !== filters.provider) return false
    if (filters.region && (c.provider !== 'bailian' || c.region !== filters.region)) return false
    if (kw) {
      const hay = [
        c.name,
        MODEL_PROVIDER_NAMES[c.provider],
        c.model,
        c.region,
        BAILIAN_REGION_NAMES[c.region],
        c.workspace,
        c.baseUrl,
        c.remark || ''
      ]
        .join(' ')
        .toLowerCase()
      if (!hay.includes(kw)) return false
    }
    return true
  })
})

function resetFilters() {
  filters.status = ''
  filters.provider = ''
  filters.region = ''
  filters.keyword = ''
}

type QuickPreset = 'all' | 'enabled' | 'disabled' | 'bailian' | 'environment'

function applyQuickFilter(preset: QuickPreset) {
  filters.status = ''
  filters.provider = ''
  if (preset === 'enabled') filters.status = 'enabled'
  else if (preset === 'disabled') filters.status = 'disabled'
  else if (preset === 'bailian') filters.provider = 'bailian'
  else if (preset === 'environment') filters.provider = 'environment'
}

function isQuickFilterActive(preset: QuickPreset): boolean {
  if (preset === 'all') return !filters.status && !filters.provider
  if (preset === 'enabled') return filters.status === 'enabled' && !filters.provider
  if (preset === 'disabled') return filters.status === 'disabled' && !filters.provider
  if (preset === 'bailian') return !filters.status && filters.provider === 'bailian'
  return !filters.status && filters.provider === 'environment'
}

function getRowClassName({ row }: { row: ModelConfigItemDTO }) {
  if (row.isPrimary) return 'is-primary-row'
  if (!row.enabled) return 'is-disabled-row'
  return ''
}

function displayModel(row: ModelConfigItemDTO): string {
  if (row.provider === 'environment') return environmentModel.value || row.model || '服务端环境变量'
  return row.model
}

function providerLabel(row: ModelConfigItemDTO): string {
  return MODEL_PROVIDER_NAMES[row.provider]
}

function regionLabel(row: ModelConfigItemDTO): string {
  return BAILIAN_REGION_NAMES[row.region]
}

async function loadConfigs() {
  loading.value = true
  try {
    const res = await modelApi.listConfigs()
    configs.value = res.items
    environmentModel.value = res.environmentModel
  } finally {
    loading.value = false
  }
}

function openCreateDialog() {
  editingItem.value = null
  drawerVisible.value = true
}

function openEditDialog(row: ModelConfigItemDTO) {
  editingItem.value = row
  drawerVisible.value = true
}

async function handleRowTest(row: ModelConfigItemDTO) {
  if (testingRowId.value) return
  testingRowId.value = row.id
  try {
    const { result } = await modelApi.testConfigItem(row.id)
    if (result.ok) ElMessage.success(result.message)
    else ElMessage.error(result.message)
    await loadConfigs()
  } finally {
    testingRowId.value = null
  }
}

async function handleSetPrimary(row: ModelConfigItemDTO) {
  if (row.isPrimary || settingPrimaryId.value) return
  try {
    await ElMessageBox.confirm(
      `确定将「${row.name}」（模型：${displayModel(row)}）设为当前主配置吗？${
        row.enabled ? '' : '（该配置当前为停用状态，设为主配置将自动启用）'
      }主配置全局仅保留一个，切换后下次生成研发周报时将使用该模型。`,
      '切换大模型主配置',
      {
        type: 'info',
        confirmButtonText: '设为主配置',
        cancelButtonText: '取消'
      }
    )
  } catch {
    return
  }

  settingPrimaryId.value = row.id
  try {
    await modelApi.setPrimaryConfig(row.id)
    ElMessage.success(`已将「${row.name}」设为当前主配置`)
    await loadConfigs()
  } finally {
    settingPrimaryId.value = null
  }
}

async function handleDelete(row: ModelConfigItemDTO) {
  const warnSuffix = row.isPrimary
    ? '这是最后一套大模型配置，删除后周报将回退为本地规则归纳（或服务端环境变量）。'
    : '删除后不影响当前正在生效的主配置。'

  try {
    await ElMessageBox.confirm(`确定删除大模型配置「${row.name}」吗？${warnSuffix}`, '删除大模型配置', {
      type: 'warning',
      confirmButtonText: '确认删除',
      cancelButtonText: '取消',
      confirmButtonClass: 'el-button--danger'
    })
  } catch {
    return
  }

  await modelApi.deleteConfig(row.id)
  ElMessage.success(`已删除大模型配置「${row.name}」`)
  await loadConfigs()
}

async function handleCopy(text: string, label: string) {
  try {
    await copyText(text)
    ElMessage.success(`已复制${label}`)
  } catch {
    ElMessage.error('复制失败，请手动选中复制')
  }
}

function formatTime(iso: string | null | undefined, fmt = 'MM-DD HH:mm') {
  if (!iso) return '—'
  return dayjs(iso).format(fmt)
}

onMounted(() => {
  void loadConfigs()
})
</script>

<template>
  <div class="sys-page">
    <header class="sys-header">
      <div class="header-top">
        <div>
          <div class="title-row">
            <h1 class="page-title">大模型配置</h1>
            <span class="pm-kicker">LLM CONFIGS</span>
            <span class="pm-pill compact-pill" :class="`tone-${headerPill.tone}`">
              <span class="pm-pill-dot" />
              {{ headerPill.text }}
            </span>
          </div>
          <p class="page-sub">
            支持保存多套阿里云百炼等大模型接入配置并指定唯一主配置，保存后对所有有周报导出权限的成员生效；API Key 经 AES-256-GCM 加密存库
          </p>
        </div>

        <div class="header-actions">
          <el-button size="small" :icon="Document" @click="guideDrawerVisible = true">
            接入说明
          </el-button>
          <el-button size="small" :icon="Refresh" :loading="loading" @click="loadConfigs">
            刷新
          </el-button>
          <el-button size="small" type="primary" :icon="Plus" @click="openCreateDialog">
            新增模型配置
          </el-button>
        </div>
      </div>

      <div class="summary-strip">
        <button
          type="button"
          class="sum-chip sum-chip-btn"
          :class="{ 'is-active': isQuickFilterActive('all') }"
          :aria-pressed="isQuickFilterActive('all')"
          @click="applyQuickFilter('all')"
        >
          <span class="sum-label">全部配置</span>
          <span class="sum-val font-mono-code text-slate-900">{{ stats.total }}</span>
        </button>

        <button
          type="button"
          class="sum-chip sum-chip-btn"
          :class="{ 'is-active': isQuickFilterActive('enabled') }"
          :aria-pressed="isQuickFilterActive('enabled')"
          @click="applyQuickFilter('enabled')"
        >
          <span class="sum-label">启用中</span>
          <span class="sum-val font-mono-code text-emerald-700">{{ stats.enabled }}</span>
        </button>

        <button
          type="button"
          class="sum-chip sum-chip-btn"
          :class="{ 'is-active': isQuickFilterActive('disabled') }"
          :aria-pressed="isQuickFilterActive('disabled')"
          @click="applyQuickFilter('disabled')"
        >
          <span class="sum-label">已停用</span>
          <span class="sum-val font-mono-code text-slate-500">{{ stats.disabled }}</span>
        </button>

        <button
          type="button"
          class="sum-chip sum-chip-btn"
          :class="{ 'is-active': isQuickFilterActive('bailian') }"
          :aria-pressed="isQuickFilterActive('bailian')"
          @click="applyQuickFilter('bailian')"
        >
          <span class="sum-label">阿里云百炼</span>
          <span class="sum-val font-mono-code text-blue-600">{{ stats.bailian }}</span>
        </button>

        <button
          v-if="stats.environment > 0 || environmentModel"
          type="button"
          class="sum-chip sum-chip-btn"
          :class="{ 'is-active': isQuickFilterActive('environment') }"
          :aria-pressed="isQuickFilterActive('environment')"
          @click="applyQuickFilter('environment')"
        >
          <span class="sum-label">服务端环境</span>
          <span class="sum-val font-mono-code text-teal-700">{{ stats.environment }}</span>
        </button>

        <div class="sum-sep" />

        <div class="sum-chip">
          <span class="sum-label">当前生效模型</span>
          <span v-if="activeModelLabel" class="text-xs font-semibold text-blue-700 font-mono-code">
            {{ activeModelLabel }}
          </span>
          <span v-else class="text-xs text-amber-600 font-medium">本地规则归纳（未启用 AI）</span>
        </div>
      </div>
    </header>

    <div class="sys-body">
      <div class="filter-bar">
        <el-select v-model="filters.status" size="small" clearable placeholder="全部状态" class="w-28">
          <el-option label="启用中" value="enabled" />
          <el-option label="已停用" value="disabled" />
        </el-select>

        <el-select v-model="filters.region" size="small" clearable placeholder="全部地域" class="w-36">
          <el-option
            v-for="region in BAILIAN_REGIONS"
            :key="region"
            :value="region"
            :label="BAILIAN_REGION_NAMES[region]"
          />
        </el-select>

        <el-input
          v-model="filters.keyword"
          size="small"
          clearable
          :prefix-icon="Search"
          placeholder="搜索配置名称 / 模型名称 / 业务空间 / 备注..."
          class="w-72"
        />

        <el-button v-if="hasActiveFilters" size="small" link type="primary" @click="resetFilters">
          重置筛选
        </el-button>

        <span class="filter-count font-mono-code">
          显示 {{ filteredConfigs.length }} / 共 {{ configs.length }} 套配置
        </span>
      </div>

      <div class="table-card">
        <div v-if="loading && configs.length === 0" class="p-6">
          <el-skeleton :rows="6" animated />
        </div>

        <el-table
          v-else
          :data="filteredConfigs"
          size="small"
          height="100%"
          :class="{ 'is-dimmed': loading }"
          :row-class-name="getRowClassName"
        >
          <template #empty>
            <div class="py-12 text-center">
              <div class="text-sm font-medium text-slate-700">
                {{ hasActiveFilters ? '当前筛选条件下暂无匹配的大模型配置' : '尚未添加大模型配置' }}
              </div>
              <p class="text-xs text-slate-400 mt-1 mb-3">
                可保存多套不同地域、业务空间或模型档位的配置，并指定唯一主配置用于周报 AI 归纳
              </p>
              <el-button v-if="hasActiveFilters" size="small" link type="primary" @click="resetFilters">
                重置筛选条件
              </el-button>
              <el-button v-else size="small" type="primary" :icon="Plus" @click="openCreateDialog">
                新增第一套大模型配置
              </el-button>
            </div>
          </template>

          <el-table-column label="配置名称 / 备注" min-width="220">
            <template #default="{ row }">
              <div class="cell-stack">
                <div class="flex items-center gap-2 flex-wrap">
                  <span class="cfg-name">{{ row.name }}</span>
                  <span v-if="row.isPrimary" class="primary-badge">
                    <el-icon :size="11"><StarFilled /></el-icon>
                    <span>主配置</span>
                  </span>
                </div>
                <span class="cell-sub truncate" :title="row.remark || providerLabel(row)">
                  {{ providerLabel(row) }}<template v-if="row.remark"> · {{ row.remark }}</template>
                </span>
              </div>
            </template>
          </el-table-column>

          <el-table-column label="模型 / 接入地址" min-width="270">
            <template #default="{ row }">
              <div class="cell-stack">
                <div class="flex items-center gap-1.5 flex-wrap">
                  <span class="font-mono-code text-[12.5px] font-semibold text-slate-800">
                    {{ displayModel(row) }}
                  </span>
                  <span v-if="row.provider === 'bailian'" class="prefix-tag">{{ regionLabel(row) }}</span>
                  <span v-if="row.provider === 'bailian' && row.workspace" class="prefix-tag font-mono-code">
                    {{ row.workspace }}
                  </span>
                </div>
                <template v-if="row.provider === 'bailian'">
                  <button
                    v-if="row.baseUrl"
                    type="button"
                    class="copy-mono-btn font-mono-code"
                    title="点击复制 OpenAI Base URL"
                    @click="handleCopy(row.baseUrl, '接入地址')"
                  >
                    <span class="truncate">{{ row.baseUrl }}</span>
                    <el-icon :size="11" class="opacity-65 shrink-0"><CopyDocument /></el-icon>
                  </button>
                  <span v-else class="text-[11px] text-amber-600">未填写业务空间 ID</span>
                </template>
                <span v-else class="text-[11px] text-slate-400">地址与密钥由服务端环境变量维护</span>
              </div>
            </template>
          </el-table-column>

          <el-table-column label="API 凭证" width="150">
            <template #default="{ row }">
              <span v-if="row.provider === 'environment'" class="pm-pill compact-pill tone-info">
                服务端环境变量
              </span>
              <div v-else-if="row.hasKey" class="cell-stack">
                <span class="sec-inline">
                  <el-icon :size="11"><Lock /></el-icon>
                  <span>已加密托管</span>
                </span>
                <span class="font-mono-code text-[11px] text-slate-500">AES-256-GCM</span>
              </div>
              <span v-else class="pm-pill compact-pill tone-warning">未配置密钥</span>
            </template>
          </el-table-column>

          <el-table-column label="最近测试" width="146">
            <template #default="{ row }">
              <div v-if="row.lastTestAt" class="cell-stack">
                <el-tooltip
                  :content="row.lastTestMessage || ''"
                  :disabled="!row.lastTestMessage"
                  placement="top"
                >
                  <span
                    class="pm-pill compact-pill w-fit"
                    :class="row.lastTestOk ? 'tone-success' : 'tone-danger'"
                  >
                    <span class="pm-pill-dot" />
                    {{ row.lastTestOk ? '连通正常' : '测试失败' }}
                  </span>
                </el-tooltip>
                <span class="font-mono-code text-[11px] text-slate-400">
                  {{ formatTime(row.lastTestAt) }}
                </span>
              </div>
              <span v-else class="text-xs text-slate-400">尚未测试</span>
            </template>
          </el-table-column>

          <el-table-column label="状态" width="92">
            <template #default="{ row }">
              <span class="pm-pill compact-pill" :class="row.enabled ? 'tone-success' : 'tone-neutral'">
                <span class="pm-pill-dot" />
                {{ row.enabled ? '启用中' : '已停用' }}
              </span>
            </template>
          </el-table-column>

          <el-table-column label="操作" width="268" fixed="right">
            <template #default="{ row }">
              <div class="action-group">
                <el-tooltip
                  :disabled="isRowComplete(row)"
                  content="请先编辑补齐接入地址、模型名称与 API Key 后再测试"
                  placement="top"
                >
                  <span>
                    <el-button
                      size="small"
                      link
                      type="primary"
                      :loading="testingRowId === row.id"
                      :disabled="!isRowComplete(row)"
                      @click="handleRowTest(row)"
                    >
                      测试
                    </el-button>
                  </span>
                </el-tooltip>

                <template v-if="!row.isPrimary">
                  <el-tooltip
                    :disabled="isRowComplete(row)"
                    content="请先完善接入地址、模型名称与 API Key 后再设为主配置"
                    placement="top"
                  >
                    <span>
                      <el-button
                        size="small"
                        link
                        type="primary"
                        :loading="settingPrimaryId === row.id"
                        :disabled="!isRowComplete(row)"
                        @click="handleSetPrimary(row)"
                      >
                        设为主配置
                      </el-button>
                    </span>
                  </el-tooltip>
                </template>
                <span v-else class="active-primary-text">当前主配置</span>

                <el-button size="small" link type="primary" @click="openEditDialog(row)">编辑</el-button>

                <el-tooltip
                  v-if="row.isPrimary && configs.length > 1"
                  content="当前为主配置，请先将其他配置设为主配置后再删除"
                  placement="top"
                >
                  <span>
                    <el-button size="small" link type="danger" disabled>删除</el-button>
                  </span>
                </el-tooltip>
                <el-button v-else size="small" link type="danger" @click="handleDelete(row)">
                  删除
                </el-button>
              </div>
            </template>
          </el-table-column>
        </el-table>
      </div>
    </div>

    <ModelConfigDrawer
      v-model="drawerVisible"
      :editing-item="editingItem"
      :configs-count="configs.length"
      :environment-model="environmentModel"
      @saved="loadConfigs"
    />

    <ModelGuideDrawer v-model="guideDrawerVisible" />
  </div>
</template>

<style scoped>
.sys-page {
  height: 100%;
  display: flex;
  flex-direction: column;
  overflow: hidden;
}

.sys-header {
  padding: 12px 20px 10px;
  background: var(--surface-card);
  border-bottom: 1px solid var(--border-subtle);
  display: flex;
  flex-direction: column;
  gap: 8px;
  flex-shrink: 0;
}

.header-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  flex-wrap: wrap;
}

.title-row {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
}

.page-title {
  margin: 0;
  font-size: 18px;
  font-weight: 700;
  line-height: 1.3;
  letter-spacing: -0.01em;
  color: var(--text-primary);
}

.page-sub {
  margin: 3px 0 0;
  font-size: 12px;
  color: var(--text-muted);
}

.header-actions {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.header-actions :deep(.el-button + .el-button) {
  margin-left: 0;
}

.summary-strip {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px 12px;
}

.sum-chip {
  display: inline-flex;
  align-items: baseline;
  gap: 5px;
}

.sum-chip-btn {
  padding: 2px 9px;
  border: 1px solid var(--border-subtle);
  border-radius: 7px;
  background: var(--surface-card);
  font-family: inherit;
  cursor: pointer;
  transition:
    border-color 120ms var(--ease-out-expo),
    background-color 120ms var(--ease-out-expo),
    transform 120ms var(--ease-out-expo);
}

.sum-chip-btn:hover {
  border-color: var(--border-strong);
  background: var(--surface-hover);
  transform: translateY(-0.5px);
}

.sum-chip-btn.is-active {
  border-color: var(--brand-primary);
  background: var(--brand-soft);
}

.sum-label {
  font-size: 12px;
  color: var(--text-muted);
}

.sum-val {
  font-size: 15px;
  font-weight: 700;
}

.sum-sep {
  width: 1px;
  height: 14px;
  background: var(--border-default);
}

.sys-body {
  flex: 1;
  min-height: 0;
  padding: 12px 20px 16px;
  display: flex;
  flex-direction: column;
  gap: 10px;
  overflow: hidden;
}

.filter-bar {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
  flex-shrink: 0;
}

.filter-count {
  margin-left: auto;
  font-size: 11.5px;
  color: var(--text-muted);
}

.table-card {
  flex: 1;
  min-height: 0;
  background: var(--surface-card);
  border: 1px solid var(--border-subtle);
  border-radius: 10px;
  overflow: hidden;
}

.table-card :deep(.is-primary-row > td) {
  background: var(--surface-subtle);
}

.table-card :deep(.is-primary-row:hover > td) {
  background: var(--brand-soft) !important;
}

.table-card :deep(.is-disabled-row) {
  opacity: 0.72;
}

.is-dimmed {
  opacity: 0.58;
  transition: opacity 150ms var(--ease-out-expo);
}

.cell-stack {
  display: flex;
  flex-direction: column;
  gap: 3px;
  padding: 2px 0;
  min-width: 0;
}

.cfg-name {
  font-size: 13px;
  font-weight: 700;
  color: var(--text-primary);
}

.primary-badge {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  padding: 1px 7px;
  border-radius: 999px;
  font-size: 11px;
  font-weight: 700;
  color: var(--status-info-fg);
  background: var(--status-info-bg);
  border: 1px solid var(--status-info-border);
  line-height: 16px;
}

.cell-sub {
  font-size: 11.5px;
  color: var(--text-muted);
}

.prefix-tag {
  font-size: 10.5px;
  color: var(--text-secondary);
  background: var(--surface-hover);
  border: 1px solid var(--border-subtle);
  border-radius: 4px;
  padding: 0 5px;
  line-height: 17px;
}

.copy-mono-btn {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  border: none;
  background: transparent;
  padding: 0;
  font-size: 11.5px;
  color: var(--text-muted);
  cursor: pointer;
  max-width: 100%;
  transition: color 120ms var(--ease-out-expo);
}

.copy-mono-btn:hover {
  color: var(--brand-primary);
}

.sec-inline {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  font-size: 11.5px;
  font-weight: 600;
  color: var(--status-success-fg);
}

.action-group {
  display: inline-flex;
  align-items: center;
  justify-content: flex-start;
  gap: 10px;
}

.action-group :deep(.el-button.is-link) {
  padding-inline: 0;
  border-inline-width: 0;
}

.action-group :deep(.el-button + .el-button) {
  margin-left: 0;
}

.active-primary-text {
  font-size: 12px;
  font-weight: 600;
  color: var(--status-success-fg);
}

.tone-success {
  color: var(--status-success-fg);
  background: var(--status-success-bg);
  border-color: var(--status-success-border);
}
.tone-success .pm-pill-dot {
  background: #16a34a;
}

.tone-warning {
  color: var(--status-warning-fg);
  background: var(--status-warning-bg);
  border-color: var(--status-warning-border);
}
.tone-warning .pm-pill-dot {
  background: #d97706;
}

.tone-danger {
  color: var(--status-danger-fg);
  background: var(--status-danger-bg);
  border-color: var(--status-danger-border);
}
.tone-danger .pm-pill-dot {
  background: #dc2626;
}

.tone-info {
  color: var(--status-info-fg);
  background: var(--status-info-bg);
  border-color: var(--status-info-border);
}
.tone-info .pm-pill-dot {
  background: #2563eb;
}

.tone-neutral {
  color: var(--status-neutral-fg);
  background: var(--status-neutral-bg);
  border-color: var(--status-neutral-border);
}
.tone-neutral .pm-pill-dot {
  background: #94a3b8;
}
</style>

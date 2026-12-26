<script setup lang="ts" generic="K extends AssetKind">
import { computed, onBeforeUnmount, ref, shallowRef, watch } from 'vue'
import { useRoute } from 'vue-router'
import { ElMessage, ElMessageBox } from 'element-plus'
import { Filter, Plus, Search, Warning } from '@element-plus/icons-vue'
import {
  assetEnvLabels,
  assetPanelLabels,
  assetStatusLabels,
  type AssetKind,
  type AssetRows,
  type AssetServiceDTO
} from '@proj-manager/shared'
import { assetApi } from '@/api'
import { useAssetsStore } from '@/stores/assets'
import { useWorkspaceStore } from '@/stores/workspace'
import { useAuthStore } from '@/stores/auth'
import AssetsHeaderBar from './AssetsHeaderBar.vue'
import AssetEditDialog from './AssetEditDialog.vue'
import { providers } from './fields'
import { ASSET_VIEW_META } from './ui'

const props = withDefaults(
  defineProps<{
    kind: K
    footerHint?: string
    defaultFilters?: Record<string, string | number | boolean>
    hideFilters?: string[]
    secondaryFilters?: string[]
    cardMode?: boolean
    createPreset?: (filters: Record<string, string | number | boolean>) => Record<string, unknown>
  }>(),
  {
    footerHint: undefined,
    defaultFilters: () => ({}),
    hideFilters: () => [],
    secondaryFilters: () => [],
    cardMode: false,
    createPreset: undefined
  }
)

const workspace = useWorkspaceStore()
const assets = useAssetsStore()
const auth = useAuthStore()
const route = useRoute()

const configs: Record<AssetKind, string[]> = {
  servers: ['env', 'provider', 'panelType', 'projectId', 'status', 'onlyWarning'],
  services: ['env', 'hostIp', 'redisHost', 'projectId'],
  miniPrograms: ['urgency', 'projectId'],
  cloudAccounts: ['provider']
}

function buildInitialFilters(): Record<string, string | number | boolean> {
  const allowed = new Set(['keyword', ...configs[props.kind]])
  const fromQuery: Record<string, string | number | boolean> = {}
  for (const [k, raw] of Object.entries(route.query)) {
    if (!allowed.has(k) || typeof raw !== 'string' || !raw.trim()) continue
    if (k === 'onlyWarning') {
      if (raw === 'true') fromQuery[k] = true
    } else {
      fromQuery[k] = raw.trim()
    }
  }
  if (Object.keys(fromQuery).length > 0) {
    return fromQuery
  }
  return { ...props.defaultFilters }
}

const filters = ref<Record<string, string | number | boolean>>(buildInitialFilters())
const rows = shallowRef<AssetRows[K][]>([])
const allHostIps = ref<string[]>([])
const allRedisHosts = ref<string[]>([])
const editing = shallowRef<Record<string, unknown> | null>(null)
const loading = ref(false)
const initialLoaded = ref(false)

const canEdit = computed(() => {
  if (props.kind === 'servers') return auth.can('asset:server:manage')
  if (props.kind === 'services') return auth.can('asset:service:manage')
  if (props.kind === 'miniPrograms') return auth.can('asset:miniprogram:manage')
  return auth.can('asset:cloud_account:manage')
})
const canDelete = computed(() => {
  if (props.kind === 'services') return auth.can('asset:service:delete')
  return canEdit.value
})
const viewMeta = computed(() => ASSET_VIEW_META[props.kind])

const hiddenSet = computed(() => new Set(props.hideFilters))
const secondarySet = computed(() => new Set(props.secondaryFilters))

const visiblePrimaryKeys = computed(() =>
  configs[props.kind].filter((k) => !hiddenSet.value.has(k) && !secondarySet.value.has(k))
)
const visibleSecondaryKeys = computed(() =>
  configs[props.kind].filter((k) => !hiddenSet.value.has(k) && secondarySet.value.has(k))
)

const activeSecondaryCount = computed(() =>
  visibleSecondaryKeys.value.filter((k) => {
    const v = filters.value[k]
    return v !== '' && v !== undefined && v !== null && v !== false
  }).length
)

function isNonEmptyFilterVal(v: string | number | boolean | undefined): boolean {
  return v !== '' && v !== undefined && v !== null && v !== false
}

const hasActiveFilters = computed(() => {
  const keys = new Set([...Object.keys(filters.value), ...Object.keys(props.defaultFilters)])
  for (const k of keys) {
    const cur = filters.value[k]
    const def = props.defaultFilters[k]
    const curVal = isNonEmptyFilterVal(cur) ? cur : undefined
    const defVal = isNonEmptyFilterVal(def) ? def : undefined
    if (curVal !== defVal) return true
  }
  return false
})

const options = computed<Record<string, { label: string; width: string; values: Record<string, string> }>>(
  () => ({
    env: {
      label: '全部环境',
      width: '108px',
      values: props.kind === 'services' ? { PROD: '生产', STAGING: '预发布', TEST: '测试' } : assetEnvLabels
    },
    provider: { label: '云厂商', width: '112px', values: providers },
    panelType: { label: '面板类型', width: '116px', values: assetPanelLabels },
    status: { label: '运行状态', width: '112px', values: assetStatusLabels },
    urgency: {
      label: '年审状态',
      width: '132px',
      values: { EXPIRED: '已逾期', EXPIRING: '30天内临期', NORMAL: '正常', NONE: '未设置' }
    },
    projectId: {
      label: '关联项目',
      width: '138px',
      values: Object.fromEntries(workspace.projects.map((p) => [String(p.id), p.name]))
    }
  })
)

const totalCount = computed(() => assets.summary?.[props.kind]?.total ?? rows.value.length)

let sequence = 0

function syncServiceFacets(svcRows: AssetServiceDTO[], merge = false) {
  const hostSet = new Set(merge ? allHostIps.value : [])
  const redisSet = new Set(merge ? allRedisHosts.value : [])
  for (const r of svcRows) {
    if (r.hostIp) hostSet.add(r.hostIp)
    if (r.redisHost) redisSet.add(r.redisHost)
  }
  allHostIps.value = Array.from(hostSet).sort()
  allRedisHosts.value = Array.from(redisSet).sort()
}

let serviceFacetsLoaded = false

async function loadServiceFacetsIfNeeded() {
  if (props.kind !== 'services' || serviceFacetsLoaded) return
  serviceFacetsLoaded = true
  try {
    const all = await assetApi.list('services', {})
    syncServiceFacets(all, false)
  } catch {
    serviceFacetsLoaded = false
  }
}

async function runFetch(current: number) {
  loading.value = true
  try {
    const params = Object.fromEntries(
      Object.entries(filters.value).filter(([, v]) => isNonEmptyFilterVal(v))
    )
    const result = await assetApi.list(props.kind, params)
    if (current === sequence) {
      rows.value = result
      initialLoaded.value = true
      if (props.kind === 'services') {
        if (Object.keys(params).length === 0) {
          serviceFacetsLoaded = true
          syncServiceFacets(result as unknown as AssetServiceDTO[], false)
        } else {
          syncServiceFacets(result as unknown as AssetServiceDTO[], true)
          void loadServiceFacetsIfNeeded()
        }
      }
    }
  } finally {
    if (current === sequence) loading.value = false
  }
}

async function fetchRows(immediate = false) {
  const current = ++sequence
  if (immediate) {
    await runFetch(current)
    return
  }
  return () => runFetch(current)
}

watch(
  [() => props.kind, filters, () => assets.revision],
  (_v, _old, onCleanup) => {
    const current = ++sequence
    const delay = initialLoaded.value ? 140 : 0
    const timer = setTimeout(() => {
      void runFetch(current)
    }, delay)
    onCleanup(() => clearTimeout(timer))
  },
  { immediate: true, deep: true }
)

onBeforeUnmount(() => sequence++)

function setFilter(key: string, value: string | number | boolean | undefined) {
  const next = { ...filters.value }
  if (!isNonEmptyFilterVal(value)) {
    delete next[key]
  } else {
    next[key] = value!
  }
  filters.value = next
}

function patchFilters(patch: Record<string, string | number | boolean | undefined>) {
  const next = { ...filters.value }
  for (const [k, v] of Object.entries(patch)) {
    if (!isNonEmptyFilterVal(v)) delete next[k]
    else next[k] = v!
  }
  filters.value = next
}

function resetFilters() {
  filters.value = { ...props.defaultFilters }
}

function clearSecondaryFilters() {
  const next = { ...filters.value }
  for (const k of visibleSecondaryKeys.value) {
    delete next[k]
  }
  filters.value = next
}

async function handleRefresh() {
  await Promise.all([fetchRows(true), assets.refreshSummary()])
}

function edit(row: object = {}) {
  editing.value = { ...(row as Record<string, unknown>) }
}

async function remove(row: { id: number; name?: string; entityName?: string }) {
  try {
    await ElMessageBox.confirm(`确认删除「${row.name || row.entityName}」吗？删除后无法恢复。`, '删除资源', {
      type: 'warning',
      confirmButtonText: '确认删除',
      cancelButtonText: '取消',
      confirmButtonClass: 'el-button--danger'
    })
  } catch {
    return
  }
  await assetApi.remove(props.kind, row.id)
  ElMessage.success('资源已删除')
  await assets.changed()
}

function handleToggleHeaderWarning() {
  if (props.kind === 'miniPrograms') {
    const cur = filters.value.urgency
    setFilter('urgency', cur === 'EXPIRED' || cur === 'EXPIRING' ? undefined : 'EXPIRED')
    return
  }
  if (props.kind === 'servers') {
    const nextWarn = !filters.value.onlyWarning
    patchFilters({ onlyWarning: nextWarn || undefined, status: nextWarn ? 'ACTIVE' : filters.value.status })
    return
  }
  setFilter('onlyWarning', !filters.value.onlyWarning || undefined)
}

const headerWarningActive = computed(() => {
  if (props.kind === 'miniPrograms') {
    return filters.value.urgency === 'EXPIRED' || filters.value.urgency === 'EXPIRING'
  }
  return Boolean(filters.value.onlyWarning)
})
</script>

<template>
  <div class="asset-page">
    <AssetsHeaderBar
      :kind="kind"
      :loading="loading"
      :warning-active="headerWarningActive"
      @refresh="handleRefresh"
      @toggle-warning="handleToggleHeaderWarning"
    >
      <template #actions>
        <slot name="tools" :edit="edit" :filters="filters" :set-filter="setFilter" />
        <el-button
          v-if="canEdit"
          size="small"
          type="primary"
          :icon="Plus"
          @click="edit(props.createPreset ? props.createPreset(filters) : {})"
        >
          {{ viewMeta.createLabel }}
        </el-button>
      </template>
    </AssetsHeaderBar>

    <div class="asset-body">
      <!-- Optional Quick Segment Strip -->
      <slot
        name="quick-strip"
        :filters="filters"
        :set-filter="setFilter"
        :patch-filters="patchFilters"
        :reset-filters="resetFilters"
        :rows="rows"
        :total-count="totalCount"
      />

      <!-- Clean Single-Line Filter Toolbar -->
      <div class="asset-filter-bar">
        <el-input
          v-model="filters.keyword"
          size="small"
          clearable
          :prefix-icon="Search"
          :placeholder="viewMeta.searchPlaceholder"
          class="filter-search"
        />

        <template v-for="k in visiblePrimaryKeys" :key="k">
          <el-select
            v-if="options[k]"
            v-model="filters[k]"
            size="small"
            :placeholder="options[k].label"
            :style="{ width: options[k].width }"
            filterable
            clearable
          >
            <el-option
              v-for="(label, value) in options[k].values"
              :key="value"
              :value="value"
              :label="label"
            />
          </el-select>

          <button
            v-else-if="k === 'onlyWarning'"
            type="button"
            class="warn-filter-toggle"
            :class="{ 'is-active': Boolean(filters.onlyWarning) }"
            @click="setFilter('onlyWarning', !filters.onlyWarning || undefined)"
          >
            <el-icon :size="13"><Warning /></el-icon>
            <span>仅看临期/过期</span>
          </button>

          <el-select
            v-else-if="k === 'hostIp'"
            v-model="filters.hostIp"
            size="small"
            placeholder="宿主机 IP"
            style="width: 148px"
            filterable
            allow-create
            default-first-option
            clearable
          >
            <el-option v-for="ip in allHostIps" :key="ip" :label="ip" :value="ip" />
          </el-select>

          <el-select
            v-else-if="k === 'redisHost'"
            v-model="filters.redisHost"
            size="small"
            placeholder="Redis 主机"
            style="width: 148px"
            filterable
            allow-create
            default-first-option
            clearable
          >
            <el-option v-for="host in allRedisHosts" :key="host" :label="host" :value="host" />
          </el-select>
        </template>

        <!-- Secondary Filters Popover -->
        <el-popover
          v-if="visibleSecondaryKeys.length > 0"
          placement="bottom-start"
          :width="268"
          trigger="click"
        >
          <template #reference>
            <button
              type="button"
              class="more-filter-btn"
              :class="{ 'is-active': activeSecondaryCount > 0 }"
            >
              <el-icon :size="13"><Filter /></el-icon>
              <span>更多筛选</span>
              <span v-if="activeSecondaryCount > 0" class="more-filter-badge font-mono-code">
                {{ activeSecondaryCount }}
              </span>
            </button>
          </template>

          <div class="more-filter-pop">
            <div class="more-filter-head">
              <span class="more-filter-title">精细筛选</span>
              <el-button
                v-if="activeSecondaryCount > 0"
                link
                size="small"
                type="primary"
                @click="clearSecondaryFilters"
              >
                清空
              </el-button>
            </div>
            <div v-for="k in visibleSecondaryKeys" :key="k" class="more-filter-item">
              <span class="more-filter-label">
                {{ options[k]?.label || (k === 'hostIp' ? '宿主机 IP' : k === 'redisHost' ? 'Redis 主机' : k) }}
              </span>
              <el-select
                v-if="options[k]"
                v-model="filters[k]"
                size="small"
                :placeholder="`全部${options[k].label}`"
                filterable
                clearable
                class="w-full"
              >
                <el-option
                  v-for="(label, value) in options[k].values"
                  :key="value"
                  :value="value"
                  :label="label"
                />
              </el-select>
              <el-select
                v-else-if="k === 'hostIp'"
                v-model="filters.hostIp"
                size="small"
                placeholder="选择或输入宿主机 IP"
                filterable
                allow-create
                default-first-option
                clearable
                class="w-full"
              >
                <el-option v-for="ip in allHostIps" :key="ip" :label="ip" :value="ip" />
              </el-select>
              <el-select
                v-else-if="k === 'redisHost'"
                v-model="filters.redisHost"
                size="small"
                placeholder="选择或输入 Redis 主机"
                filterable
                allow-create
                default-first-option
                clearable
                class="w-full"
              >
                <el-option v-for="host in allRedisHosts" :key="host" :label="host" :value="host" />
              </el-select>
            </div>
          </div>
        </el-popover>

        <el-button v-if="hasActiveFilters" size="small" link type="primary" @click="resetFilters">
          重置筛选
        </el-button>

        <div class="filter-right">
          <slot
            name="toolbar-extra"
            :rows="rows"
            :filters="filters"
            :set-filter="setFilter"
          />
          <div class="filter-count">
            <template v-if="rows.length !== totalCount">
              当前 <strong class="font-mono-code text-slate-800">{{ rows.length }}</strong> /
              <span class="font-mono-code">{{ totalCount }}</span> 条
            </template>
            <template v-else>
              共 <strong class="font-mono-code text-slate-800">{{ rows.length }}</strong> 条
            </template>
          </div>
        </div>
      </div>

      <!-- Viewport-Bounded Ledger Container -->
      <div class="ledger-card" :class="{ 'is-card-mode': cardMode }">
        <div v-if="!initialLoaded && loading" class="p-6">
          <el-skeleton :rows="8" animated />
        </div>

        <div v-else class="ledger-scroll" :class="{ 'is-dimmed': loading }">
          <slot
            name="table"
            :rows="rows"
            :edit="edit"
            :remove="remove"
            :can-edit="canEdit"
            :can-delete="canDelete"
            :is-admin="canEdit"
            :has-active-filters="hasActiveFilters"
            :reset-filters="resetFilters"
            :filters="filters"
            :set-filter="setFilter"
            :patch-filters="patchFilters"
          />
        </div>

        <footer class="ledger-footer">
          <span class="footer-hint">
            {{ footerHint || '所有敏感密码与密钥均经 AES-256-GCM 加密入库，解密与复制行为自动记录审计日志' }}
          </span>
          <span class="footer-count font-mono-code">
            {{ rows.length !== totalCount ? `${rows.length} / ${totalCount} 条` : `共 ${rows.length} 条` }}
          </span>
        </footer>
      </div>
    </div>

    <AssetEditDialog v-if="editing" :kind="kind" :initial="editing" @close="editing = null" />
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

.asset-filter-bar {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
  flex-shrink: 0;
}

.filter-search {
  width: 248px;
}

.warn-filter-toggle,
.more-filter-btn {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: 24px;
  padding: 0 10px;
  border-radius: 6px;
  border: 1px solid var(--border-default);
  background: var(--surface-card);
  color: var(--text-secondary);
  font-size: 12px;
  font-weight: 500;
  cursor: pointer;
  transition:
    border-color 140ms var(--ease-out-expo),
    background-color 140ms var(--ease-out-expo),
    color 140ms var(--ease-out-expo);
}

.more-filter-btn:hover {
  border-color: var(--brand-primary);
  color: var(--brand-primary);
}

.more-filter-btn.is-active {
  background: var(--brand-soft);
  border-color: var(--brand-primary);
  color: var(--brand-primary);
  font-weight: 600;
}

.more-filter-badge {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 16px;
  height: 16px;
  padding: 0 4px;
  border-radius: 999px;
  background: var(--brand-primary);
  color: #ffffff;
  font-size: 10.5px;
  font-weight: 700;
}

.more-filter-pop {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.more-filter-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
}

.more-filter-title {
  font-size: 12px;
  font-weight: 700;
  color: var(--text-primary);
}

.more-filter-item {
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.more-filter-label {
  font-size: 11.5px;
  font-weight: 500;
  color: var(--text-secondary);
}

.warn-filter-toggle:hover {
  border-color: #f59e0b;
  color: var(--status-warning-fg);
}

.warn-filter-toggle.is-active {
  background: var(--status-warning-bg);
  border-color: #f59e0b;
  color: var(--status-warning-fg);
  font-weight: 600;
}

.filter-right {
  margin-left: auto;
  display: inline-flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
}

.filter-count {
  font-size: 12px;
  color: var(--text-muted);
  white-space: nowrap;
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
  box-shadow: 0 1px 2px oklch(0.2 0.02 250 / 0.03);
}

.ledger-card.is-card-mode {
  background: transparent;
  border: none;
  box-shadow: none;
  border-radius: 0;
}

.ledger-card.is-card-mode .ledger-footer {
  margin-top: 8px;
  border-radius: 8px;
  border: 1px solid var(--border-subtle);
}

.ledger-scroll {
  flex: 1;
  min-height: 0;
  overflow: auto;
  transition: opacity 140ms ease;
}

.ledger-scroll.is-dimmed {
  opacity: 0.58;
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
</style>

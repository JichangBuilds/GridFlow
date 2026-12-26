<script setup lang="ts">
import { computed, onBeforeUnmount, ref, shallowRef } from 'vue'
import { ElMessage } from 'element-plus'
import { Check, CopyDocument, MoreFilled, TopRight } from '@element-plus/icons-vue'
import type {
  AssetEnv,
  AssetPanelType,
  AssetServerDTO,
  AssetServiceDTO
} from '@proj-manager/shared'
import { copyText } from '@/utils/clipboard'
import { useAssetsStore } from '@/stores/assets'
import { useAuthStore } from '@/stores/auth'
import { useProjectColor } from '@/composables/useProjectColor'
import AssetEditDialog from '@/components/assets/AssetEditDialog.vue'
import AssetList from '@/components/assets/AssetList.vue'
import CopyValue from '@/components/assets/CopyValue.vue'
import ExpiryBadge from '@/components/assets/ExpiryBadge.vue'
import SecretCell from '@/components/assets/SecretCell.vue'
import ServerDetailDrawer from '@/components/assets/ServerDetailDrawer.vue'
import ServerLogDrawer from '@/components/assets/ServerLogDrawer.vue'
import {
  readAssetPref,
  sortServers,
  writeAssetPref,
  type ServerSortBy
} from '@/components/assets/grouping'
import { ENV_META, PANEL_META } from '@/components/assets/ui'

const auth = useAuthStore()
const assets = useAssetsStore()
const { projectColor } = useProjectColor()

const defaultServerFilters = { status: 'ACTIVE' }
const ENV_TAB_ORDER: AssetEnv[] = ['PROD', 'STAGING', 'GRAY', 'TEST']

const sortBy = ref<ServerSortBy>(
  readAssetPref<ServerSortBy>('servers_sort', ['default', 'expiry', 'name', 'services'], 'default')
)

const drawerVisible = ref(false)
const activeServer = ref<AssetServerDTO | null>(null)
const logDrawerVisible = ref(false)
const logServer = ref<AssetServerDTO | null>(null)
const editingService = shallowRef<Record<string, unknown> | null>(null)
const editingServer = shallowRef<Record<string, unknown> | null>(null)
const copiedSshId = ref<number | null>(null)
let sshCopyTimer: ReturnType<typeof setTimeout> | undefined

onBeforeUnmount(() => {
  if (sshCopyTimer) clearTimeout(sshCopyTimer)
})

const warningCount = computed(
  () => (assets.summary?.servers.expiredCount ?? 0) + (assets.summary?.servers.expiringCount ?? 0)
)

function setSortBy(val: ServerSortBy) {
  sortBy.value = val
  writeAssetPref('servers_sort', val)
}

function buildSshCommand(s: Pick<AssetServerDTO, 'sshAccount' | 'ip' | 'sshPort'>) {
  const user = s.sshAccount?.trim() || 'root'
  const portPart = s.sshPort && s.sshPort !== 22 ? ` -p ${s.sshPort}` : ''
  return `ssh ${user}@${s.ip}${portPart}`
}

async function copySshCommand(s: AssetServerDTO) {
  const cmd = buildSshCommand(s)
  try {
    await copyText(cmd)
    copiedSshId.value = s.id
    ElMessage.success(`已复制 SSH 命令：${cmd}`)
    if (sshCopyTimer) clearTimeout(sshCopyTimer)
    sshCopyTimer = setTimeout(() => {
      if (copiedSshId.value === s.id) copiedSshId.value = null
    }, 1500)
  } catch {
    ElMessage.error('浏览器未允许访问剪贴板')
  }
}

function openDetail(row: AssetServerDTO) {
  activeServer.value = row
  drawerVisible.value = true
}

function openServerLogs(s: AssetServerDTO) {
  logServer.value = s
  logDrawerVisible.value = true
}

function openEditServer(s: AssetServerDTO) {
  editingServer.value = { ...(s as unknown as Record<string, unknown>) }
}

function openCreateService(preset: Record<string, unknown>) {
  editingService.value = preset
}

function openEditService(svc: AssetServiceDTO) {
  editingService.value = { ...(svc as unknown as Record<string, unknown>) }
}

function activeStatusTab(
  filters: Record<string, string | number | boolean>
): 'active' | 'warning' | 'deprecated' | 'all' {
  if (filters.onlyWarning) return 'warning'
  if (filters.status === 'DEPRECATED') return 'deprecated'
  if (filters.status === 'ACTIVE') return 'active'
  return 'all'
}

function applyStatusTab(
  tab: 'active' | 'warning' | 'deprecated' | 'all',
  patchFilters: (patch: Record<string, string | number | boolean | undefined>) => void
) {
  if (tab === 'active') patchFilters({ status: 'ACTIVE', onlyWarning: undefined })
  else if (tab === 'warning') patchFilters({ status: 'ACTIVE', onlyWarning: true })
  else if (tab === 'deprecated') patchFilters({ status: 'DEPRECATED', onlyWarning: undefined })
  else patchFilters({ status: undefined, onlyWarning: undefined })
}

function envCountsForBar(
  filters: Record<string, string | number | boolean>,
  rows: AssetServerDTO[]
): Partial<Record<AssetEnv, number>> {
  const statusTab = activeStatusTab(filters)
  const hasNarrowFilter = Boolean(
    filters.keyword || filters.projectId || filters.provider || filters.panelType || filters.env
  )
  if (statusTab === 'active' && !hasNarrowFilter && assets.summary?.servers.byEnv) {
    return assets.summary.servers.byEnv
  }
  if (!filters.env) {
    const counts: Partial<Record<AssetEnv, number>> = {}
    for (const r of rows) {
      counts[r.env] = (counts[r.env] ?? 0) + 1
    }
    return counts
  }
  if (statusTab === 'active' && assets.summary?.servers.byEnv) {
    return assets.summary.servers.byEnv
  }
  return {}
}

function visibleEnvTabs(
  filters: Record<string, string | number | boolean>,
  rows: AssetServerDTO[]
): Array<{ env: AssetEnv; label: string; dot: string; count: number | undefined }> {
  const counts = envCountsForBar(filters, rows)
  const activeEnv = typeof filters.env === 'string' ? filters.env : ''
  const hasCounts = Object.keys(counts).length > 0
  return ENV_TAB_ORDER.filter(
    (env) => !hasCounts || (counts[env] ?? 0) > 0 || activeEnv === env
  ).map((env) => ({
    env,
    label: ENV_META[env].label,
    dot: ENV_META[env].dot,
    count: hasCounts ? (counts[env] ?? 0) : undefined
  }))
}

function allEnvCount(
  filters: Record<string, string | number | boolean>,
  rows: AssetServerDTO[]
): number | undefined {
  const statusTab = activeStatusTab(filters)
  if (!filters.env) return rows.length
  if (statusTab === 'active') return assets.summary?.servers.active
  if (statusTab === 'warning') return warningCount.value
  if (statusTab === 'deprecated') return assets.summary?.servers.deprecated
  return assets.summary?.servers.total
}

function orderedRows(rows: AssetServerDTO[]): AssetServerDTO[] {
  return sortServers(rows, sortBy.value)
}

function isEnvBoundary(
  list: AssetServerDTO[],
  index: number,
  filters: Record<string, string | number | boolean>
): boolean {
  if (index === 0 || Boolean(filters.env) || sortBy.value !== 'default') return false
  const prev = list[index - 1]
  const cur = list[index]
  return prev.status === cur.status && prev.env !== cur.env
}

function formatServerSubline(row: AssetServerDTO): { purpose: string; provider: string } {
  const cleanPurpose =
    row.purpose && row.purpose.trim() !== row.name.trim() ? row.purpose.trim() : ''
  return {
    purpose: cleanPurpose,
    provider: row.provider?.trim() || ''
  }
}

function panelTooltip(row: AssetServerDTO): string {
  const parts = [PANEL_META[row.panelType as AssetPanelType].label]
  if (row.panelAccount) parts.push(`账号：${row.panelAccount}`)
  if (row.panelUrl) parts.push(row.panelUrl)
  return parts.join(' · ')
}
</script>

<template>
  <AssetList
    kind="servers"
    :default-filters="defaultServerFilters"
    :hide-filters="['status', 'onlyWarning', 'env']"
    :secondary-filters="['provider', 'panelType']"
    footer-hint="通过顶部环境 Tab 快速切换视角 · 默认按环境有序排布 · 点击 IP 或 SSH 账号直接复制"
  >
    <template #quick-strip="{ filters, rows, setFilter, patchFilters }">
      <div class="servers-perspective-bar">
        <!-- Primary Perspective: Environment Filter Tabs -->
        <div class="asset-quick-strip" role="tablist" aria-label="按环境筛选服务器">
          <button
            type="button"
            class="asset-quick-pill"
            :class="{ 'is-active': !filters.env }"
            @click="setFilter('env', undefined)"
          >
            <span>全部环境</span>
            <span v-if="allEnvCount(filters, rows) != null" class="asset-quick-cnt font-mono-code">
              {{ allEnvCount(filters, rows) }}
            </span>
          </button>

          <button
            v-for="tab in visibleEnvTabs(filters, rows)"
            :key="tab.env"
            type="button"
            class="asset-quick-pill"
            :class="{ 'is-active': filters.env === tab.env }"
            @click="setFilter('env', filters.env === tab.env ? undefined : tab.env)"
          >
            <span class="dot-ind" :style="{ background: tab.dot }" />
            <span>{{ tab.label }}</span>
            <span v-if="tab.count != null" class="asset-quick-cnt font-mono-code">
              {{ tab.count }}
            </span>
          </button>
        </div>

        <!-- Secondary Perspective: Lifecycle Status Switcher -->
        <div class="asset-segmented" role="tablist" aria-label="按主机状态筛选">
          <button
            type="button"
            class="asset-seg-btn"
            :class="{ 'is-active': activeStatusTab(filters) === 'active' }"
            @click="applyStatusTab('active', patchFilters)"
          >
            <span>运行中</span>
            <span v-if="assets.summary" class="seg-cnt font-mono-code">
              {{ assets.summary.servers.active }}
            </span>
          </button>

          <button
            type="button"
            class="asset-seg-btn"
            :class="{ 'is-active': activeStatusTab(filters) === 'warning' }"
            @click="applyStatusTab('warning', patchFilters)"
          >
            <span>临期/过期</span>
            <span
              v-if="warningCount > 0"
              class="seg-warn-cnt font-mono-code"
              :class="{ 'is-danger': (assets.summary?.servers.expiredCount ?? 0) > 0 }"
            >
              {{ warningCount }}
            </span>
          </button>

          <button
            v-if="(assets.summary?.servers.deprecated ?? 0) > 0 || activeStatusTab(filters) === 'deprecated'"
            type="button"
            class="asset-seg-btn"
            :class="{ 'is-active': activeStatusTab(filters) === 'deprecated' }"
            @click="applyStatusTab('deprecated', patchFilters)"
          >
            <span>已废弃</span>
            <span v-if="assets.summary" class="seg-cnt font-mono-code">
              {{ assets.summary.servers.deprecated }}
            </span>
          </button>

          <button
            type="button"
            class="asset-seg-btn"
            :class="{ 'is-active': activeStatusTab(filters) === 'all' }"
            @click="applyStatusTab('all', patchFilters)"
          >
            <span>全部</span>
          </button>
        </div>
      </div>
    </template>

    <template #toolbar-extra>
      <el-select
        :model-value="sortBy"
        size="small"
        style="width: 112px"
        @update:model-value="setSortBy($event as ServerSortBy)"
      >
        <el-option value="default" label="按环境排序" />
        <el-option value="expiry" label="按到期日" />
        <el-option value="services" label="按服务数" />
        <el-option value="name" label="按名称" />
      </el-select>
    </template>

    <template #table="{ rows, edit, remove, canEdit, hasActiveFilters, resetFilters, filters }">
      <table
        class="pm-grid-table asset-ledger-table pm-table-sticky-left pm-table-sticky-right"
        style="min-width: 1080px"
      >
        <colgroup>
          <col style="width: 152px" />
          <col style="width: 78px" />
          <col style="width: 126px" />
          <col style="width: 144px" />
          <col style="width: 122px" />
          <col style="width: 60px" />
          <col style="width: 114px" />
          <col style="width: 204px" />
          <col style="width: 96px" />
        </colgroup>

        <thead>
          <tr>
            <th>IP 地址</th>
            <th>环境</th>
            <th>归属项目</th>
            <th>SSH 连接</th>
            <th>运维面板</th>
            <th style="text-align: center">服务</th>
            <th>到期时间</th>
            <th>服务器 / 用途</th>
            <th>操作</th>
          </tr>
        </thead>

        <tbody>
          <tr v-if="rows.length === 0">
            <td colspan="9" class="asset-empty-td">
              <div class="text-sm font-medium text-slate-600">
                {{ hasActiveFilters ? '当前筛选条件下没有匹配的服务器' : '暂无服务器记录' }}
              </div>
              <div class="mt-2">
                <el-button v-if="hasActiveFilters" size="small" link type="primary" @click="resetFilters">
                  重置筛选条件
                </el-button>
                <el-button v-else-if="canEdit" size="small" type="primary" @click="edit()">
                  新增第一台服务器
                </el-button>
              </div>
            </td>
          </tr>

          <tr
            v-for="(row, idx) in orderedRows(rows)"
            :key="row.id"
            class="pm-grid-row server-data-row"
            :class="{
              'asset-row-muted': row.status === 'DEPRECATED',
              'is-env-boundary': isEnvBoundary(orderedRows(rows), idx, filters)
            }"
          >
            <!-- 1. IP Address (pure monospace anchor) -->
            <td class="pm-grid-cell">
              <div class="asset-cell-stack">
                <CopyValue :value="row.ip" click-to-copy />
                <div v-if="row.internalIp" class="ip-sub-row">
                  <span class="ip-sub-label">内</span>
                  <CopyValue :value="row.internalIp" subtle click-to-copy />
                </div>
              </div>
            </td>

            <!-- 2. Environment (dedicated aligned column) -->
            <td class="pm-grid-cell">
              <div class="asset-cell-stack">
                <span class="asset-dot-label">
                  <span class="dot" :style="{ background: ENV_META[row.env as AssetEnv].dot }" />
                  <span :style="{ color: row.env === 'PROD' ? ENV_META.PROD.color : undefined }">
                    {{ ENV_META[row.env as AssetEnv].label }}
                  </span>
                </span>
                <span v-if="row.status === 'DEPRECATED'" class="deprecated-tag">已废弃</span>
              </div>
            </td>

            <!-- 3. Project -->
            <td class="pm-grid-cell">
              <span v-if="row.project" class="asset-project-chip" :title="row.project.name">
                <span class="asset-project-dot" :style="{ background: projectColor(row.project.id) }" />
                <span class="truncate">{{ row.project.name }}</span>
              </span>
              <span v-else class="cell-empty">—</span>
            </td>

            <!-- 3. SSH Connection -->
            <td class="pm-grid-cell">
              <div class="asset-cell-stack">
                <button
                  type="button"
                  class="ssh-copy-trigger font-mono-code"
                  :class="{ 'is-copied': copiedSshId === row.id }"
                  :title="`点击复制命令：${buildSshCommand(row)}`"
                  @click.stop="copySshCommand(row)"
                >
                  <span class="truncate">
                    {{ row.sshAccount || 'root' }}<span class="ssh-port-muted">:{{ row.sshPort }}</span>
                  </span>
                  <el-icon
                    :size="11"
                    class="ssh-copy-icon asset-hover-reveal"
                    :class="{ 'is-visible': copiedSshId === row.id }"
                  >
                    <Check v-if="copiedSshId === row.id" />
                    <CopyDocument v-else />
                  </el-icon>
                </button>
                <SecretCell
                  v-if="row.sshPasswordMask"
                  :key="`ssh-${row.id}`"
                  kind="servers"
                  :id="row.id"
                  field="sshPassword"
                  :mask="row.sshPasswordMask"
                  compact
                  label="SSH 密码"
                />
              </div>
            </td>

            <!-- 4. Ops Panel -->
            <td class="pm-grid-cell">
              <span v-if="row.panelType === 'NONE' && !row.panelUrl" class="cell-empty">—</span>
              <div v-else class="asset-cell-stack">
                <a
                  v-if="row.panelUrl"
                  :href="row.panelUrl"
                  target="_blank"
                  rel="noopener noreferrer"
                  class="panel-open-link"
                  :style="{ color: PANEL_META[row.panelType as AssetPanelType].color }"
                  :title="panelTooltip(row)"
                >
                  <span>{{ PANEL_META[row.panelType as AssetPanelType].label }}</span>
                  <el-icon :size="11"><TopRight /></el-icon>
                </a>
                <span v-else class="text-xs font-medium text-slate-600" :title="panelTooltip(row)">
                  {{ PANEL_META[row.panelType as AssetPanelType].label }}
                </span>
                <SecretCell
                  v-if="row.panelPasswordMask"
                  :key="`panel-${row.id}`"
                  kind="servers"
                  :id="row.id"
                  field="panelPassword"
                  :mask="row.panelPasswordMask"
                  compact
                  label="面板密码"
                />
              </div>
            </td>

            <!-- 5. Service Count -->
            <td class="pm-grid-cell" style="text-align: center">
              <button
                type="button"
                class="svc-count-btn font-mono-code"
                :class="{ 'has-services': row.serviceCount > 0 }"
                :title="
                  row.serviceCount > 0
                    ? `查看 ${row.ip} 上部署的 ${row.serviceCount} 个服务`
                    : `为 ${row.ip} 登记部署服务`
                "
                @click="openDetail(row)"
              >
                {{ row.serviceCount }}
              </button>
            </td>

            <!-- 6. Expiry -->
            <td class="pm-grid-cell">
              <ExpiryBadge :state="row.expireUrgency" :days="row.daysToExpire" :date="row.expireAt" />
            </td>

            <!-- 7. Server Name & Purpose (regular font weight, after expiry) -->
            <td class="pm-grid-cell server-identity">
              <div class="asset-cell-stack">
                <button
                  type="button"
                  class="server-name-btn truncate"
                  title="点击查看服务器详情与部署服务"
                  @click="openDetail(row)"
                >
                  {{ row.name }}
                </button>
                <div
                  v-if="formatServerSubline(row).purpose || formatServerSubline(row).provider"
                  class="server-sub-line"
                >
                  <span
                    v-if="formatServerSubline(row).purpose"
                    class="asset-secondary-text truncate"
                    :title="formatServerSubline(row).purpose"
                  >
                    {{ formatServerSubline(row).purpose }}
                  </span>
                  <span
                    v-if="formatServerSubline(row).provider"
                    class="provider-muted shrink-0"
                    :title="`云厂商：${row.provider}`"
                  >
                    <template v-if="formatServerSubline(row).purpose">· </template>{{ formatServerSubline(row).provider }}
                  </span>
                </div>
              </div>
            </td>

            <!-- 8. Actions -->
            <td class="pm-grid-cell">
              <div class="asset-action-group">
                <el-button
                  v-if="auth.can('asset:server:logs') && row.status !== 'DEPRECATED'"
                  link
                  type="primary"
                  size="small"
                  @click="openServerLogs(row)"
                >
                  日志
                </el-button>
                <el-button link type="primary" size="small" @click="openDetail(row)">
                  详情
                </el-button>
                <el-dropdown v-if="canEdit" trigger="click" placement="bottom-end">
                  <button type="button" class="asset-more-btn" aria-label="更多操作">
                    <el-icon :size="14"><MoreFilled /></el-icon>
                  </button>
                  <template #dropdown>
                    <el-dropdown-menu>
                      <el-dropdown-item @click="edit(row)">编辑主机</el-dropdown-item>
                      <el-dropdown-item @click="copySshCommand(row)">复制 SSH 命令</el-dropdown-item>
                      <el-dropdown-item divided @click="remove(row)">
                        <span class="text-red-600">删除主机</span>
                      </el-dropdown-item>
                    </el-dropdown-menu>
                  </template>
                </el-dropdown>
              </div>
            </td>
          </tr>
        </tbody>
      </table>
    </template>
  </AssetList>

  <ServerDetailDrawer
    v-model="drawerVisible"
    :server="activeServer"
    @closed="activeServer = null"
    @edit-server="openEditServer"
    @open-logs="openServerLogs"
    @create-service="openCreateService"
    @edit-service="openEditService"
  />

  <AssetEditDialog
    v-if="editingService"
    kind="services"
    :initial="editingService"
    @close="editingService = null"
  />
  <AssetEditDialog
    v-if="editingServer"
    kind="servers"
    :initial="editingServer"
    @close="editingServer = null"
  />
  <ServerLogDrawer v-model="logDrawerVisible" :server="logServer" />
</template>

<style scoped>
.servers-perspective-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  flex-wrap: wrap;
  flex-shrink: 0;
}

.dot-ind {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  flex-shrink: 0;
}

.seg-cnt {
  font-size: 11px;
  color: var(--text-muted);
}

.seg-warn-cnt {
  font-size: 10.5px;
  font-weight: 700;
  padding: 0 5px;
  height: 15px;
  line-height: 15px;
  border-radius: 999px;
  background: var(--status-warning-bg);
  color: var(--status-warning-fg);
}

.seg-warn-cnt.is-danger {
  background: var(--status-danger-bg);
  color: var(--status-danger-fg);
}

.server-data-row.is-env-boundary > td.pm-grid-cell {
  border-top: 2px solid oklch(0.905 0.008 250);
}

.server-identity {
  min-width: 0;
}

.server-name-btn {
  border: none;
  background: transparent;
  padding: 0;
  font-size: 12.5px;
  font-weight: 400;
  color: var(--text-primary);
  text-align: left;
  cursor: pointer;
  line-height: 1.35;
  max-width: 100%;
  transition: color 120ms var(--ease-out-expo);
}

.server-name-btn:hover {
  color: var(--brand-primary);
}

.deprecated-tag {
  align-self: flex-start;
  font-size: 10.5px;
  padding: 0 5px;
  height: 17px;
  line-height: 17px;
  border-radius: 4px;
  background: var(--surface-track);
  color: var(--text-muted);
  flex-shrink: 0;
}

.server-sub-line {
  display: flex;
  align-items: center;
  gap: 4px;
  min-width: 0;
}

.provider-muted {
  font-size: 11px;
  color: var(--text-muted);
  opacity: 0.62;
  line-height: 1.35;
}

.ip-sub-row {
  display: flex;
  align-items: center;
  gap: 4px;
  min-width: 0;
}

.ip-sub-label {
  font-size: 10.5px;
  color: var(--text-muted);
  opacity: 0.72;
  flex-shrink: 0;
}

.cell-empty {
  font-size: 12px;
  color: var(--text-muted);
  opacity: 0.55;
}

.ssh-copy-trigger {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  max-width: 100%;
  padding: 0;
  border: none;
  background: transparent;
  color: var(--text-primary);
  font-size: 12px;
  cursor: pointer;
  text-align: left;
  transition: color 120ms var(--ease-out-expo);
}

.ssh-copy-trigger:hover {
  color: var(--brand-primary);
}

.ssh-copy-trigger.is-copied {
  color: #16a34a;
}

.ssh-port-muted {
  color: var(--text-muted);
}

.ssh-copy-icon {
  flex-shrink: 0;
  color: var(--text-muted);
}

.ssh-copy-trigger:hover .ssh-copy-icon {
  color: var(--brand-primary);
}

.ssh-copy-trigger.is-copied .ssh-copy-icon {
  color: #16a34a;
}

.panel-open-link {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  align-self: flex-start;
  font-size: 12px;
  font-weight: 600;
  text-decoration: none;
  white-space: nowrap;
}

.panel-open-link:hover {
  text-decoration: underline;
}

.svc-count-btn {
  min-width: 26px;
  height: 22px;
  padding: 0 7px;
  border-radius: 999px;
  border: 1px solid transparent;
  background: transparent;
  color: var(--text-muted);
  font-size: 12px;
  font-weight: 500;
  cursor: pointer;
  transition:
    background-color 120ms var(--ease-out-expo),
    border-color 120ms var(--ease-out-expo),
    color 120ms var(--ease-out-expo);
}

.svc-count-btn.has-services {
  background: var(--brand-soft);
  border-color: oklch(0.86 0.06 258);
  color: var(--brand-primary);
  font-weight: 600;
}

.svc-count-btn:hover {
  border-color: var(--brand-primary);
  color: var(--brand-primary);
  background: var(--brand-soft);
}
</style>

<script setup lang="ts">
import { ref, shallowRef } from 'vue'
import { useRouter } from 'vue-router'
import { ElMessage } from 'element-plus'
import { Grid, Key, List, Lock, MoreFilled, Refresh, TopRight } from '@element-plus/icons-vue'
import dayjs from 'dayjs'
import type { AssetCloudAccountDTO } from '@proj-manager/shared'
import { assetApi } from '@/api'
import { useAssetsStore } from '@/stores/assets'
import { useAuthStore } from '@/stores/auth'
import AssetEditDialog from '@/components/assets/AssetEditDialog.vue'
import AssetList from '@/components/assets/AssetList.vue'
import AssetRecordDetailDrawer from '@/components/assets/AssetRecordDetailDrawer.vue'
import CloudAccountApiDialog from '@/components/assets/CloudAccountApiDialog.vue'
import CopyValue from '@/components/assets/CopyValue.vue'
import SecretCell from '@/components/assets/SecretCell.vue'
import {
  readAssetPref,
  writeAssetPref,
  type CloudAccountViewMode
} from '@/components/assets/grouping'
import { extractHostLabel, getProviderMeta } from '@/components/assets/ui'

const router = useRouter()
const assets = useAssetsStore()
const auth = useAuthStore()

const PROVIDER_ORDER = ['阿里云', '华为云', '腾讯云', '其他'] as const
const PROVIDER_RANK: Record<string, number> = { 阿里云: 0, 华为云: 1, 腾讯云: 2 }

const viewMode = ref<CloudAccountViewMode>(
  readAssetPref<CloudAccountViewMode>('cloud_view_mode', ['table', 'cards'], 'table')
)
const cachedProviderCounts = ref<Record<string, number>>({})

const apiConfigAccount = ref<AssetCloudAccountDTO | null>(null)
const detailAccount = ref<AssetCloudAccountDTO | null>(null)
const editingAccount = shallowRef<Record<string, unknown> | null>(null)
const syncingAccountId = ref<number | null>(null)

function setViewMode(mode: CloudAccountViewMode) {
  viewMode.value = mode
  writeAssetPref('cloud_view_mode', mode)
}

async function syncAccount(row: AssetCloudAccountDTO) {
  if (syncingAccountId.value) return
  syncingAccountId.value = row.id
  try {
    const res = await assetApi.syncDomains(row.id)
    const detail = res.accounts[0]
    if (detail?.ok) {
      ElMessage.success(
        `主体「${row.entityName}」同步完成：新增 ${detail.created}、更新 ${detail.updated}${detail.removed ? `、移除 ${detail.removed}` : ''}`
      )
    } else {
      ElMessage.error(detail?.error || `主体「${row.entityName}」同步失败`)
    }
    await assets.changed()
  } finally {
    syncingAccountId.value = null
  }
}

function jumpToDomains(cloudAccountId: number) {
  detailAccount.value = null
  router.push({ name: 'assets-domains', query: { cloudAccountId: String(cloudAccountId) } })
}

function jumpToServersByProvider(provider: string) {
  detailAccount.value = null
  router.push({ name: 'assets-servers', query: { provider } })
}

function orderedRows(rows: AssetCloudAccountDTO[]): AssetCloudAccountDTO[] {
  return [...rows].sort((a, b) => {
    const pa = PROVIDER_RANK[a.provider.trim()] ?? 9
    const pb = PROVIDER_RANK[b.provider.trim()] ?? 9
    if (pa !== pb) return pa - pb
    if (a.provider !== b.provider) return a.provider.localeCompare(b.provider, 'zh-CN')
    if (a.apiEnabled !== b.apiEnabled) return a.apiEnabled ? -1 : 1
    return a.entityName.localeCompare(b.entityName, 'zh-CN')
  })
}

function visibleProviderTabs(
  filters: Record<string, string | number | boolean>,
  rows: AssetCloudAccountDTO[]
): Array<{ provider: string; count: number | undefined }> {
  if (!filters.provider && !filters.keyword && rows.length > 0) {
    const counts: Record<string, number> = {}
    for (const r of rows) {
      const p = r.provider.trim() || '其他'
      counts[p] = (counts[p] ?? 0) + 1
    }
    cachedProviderCounts.value = counts
  }

  const counts = cachedProviderCounts.value
  const hasCounts = Object.keys(counts).length > 0
  const active = typeof filters.provider === 'string' ? filters.provider : ''
  const orderedNames = new Set<string>([...PROVIDER_ORDER, ...Object.keys(counts)])
  if (active) orderedNames.add(active)

  return Array.from(orderedNames)
    .filter((p) => !hasCounts || (counts[p] ?? 0) > 0 || active === p)
    .map((p) => ({
      provider: p,
      count: hasCounts ? (counts[p] ?? 0) : undefined
    }))
}

function isProviderBoundary(
  list: AssetCloudAccountDTO[],
  index: number,
  filters: Record<string, string | number | boolean>
): boolean {
  if (index === 0 || Boolean(filters.provider)) return false
  return list[index - 1].provider.trim() !== list[index].provider.trim()
}

function buildCreatePreset(filters: Record<string, string | number | boolean>): Record<string, unknown> {
  return typeof filters.provider === 'string' && filters.provider ? { provider: filters.provider } : {}
}
</script>

<template>
  <AssetList
    kind="cloudAccounts"
    :hide-filters="['provider']"
    :card-mode="viewMode === 'cards'"
    :create-preset="buildCreatePreset"
    footer-hint="最高密级资产 · 通过顶部云厂商 Tab 快速筛选并支持切换卡片视图 · 密码采用 AES-256-GCM 加密存储并全程审计"
  >
    <template #quick-strip="{ filters, rows, setFilter }">
      <div class="cloud-strip-row">
        <div class="asset-quick-strip" role="tablist" aria-label="按云厂商筛选账号">
          <button
            type="button"
            class="asset-quick-pill"
            :class="{ 'is-active': !filters.provider }"
            @click="setFilter('provider', undefined)"
          >
            <span>全部厂商</span>
            <span v-if="assets.summary?.cloudAccounts" class="asset-quick-cnt font-mono-code">
              {{ assets.summary.cloudAccounts.total }}
            </span>
          </button>

          <button
            v-for="tab in visibleProviderTabs(filters, rows)"
            :key="tab.provider"
            type="button"
            class="asset-quick-pill"
            :class="{ 'is-active': filters.provider === tab.provider }"
            @click="setFilter('provider', filters.provider === tab.provider ? undefined : tab.provider)"
          >
            <span class="dot-ind" :style="{ background: getProviderMeta(tab.provider).dot }" />
            <span>{{ tab.provider }}</span>
            <span v-if="tab.count != null" class="asset-quick-cnt font-mono-code">
              {{ tab.count }}
            </span>
          </button>
        </div>

        <div class="asset-segmented" role="tablist" aria-label="云账号视图切换">
          <button
            type="button"
            class="asset-seg-btn"
            :class="{ 'is-active': viewMode === 'table' }"
            @click="setViewMode('table')"
          >
            <el-icon :size="12"><List /></el-icon>
            <span>列表</span>
          </button>
          <button
            type="button"
            class="asset-seg-btn"
            :class="{ 'is-active': viewMode === 'cards' }"
            @click="setViewMode('cards')"
          >
            <el-icon :size="12"><Grid /></el-icon>
            <span>卡片</span>
          </button>
        </div>
      </div>
    </template>

    <template #table="{ rows, edit, remove, canEdit, hasActiveFilters, resetFilters, filters }">
      <!-- Card View Mode (clean flat grid without group header bars) -->
      <div v-if="viewMode === 'cards'" class="cloud-cards-wrap">
        <div v-if="rows.length === 0" class="cloud-empty-card">
          <div class="text-sm font-medium text-slate-600">
            {{ hasActiveFilters ? '当前筛选条件下没有匹配的云账号' : '暂无云账号记录' }}
          </div>
          <div class="mt-2">
            <el-button v-if="hasActiveFilters" size="small" link type="primary" @click="resetFilters">
              重置筛选条件
            </el-button>
            <el-button v-else-if="canEdit" size="small" type="primary" @click="edit(buildCreatePreset(filters))">
              新增第一个云账号
            </el-button>
          </div>
        </div>

        <div v-else class="cloud-card-grid">
          <article v-for="row in orderedRows(rows)" :key="row.id" class="cloud-card">
            <div class="cloud-card-top">
              <div class="min-w-0">
                <div class="card-title-line">
                  <button
                    type="button"
                    class="entity-name-btn truncate"
                    @click="detailAccount = row"
                  >
                    {{ row.entityName }}
                  </button>
                  <span class="asset-dot-label shrink-0">
                    <span class="dot" :style="{ background: getProviderMeta(row.provider).dot }" />
                    <span>{{ row.provider }}</span>
                  </span>
                </div>
                <div v-if="row.remark" class="asset-secondary-text truncate mt-0.5" :title="row.remark">
                  {{ row.remark }}
                </div>
              </div>
              <div class="card-top-actions">
                <a
                  v-if="row.consoleUrl"
                  :href="row.consoleUrl"
                  target="_blank"
                  rel="noopener noreferrer"
                  class="console-mini-link"
                  :title="row.consoleUrl"
                >
                  <span>控制台</span>
                  <el-icon :size="11"><TopRight /></el-icon>
                </a>
                <el-dropdown v-if="canEdit" trigger="click" placement="bottom-end">
                  <button type="button" class="asset-more-btn" aria-label="更多操作">
                    <el-icon :size="14"><MoreFilled /></el-icon>
                  </button>
                  <template #dropdown>
                    <el-dropdown-menu>
                      <el-dropdown-item @click="detailAccount = row">查看详情</el-dropdown-item>
                      <el-dropdown-item v-if="row.provider === '阿里云'" @click="apiConfigAccount = row">
                        {{ row.hasApiKey ? '配置阿里云 API' : '接入阿里云 API' }}
                      </el-dropdown-item>
                      <el-dropdown-item @click="edit(row)">编辑账号</el-dropdown-item>
                      <el-dropdown-item divided @click="remove(row)">
                        <span class="text-red-600">删除账号</span>
                      </el-dropdown-item>
                    </el-dropdown-menu>
                  </template>
                </el-dropdown>
              </div>
            </div>

            <div class="cloud-card-mid">
              <div class="card-kv">
                <span class="card-k">登录账号</span>
                <CopyValue :value="row.account" click-to-copy />
              </div>
              <div class="card-kv">
                <span class="card-k">登录密码</span>
                <SecretCell
                  :key="`card-cloud-${row.id}`"
                  kind="cloudAccounts"
                  :id="row.id"
                  field="password"
                  :mask="row.passwordMask"
                  compact
                  label="复制密码"
                />
              </div>
              <div v-if="row.contact" class="card-kv">
                <span class="card-k">联系信息</span>
                <CopyValue :value="row.contact" subtle click-to-copy />
              </div>
            </div>

            <div class="cloud-card-foot">
              <div class="asset-cell-row">
                <button
                  type="button"
                  class="stat-link-chip font-mono-code"
                  @click="jumpToServersByProvider(row.provider)"
                >
                  {{ row.serverCount }} 主机
                </button>
                <button
                  v-if="auth.can('asset:domain:view') && (row.domainCount > 0 || row.provider === '阿里云')"
                  type="button"
                  class="stat-link-chip font-mono-code"
                  @click="jumpToDomains(row.id)"
                >
                  {{ row.domainCount }} 域名
                </button>
              </div>

              <div v-if="row.provider === '阿里云'" class="card-api-foot">
                <span class="asset-dot-label">
                  <span
                    class="dot"
                    :style="{
                      background: row.apiEnabled
                        ? row.apiLastSyncStatus === 'FAILED'
                          ? '#dc2626'
                          : '#16a34a'
                        : '#94a3b8'
                    }"
                  />
                  <span>{{
                    row.apiEnabled
                      ? row.apiLastSyncStatus === 'FAILED'
                        ? '同步异常'
                        : 'API 已启用'
                      : '未启用 API'
                  }}</span>
                </span>
                <el-tooltip v-if="row.apiDnsReadOnly" content="主体只读锁已开启" placement="top">
                  <el-icon :size="12" class="text-amber-600"><Lock /></el-icon>
                </el-tooltip>
                <el-button
                  v-if="row.apiEnabled && auth.can('asset:domain:manage')"
                  link
                  type="primary"
                  size="small"
                  :icon="Refresh"
                  :loading="syncingAccountId === row.id"
                  @click="syncAccount(row)"
                >
                  同步
                </el-button>
              </div>
            </div>
          </article>
        </div>
      </div>

      <!-- Clean 7-Column Aligned Table (no in-table group header rows) -->
      <table
        v-else
        class="pm-grid-table asset-ledger-table pm-table-sticky-left"
        :class="{ 'pm-table-sticky-right': canEdit }"
        style="min-width: 1050px"
      >
        <colgroup>
          <col style="width: 196px" />
          <col style="width: 90px" />
          <col style="width: 260px" />
          <col style="width: 184px" />
          <col style="width: 126px" />
          <col style="width: 132px" />
          <col :style="{ width: canEdit ? '90px' : '68px' }" />
        </colgroup>

        <thead>
          <tr>
            <th>实名主体 / 备注</th>
            <th>云厂商</th>
            <th>控制台登录凭据</th>
            <th>OpenAPI / 域名同步</th>
            <th>关联资产</th>
            <th>关联手机 / 邮箱</th>
            <th>操作</th>
          </tr>
        </thead>

        <tbody>
          <tr v-if="rows.length === 0">
            <td colspan="7" class="asset-empty-td">
              <div class="text-sm font-medium text-slate-600">
                {{ hasActiveFilters ? '当前筛选条件下没有匹配的云账号' : '暂无云账号记录' }}
              </div>
              <div class="mt-2">
                <el-button v-if="hasActiveFilters" size="small" link type="primary" @click="resetFilters">
                  重置筛选条件
                </el-button>
                <el-button v-else-if="canEdit" size="small" type="primary" @click="edit(buildCreatePreset(filters))">
                  新增第一个云账号
                </el-button>
              </div>
            </td>
          </tr>

          <tr
            v-for="(row, idx) in orderedRows(rows)"
            :key="row.id"
            class="pm-grid-row cloud-data-row"
            :class="{ 'is-provider-boundary': isProviderBoundary(orderedRows(rows), idx, filters) }"
          >
            <!-- 1. Entity Name & Remark -->
            <td class="pm-grid-cell">
              <div class="asset-cell-stack">
                <button
                  type="button"
                  class="entity-name-btn truncate"
                  title="点击查看云账号详情与完整凭据"
                  @click="detailAccount = row"
                >
                  {{ row.entityName }}
                </button>
                <span v-if="row.remark" class="asset-secondary-text truncate" :title="row.remark">
                  {{ row.remark }}
                </span>
              </div>
            </td>

            <!-- 2. Provider (dedicated aligned column) -->
            <td class="pm-grid-cell">
              <span class="asset-dot-label">
                <span class="dot" :style="{ background: getProviderMeta(row.provider).dot }" />
                <span>{{ row.provider }}</span>
              </span>
            </td>

            <!-- 3. Merged Console Entry + Account + Compact Password -->
            <td class="pm-grid-cell">
              <div class="asset-cell-stack">
                <div class="login-row">
                  <CopyValue :value="row.account" click-to-copy />
                  <a
                    v-if="row.consoleUrl"
                    :href="row.consoleUrl"
                    target="_blank"
                    rel="noopener noreferrer"
                    class="console-mini-link"
                    :title="`打开控制台：${row.consoleUrl}`"
                  >
                    <span>控制台</span>
                    <el-icon :size="10"><TopRight /></el-icon>
                  </a>
                </div>
                <div class="login-row">
                  <SecretCell
                    :key="`cloud-${row.id}`"
                    kind="cloudAccounts"
                    :id="row.id"
                    field="password"
                    :mask="row.passwordMask"
                    compact
                    label="登录密码"
                  />
                  <span
                    v-if="row.consoleUrl"
                    class="console-host font-mono-code truncate"
                    :title="row.consoleUrl"
                  >
                    {{ extractHostLabel(row.consoleUrl) }}
                  </span>
                </div>
              </div>
            </td>

            <!-- 4. Aliyun OpenAPI compact -->
            <td class="pm-grid-cell">
              <div v-if="row.provider === '阿里云'" class="asset-cell-stack">
                <div class="asset-cell-row">
                  <span class="asset-dot-label">
                    <span
                      class="dot"
                      :style="{
                        background: row.apiEnabled
                          ? row.apiLastSyncStatus === 'FAILED'
                            ? '#dc2626'
                            : '#16a34a'
                          : '#94a3b8'
                      }"
                    />
                    <span
                      :class="{
                        'text-red-600': row.apiEnabled && row.apiLastSyncStatus === 'FAILED'
                      }"
                    >
                      {{
                        row.apiEnabled
                          ? row.apiLastSyncStatus === 'FAILED'
                            ? '同步异常'
                            : '已启用'
                          : '未启用'
                      }}
                    </span>
                  </span>
                  <el-tooltip v-if="row.apiDnsReadOnly" content="主体级 DNS 只读保护锁已开启" placement="top">
                    <span class="micro-lock"><el-icon :size="11"><Lock /></el-icon></span>
                  </el-tooltip>
                  <button
                    v-if="row.apiEnabled && auth.can('asset:domain:manage')"
                    type="button"
                    class="inline-act-btn asset-hover-reveal"
                    :class="{ 'is-visible': syncingAccountId === row.id }"
                    :disabled="syncingAccountId === row.id"
                    title="同步该主体阿里云域名"
                    @click.stop="syncAccount(row)"
                  >
                    <el-icon :size="11" :class="{ 'is-loading': syncingAccountId === row.id }">
                      <Refresh />
                    </el-icon>
                    <span>同步</span>
                  </button>
                  <button
                    v-else-if="canEdit && !row.apiEnabled"
                    type="button"
                    class="inline-act-btn asset-hover-reveal"
                    @click.stop="apiConfigAccount = row"
                  >
                    <el-icon :size="11"><Key /></el-icon>
                    <span>接入</span>
                  </button>
                </div>
                <div
                  v-if="row.apiLastSyncError"
                  class="text-[11px] text-amber-700 truncate"
                  :title="row.apiLastSyncError"
                >
                  {{ row.apiLastSyncError }}
                </div>
                <div v-else-if="row.apiLastSyncAt" class="asset-secondary-text font-mono-code">
                  同步 {{ dayjs(row.apiLastSyncAt).format('MM-DD HH:mm') }}
                </div>
              </div>
              <span v-else class="cell-empty">—</span>
            </td>

            <!-- 5. Merged Server & Domain Stats -->
            <td class="pm-grid-cell">
              <div class="stats-inline">
                <button
                  type="button"
                  class="stat-link-chip font-mono-code"
                  :class="{ 'is-zero': row.serverCount === 0 }"
                  title="在服务器台账中筛选该云厂商主机"
                  @click="jumpToServersByProvider(row.provider)"
                >
                  {{ row.serverCount }} 主机
                </button>
                <button
                  v-if="auth.can('asset:domain:view') && (row.domainCount > 0 || row.provider === '阿里云')"
                  type="button"
                  class="stat-link-chip font-mono-code"
                  :class="{ 'is-zero': row.domainCount === 0 }"
                  title="查看该主体下的域名列表"
                  @click="jumpToDomains(row.id)"
                >
                  {{ row.domainCount }} 域名
                </button>
              </div>
            </td>

            <!-- 6. Contact -->
            <td class="pm-grid-cell">
              <CopyValue v-if="row.contact" :value="row.contact" subtle click-to-copy />
              <span v-else class="cell-empty">—</span>
            </td>

            <!-- 7. Actions -->
            <td class="pm-grid-cell">
              <div class="asset-action-group">
                <el-button link type="primary" size="small" @click="detailAccount = row">详情</el-button>
                <el-dropdown v-if="canEdit" trigger="click" placement="bottom-end">
                  <button type="button" class="asset-more-btn" aria-label="更多操作">
                    <el-icon :size="14"><MoreFilled /></el-icon>
                  </button>
                  <template #dropdown>
                    <el-dropdown-menu>
                      <el-dropdown-item v-if="row.provider === '阿里云'" @click="apiConfigAccount = row">
                        {{ row.hasApiKey ? '配置阿里云 API' : '接入阿里云 API' }}
                      </el-dropdown-item>
                      <el-dropdown-item @click="edit(row)">编辑账号</el-dropdown-item>
                      <el-dropdown-item divided @click="remove(row)">
                        <span class="text-red-600">删除账号</span>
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

  <AssetRecordDetailDrawer
    :record="detailAccount ? { kind: 'cloudAccounts', row: detailAccount } : null"
    :can-edit="auth.can('asset:cloud_account:manage')"
    :syncing-cloud="Boolean(detailAccount && syncingAccountId === detailAccount.id)"
    @close="detailAccount = null"
    @edit="
      (row) => {
        detailAccount = null
        editingAccount = row
      }
    "
    @config-cloud-api="
      (row) => {
        detailAccount = null
        apiConfigAccount = row
      }
    "
    @sync-cloud="syncAccount"
    @jump-domains="jumpToDomains"
    @jump-cloud-servers="jumpToServersByProvider"
  />

  <AssetEditDialog
    v-if="editingAccount"
    kind="cloudAccounts"
    :initial="editingAccount"
    @close="editingAccount = null"
  />

  <CloudAccountApiDialog
    v-if="apiConfigAccount"
    :account="apiConfigAccount"
    @close="apiConfigAccount = null"
  />
</template>

<style scoped>
.cloud-strip-row {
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

.cloud-data-row.is-provider-boundary > td.pm-grid-cell {
  border-top: 2px solid oklch(0.905 0.008 250);
}

.entity-name-btn {
  border: none;
  background: transparent;
  padding: 0;
  font-size: 13px;
  font-weight: 500;
  color: var(--text-primary);
  text-align: left;
  cursor: pointer;
  max-width: 100%;
  transition: color 120ms ease;
}

.entity-name-btn:hover {
  color: var(--brand-primary);
}

.cell-empty {
  font-size: 12px;
  color: var(--text-muted);
  opacity: 0.55;
}

.login-row {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}

.console-mini-link {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  padding: 0 6px;
  height: 19px;
  border-radius: 4px;
  background: var(--brand-soft);
  color: var(--brand-primary);
  font-size: 11px;
  font-weight: 600;
  text-decoration: none;
  white-space: nowrap;
  flex-shrink: 0;
}

.console-mini-link:hover {
  filter: brightness(0.95);
}

.console-host {
  font-size: 11px;
  color: var(--text-muted);
  min-width: 0;
}

.micro-lock {
  display: inline-grid;
  place-items: center;
  width: 18px;
  height: 18px;
  border-radius: 4px;
  background: var(--status-warning-bg);
  color: var(--status-warning-fg);
}

.inline-act-btn {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  height: 20px;
  padding: 0 6px;
  border-radius: 5px;
  border: 1px solid var(--border-subtle);
  background: var(--surface-card);
  color: var(--brand-primary);
  font-size: 11px;
  font-weight: 500;
  cursor: pointer;
}

.inline-act-btn:hover {
  border-color: var(--brand-primary);
  background: var(--brand-soft);
}

.stats-inline {
  display: flex;
  align-items: center;
  gap: 5px;
  flex-wrap: wrap;
}

.stat-link-chip {
  padding: 1px 7px;
  height: 21px;
  border-radius: 5px;
  border: 1px solid var(--border-subtle);
  background: var(--surface-hover);
  color: var(--text-primary);
  font-size: 11.5px;
  font-weight: 600;
  cursor: pointer;
  white-space: nowrap;
  transition: border-color 120ms ease, color 120ms ease, background-color 120ms ease;
}

.stat-link-chip.is-zero {
  color: var(--text-muted);
  font-weight: 500;
}

.stat-link-chip:hover {
  border-color: var(--brand-primary);
  color: var(--brand-primary);
  background: var(--brand-soft);
}

/* Card View */
.cloud-cards-wrap {
  padding: 2px 2px 6px;
}

.cloud-empty-card {
  background: var(--surface-card);
  border: 1px solid var(--border-subtle);
  border-radius: 10px;
  padding: 48px 24px;
  text-align: center;
}

.cloud-card-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(330px, 1fr));
  gap: 10px;
}

.cloud-card {
  background: var(--surface-card);
  border: 1px solid var(--border-subtle);
  border-radius: 10px;
  padding: 14px 16px;
  display: flex;
  flex-direction: column;
  gap: 12px;
  box-shadow: 0 1px 2px oklch(0.2 0.02 250 / 0.03);
  transition: border-color 140ms var(--ease-out-expo), box-shadow 140ms var(--ease-out-expo);
}

.cloud-card:hover {
  border-color: var(--border-default);
  box-shadow: 0 4px 12px oklch(0.2 0.02 250 / 0.06);
}

.cloud-card-top {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 10px;
}

.card-title-line {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}

.card-top-actions {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  flex-shrink: 0;
}

.cloud-card-mid {
  display: flex;
  flex-direction: column;
  gap: 7px;
  padding: 10px 12px;
  border-radius: 8px;
  background: var(--surface-subtle);
  border: 1px solid oklch(0.945 0.005 250);
}

.card-kv {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  min-width: 0;
}

.card-k {
  font-size: 11.5px;
  color: var(--text-muted);
  flex-shrink: 0;
}

.cloud-card-foot {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex-wrap: wrap;
}

.card-api-foot {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}
</style>

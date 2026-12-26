<script setup lang="ts">
import { computed, ref, shallowRef, watch } from 'vue'
import { useRouter } from 'vue-router'
import { Grid, Monitor, TopRight } from '@element-plus/icons-vue'
import {
  DATABASE_ENGINE_META,
  serviceDatabaseRoleLabels,
  type AssetEnv,
  type AssetServiceDTO,
  type RedisHostDTO
} from '@proj-manager/shared'
import { assetApi } from '@/api'
import { useAssetsStore } from '@/stores/assets'
import { useAuthStore } from '@/stores/auth'
import { useProjectColor } from '@/composables/useProjectColor'
import AssetEditDialog from '@/components/assets/AssetEditDialog.vue'
import AssetList from '@/components/assets/AssetList.vue'
import AssetRecordDetailDrawer from '@/components/assets/AssetRecordDetailDrawer.vue'
import CopyValue from '@/components/assets/CopyValue.vue'
import RedisSlotDrawer from '@/components/assets/RedisSlotDrawer.vue'
import {
  readAssetPref,
  sortServices,
  writeAssetPref,
  type ServiceSortBy
} from '@/components/assets/grouping'
import { ENV_META } from '@/components/assets/ui'

const router = useRouter()
const assets = useAssetsStore()
const auth = useAuthStore()
const { projectColor } = useProjectColor()

const SERVICE_ENV_TABS: Array<{ value: AssetEnv; label: string }> = [
  { value: 'PROD', label: '生产' },
  { value: 'STAGING', label: '预发布' },
  { value: 'TEST', label: '测试' }
]

const MAX_QUICK_HOSTS = 7

const sortBy = ref<ServiceSortBy>(
  readAssetPref<ServiceSortBy>('services_sort', ['host_port', 'port', 'env', 'name'], 'host_port')
)

const map = ref<RedisHostDTO[]>([])
const drawerOpen = ref(false)
const drawerHost = ref<string | undefined>(undefined)
const detailService = ref<AssetServiceDTO | null>(null)
const editingService = shallowRef<Record<string, unknown> | null>(null)

watch(
  () => assets.revision,
  async () => {
    try {
      map.value = await assetApi.redisMap()
    } catch {
      // keep existing map on transient failure
    }
  },
  { immediate: true }
)

function setSortBy(val: ServiceSortBy) {
  sortBy.value = val
  writeAssetPref('services_sort', val)
}

function jumpToServer(hostIp: string) {
  detailService.value = null
  router.push({ name: 'assets-servers', query: { keyword: hostIp } })
}

function jumpToDatabase(dbName: string) {
  detailService.value = null
  router.push({ name: 'assets-databases', query: { keyword: dbName } })
}

function openDatabaseConsole(databaseId: number) {
  detailService.value = null
  router.push({ name: 'assets-database-console', params: { id: databaseId } })
}

const sharedSet = computed(
  () =>
    new Set(
      map.value.flatMap((h) =>
        h.slots.filter((s) => s.status === 'SHARED').map((s) => `${h.redisHost}:${s.db}`)
      )
    )
)

function openRedisDrawer(host?: string | null) {
  drawerHost.value = host || undefined
  drawerOpen.value = true
}

function visibleHostTabs(
  filters: Record<string, string | number | boolean>,
  rows: AssetServiceDTO[]
): Array<{ hostIp: string; serverId: number | null; serverName: string | null; count: number }> {
  const activeHost = typeof filters.hostIp === 'string' ? filters.hostIp : ''
  const summaryHosts = assets.summary?.services.hosts
  let list: Array<{ hostIp: string; serverId: number | null; serverName: string | null; count: number }>

  if (summaryHosts && summaryHosts.length > 0 && !filters.env && !filters.projectId && !filters.keyword && !filters.redisHost) {
    list = summaryHosts
  } else if (!activeHost) {
    const mapByIp = new Map<string, { hostIp: string; serverId: number | null; serverName: string | null; count: number }>()
    for (const r of rows) {
      const prev = mapByIp.get(r.hostIp)
      if (prev) {
        prev.count++
      } else {
        mapByIp.set(r.hostIp, {
          hostIp: r.hostIp,
          serverId: r.serverId ?? r.server?.id ?? null,
          serverName: r.server?.name ?? null,
          count: 1
        })
      }
    }
    list = Array.from(mapByIp.values()).sort(
      (a, b) => b.count - a.count || a.hostIp.localeCompare(b.hostIp, undefined, { numeric: true })
    )
  } else {
    list = summaryHosts ?? []
  }

  const head = list.slice(0, MAX_QUICK_HOSTS)
  if (activeHost && !head.some((h) => h.hostIp === activeHost)) {
    const matched = list.find((h) => h.hostIp === activeHost)
    head.push(matched ?? { hostIp: activeHost, serverId: null, serverName: null, count: rows.length })
  }
  return head
}

function allHostsCount(
  filters: Record<string, string | number | boolean>,
  rows: AssetServiceDTO[]
): number | undefined {
  if (!filters.hostIp) return rows.length
  return assets.summary?.services.total
}

function orderedRows(rows: AssetServiceDTO[]): AssetServiceDTO[] {
  return sortServices(rows, sortBy.value)
}

function isSectionBoundary(
  list: AssetServiceDTO[],
  index: number,
  filters: Record<string, string | number | boolean>
): boolean {
  if (index === 0) return false
  const prev = list[index - 1]
  const cur = list[index]
  if (sortBy.value === 'host_port' && !filters.hostIp) {
    return prev.hostIp !== cur.hostIp
  }
  if (sortBy.value === 'env' && !filters.env) {
    return prev.env !== cur.env
  }
  return false
}

function buildCreatePreset(filters: Record<string, string | number | boolean>): Record<string, unknown> {
  const preset: Record<string, unknown> = {}
  if (typeof filters.hostIp === 'string' && filters.hostIp) {
    preset.hostIp = filters.hostIp
    const matched = assets.summary?.services.hosts?.find((h) => h.hostIp === filters.hostIp)
    if (matched?.serverId) preset.serverId = matched.serverId
  }
  if (typeof filters.env === 'string' && filters.env) {
    preset.env = filters.env
  }
  if (filters.projectId) {
    preset.projectId = Number(filters.projectId)
  }
  return preset
}
</script>

<template>
  <AssetList
    kind="services"
    :hide-filters="['env']"
    :secondary-filters="['hostIp', 'redisHost']"
    :create-preset="buildCreatePreset"
    footer-hint="通过顶部宿主机 IP 与环境快筛 · 点击宿主机名或「查看该主机」快速跳转服务器台账 · 点击 Redis DB 打开槽位全景图"
  >
    <template #tools="{ edit }">
      <el-button size="small" :icon="Grid" @click="openRedisDrawer()">
        Redis 槽位图
      </el-button>
      <RedisSlotDrawer
        v-if="drawerOpen"
        :initial-host="drawerHost"
        @close="drawerOpen = false"
        @select-free="
          (redisHost, redisDb) => {
            drawerOpen = false
            edit({ redisHost, redisDb })
          }
        "
      />
    </template>

    <template #quick-strip="{ filters, rows, setFilter }">
      <div class="services-perspective-bar">
        <!-- Primary Perspective: Host IP Quick Filter Tabs -->
        <div class="asset-quick-strip" role="tablist" aria-label="按宿主机筛选服务">
          <button
            type="button"
            class="asset-quick-pill"
            :class="{ 'is-active': !filters.hostIp }"
            @click="setFilter('hostIp', undefined)"
          >
            <span>全部主机</span>
            <span v-if="allHostsCount(filters, rows) != null" class="asset-quick-cnt font-mono-code">
              {{ allHostsCount(filters, rows) }}
            </span>
          </button>

          <button
            v-for="host in visibleHostTabs(filters, rows)"
            :key="host.hostIp"
            type="button"
            class="asset-quick-pill"
            :class="{ 'is-active': filters.hostIp === host.hostIp }"
            :title="host.serverName ? `${host.serverName} (${host.hostIp})` : host.hostIp"
            @click="setFilter('hostIp', filters.hostIp === host.hostIp ? undefined : host.hostIp)"
          >
            <span class="font-mono-code">{{ host.hostIp }}</span>
            <span class="asset-quick-cnt font-mono-code">{{ host.count }}</span>
          </button>

          <button
            v-if="typeof filters.hostIp === 'string' && filters.hostIp && auth.can('asset:server:view')"
            type="button"
            class="host-quick-jump-btn"
            :title="`在服务器台账中快速定位 ${filters.hostIp}`"
            @click="jumpToServer(filters.hostIp)"
          >
            <span>查看该主机</span>
            <el-icon :size="11"><TopRight /></el-icon>
          </button>
        </div>

        <!-- Secondary Perspective: Environment Segmented Switcher -->
        <div class="asset-segmented" role="tablist" aria-label="按环境筛选服务">
          <button
            type="button"
            class="asset-seg-btn"
            :class="{ 'is-active': !filters.env }"
            @click="setFilter('env', undefined)"
          >
            全部
          </button>
          <button
            v-for="tab in SERVICE_ENV_TABS"
            :key="tab.value"
            type="button"
            class="asset-seg-btn"
            :class="{ 'is-active': filters.env === tab.value }"
            @click="setFilter('env', filters.env === tab.value ? undefined : tab.value)"
          >
            <span class="seg-dot" :style="{ background: ENV_META[tab.value].dot }" />
            <span>{{ tab.label }}</span>
          </button>
        </div>
      </div>
    </template>

    <template #toolbar-extra>
      <el-select
        :model-value="sortBy"
        size="small"
        style="width: 124px"
        @update:model-value="setSortBy($event as ServiceSortBy)"
      >
        <el-option value="host_port" label="按主机与端口" />
        <el-option value="port" label="按端口号" />
        <el-option value="env" label="按环境排序" />
        <el-option value="name" label="按服务名" />
      </el-select>
    </template>

    <template #table="{ rows, edit, remove, canEdit, canDelete, hasActiveFilters, resetFilters, filters }">
      <table
        class="pm-grid-table asset-ledger-table pm-table-sticky-left pm-table-sticky-right"
        style="min-width: 1120px"
      >
        <colgroup>
          <col style="width: 204px" />
          <col style="width: 132px" />
          <col style="width: 74px" />
          <col style="width: 158px" />
          <col style="width: 88px" />
          <col style="width: 196px" />
          <col style="width: 172px" />
          <col :style="{ width: canEdit || canDelete ? '96px' : '68px' }" />
        </colgroup>

        <thead>
          <tr>
            <th>服务名称</th>
            <th>归属项目</th>
            <th>环境</th>
            <th>宿主机 IP</th>
            <th>端口</th>
            <th>关联数据库</th>
            <th>Redis 配置</th>
            <th>操作</th>
          </tr>
        </thead>

        <tbody>
          <tr v-if="rows.length === 0">
            <td colspan="8" class="asset-empty-td">
              <div class="text-sm font-medium text-slate-600">
                {{ hasActiveFilters ? '当前筛选条件下没有匹配的服务记录' : '暂无服务与端口记录' }}
              </div>
              <div class="mt-2">
                <el-button v-if="hasActiveFilters" size="small" link type="primary" @click="resetFilters">
                  重置筛选条件
                </el-button>
                <el-button v-else-if="canEdit" size="small" type="primary" @click="edit(buildCreatePreset(filters))">
                  登记第一个服务
                </el-button>
              </div>
            </td>
          </tr>

          <tr
            v-for="(row, idx) in orderedRows(rows)"
            :key="row.id"
            class="pm-grid-row service-data-row"
            :class="{ 'is-section-boundary': isSectionBoundary(orderedRows(rows), idx, filters) }"
          >
            <!-- 1. Service Name (primary left anchor) -->
            <td class="pm-grid-cell">
              <div class="asset-cell-stack">
                <button
                  type="button"
                  class="svc-name-btn truncate"
                  title="点击查看服务详情"
                  @click="detailService = row"
                >
                  {{ row.name }}
                </button>
                <span v-if="row.remark" class="asset-secondary-text truncate" :title="row.remark">
                  {{ row.remark }}
                </span>
              </div>
            </td>

            <!-- 2. Project -->
            <td class="pm-grid-cell">
              <span v-if="row.project" class="asset-project-chip" :title="row.project.name">
                <span class="asset-project-dot" :style="{ background: projectColor(row.project.id) }" />
                <span class="truncate">{{ row.project.name }}</span>
              </span>
              <span v-else class="cell-empty">—</span>
            </td>

            <!-- 3. Environment -->
            <td class="pm-grid-cell">
              <span class="asset-dot-label">
                <span class="dot" :style="{ background: ENV_META[row.env as AssetEnv].dot }" />
                <span :style="{ color: row.env === 'PROD' ? ENV_META.PROD.color : undefined }">
                  {{ ENV_META[row.env as AssetEnv].label }}
                </span>
              </span>
            </td>

            <!-- 4. Host IP (with quick jump to server ledger) -->
            <td class="pm-grid-cell">
              <div class="asset-cell-stack">
                <CopyValue :value="row.hostIp" click-to-copy />
                <button
                  v-if="row.server?.name || auth.can('asset:server:view')"
                  type="button"
                  class="server-jump-btn"
                  :title="
                    row.server?.name
                      ? `快速跳转到服务器台账：${row.server.name} (${row.hostIp})`
                      : `在服务器台账中定位 ${row.hostIp}`
                  "
                  @click="jumpToServer(row.hostIp)"
                >
                  <span class="truncate">{{ row.server?.name || '定位主机' }}</span>
                  <el-icon :size="11" class="shrink-0"><TopRight /></el-icon>
                </button>
              </div>
            </td>

            <!-- 5. Port -->
            <td class="pm-grid-cell">
              <span class="port-chip">
                <CopyValue :value="row.port" prefix=":" click-to-copy />
              </span>
            </td>

            <!-- 6. Linked Databases -->
            <td class="pm-grid-cell">
              <div v-if="row.databases && row.databases.length > 0" class="linked-db-list">
                <div
                  v-for="db in row.databases.slice(0, 2)"
                  :key="db.databaseId"
                  class="linked-db-chip"
                  :class="{ 'is-mismatch': db.env !== row.env }"
                >
                  <button
                    type="button"
                    class="linked-db-link"
                    :title="`${db.name} (${DATABASE_ENGINE_META[db.engine].label} · ${db.host}:${db.port}${db.databaseName ? '/' + db.databaseName : ''} · ${serviceDatabaseRoleLabels[db.usageRole]})${db.env !== row.env ? ' · 与服务环境不一致' : ''}`"
                    @click="auth.can('asset:database:view') ? jumpToDatabase(db.name) : (detailService = row)"
                  >
                    <span class="linked-db-eng">{{ DATABASE_ENGINE_META[db.engine].shortLabel }}</span>
                    <span class="truncate">{{ db.name }}</span>
                  </button>
                  <button
                    v-if="db.onlineSupported && auth.can('asset:database:query')"
                    type="button"
                    class="linked-db-console-btn"
                    title="直接打开 SQL 工作台"
                    @click.stop="openDatabaseConsole(db.databaseId)"
                  >
                    <el-icon :size="11"><Monitor /></el-icon>
                  </button>
                </div>
                <button
                  v-if="row.databases.length > 2"
                  type="button"
                  class="linked-db-more font-mono-code"
                  @click="detailService = row"
                >
                  +{{ row.databases.length - 2 }}
                </button>
              </div>
              <span v-else class="cell-empty">—</span>
            </td>

            <!-- 7. Redis -->
            <td class="pm-grid-cell">
              <span v-if="!row.redisHost && row.redisDb == null" class="cell-empty">—</span>
              <div v-else class="asset-cell-stack">
                <div class="asset-cell-row">
                  <button
                    v-if="row.redisDb != null && row.redisHost"
                    type="button"
                    class="redis-db-btn font-mono-code"
                    :class="{ 'is-shared': sharedSet.has(`${row.redisHost}:${row.redisDb}`) }"
                    :title="`查看 ${row.redisHost} Redis 槽位图`"
                    @click="openRedisDrawer(row.redisHost)"
                  >
                    DB {{ row.redisDb }}
                  </button>
                  <span
                    v-else-if="row.redisDb != null"
                    class="redis-db-unlinked font-mono-code"
                    title="未关联 Redis 主机地址，无法定位槽位图"
                  >
                    DB {{ row.redisDb }}
                  </span>
                  <span
                    v-if="row.redisHost && row.redisDb != null && sharedSet.has(`${row.redisHost}:${row.redisDb}`)"
                    class="shared-tag"
                    title="多个服务共同使用该 Redis 数据库序号"
                  >
                    共享
                  </span>
                </div>
                <CopyValue v-if="row.redisHost" :value="row.redisHost" subtle click-to-copy />
              </div>
            </td>

            <!-- 7. Actions -->
            <td class="pm-grid-cell">
              <div class="asset-action-group">
                <el-button v-if="canEdit" link type="primary" size="small" @click="edit(row)">编辑</el-button>
                <el-button v-if="canDelete" link type="danger" size="small" @click="remove(row)">删除</el-button>
                <el-button v-if="!canEdit && !canDelete" link type="primary" size="small" @click="detailService = row">
                  详情
                </el-button>
              </div>
            </td>
          </tr>
        </tbody>
      </table>
    </template>
  </AssetList>

  <AssetRecordDetailDrawer
    :record="detailService ? { kind: 'services', row: detailService } : null"
    :can-edit="auth.can('asset:service:manage')"
    @close="detailService = null"
    @edit="
      (row) => {
        detailService = null
        editingService = row
      }
    "
    @jump-server="jumpToServer"
    @jump-database="jumpToDatabase"
    @open-database-console="openDatabaseConsole"
    @open-redis="
      (host) => {
        detailService = null
        openRedisDrawer(host)
      }
    "
  />

  <AssetEditDialog
    v-if="editingService"
    kind="services"
    :initial="editingService"
    @close="editingService = null"
  />
</template>

<style scoped>
.services-perspective-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  flex-wrap: wrap;
  flex-shrink: 0;
}

.seg-dot {
  width: 5px;
  height: 5px;
  border-radius: 50%;
  flex-shrink: 0;
}

.host-quick-jump-btn {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  height: 26px;
  padding: 0 9px;
  border-radius: 999px;
  border: 1px solid oklch(0.84 0.08 258);
  background: var(--brand-soft);
  color: var(--brand-primary);
  font-size: 11.5px;
  font-weight: 600;
  cursor: pointer;
  white-space: nowrap;
  transition: filter 120ms ease;
}

.host-quick-jump-btn:hover {
  filter: brightness(0.95);
}

.service-data-row.is-section-boundary > td.pm-grid-cell {
  border-top: 2px solid oklch(0.905 0.008 250);
}

.svc-name-btn {
  border: none;
  background: transparent;
  padding: 0;
  font-size: 13px;
  font-weight: 500;
  color: var(--text-primary);
  text-align: left;
  cursor: pointer;
  line-height: 1.35;
  max-width: 100%;
  transition: color 120ms var(--ease-out-expo);
}

.svc-name-btn:hover {
  color: var(--brand-primary);
}

.cell-empty {
  font-size: 12px;
  color: var(--text-muted);
  opacity: 0.55;
}

.port-chip {
  display: inline-flex;
  align-items: center;
  padding: 2px 7px;
  border-radius: 6px;
  background: var(--surface-hover);
  border: 1px solid var(--border-subtle);
}

.redis-db-btn {
  display: inline-flex;
  align-items: center;
  height: 20px;
  padding: 0 7px;
  border-radius: 5px;
  border: 1px solid var(--border-subtle);
  background: var(--surface-hover);
  color: var(--text-primary);
  font-size: 11.5px;
  font-weight: 600;
  cursor: pointer;
  transition: border-color 120ms ease, color 120ms ease, background-color 120ms ease;
}

.redis-db-btn:hover {
  border-color: var(--brand-primary);
  color: var(--brand-primary);
  background: var(--brand-soft);
}

.redis-db-btn.is-shared {
  border-color: var(--status-warning-border);
  background: var(--status-warning-bg);
  color: var(--status-warning-fg);
}

.shared-tag {
  display: inline-flex;
  align-items: center;
  height: 18px;
  padding: 0 5px;
  border-radius: 4px;
  background: var(--status-warning-bg);
  color: var(--status-warning-fg);
  font-size: 10.5px;
  font-weight: 600;
}

.server-jump-btn {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  max-width: 100%;
  padding: 0;
  border: none;
  background: transparent;
  color: var(--text-secondary);
  font-size: 11.5px;
  font-family: inherit;
  cursor: pointer;
  text-align: left;
  transition: color 120ms var(--ease-out-expo);
}

.server-jump-btn:hover {
  color: var(--brand-primary);
  text-decoration: underline;
}

.redis-db-unlinked {
  display: inline-flex;
  align-items: center;
  height: 20px;
  padding: 0 7px;
  border-radius: 5px;
  border: 1px dashed var(--border-subtle);
  background: var(--surface-hover);
  color: var(--text-muted);
  font-size: 11.5px;
  cursor: not-allowed;
}

.linked-db-list {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 4px;
}

.linked-db-chip {
  display: inline-flex;
  align-items: center;
  max-width: 184px;
  height: 22px;
  border-radius: 5px;
  border: 1px solid var(--border-subtle);
  background: var(--surface-card);
  overflow: hidden;
}

.linked-db-chip.is-mismatch {
  border-color: var(--status-warning-border);
  background: var(--status-warning-bg);
}

.linked-db-link {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  min-width: 0;
  height: 100%;
  padding: 0 6px;
  border: none;
  background: transparent;
  color: var(--text-primary);
  font-size: 11px;
  cursor: pointer;
}

.linked-db-link:hover {
  color: var(--brand-primary);
}

.linked-db-eng {
  padding: 0 4px;
  border-radius: 3px;
  background: var(--status-info-bg);
  color: var(--status-info-fg);
  font-size: 10px;
  font-weight: 700;
  flex-shrink: 0;
}

.linked-db-console-btn {
  display: inline-grid;
  place-items: center;
  width: 22px;
  height: 100%;
  border: none;
  border-left: 1px solid var(--border-subtle);
  background: transparent;
  color: var(--text-muted);
  cursor: pointer;
  flex-shrink: 0;
}

.linked-db-console-btn:hover {
  background: var(--brand-soft);
  color: var(--brand-primary);
}

.linked-db-more {
  height: 18px;
  padding: 0 6px;
  border-radius: 4px;
  border: 1px dashed var(--border-default);
  background: transparent;
  color: var(--text-muted);
  font-size: 10.5px;
  cursor: pointer;
}
</style>

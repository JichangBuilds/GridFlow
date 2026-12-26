<script setup lang="ts">
import { computed } from 'vue'
import dayjs from 'dayjs'
import { Cellphone, Connection, Edit, Grid, Key, Lock, Monitor, Refresh, TopRight } from '@element-plus/icons-vue'
import {
  DATABASE_ENGINE_META,
  serviceDatabaseRoleLabels,
  type AssetCloudAccountDTO,
  type AssetMiniProgramDTO,
  type AssetServiceDTO
} from '@proj-manager/shared'
import { useAuthStore } from '@/stores/auth'
import { useProjectColor } from '@/composables/useProjectColor'
import AppDrawer from '@/components/common/AppDrawer.vue'
import CopyValue from './CopyValue.vue'
import ExpiryBadge from './ExpiryBadge.vue'
import SecretCell from './SecretCell.vue'
import { ENV_META, extractHostLabel, getProviderMeta } from './ui'

type RecordPayload =
  | { kind: 'services'; row: AssetServiceDTO }
  | { kind: 'miniPrograms'; row: AssetMiniProgramDTO }
  | { kind: 'cloudAccounts'; row: AssetCloudAccountDTO }

const props = defineProps<{
  record: RecordPayload | null
  canEdit?: boolean
  syncingCloud?: boolean
}>()

const emit = defineEmits<{
  close: []
  edit: [row: Record<string, unknown>]
  jumpServer: [hostIp: string]
  jumpDatabase: [dbName: string]
  openDatabaseConsole: [databaseId: number]
  openRedis: [host: string]
  completeReview: [row: AssetMiniProgramDTO]
  configCloudApi: [row: AssetCloudAccountDTO]
  syncCloud: [row: AssetCloudAccountDTO]
  jumpDomains: [cloudAccountId: number]
  jumpCloudServers: [provider: string]
}>()

const auth = useAuthStore()
const { projectColor } = useProjectColor()

const serviceRow = computed(() => (props.record?.kind === 'services' ? props.record.row : null))
const miniRow = computed(() => (props.record?.kind === 'miniPrograms' ? props.record.row : null))
const cloudRow = computed(() => (props.record?.kind === 'cloudAccounts' ? props.record.row : null))
</script>

<template>
  <AppDrawer :model-value="Boolean(record)" size="md" @closed="emit('close')">
    <template #header>
      <div v-if="serviceRow" class="drawer-head-wrap">
        <div class="drawer-head">
          <div class="drawer-title-row">
            <el-icon :size="16" class="text-blue-600"><Connection /></el-icon>
            <span class="drawer-title">{{ serviceRow.name }}</span>
            <span
              class="pm-pill compact-pill"
              :style="{
                color: ENV_META[serviceRow.env].color,
                backgroundColor: ENV_META[serviceRow.env].bg,
                borderColor: ENV_META[serviceRow.env].border
              }"
            >
              <span class="pm-pill-dot" :style="{ background: ENV_META[serviceRow.env].dot }" />
              <span>{{ ENV_META[serviceRow.env].label }}</span>
            </span>
          </div>
          <div class="drawer-sub font-mono-code">
            <span>{{ serviceRow.hostIp }}:{{ serviceRow.port }}</span>
            <span v-if="serviceRow.systemModule" class="sep">·</span>
            <span v-if="serviceRow.systemModule" class="font-sans">{{ serviceRow.systemModule }}</span>
          </div>
        </div>
        <div class="drawer-head-actions">
          <el-button
            v-if="canEdit"
            size="small"
            type="primary"
            plain
            :icon="Edit"
            @click="emit('edit', serviceRow as unknown as Record<string, unknown>)"
          >
            编辑服务
          </el-button>
        </div>
      </div>

      <div v-else-if="miniRow" class="drawer-head-wrap">
        <div class="drawer-head">
          <div class="drawer-title-row">
            <el-icon :size="16" class="text-emerald-600"><Cellphone /></el-icon>
            <span class="drawer-title">{{ miniRow.name }}</span>
          </div>
          <div class="drawer-sub">
            <span>{{ miniRow.customerName }}</span>
            <span v-if="miniRow.project" class="sep">·</span>
            <span v-if="miniRow.project" class="asset-project-chip">
              <span class="asset-project-dot" :style="{ background: projectColor(miniRow.project.id) }" />
              <span>{{ miniRow.project.name }}</span>
            </span>
          </div>
        </div>
        <div class="drawer-head-actions">
          <el-button
            v-if="canEdit"
            size="small"
            type="success"
            plain
            @click="emit('completeReview', miniRow)"
          >
            完成年审
          </el-button>
          <el-button
            v-if="canEdit"
            size="small"
            type="primary"
            plain
            :icon="Edit"
            @click="emit('edit', miniRow as unknown as Record<string, unknown>)"
          >
            编辑
          </el-button>
        </div>
      </div>

      <div v-else-if="cloudRow" class="drawer-head-wrap">
        <div class="drawer-head">
          <div class="drawer-title-row">
            <el-icon :size="16" class="text-indigo-600"><Key /></el-icon>
            <span class="drawer-title">{{ cloudRow.entityName }}</span>
            <span
              class="pm-pill compact-pill"
              :style="{
                color: getProviderMeta(cloudRow.provider).color,
                backgroundColor: getProviderMeta(cloudRow.provider).bg,
                borderColor: getProviderMeta(cloudRow.provider).border
              }"
            >
              <span class="pm-pill-dot" :style="{ background: getProviderMeta(cloudRow.provider).dot }" />
              <span>{{ cloudRow.provider }}</span>
            </span>
          </div>
          <div class="drawer-sub">
            <CopyValue :value="cloudRow.account" subtle click-to-copy />
          </div>
        </div>
        <div class="drawer-head-actions">
          <el-button
            v-if="canEdit && cloudRow.provider === '阿里云'"
            size="small"
            plain
            :icon="Key"
            @click="emit('configCloudApi', cloudRow)"
          >
            {{ cloudRow.hasApiKey ? '配置 API' : '接入 API' }}
          </el-button>
          <el-button
            v-if="canEdit"
            size="small"
            type="primary"
            plain
            :icon="Edit"
            @click="emit('edit', cloudRow as unknown as Record<string, unknown>)"
          >
            编辑
          </el-button>
        </div>
      </div>
    </template>

    <!-- Service Detail Body -->
    <div v-if="serviceRow" class="detail-body">
      <div class="detail-grid">
        <div class="detail-cell">
          <div class="detail-label">部署宿主机</div>
          <div class="detail-val-stack">
            <CopyValue :value="serviceRow.hostIp" click-to-copy />
            <button
              v-if="serviceRow.server?.name"
              type="button"
              class="link-inline-btn"
              @click="emit('jumpServer', serviceRow.hostIp)"
            >
              <span>{{ serviceRow.server.name }}</span>
              <el-icon :size="11"><TopRight /></el-icon>
            </button>
          </div>
        </div>

        <div class="detail-cell">
          <div class="detail-label">服务端口</div>
          <div class="detail-val-stack">
            <CopyValue :value="serviceRow.port" prefix=":" click-to-copy />
            <span class="text-xs text-slate-400">同宿主机端口已启用防冲突校验</span>
          </div>
        </div>

        <div class="detail-cell">
          <div class="detail-label">Redis 配置</div>
          <div class="detail-val-stack">
            <template v-if="serviceRow.redisHost || serviceRow.redisDb != null">
              <CopyValue v-if="serviceRow.redisHost" :value="serviceRow.redisHost" subtle click-to-copy />
              <div class="asset-cell-row">
                <span v-if="serviceRow.redisDb != null" class="db-badge font-mono-code">
                  DB {{ serviceRow.redisDb }}
                </span>
                <el-button
                  v-if="serviceRow.redisHost"
                  size="small"
                  link
                  type="primary"
                  :icon="Grid"
                  @click="emit('openRedis', serviceRow.redisHost)"
                >
                  查看槽位图
                </el-button>
              </div>
            </template>
            <span v-else class="text-xs text-slate-400">未配置 Redis</span>
          </div>
        </div>

        <div class="detail-cell">
          <div class="detail-label">所属系统 / 关联项目</div>
          <div class="detail-val-stack">
            <span class="text-xs font-medium text-slate-800">{{ serviceRow.systemModule || '—' }}</span>
            <span v-if="serviceRow.project" class="asset-project-chip">
              <span class="asset-project-dot" :style="{ background: projectColor(serviceRow.project.id) }" />
              <span>{{ serviceRow.project.name }}</span>
            </span>
          </div>
        </div>
      </div>

      <div class="detail-remark-box">
        <div class="detail-label">关联数据库（{{ serviceRow.databases?.length ?? 0 }}）</div>
        <div v-if="!serviceRow.databases || serviceRow.databases.length === 0" class="text-xs text-slate-400">
          未关联数据库，点击右上角「编辑服务」可绑定数据库
        </div>
        <div v-else class="linked-db-drawer-list">
          <div
            v-for="db in serviceRow.databases"
            :key="db.databaseId"
            class="linked-db-drawer-item"
          >
            <div class="linked-db-drawer-main">
              <button
                type="button"
                class="link-inline-btn"
                @click="auth.can('asset:database:view') && emit('jumpDatabase', db.name)"
              >
                <span class="font-semibold">{{ db.name }}</span>
                <el-icon v-if="auth.can('asset:database:view')" :size="11"><TopRight /></el-icon>
              </button>
              <span class="db-role-pill">{{ serviceDatabaseRoleLabels[db.usageRole] }}</span>
              <span class="text-xs text-slate-500 font-mono-code">
                {{ DATABASE_ENGINE_META[db.engine].shortLabel }} · {{ db.host }}:{{ db.port }}{{ db.databaseName ? `/${db.databaseName}` : '' }}
              </span>
            </div>
            <el-button
              v-if="db.onlineSupported && auth.can('asset:database:query')"
              size="small"
              link
              type="primary"
              :icon="Monitor"
              @click="emit('openDatabaseConsole', db.databaseId)"
            >
              SQL 查询
            </el-button>
          </div>
        </div>
      </div>

      <div v-if="serviceRow.remark" class="detail-remark-box">
        <div class="detail-label">备注说明</div>
        <div class="detail-remark-text">{{ serviceRow.remark }}</div>
      </div>
    </div>

    <!-- Mini Program Detail Body -->
    <div v-else-if="miniRow" class="detail-body">
      <div class="detail-grid">
        <div class="detail-cell">
          <div class="detail-label">AppID</div>
          <CopyValue :value="miniRow.appId" click-to-copy />
        </div>

        <div class="detail-cell">
          <div class="detail-label">AppSecret（AES-256 加密托管）</div>
          <SecretCell
            :key="`detail-mp-${miniRow.id}`"
            kind="miniPrograms"
            :id="miniRow.id"
            field="appSecret"
            :mask="miniRow.appSecretMask"
          />
        </div>

        <div class="detail-cell">
          <div class="detail-label">年审到期状态</div>
          <ExpiryBadge
            review
            :state="miniRow.reviewUrgency"
            :days="miniRow.daysToReview"
            :date="miniRow.annualReviewDate"
          />
        </div>

        <div class="detail-cell">
          <div class="detail-label">管理员 / 联系方式</div>
          <div class="detail-val-stack">
            <span class="text-xs font-medium text-slate-800">{{ miniRow.adminName || '未填写' }}</span>
            <CopyValue v-if="miniRow.adminContact" :value="miniRow.adminContact" subtle click-to-copy />
          </div>
        </div>
      </div>

      <div v-if="miniRow.remark" class="detail-remark-box">
        <div class="detail-label">备注说明</div>
        <div class="detail-remark-text">{{ miniRow.remark }}</div>
      </div>
    </div>

    <!-- Cloud Account Detail Body -->
    <div v-else-if="cloudRow" class="detail-body">
      <div class="detail-grid">
        <div class="detail-cell">
          <div class="detail-label">控制台入口</div>
          <div class="detail-val-stack">
            <a
              v-if="cloudRow.consoleUrl"
              :href="cloudRow.consoleUrl"
              target="_blank"
              rel="noopener noreferrer"
              class="console-open-link"
            >
              <span>打开云控制台</span>
              <el-icon :size="11"><TopRight /></el-icon>
            </a>
            <span v-else class="text-xs text-slate-400">未录入控制台地址</span>
            <span v-if="cloudRow.consoleUrl" class="text-xs text-slate-400 font-mono-code break-all">
              {{ extractHostLabel(cloudRow.consoleUrl) }}
            </span>
          </div>
        </div>

        <div class="detail-cell">
          <div class="detail-label">登录凭据（AES-256 加密托管）</div>
          <div class="detail-val-stack">
            <CopyValue :value="cloudRow.account" subtle click-to-copy />
            <SecretCell
              :key="`detail-cloud-${cloudRow.id}`"
              kind="cloudAccounts"
              :id="cloudRow.id"
              field="password"
              :mask="cloudRow.passwordMask"
            />
          </div>
        </div>

        <div class="detail-cell">
          <div class="detail-label">关联手机 / 邮箱</div>
          <CopyValue v-if="cloudRow.contact" :value="cloudRow.contact" click-to-copy />
          <span v-else class="text-xs text-slate-400">未录入</span>
        </div>

        <div class="detail-cell">
          <div class="detail-label">名下关联资产</div>
          <div class="asset-cell-row">
            <button
              type="button"
              class="stat-jump-pill font-mono-code"
              @click="emit('jumpCloudServers', cloudRow.provider)"
            >
              {{ cloudRow.serverCount }} 台主机
            </button>
            <button
              v-if="auth.can('asset:domain:view')"
              type="button"
              class="stat-jump-pill font-mono-code"
              @click="emit('jumpDomains', cloudRow.id)"
            >
              {{ cloudRow.domainCount }} 个域名
            </button>
          </div>
        </div>
      </div>

      <div v-if="cloudRow.provider === '阿里云'" class="detail-remark-box">
        <div class="api-box-head">
          <div class="detail-label">阿里云 OpenAPI / 域名同步</div>
          <el-button
            v-if="cloudRow.apiEnabled && auth.can('asset:domain:manage')"
            size="small"
            link
            type="primary"
            :icon="Refresh"
            :loading="syncingCloud"
            @click="emit('syncCloud', cloudRow)"
          >
            立即同步域名
          </el-button>
        </div>
        <div class="asset-cell-row">
          <span class="asset-dot-label">
            <span
              class="dot"
              :style="{
                background: cloudRow.apiEnabled
                  ? cloudRow.apiLastSyncStatus === 'FAILED'
                    ? '#dc2626'
                    : '#16a34a'
                  : '#94a3b8'
              }"
            />
            <span>{{
              cloudRow.apiEnabled
                ? cloudRow.apiLastSyncStatus === 'FAILED'
                  ? '同步异常'
                  : 'OpenAPI 已启用'
                : '未启用 OpenAPI'
            }}</span>
          </span>
          <span v-if="cloudRow.apiDnsReadOnly" class="pm-lock-badge">
            <el-icon :size="11"><Lock /></el-icon>
            <span>主体只读锁</span>
          </span>
          <span v-if="cloudRow.apiLastSyncAt" class="text-xs text-slate-400">
            上次同步：{{ dayjs(cloudRow.apiLastSyncAt).format('YYYY-MM-DD HH:mm') }}
          </span>
        </div>
        <div v-if="cloudRow.apiLastSyncError" class="api-err-box">
          {{ cloudRow.apiLastSyncError }}
        </div>
      </div>

      <div v-if="cloudRow.remark" class="detail-remark-box">
        <div class="detail-label">备注说明</div>
        <div class="detail-remark-text">{{ cloudRow.remark }}</div>
      </div>
    </div>
  </AppDrawer>
</template>

<style scoped>
.drawer-head-wrap {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  width: 100%;
  flex-wrap: wrap;
}

.drawer-head {
  display: flex;
  flex-direction: column;
  gap: 4px;
  min-width: 0;
}

.drawer-title-row {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.drawer-title {
  font-size: 16px;
  font-weight: 700;
  color: var(--text-primary);
}

.drawer-sub {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 12px;
  color: var(--text-muted);
  flex-wrap: wrap;
}

.sep {
  opacity: 0.45;
}

.drawer-head-actions {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  flex-shrink: 0;
}

.detail-body {
  display: flex;
  flex-direction: column;
  gap: 14px;
}

.detail-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 10px;
}

.detail-cell,
.detail-remark-box {
  padding: 12px 14px;
  border-radius: 10px;
  border: 1px solid var(--border-subtle);
  background: var(--surface-subtle);
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.detail-label {
  font-size: 11.5px;
  font-weight: 600;
  color: var(--text-muted);
}

.detail-val-stack {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 5px;
}

.detail-remark-text {
  font-size: 12.5px;
  color: var(--text-secondary);
  line-height: 1.55;
  white-space: pre-wrap;
  word-break: break-word;
}

.link-inline-btn {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  padding: 0;
  border: none;
  background: transparent;
  color: var(--brand-primary);
  font-size: 12px;
  font-weight: 500;
  cursor: pointer;
}

.link-inline-btn:hover {
  text-decoration: underline;
}

.db-badge {
  display: inline-flex;
  align-items: center;
  height: 20px;
  padding: 0 7px;
  border-radius: 5px;
  border: 1px solid var(--status-info-border);
  background: var(--status-info-bg);
  color: var(--status-info-fg);
  font-size: 11.5px;
  font-weight: 600;
}

.console-open-link {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 2px 9px;
  border-radius: 6px;
  border: 1px solid oklch(0.84 0.08 258);
  background: var(--brand-soft);
  color: var(--brand-primary);
  font-size: 12px;
  font-weight: 600;
  text-decoration: none;
}

.stat-jump-pill {
  border: 1px solid var(--border-subtle);
  background: var(--surface-card);
  color: var(--text-primary);
  border-radius: 6px;
  padding: 2px 9px;
  height: 24px;
  font-size: 12px;
  font-weight: 600;
  cursor: pointer;
  transition: border-color 120ms ease, color 120ms ease;
}

.stat-jump-pill:hover {
  border-color: var(--brand-primary);
  color: var(--brand-primary);
}

.api-box-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.api-err-box {
  padding: 6px 9px;
  border-radius: 6px;
  background: var(--status-danger-bg);
  color: var(--status-danger-fg);
  font-size: 12px;
  line-height: 1.45;
  word-break: break-word;
}

.linked-db-drawer-list {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.linked-db-drawer-item {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 7px 10px;
  border-radius: 7px;
  background: var(--surface-card);
  border: 1px solid var(--border-subtle);
}

.linked-db-drawer-main {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
  min-width: 0;
}

.db-role-pill {
  padding: 1px 6px;
  border-radius: 4px;
  background: var(--surface-track);
  color: var(--text-secondary);
  font-size: 11px;
  font-weight: 600;
}
</style>

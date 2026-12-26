<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import dayjs from 'dayjs'
import { ElMessage } from 'element-plus'
import {
  Connection,
  CopyDocument,
  Edit,
  Lock,
  Monitor,
  TopRight,
  Unlock,
  Warning
} from '@element-plus/icons-vue'
import {
  DATABASE_ENGINE_META,
  databaseConnectionModeLabels,
  serviceDatabaseRoleLabels,
  type AssetDatabaseDTO,
  type DatabaseConnectionStringsDTO
} from '@proj-manager/shared'
import { databaseApi } from '@/api'
import { useAuthStore } from '@/stores/auth'
import { useProjectColor } from '@/composables/useProjectColor'
import { copyText } from '@/utils/clipboard'
import AppDrawer from '@/components/common/AppDrawer.vue'
import CopyValue from '../CopyValue.vue'
import SecretCell from '../SecretCell.vue'
import { ENV_META } from '../ui'

const props = defineProps<{
  database: AssetDatabaseDTO | null
  testing?: boolean
}>()

const emit = defineEmits<{
  close: []
  edit: [db: AssetDatabaseDTO]
  test: [db: AssetDatabaseDTO]
  openConsole: [db: AssetDatabaseDTO]
  jumpServer: [ip: string]
  jumpService: [serviceName: string]
}>()

const auth = useAuthStore()
const { projectColor } = useProjectColor()

const connTab = ref<'cli' | 'jdbc' | 'prismaUrl' | 'springYaml'>('cli')
const connStrings = ref<DatabaseConnectionStringsDTO | null>(null)
const loadingConn = ref(false)

const engineMeta = computed(() =>
  props.database ? DATABASE_ENGINE_META[props.database.engine] : null
)

watch(
  () => props.database,
  async (database, _previous, onCleanup) => {
    let active = true
    onCleanup(() => { active = false })
    connStrings.value = null
    loadingConn.value = Boolean(database)
    if (!database) return
    try {
      const data = await databaseApi.connectionStrings(database.id)
      if (active && data.masked) connStrings.value = data
    } catch {
      // 请求失败时保留空状态，禁止复制旧连接。
    } finally {
      if (active) loadingConn.value = false
    }
  },
  { immediate: true }
)

const currentConnText = computed(() => {
  if (!connStrings.value) return ''
  return connStrings.value[connTab.value]
})

async function handleCopyConn() {
  if (loadingConn.value || !currentConnText.value) return
  await copyText(currentConnText.value)
  ElMessage.success('已复制脱敏连接串')
}
</script>

<template>
  <AppDrawer :model-value="Boolean(database)" size="lg" @closed="emit('close')">
    <template #header>
      <div v-if="database && engineMeta" class="head-wrap">
        <div class="head-main">
          <div class="head-title-row">
            <span class="head-title">{{ database.name }}</span>
            <span
              class="pm-pill compact-pill"
              :style="{
                color: engineMeta.color,
                backgroundColor: engineMeta.bg,
                borderColor: engineMeta.border
              }"
            >
              <span class="pm-pill-dot" :style="{ background: engineMeta.dot }" />
              <span>{{ engineMeta.label }}</span>
            </span>
            <span
              class="pm-pill compact-pill"
              :style="{
                color: ENV_META[database.env].color,
                backgroundColor: ENV_META[database.env].bg,
                borderColor: ENV_META[database.env].border
              }"
            >
              <span class="pm-pill-dot" :style="{ background: ENV_META[database.env].dot }" />
              <span>{{ ENV_META[database.env].label }}</span>
            </span>
            <span class="lock-pill" :class="database.isReadOnly ? 'is-ro' : 'is-rw'">
              <el-icon :size="11">
                <Lock v-if="database.isReadOnly" />
                <Unlock v-else />
              </el-icon>
              <span>{{ database.isReadOnly ? '只读保护' : '允许读写' }}</span>
            </span>
          </div>
          <div class="head-sub font-mono-code">
            <span>{{ database.host }}:{{ database.port }}</span>
            <span v-if="database.databaseName">/{{ database.databaseName }}</span>
            <span v-if="database.lastCheckVersion" class="sep">·</span>
            <span v-if="database.lastCheckVersion">{{ database.lastCheckVersion }}</span>
          </div>
        </div>
        <div class="head-actions">
          <el-button
            v-if="database.onlineSupported && auth.canAny(['asset:database:manage', 'asset:database:query'])"
            size="small"
            plain
            :icon="Connection"
            :loading="testing"
            @click="emit('test', database)"
          >
            测试连通
          </el-button>
          <el-button
            v-if="database.onlineSupported && auth.can('asset:database:query')"
            size="small"
            type="primary"
            :icon="Monitor"
            @click="emit('openConsole', database)"
          >
            SQL 工作台
          </el-button>
          <el-button
            v-if="auth.can('asset:database:manage')"
            size="small"
            plain
            :icon="Edit"
            @click="emit('edit', database)"
          >
            编辑
          </el-button>
        </div>
      </div>
    </template>

    <div v-if="database" class="detail-body">
      <!-- Info Cards -->
      <div class="detail-grid">
        <div class="detail-card">
          <div class="card-label">连接地址与库名</div>
          <div class="val-stack">
            <CopyValue :value="`${database.host}:${database.port}`" click-to-copy />
            <div class="meta-line">
              <span>默认库：</span>
              <CopyValue v-if="database.databaseName" :value="database.databaseName" subtle click-to-copy />
              <span v-else class="text-slate-400">未限定（实例级）</span>
            </div>
            <div v-if="database.server" class="meta-line">
              <span>宿主机：</span>
              <button type="button" class="inline-jump" @click="emit('jumpServer', database.server.ip)">
                <span>{{ database.server.name }} ({{ database.server.ip }})</span>
                <el-icon :size="11"><TopRight /></el-icon>
              </button>
            </div>
          </div>
        </div>

        <div class="detail-card">
          <div class="card-label">登录账号与加密凭据</div>
          <div class="val-stack">
            <CopyValue :value="database.username" click-to-copy />
            <SecretCell
              :key="`db-pwd-${database.id}`"
              kind="databases"
              :id="database.id"
              field="password"
              :mask="database.passwordMask"
            />
            <SecretCell
              v-if="database.connectionMode === 'SSH_CUSTOM' && database.hasSshPassword && auth.can('asset:database:tunnel')"
              :key="`ssh-pwd-${database.id}`"
              kind="databases"
              :id="database.id"
              field="sshPassword"
              label="跳板机密码"
              :mask="database.sshPasswordMask"
            />
            <span class="text-xs text-slate-400">
              TLS/SSL：{{ database.useSsl ? '已开启' : '未开启' }} · 上限 {{ database.maxQueryRows }} 行 / {{ database.queryTimeoutSec }}s
            </span>
          </div>
        </div>

        <div class="detail-card">
          <div class="card-label">网络接入与探活状态</div>
          <div class="val-stack">
            <span class="text-xs font-medium text-slate-800">
              {{ databaseConnectionModeLabels[database.connectionMode] }}
            </span>
            <span v-if="database.connectionMode === 'SSH_SERVER' && database.sshServer" class="text-xs text-slate-500">
              跳板机：{{ database.sshServer.name }} ({{ database.sshServer.internalIp || database.sshServer.ip }})
            </span>
            <span v-else-if="database.connectionMode === 'SSH_CUSTOM' && database.sshHost" class="text-xs text-slate-500 font-mono-code">
              {{ database.sshAccount }}@{{ database.sshHost }}:{{ database.sshPort || 22 }}
            </span>
            <div class="health-row">
              <span
                class="health-dot"
                :class="
                  database.lastCheckOk === true
                    ? 'is-ok'
                    : database.lastCheckOk === false
                      ? 'is-err'
                      : 'is-idle'
                "
              />
              <span class="text-xs text-slate-700">
                {{
                  database.lastCheckOk === true
                    ? `在线 · ${database.lastCheckLatencyMs ?? 0}ms`
                    : database.lastCheckOk === false
                      ? '上次检测异常'
                      : '尚未探活'
                }}
              </span>
              <span v-if="database.lastCheckAt" class="text-xs text-slate-400">
                {{ dayjs(database.lastCheckAt).format('MM-DD HH:mm') }}
              </span>
            </div>
            <div v-if="database.lastCheckError" class="err-box">{{ database.lastCheckError }}</div>
          </div>
        </div>

        <div class="detail-card">
          <div class="card-label">项目归属与云账号</div>
          <div class="val-stack">
            <span v-if="database.project" class="asset-project-chip">
              <span class="asset-project-dot" :style="{ background: projectColor(database.project.id) }" />
              <span>{{ database.project.name }}</span>
            </span>
            <span v-else class="text-xs text-slate-400">未关联项目</span>
            <span v-if="database.cloudAccount" class="text-xs text-slate-600">
              云账号：{{ database.cloudAccount.provider }} · {{ database.cloudAccount.entityName }}
            </span>
          </div>
        </div>
      </div>

      <!-- Connection Strings Card -->
      <div class="detail-card">
        <div class="card-head-row">
          <div class="card-label">脱敏连接串</div>
          <div class="conn-tools">
            <el-radio-group v-model="connTab" size="small">
              <el-radio-button value="cli">CLI</el-radio-button>
              <el-radio-button value="jdbc">JDBC</el-radio-button>
              <el-radio-button value="prismaUrl">URL</el-radio-button>
              <el-radio-button value="springYaml">YAML</el-radio-button>
            </el-radio-group>
            <el-button size="small" link type="primary" :icon="CopyDocument" :disabled="loadingConn || !currentConnText" @click="handleCopyConn">
              复制
            </el-button>
          </div>
        </div>
        <pre v-loading="loadingConn" class="conn-pre font-mono-code">{{ currentConnText || (loadingConn ? '正在生成...' : '请在客户端手动配置') }}</pre>
      </div>

      <!-- Linked Services Card -->
      <div class="detail-card">
        <div class="card-head-row">
          <div class="card-label">关联服务清单（{{ database.services.length }}）</div>
          <span v-if="database.envMismatchCount > 0" class="mismatch-pill">
            <el-icon :size="12"><Warning /></el-icon>
            <span>{{ database.envMismatchCount }} 个服务与数据库环境不一致</span>
          </span>
        </div>
        <div v-if="database.services.length === 0" class="text-xs text-slate-400 py-2">
          暂无服务关联此数据库
        </div>
        <div v-else class="svc-list">
          <div
            v-for="svc in database.services"
            :key="svc.serviceId"
            class="svc-row"
            :class="{ 'is-mismatch': svc.envMismatch }"
          >
            <button type="button" class="svc-jump" @click="emit('jumpService', svc.name)">
              <span class="font-medium">{{ svc.name }}</span>
              <el-icon :size="11"><TopRight /></el-icon>
            </button>
            <span class="font-mono-code text-xs text-slate-500">{{ svc.hostIp }}:{{ svc.port }}</span>
            <span class="role-tag">{{ serviceDatabaseRoleLabels[svc.usageRole] }}</span>
            <span class="env-mini" :style="{ color: ENV_META[svc.env].color }">
              {{ ENV_META[svc.env].label }}
            </span>
            <span v-if="svc.envMismatch" class="mismatch-mini" title="服务环境与该数据库环境不一致，请核对配置">
              跨环境
            </span>
          </div>
        </div>
      </div>

      <div v-if="database.remark" class="detail-card">
        <div class="card-label">备注说明</div>
        <div class="remark-text">{{ database.remark }}</div>
      </div>
    </div>
  </AppDrawer>
</template>

<style scoped>
.head-wrap {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  width: 100%;
  flex-wrap: wrap;
}

.head-main {
  display: flex;
  flex-direction: column;
  gap: 4px;
  min-width: 0;
}

.head-title-row {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}

.head-title {
  font-size: 16px;
  font-weight: 700;
  color: var(--text-primary);
}

.head-sub {
  display: flex;
  align-items: center;
  gap: 4px;
  font-size: 12px;
  color: var(--text-muted);
}

.sep {
  opacity: 0.45;
  margin: 0 2px;
}

.head-actions {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}

.lock-pill {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  height: 20px;
  padding: 0 7px;
  border-radius: 999px;
  font-size: 11px;
  font-weight: 600;
}

.lock-pill.is-ro {
  background: var(--status-info-bg);
  color: var(--status-info-fg);
  border: 1px solid var(--status-info-border);
}

.lock-pill.is-rw {
  background: var(--status-warning-bg);
  color: var(--status-warning-fg);
  border: 1px solid var(--status-warning-border);
}

.detail-body {
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.detail-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 10px;
}

.detail-card {
  padding: 12px 14px;
  border-radius: 10px;
  border: 1px solid var(--border-subtle);
  background: var(--surface-subtle);
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.card-label {
  font-size: 11.5px;
  font-weight: 700;
  color: var(--text-muted);
}

.card-head-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex-wrap: wrap;
}

.val-stack {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 6px;
}

.meta-line {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  font-size: 12px;
  color: var(--text-secondary);
}

.inline-jump {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  padding: 0;
  border: none;
  background: transparent;
  color: var(--brand-primary);
  font-size: 12px;
  cursor: pointer;
}

.inline-jump:hover {
  text-decoration: underline;
}

.health-row {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}

.health-dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
}

.health-dot.is-ok {
  background: #16a34a;
}

.health-dot.is-err {
  background: #dc2626;
}

.health-dot.is-idle {
  background: #94a3b8;
}

.err-box {
  width: 100%;
  padding: 6px 9px;
  border-radius: 6px;
  background: var(--status-danger-bg);
  color: var(--status-danger-fg);
  font-size: 11.5px;
  line-height: 1.45;
  word-break: break-word;
}

.conn-tools {
  display: inline-flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
}

.conn-pre {
  margin: 0;
  padding: 10px 12px;
  border-radius: 8px;
  background: #0f172a;
  color: #e2e8f0;
  font-size: 11.5px;
  line-height: 1.55;
  overflow-x: auto;
  white-space: pre-wrap;
  word-break: break-all;
}

.mismatch-pill {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 2px 8px;
  border-radius: 999px;
  background: var(--status-warning-bg);
  border: 1px solid var(--status-warning-border);
  color: var(--status-warning-fg);
  font-size: 11px;
  font-weight: 600;
}

.svc-list {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.svc-row {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
  padding: 7px 10px;
  border-radius: 7px;
  background: var(--surface-card);
  border: 1px solid var(--border-subtle);
}

.svc-row.is-mismatch {
  border-color: var(--status-warning-border);
  background: var(--status-warning-bg);
}

.svc-jump {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  padding: 0;
  border: none;
  background: transparent;
  color: var(--text-primary);
  font-size: 12.5px;
  cursor: pointer;
}

.svc-jump:hover {
  color: var(--brand-primary);
}

.role-tag {
  padding: 1px 6px;
  border-radius: 4px;
  background: var(--surface-hover);
  color: var(--text-secondary);
  font-size: 11px;
  font-weight: 600;
}

.env-mini {
  font-size: 11px;
  font-weight: 600;
}

.mismatch-mini {
  margin-left: auto;
  padding: 1px 6px;
  border-radius: 4px;
  background: var(--status-warning-bg);
  color: var(--status-warning-fg);
  font-size: 10.5px;
  font-weight: 700;
}

.remark-text {
  font-size: 12.5px;
  color: var(--text-secondary);
  line-height: 1.55;
  white-space: pre-wrap;
}

@media (max-width: 680px) {
  .detail-grid {
    grid-template-columns: 1fr;
  }
}
</style>

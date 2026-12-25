<script setup lang="ts">
import { computed, onMounted, reactive, ref, watch } from 'vue'
import { ElMessage } from 'element-plus'
import { Connection, Delete, Plus } from '@element-plus/icons-vue'
import { isAxiosError } from 'axios'
import {
  ASSET_ENV_LIST,
  DATABASE_CONNECTION_MODE_LIST,
  DATABASE_ENGINE_LIST,
  DATABASE_ENGINE_META,
  SERVICE_DATABASE_ROLE_LIST,
  assetEnvLabels,
  databaseConnectionModeLabels,
  serviceDatabaseRoleLabels,
  type AssetCloudAccountDTO,
  type AssetDatabaseDTO,
  type AssetEnv,
  type AssetServerDTO,
  type AssetServiceDTO,
  type DatabaseConnectionMode,
  type DatabaseConnectionTestResultDTO,
  type DatabaseEngine,
  type ServiceDatabaseRole
} from '@proj-manager/shared'
import { assetApi, databaseApi } from '@/api'
import { useAssetsStore } from '@/stores/assets'
import { useAuthStore } from '@/stores/auth'
import { useWorkspaceStore } from '@/stores/workspace'
import AppDrawer from '@/components/common/AppDrawer.vue'

interface ServiceBindingDraft {
  serviceId: number | null
  usageRole: ServiceDatabaseRole
  remark: string
}

const props = defineProps<{
  initial: AssetDatabaseDTO | null
}>()

const emit = defineEmits<{
  close: []
  saved: [id: number]
}>()

const auth = useAuthStore()
const workspace = useWorkspaceStore()
const assets = useAssetsStore()

const isEdit = computed(() => Boolean(props.initial?.id))
const servers = ref<AssetServerDTO[]>([])
const services = ref<AssetServiceDTO[]>([])
const clouds = ref<AssetCloudAccountDTO[]>([])
const busy = ref(false)
const testing = ref(false)
const error = ref('')
const testResult = ref<DatabaseConnectionTestResultDTO | null>(null)
const clearPassword = ref(false)
const clearSshPassword = ref(false)

const form = reactive({
  name: props.initial?.name ?? '',
  engine: (props.initial?.engine ?? 'MYSQL') as DatabaseEngine,
  env: (props.initial?.env ?? 'PROD') as AssetEnv,
  host: props.initial?.host ?? '',
  port: props.initial?.port ?? 3306,
  databaseName: props.initial?.databaseName ?? '',
  username: props.initial?.username ?? '',
  password: '',
  useSsl: props.initial?.useSsl ?? false,
  connectionMode: (props.initial?.connectionMode ?? 'DIRECT') as DatabaseConnectionMode,
  serverId: props.initial?.serverId ?? null as number | null,
  sshServerId: props.initial?.sshServerId ?? null as number | null,
  sshHost: props.initial?.sshHost ?? '',
  sshPort: props.initial?.sshPort ?? 22,
  sshAccount: props.initial?.sshAccount ?? '',
  sshPassword: '',
  cloudAccountId: props.initial?.cloudAccountId ?? null as number | null,
  projectId: props.initial?.projectId ?? null as number | null,
  isReadOnly: props.initial ? props.initial.isReadOnly : true,
  maxQueryRows: props.initial?.maxQueryRows ?? 500,
  queryTimeoutSec: props.initial?.queryTimeoutSec ?? 15,
  remark: props.initial?.remark ?? ''
})

const serviceBindings = ref<ServiceBindingDraft[]>(
  props.initial?.services.map((s) => ({
    serviceId: s.serviceId,
    usageRole: s.usageRole,
    remark: s.remark ?? ''
  })) ?? []
)

const onlineSupported = computed(() => DATABASE_ENGINE_META[form.engine]?.onlineSupported ?? false)

watch(
  () => form.engine,
  (next, prev) => {
    const prevDefault = DATABASE_ENGINE_META[prev]?.defaultPort
    const nextDefault = DATABASE_ENGINE_META[next]?.defaultPort
    if (nextDefault && (!form.port || form.port === prevDefault)) {
      form.port = nextDefault
    }
    testResult.value = null
  }
)

watch(
  () => form.env,
  (next) => {
    if (!isEdit.value && next === 'PROD') {
      form.isReadOnly = true
    }
  }
)

onMounted(async () => {
  const tasks: Promise<void>[] = []
  if (auth.canAny(['asset:server:view', 'asset:database:manage'])) {
    tasks.push(
      assetApi
        .list('servers')
        .then((list) => {
          servers.value = list
        })
        .catch(() => {})
    )
  }
  if (auth.canAny(['asset:service:view', 'asset:database:manage'])) {
    tasks.push(
      assetApi
        .list('services')
        .then((list) => {
          services.value = list
        })
        .catch(() => {})
    )
  }
  if (auth.can('asset:cloud_account:view')) {
    tasks.push(
      assetApi
        .list('cloudAccounts')
        .then((list) => {
          clouds.value = list
        })
        .catch(() => {})
    )
  }
  await Promise.all(tasks)
})

function onSelectHostedServer(serverId: number | null) {
  if (!serverId) return
  const s = servers.value.find((item) => item.id === serverId)
  if (s && !form.host.trim()) {
    form.host = s.internalIp || s.ip
  }
  if (s && form.connectionMode === 'SSH_SERVER' && !form.sshServerId) {
    form.sshServerId = s.id
  }
}

function addServiceRow() {
  serviceBindings.value.push({ serviceId: null, usageRole: 'PRIMARY', remark: '' })
}

function removeServiceRow(idx: number) {
  serviceBindings.value.splice(idx, 1)
}

function buildPayload(): Record<string, unknown> {
  const validBindings = serviceBindings.value
    .filter((b): b is ServiceBindingDraft & { serviceId: number } => typeof b.serviceId === 'number' && b.serviceId > 0)
    .map((b) => ({
      serviceId: b.serviceId,
      usageRole: b.usageRole,
      remark: b.remark.trim() || null
    }))

  const payload: Record<string, unknown> = {
    name: form.name.trim(),
    engine: form.engine,
    env: form.env,
    host: form.host.trim(),
    port: form.port,
    databaseName: form.databaseName.trim() || null,
    username: form.username.trim(),
    useSsl: form.useSsl,
    connectionMode: form.connectionMode,
    serverId: form.serverId || null,
    sshServerId: form.connectionMode === 'SSH_SERVER' ? form.sshServerId || null : null,
    sshHost: form.connectionMode === 'SSH_CUSTOM' ? form.sshHost.trim() || null : null,
    sshPort: form.connectionMode === 'SSH_CUSTOM' ? form.sshPort || 22 : null,
    sshAccount: form.connectionMode === 'SSH_CUSTOM' ? form.sshAccount.trim() || null : null,
    cloudAccountId: auth.can('asset:cloud_account:view') ? form.cloudAccountId || null : undefined,
    projectId: form.projectId || null,
    isReadOnly: form.isReadOnly,
    maxQueryRows: form.maxQueryRows,
    queryTimeoutSec: form.queryTimeoutSec,
    remark: form.remark.trim() || null,
    serviceBindings: validBindings
  }

  if (clearPassword.value) payload.password = null
  else if (form.password) payload.password = form.password

  if (form.connectionMode === 'SSH_CUSTOM') {
    if (clearSshPassword.value) payload.sshPassword = null
    else if (form.sshPassword) payload.sshPassword = form.sshPassword
  } else if (isEdit.value) {
    payload.sshPassword = null
  }

  return payload
}

async function handleTestDraft() {
  error.value = ''
  testResult.value = null
  if (!form.host.trim() || !form.username.trim()) {
    error.value = '请先填写数据库主机地址与登录账号后再测试连通性'
    return
  }
  testing.value = true
  try {
    const res = await databaseApi.testDraft({
      id: props.initial?.id ?? null,
      engine: form.engine,
      host: form.host.trim(),
      port: form.port,
      databaseName: form.databaseName.trim() || null,
      username: form.username.trim(),
      password: clearPassword.value ? '' : form.password || undefined,
      useSsl: form.useSsl,
      connectionMode: form.connectionMode,
      sshServerId: form.connectionMode === 'SSH_SERVER' ? form.sshServerId : null,
      sshHost: form.connectionMode === 'SSH_CUSTOM' ? form.sshHost.trim() || null : null,
      sshPort: form.connectionMode === 'SSH_CUSTOM' ? form.sshPort || 22 : null,
      sshAccount: form.connectionMode === 'SSH_CUSTOM' ? form.sshAccount.trim() || null : null,
      sshPassword: clearSshPassword.value ? '' : form.sshPassword || undefined
    })
    testResult.value = res
  } catch (e) {
    error.value = isAxiosError(e) ? e.response?.data?.message || '连接测试失败' : '连接测试失败'
  } finally {
    testing.value = false
  }
}

async function handleSave() {
  error.value = ''
  if (!form.name.trim()) {
    error.value = '请填写数据库连接名称'
    return
  }
  if (!form.host.trim()) {
    error.value = '请填写数据库主机地址'
    return
  }
  if (!form.username.trim()) {
    error.value = '请填写数据库登录账号'
    return
  }
  if (form.connectionMode === 'SSH_SERVER' && !form.sshServerId) {
    error.value = '请选择用于 SSH 隧道的台账服务器'
    return
  }
  if (form.connectionMode === 'SSH_CUSTOM' && (!form.sshHost.trim() || !form.sshAccount.trim())) {
    error.value = '请填写自定义跳板机地址与账号'
    return
  }

  busy.value = true
  try {
    const payload = buildPayload()
    const res = isEdit.value
      ? await databaseApi.update(props.initial!.id, payload)
      : await databaseApi.create(payload)
    ElMessage.success(isEdit.value ? '数据库连接信息已更新' : '数据库连接已创建')
    await assets.changed()
    emit('saved', res.id)
    emit('close')
  } catch (e) {
    error.value = isAxiosError(e) ? e.response?.data?.message || '保存失败，请检查表单输入' : '保存失败'
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <AppDrawer
    :model-value="true"
    :title="isEdit ? '编辑数据库连接' : '新增数据库连接'"
    size="lg"
    mode="form"
    @closed="emit('close')"
  >
    <el-form label-position="top" class="db-form" @submit.prevent="handleSave">
      <!-- Section 1: Basic Info -->
      <div class="form-sec">
        <div class="sec-title">基础信息与归属</div>
        <div class="sec-grid">
          <el-form-item label="连接名称" required>
            <el-input v-model="form.name" placeholder="如：核心平台-生产主库" />
          </el-form-item>
          <el-form-item label="数据库引擎" required>
            <el-select v-model="form.engine" class="w-full" filterable>
              <el-option
                v-for="eng in DATABASE_ENGINE_LIST"
                :key="eng"
                :value="eng"
                :label="`${DATABASE_ENGINE_META[eng].label}${DATABASE_ENGINE_META[eng].onlineSupported ? ' · 支持在线SQL' : ' · 台账托管'}`"
              />
            </el-select>
          </el-form-item>
          <el-form-item label="所属环境" required>
            <el-select v-model="form.env" class="w-full">
              <el-option v-for="e in ASSET_ENV_LIST" :key="e" :value="e" :label="assetEnvLabels[e]" />
            </el-select>
          </el-form-item>
          <el-form-item label="关联项目 / 客户线">
            <el-select v-model="form.projectId" clearable filterable placeholder="可选" class="w-full">
              <el-option v-for="p in workspace.projects" :key="p.id" :value="p.id" :label="p.name" />
            </el-select>
          </el-form-item>
          <el-form-item label="部署宿主机（可选）">
            <el-select
              v-model="form.serverId"
              clearable
              filterable
              placeholder="自建库可选宿主机（云 RDS 可留空）"
              class="w-full"
              @change="onSelectHostedServer"
            >
              <el-option
                v-for="s in servers"
                :key="s.id"
                :value="s.id"
                :label="`${s.name} (${s.internalIp || s.ip})`"
              />
            </el-select>
          </el-form-item>
          <el-form-item v-if="auth.can('asset:cloud_account:view')" label="归属云账号（可选）">
            <el-select v-model="form.cloudAccountId" clearable filterable placeholder="如阿里云 RDS 所属账号" class="w-full">
              <el-option
                v-for="c in clouds"
                :key="c.id"
                :value="c.id"
                :label="`${c.provider} · ${c.entityName}`"
              />
            </el-select>
          </el-form-item>
        </div>
      </div>

      <!-- Section 2: Connection & Credentials -->
      <div class="form-sec">
        <div class="sec-title">连接地址与凭据</div>
        <div class="sec-grid">
          <el-form-item label="主机地址 / 内网域名" required>
            <el-input v-model="form.host" placeholder="如：rm-xxx.mysql.rds.aliyuncs.com 或 127.0.0.1" />
          </el-form-item>
          <el-form-item label="端口" required>
            <el-input-number v-model="form.port" :min="1" :max="65535" controls-position="right" class="w-full" />
          </el-form-item>
          <el-form-item label="默认库名 / Schema（可选）">
            <el-input v-model="form.databaseName" placeholder="留空表示实例级连接，工作台可切换库" />
          </el-form-item>
          <el-form-item label="登录账号" required>
            <el-input v-model="form.username" placeholder="如：root 或只读查询账号" />
          </el-form-item>
          <el-form-item label="登录密码（AES-256 加密存库）">
            <div class="secret-col">
              <el-input
                v-model="form.password"
                type="password"
                show-password
                autocomplete="new-password"
                :disabled="clearPassword"
                :placeholder="isEdit ? '留空保持原加密密码不变' : '请输入数据库登录密码'"
              />
              <el-checkbox v-if="isEdit && initial?.hasPassword" v-model="clearPassword" size="small">
                清空已保存密码
              </el-checkbox>
            </div>
          </el-form-item>
          <el-form-item label="TLS / SSL 传输加密">
            <div class="switch-row">
              <el-switch v-model="form.useSsl" />
              <span class="switch-hint">{{ form.useSsl ? '已启用 SSL 加密连接' : '不启用 SSL（内网常用）' }}</span>
            </div>
          </el-form-item>
        </div>
      </div>

      <!-- Section 3: Network / SSH Tunnel -->
      <div class="form-sec">
        <div class="sec-title">网络接入与 SSH 隧道穿透</div>
        <el-radio-group v-model="form.connectionMode" size="small" class="mb-2">
          <el-radio-button v-for="m in DATABASE_CONNECTION_MODE_LIST" :key="m" :value="m">
            {{ databaseConnectionModeLabels[m] }}
          </el-radio-button>
        </el-radio-group>

        <div v-if="form.connectionMode === 'SSH_SERVER'" class="sec-grid mt-2">
          <el-form-item label="SSH 跳板服务器" required class="span-full">
            <el-select v-model="form.sshServerId" filterable clearable placeholder="选择台账已有服务器（自动复用其 SSH 凭据与内网优先）" class="w-full">
              <el-option
                v-for="s in servers"
                :key="s.id"
                :value="s.id"
                :label="`${s.name} · ${s.ip}${s.internalIp ? ` (内网 ${s.internalIp})` : ''}:${s.sshPort}`"
              />
            </el-select>
          </el-form-item>
        </div>

        <div v-else-if="form.connectionMode === 'SSH_CUSTOM'" class="sec-grid mt-2">
          <el-form-item label="跳板机地址" required>
            <el-input v-model="form.sshHost" placeholder="跳板机 IP 或域名" />
          </el-form-item>
          <el-form-item label="跳板机 SSH 端口">
            <el-input-number v-model="form.sshPort" :min="1" :max="65535" controls-position="right" class="w-full" />
          </el-form-item>
          <el-form-item label="跳板机账号" required>
            <el-input v-model="form.sshAccount" placeholder="如：root" />
          </el-form-item>
          <el-form-item label="跳板机密码（AES-256 加密）">
            <div class="secret-col">
              <el-input
                v-model="form.sshPassword"
                type="password"
                show-password
                autocomplete="new-password"
                :disabled="clearSshPassword"
                :placeholder="isEdit ? '留空保持原密码不变' : '请输入跳板机 SSH 密码'"
              />
              <el-checkbox v-if="isEdit && initial?.hasSshPassword" v-model="clearSshPassword" size="small">
                清空已存跳板机密码
              </el-checkbox>
            </div>
          </el-form-item>
        </div>
      </div>

      <!-- Section 4: Safety & Limits -->
      <div class="form-sec">
        <div class="sec-title">SQL 查询安全护栏</div>
        <div class="sec-grid">
          <el-form-item label="只读保护锁" class="span-full">
            <div class="switch-row">
              <el-switch v-model="form.isReadOnly" />
              <span class="switch-hint">
                {{
                  form.isReadOnly
                    ? '已锁定只读（应用层 + 数据库会话层双重只读事务保护，强烈建议生产库开启）'
                    : '已开放读写（仅具备「SQL 写操作」权限的成员可执行 DML/DDL 且需二次确认）'
                }}
              </span>
            </div>
          </el-form-item>
          <el-form-item label="单次最大返回行数">
            <el-input-number v-model="form.maxQueryRows" :min="10" :max="2000" :step="100" controls-position="right" class="w-full" />
          </el-form-item>
          <el-form-item label="查询超时上限（秒）">
            <el-input-number v-model="form.queryTimeoutSec" :min="3" :max="60" controls-position="right" class="w-full" />
          </el-form-item>
        </div>
      </div>

      <!-- Section 5: Linked Services & Remark -->
      <div class="form-sec">
        <div class="sec-head-row">
          <span class="sec-title-inline">关联服务（哪些服务连接了此数据库）</span>
          <el-button size="small" link type="primary" :icon="Plus" @click="addServiceRow">添加关联服务</el-button>
        </div>
        <div v-if="serviceBindings.length === 0" class="empty-bind-hint">
          暂未关联服务，可点击右上角添加，或在「服务与端口」编辑页反向绑定。
        </div>
        <div v-else class="binding-list">
          <div v-for="(item, idx) in serviceBindings" :key="idx" class="binding-row">
            <el-select v-model="item.serviceId" size="small" filterable placeholder="选择服务" class="binding-svc">
              <el-option
                v-for="s in services"
                :key="s.id"
                :value="s.id"
                :label="`${s.name} (${s.hostIp}:${s.port} · ${assetEnvLabels[s.env]})`"
              />
            </el-select>
            <el-select v-model="item.usageRole" size="small" class="binding-role">
              <el-option
                v-for="role in SERVICE_DATABASE_ROLE_LIST"
                :key="role"
                :value="role"
                :label="serviceDatabaseRoleLabels[role]"
              />
            </el-select>
            <el-input v-model="item.remark" size="small" placeholder="用途备注（可选）" class="binding-remark" />
            <el-button size="small" link type="danger" :icon="Delete" @click="removeServiceRow(idx)" />
          </div>
        </div>

        <el-form-item label="备注说明" class="mt-3">
          <el-input v-model="form.remark" type="textarea" :rows="2" placeholder="可选：主从拓扑、白名单要求、定时备份说明等" />
        </el-form-item>
      </div>
    </el-form>

    <el-alert
      v-if="testResult"
      :title="testResult.message"
      :type="testResult.ok ? 'success' : 'error'"
      show-icon
      :closable="false"
      class="mt-2"
    />
    <el-alert v-if="error" :title="error" type="error" show-icon :closable="false" class="mt-2" />

    <template #footer>
      <div class="drawer-foot">
        <el-button
          v-if="onlineSupported"
          plain
          :icon="Connection"
          :loading="testing"
          @click="handleTestDraft"
        >
          测试连接
        </el-button>
        <span v-else class="text-xs text-slate-400">当前引擎一期仅支持台账托管</span>
        <div class="drawer-foot-right">
          <el-button @click="emit('close')">取消</el-button>
          <el-button type="primary" :loading="busy" @click="handleSave">
            {{ isEdit ? '保存修改' : '确认新增' }}
          </el-button>
        </div>
      </div>
    </template>
  </AppDrawer>
</template>

<style scoped>
.db-form {
  display: flex;
  flex-direction: column;
  gap: 16px;
}

.form-sec {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.sec-title,
.sec-title-inline {
  font-size: 12px;
  font-weight: 700;
  color: var(--text-secondary);
}

.sec-title {
  padding-bottom: 6px;
  border-bottom: 1px solid var(--border-subtle);
}

.sec-head-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding-bottom: 6px;
  border-bottom: 1px solid var(--border-subtle);
}

.sec-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 2px 14px;
}

.sec-grid :deep(.el-form-item) {
  margin-bottom: 10px;
}

.sec-grid :deep(.el-form-item__label) {
  font-size: 12px;
  font-weight: 600;
  color: var(--text-secondary);
  padding-bottom: 4px;
  line-height: 1.3;
}

.span-full {
  grid-column: 1 / -1;
}

.secret-col {
  width: 100%;
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.switch-row {
  display: flex;
  align-items: center;
  gap: 10px;
  min-height: 32px;
}

.switch-hint {
  font-size: 12px;
  color: var(--text-muted);
  line-height: 1.4;
}

.empty-bind-hint {
  font-size: 12px;
  color: var(--text-muted);
  padding: 10px 12px;
  border-radius: 8px;
  background: oklch(0.985 0.004 250);
  border: 1px dashed var(--border-subtle);
}

.binding-list {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.binding-row {
  display: flex;
  align-items: center;
  gap: 8px;
}

.binding-svc {
  flex: 1.4;
  min-width: 180px;
}

.binding-role {
  width: 96px;
  flex-shrink: 0;
}

.binding-remark {
  flex: 1;
  min-width: 110px;
}

.drawer-foot {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  width: 100%;
}

.drawer-foot-right {
  display: inline-flex;
  align-items: center;
  gap: 8px;
}

@media (max-width: 680px) {
  .sec-grid {
    grid-template-columns: 1fr;
  }
  .binding-row {
    flex-wrap: wrap;
  }
}
</style>

<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import { useRouter } from 'vue-router'
import { ElMessage, ElMessageBox } from 'element-plus'
import { Check, Connection, CopyDocument, Document, Edit, Monitor, Plus, TopRight } from '@element-plus/icons-vue'
import type { AssetServerDTO, AssetServiceDTO } from '@proj-manager/shared'
import { assetApi } from '@/api'
import { copyText } from '@/utils/clipboard'
import { useAssetsStore } from '@/stores/assets'
import { useAuthStore } from '@/stores/auth'
import { useProjectColor } from '@/composables/useProjectColor'
import AppDrawer from '@/components/common/AppDrawer.vue'
import CopyValue from './CopyValue.vue'
import ExpiryBadge from './ExpiryBadge.vue'
import SecretCell from './SecretCell.vue'
import { ENV_META, PANEL_META, SERVER_STATUS_META } from './ui'

const props = defineProps<{
  modelValue: boolean
  server: AssetServerDTO | null
}>()

const emit = defineEmits<{
  'update:modelValue': [value: boolean]
  closed: []
  editServer: [server: AssetServerDTO]
  openLogs: [server: AssetServerDTO]
  createService: [preset: Record<string, unknown>]
  editService: [service: AssetServiceDTO]
}>()

const router = useRouter()
const auth = useAuthStore()
const assets = useAssetsStore()
const { projectColor } = useProjectColor()

const detail = ref<Awaited<ReturnType<typeof assetApi.detail>>>()
const loadingDetail = ref(false)
const copiedSsh = ref(false)
let detailReqSeq = 0
let sshCopyTimer: ReturnType<typeof setTimeout> | undefined

const displayServer = computed(() => detail.value?.server ?? props.server)

onBeforeUnmount(() => {
  if (sshCopyTimer) clearTimeout(sshCopyTimer)
})

function buildSshCommand(s: Pick<AssetServerDTO, 'sshAccount' | 'ip' | 'sshPort'>) {
  const user = s.sshAccount?.trim() || 'root'
  const portPart = s.sshPort && s.sshPort !== 22 ? ` -p ${s.sshPort}` : ''
  return `ssh ${user}@${s.ip}${portPart}`
}

async function copySshCommand(s: AssetServerDTO) {
  const cmd = buildSshCommand(s)
  try {
    await copyText(cmd)
    copiedSsh.value = true
    ElMessage.success(`已复制 SSH 命令：${cmd}`)
    if (sshCopyTimer) clearTimeout(sshCopyTimer)
    sshCopyTimer = setTimeout(() => {
      copiedSsh.value = false
    }, 1500)
  } catch {
    ElMessage.error('浏览器未允许访问剪贴板')
  }
}

async function loadDetail(serverId: number) {
  const seq = ++detailReqSeq
  loadingDetail.value = true
  try {
    const res = await assetApi.detail(serverId)
    if (seq !== detailReqSeq) return
    detail.value = res
  } finally {
    if (seq === detailReqSeq) loadingDetail.value = false
  }
}

watch(
  () => [props.modelValue, props.server?.id] as const,
  ([visible, id]) => {
    if (visible && id) {
      detail.value = undefined
      void loadDetail(id)
    }
  },
  { immediate: true }
)

watch(
  () => assets.revision,
  async () => {
    const id = detail.value?.server.id ?? props.server?.id
    if (props.modelValue && id) {
      await loadDetail(id)
    }
  }
)

function handleClosed() {
  detailReqSeq++
  detail.value = undefined
  emit('closed')
}

function handleCreateService() {
  const s = displayServer.value
  if (!s) return
  emit('createService', {
    serverId: s.id,
    hostIp: s.ip,
    env: s.env === 'GRAY' ? 'PROD' : s.env,
    projectId: s.projectId ?? undefined
  })
}

async function removeService(svc: AssetServiceDTO) {
  try {
    await ElMessageBox.confirm(`确认删除服务「${svc.name}」（端口 ${svc.port}）吗？`, '删除部署服务', {
      type: 'warning',
      confirmButtonText: '确认删除',
      cancelButtonText: '取消',
      confirmButtonClass: 'el-button--danger'
    })
  } catch {
    return
  }
  await assetApi.remove('services', svc.id)
  ElMessage.success('部署服务已删除')
  await assets.changed()
}

function jumpToServicesLedger(hostIp: string) {
  emit('update:modelValue', false)
  router.push({ name: 'assets-services', query: { hostIp } })
}
</script>

<template>
  <AppDrawer
    :model-value="modelValue"
    size="lg"
    :destroy-on-close="false"
    @update:model-value="emit('update:modelValue', $event)"
    @closed="handleClosed"
  >
    <template #header>
      <div v-if="displayServer" class="drawer-head-wrap">
        <div class="drawer-head">
          <div class="drawer-title-row">
            <el-icon :size="16" class="text-blue-600"><Monitor /></el-icon>
            <span class="drawer-title">{{ displayServer.name }}</span>
            <span
              class="pm-pill compact-pill"
              :style="{
                color: ENV_META[displayServer.env].color,
                backgroundColor: ENV_META[displayServer.env].bg,
                borderColor: ENV_META[displayServer.env].border
              }"
            >
              <span class="pm-pill-dot" :style="{ background: ENV_META[displayServer.env].dot }" />
              <span>{{ ENV_META[displayServer.env].label }}</span>
            </span>
            <span
              class="asset-dot-label"
              :style="{ color: SERVER_STATUS_META[displayServer.status].color }"
            >
              <span class="dot" :style="{ background: SERVER_STATUS_META[displayServer.status].dot }" />
              <span>{{ SERVER_STATUS_META[displayServer.status].label }}</span>
            </span>
            <span class="asset-soft-tag">
              {{ displayServer.provider }}
            </span>
          </div>
          <div class="drawer-sub">
            <CopyValue :value="displayServer.ip" subtle click-to-copy />
            <template v-if="displayServer.internalIp">
              <span class="drawer-sub-sep">·</span>
              <span>内网</span>
              <CopyValue :value="displayServer.internalIp" subtle click-to-copy />
            </template>
            <template v-if="displayServer.purpose">
              <span class="drawer-sub-sep">·</span>
              <span>{{ displayServer.purpose }}</span>
            </template>
          </div>
        </div>
        <div class="drawer-head-actions">
          <el-button
            v-if="auth.can('asset:server:logs') && displayServer.status !== 'DEPRECATED'"
            size="small"
            type="success"
            plain
            :icon="Document"
            @click="emit('openLogs', displayServer)"
          >
            查看日志
          </el-button>
          <el-button
            size="small"
            plain
            :type="copiedSsh ? 'success' : 'default'"
            :icon="copiedSsh ? Check : CopyDocument"
            :title="buildSshCommand(displayServer)"
            @click="copySshCommand(displayServer)"
          >
            {{ copiedSsh ? '已复制 SSH' : '复制 SSH 命令' }}
          </el-button>
          <el-button
            v-if="auth.can('asset:server:manage')"
            size="small"
            type="primary"
            plain
            :icon="Edit"
            @click="emit('editServer', displayServer)"
          >
            编辑主机
          </el-button>
        </div>
      </div>
    </template>

    <div v-if="displayServer" class="detail-body">
      <div class="detail-grid">
        <div class="detail-cell">
          <div class="detail-label">SSH 登录凭据</div>
          <div class="detail-val-stack">
            <div class="ssh-line font-mono-code">
              <CopyValue v-if="displayServer.sshAccount" :value="displayServer.sshAccount" subtle />
              <span v-else class="text-slate-400">—</span>
              <span class="ssh-port">:{{ displayServer.sshPort }}</span>
            </div>
            <SecretCell
              :key="`detail-ssh-${displayServer.id}`"
              kind="servers"
              :id="displayServer.id"
              field="sshPassword"
              :mask="displayServer.sshPasswordMask"
            />
          </div>
        </div>

        <div class="detail-cell">
          <div class="detail-label">运维面板入口</div>
          <div class="detail-val-stack">
            <div class="asset-cell-row">
              <a
                v-if="displayServer.panelUrl"
                :href="displayServer.panelUrl"
                target="_blank"
                rel="noopener noreferrer"
                class="panel-link"
                :style="{
                  color: PANEL_META[displayServer.panelType].color,
                  backgroundColor: PANEL_META[displayServer.panelType].bg,
                  borderColor: PANEL_META[displayServer.panelType].border
                }"
              >
                <span>打开 {{ PANEL_META[displayServer.panelType].label }}</span>
                <el-icon :size="11"><TopRight /></el-icon>
              </a>
              <span v-else class="text-xs text-slate-400">无面板</span>
              <CopyValue v-if="displayServer.panelAccount" :value="displayServer.panelAccount" subtle />
            </div>
            <SecretCell
              v-if="displayServer.panelType !== 'NONE' || displayServer.panelUrl"
              :key="`detail-panel-${displayServer.id}`"
              kind="servers"
              :id="displayServer.id"
              field="panelPassword"
              :mask="displayServer.panelPasswordMask"
            />
          </div>
        </div>

        <div class="detail-cell">
          <div class="detail-label">服务器到期状态</div>
          <ExpiryBadge
            :state="displayServer.expireUrgency"
            :days="displayServer.daysToExpire"
            :date="displayServer.expireAt"
          />
        </div>

        <div class="detail-cell">
          <div class="detail-label">归属项目 / 云账号</div>
          <div class="detail-val-stack">
            <span v-if="displayServer.project" class="asset-project-chip">
              <span
                class="asset-project-dot"
                :style="{ background: projectColor(displayServer.project.id) }"
              />
              <span class="font-medium text-slate-800">{{ displayServer.project.name }}</span>
            </span>
            <span v-else class="text-xs text-slate-400">未关联项目</span>
            <span v-if="displayServer.cloudAccount" class="text-xs text-slate-500">
              云账号：{{ displayServer.cloudAccount.entityName }}
              <span class="font-mono-code text-slate-400">({{ displayServer.cloudAccount.account }})</span>
            </span>
          </div>
        </div>
      </div>

      <div v-if="displayServer.remark" class="detail-remark-box">
        <div class="detail-label">备注说明</div>
        <div class="detail-remark-text">{{ displayServer.remark }}</div>
      </div>

      <div class="detail-services">
        <div class="detail-sec-head">
          <div class="detail-sec-title">
            <el-icon :size="15" class="text-slate-500"><Connection /></el-icon>
            <span>宿主机已部署服务</span>
            <span class="detail-sec-count font-mono-code">
              {{ detail ? detail.services.length : displayServer.serviceCount }}
            </span>
          </div>
          <div class="detail-sec-actions">
            <el-button
              v-if="auth.can('asset:service:view')"
              size="small"
              link
              type="primary"
              @click="jumpToServicesLedger(displayServer.ip)"
            >
              <span>在服务台账中查看</span>
              <el-icon class="ml-0.5" :size="12"><TopRight /></el-icon>
            </el-button>
            <el-button
              v-if="auth.can('asset:service:manage')"
              size="small"
              type="primary"
              :icon="Plus"
              @click="handleCreateService"
            >
              新增服务
            </el-button>
          </div>
        </div>

        <div v-if="loadingDetail && !detail" class="detail-table-wrap p-4">
          <el-skeleton :rows="4" animated />
        </div>

        <div v-else-if="detail" class="detail-table-wrap">
          <table class="pm-grid-table asset-ledger-table" style="min-width: 640px">
            <colgroup>
              <col style="width: 174px" />
              <col style="width: 136px" />
              <col style="width: 74px" />
              <col style="width: 96px" />
              <col style="width: 86px" />
              <col style="width: 92px" />
            </colgroup>
            <thead>
              <tr>
                <th>服务名称</th>
                <th>所属模块</th>
                <th>环境</th>
                <th>服务端口</th>
                <th>Redis 库</th>
                <th>操作</th>
              </tr>
            </thead>
            <tbody>
              <tr v-if="detail.services.length === 0">
                <td colspan="6" class="asset-empty-td" style="padding: 36px 16px">
                  <div class="text-xs text-slate-500">该服务器暂未登记后端服务端口</div>
                  <div v-if="auth.can('asset:service:manage')" class="mt-2.5">
                    <el-button size="small" type="primary" :icon="Plus" @click="handleCreateService">
                      为当前主机登记服务
                    </el-button>
                  </div>
                </td>
              </tr>
              <tr v-for="svc in detail.services" :key="svc.id" class="pm-grid-row">
                <td class="pm-grid-cell">
                  <div class="asset-cell-stack">
                    <span class="text-xs font-semibold text-slate-800">{{ svc.name }}</span>
                    <span v-if="svc.remark" class="asset-secondary-text truncate" :title="svc.remark">
                      {{ svc.remark }}
                    </span>
                  </div>
                </td>
                <td class="pm-grid-cell">
                  <span class="text-xs text-slate-600">{{ svc.systemModule || '—' }}</span>
                </td>
                <td class="pm-grid-cell">
                  <span class="asset-dot-label">
                    <span class="dot" :style="{ background: ENV_META[svc.env].dot }" />
                    <span>{{ ENV_META[svc.env].label }}</span>
                  </span>
                </td>
                <td class="pm-grid-cell">
                  <CopyValue :value="svc.port" prefix=":" click-to-copy />
                </td>
                <td class="pm-grid-cell">
                  <span
                    v-if="svc.redisDb != null"
                    class="redis-db-pill font-mono-code"
                    :title="svc.redisHost ? `Redis 主机：${svc.redisHost}` : undefined"
                  >
                    DB {{ svc.redisDb }}
                  </span>
                  <span v-else class="text-xs text-slate-400">—</span>
                </td>
                <td class="pm-grid-cell">
                  <div class="asset-action-group">
                    <el-button
                      v-if="auth.can('asset:service:manage')"
                      link
                      type="primary"
                      size="small"
                      @click="emit('editService', svc)"
                    >
                      编辑
                    </el-button>
                    <el-button
                      v-if="auth.can('asset:service:delete')"
                      link
                      type="danger"
                      size="small"
                      @click="removeService(svc)"
                    >
                      删除
                    </el-button>
                  </div>
                </td>
              </tr>
            </tbody>
          </table>
        </div>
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

.drawer-sub-sep {
  opacity: 0.45;
}

.drawer-head-actions {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  flex-shrink: 0;
}

.ssh-line {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  font-size: 12px;
  color: var(--text-primary);
  white-space: nowrap;
}

.ssh-port {
  color: var(--text-muted);
}

.panel-link {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  padding: 1px 7px;
  height: 20px;
  border-radius: 5px;
  border: 1px solid transparent;
  font-size: 11.5px;
  font-weight: 600;
  text-decoration: none;
  white-space: nowrap;
  transition: filter 120ms ease;
}

.panel-link:hover {
  filter: brightness(0.95);
}

.detail-body {
  display: flex;
  flex-direction: column;
  gap: 16px;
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

.detail-remark-text {
  font-size: 12.5px;
  color: var(--text-secondary);
  line-height: 1.55;
  white-space: pre-wrap;
  word-break: break-word;
}

.detail-val-stack {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 5px;
}

.detail-services {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.detail-sec-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  flex-wrap: wrap;
}

.detail-sec-actions {
  display: flex;
  align-items: center;
  gap: 10px;
}

.detail-sec-actions :deep(.el-button + .el-button) {
  margin-left: 0;
}

.detail-sec-title {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 13.5px;
  font-weight: 700;
  color: var(--text-primary);
}

.detail-sec-count {
  font-size: 11.5px;
  font-weight: 700;
  padding: 1px 7px;
  border-radius: 999px;
  background: var(--brand-soft);
  color: var(--brand-primary);
}

.detail-table-wrap {
  border: 1px solid var(--border-subtle);
  border-radius: 10px;
  overflow: hidden;
  background: var(--surface-card);
}

.redis-db-pill {
  display: inline-flex;
  align-items: center;
  padding: 1px 7px;
  border-radius: 5px;
  font-size: 11.5px;
  font-weight: 600;
  color: var(--status-info-fg);
  background: var(--status-info-bg);
  border: 1px solid var(--status-info-border);
}
</style>

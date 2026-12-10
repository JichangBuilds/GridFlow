<script setup lang="ts">
import { computed, onMounted, reactive, ref } from 'vue'
import { useRouter } from 'vue-router'
import { ElMessage } from 'element-plus'
import {
  Check,
  CopyDocument,
  FolderOpened,
  Key,
  Link,
  Promotion,
  Refresh,
  TopRight
} from '@element-plus/icons-vue'
import type { UserDTO, YunxiaoEnterpriseConfigDTO } from '@proj-manager/shared'
import { userApi, yunxiaoApi } from '@/api'
import { useAuthStore } from '@/stores/auth'
import { useWorkspaceStore } from '@/stores/workspace'
import { copyText } from '@/utils/clipboard'
import YunxiaoBindDialog from '@/components/yunxiao/YunxiaoBindDialog.vue'

const router = useRouter()
const auth = useAuthStore()
const workspace = useWorkspaceStore()

const PUBLIC_ENDPOINT = 'https://openapi-rdc.aliyuncs.com'

const form = reactive<YunxiaoEnterpriseConfigDTO>({
  apiBaseUrl: PUBLIC_ENDPOINT,
  defaultOrgId: '',
  defaultOrgName: ''
})

const savedSnapshot = ref<YunxiaoEnterpriseConfigDTO>({
  apiBaseUrl: PUBLIC_ENDPOINT,
  defaultOrgId: '',
  defaultOrgName: ''
})

const loadingConfig = ref(false)
const configLoaded = ref(false)
const savingConfig = ref(false)

const users = ref<UserDTO[]>([])
const loadingUsers = ref(false)
const memberFilter = ref<'all' | 'unbound' | 'bound'>('all')

const bindDialogVisible = ref(false)
const bindingTargetUser = ref<UserDTO | null>(null)

const isConfigured = computed(
  () => Boolean(savedSnapshot.value.defaultOrgId.trim() && savedSnapshot.value.apiBaseUrl.trim())
)

const isDirty = computed(
  () =>
    form.apiBaseUrl.trim() !== savedSnapshot.value.apiBaseUrl ||
    form.defaultOrgId.trim() !== savedSnapshot.value.defaultOrgId ||
    form.defaultOrgName.trim() !== savedSnapshot.value.defaultOrgName
)

const activeUsers = computed(() => users.value.filter((u) => u.isActive))
const boundActiveUsers = computed(() => activeUsers.value.filter((u) => Boolean(u.yunxiaoBinding)))
const unboundActiveUsers = computed(() => activeUsers.value.filter((u) => !u.yunxiaoBinding))
const bindingPercent = computed(() => {
  if (activeUsers.value.length === 0) return 0
  return Math.round((boundActiveUsers.value.length / activeUsers.value.length) * 100)
})

const visibleMembers = computed(() => {
  if (memberFilter.value === 'bound') return boundActiveUsers.value
  if (memberFilter.value === 'unbound') return unboundActiveUsers.value
  return [...unboundActiveUsers.value, ...boundActiveUsers.value]
})

async function loadConfig() {
  loadingConfig.value = true
  try {
    const res = await yunxiaoApi.getConfig()
    Object.assign(form, res.config)
    savedSnapshot.value = { ...res.config }
    configLoaded.value = true
  } finally {
    loadingConfig.value = false
  }
}

async function loadUsers() {
  loadingUsers.value = true
  try {
    users.value = await userApi.list(true)
  } finally {
    loadingUsers.value = false
  }
}

async function handleRefresh() {
  await Promise.all([loadConfig(), loadUsers()])
}

function restoreSaved() {
  Object.assign(form, savedSnapshot.value)
}

async function handleCopyOrgId() {
  if (!form.defaultOrgId.trim()) return
  try {
    await copyText(form.defaultOrgId.trim())
    ElMessage.success('已复制组织 ID')
  } catch {
    ElMessage.error('复制失败，请手动选中复制')
  }
}

async function handleSaveConfig() {
  const defaultOrgId = form.defaultOrgId.trim()
  const apiBaseUrl = form.apiBaseUrl.trim().replace(/\/+$/, '')
  const defaultOrgName = form.defaultOrgName.trim()

  if (!defaultOrgId) {
    ElMessage.warning('请填写默认云效组织 ID')
    return
  }
  if (!apiBaseUrl || !/^https?:\/\/[^/\s]+/i.test(apiBaseUrl)) {
    ElMessage.warning('请填写有效的云效 OpenAPI 接入点域名（需以 https:// 或 http:// 开头）')
    return
  }

  savingConfig.value = true
  try {
    const saved = await yunxiaoApi.updateConfig({
      apiBaseUrl,
      defaultOrgId,
      defaultOrgName
    })
    Object.assign(form, saved)
    savedSnapshot.value = { ...saved }
    ElMessage.success('云效企业配置已保存')
  } finally {
    savingConfig.value = false
  }
}

function openMemberBind(u: UserDTO) {
  bindingTargetUser.value = u
  bindDialogVisible.value = true
}

async function handleMemberBound() {
  await Promise.all([auth.fetchMe(), loadUsers(), workspace.refreshUsers()])
}

onMounted(() => {
  void handleRefresh()
})
</script>

<template>
  <div class="sys-page">
    <header class="sys-header">
      <div class="header-top">
        <div>
          <div class="title-row">
            <h1 class="page-title">云效企业配置</h1>
            <span class="pm-kicker">YUNXIAO INTEGRATION</span>
            <span
              v-if="configLoaded"
              class="pm-pill compact-pill"
              :style="
                isConfigured
                  ? { color: '#15803d', backgroundColor: '#f0fdf4', borderColor: '#bbf7d0' }
                  : { color: '#b45309', backgroundColor: '#fffbeb', borderColor: '#fde68a' }
              "
            >
              <span
                class="pm-pill-dot"
                :style="{ background: isConfigured ? '#16a34a' : '#d97706' }"
              />
              {{ isConfigured ? '企业组织已就绪' : '待完善组织配置' }}
            </span>
          </div>
          <p class="page-sub">
            配置阿里云效 OpenAPI 接入域名与默认企业组织 ID，为「代码管理（Codeup）」与「服务部署（Flow）」提供公共连接基座
          </p>
        </div>

        <div class="header-actions">
          <el-button size="small" :icon="FolderOpened" @click="router.push('/code-repos')">
            代码管理
          </el-button>
          <el-button size="small" :icon="Promotion" @click="router.push('/deployments')">
            服务部署
          </el-button>
          <el-button
            size="small"
            :icon="Refresh"
            :loading="loadingConfig || loadingUsers"
            @click="handleRefresh"
          >
            刷新
          </el-button>
        </div>
      </div>
    </header>

    <div class="sys-scroll-body">
      <div class="content-grid">
        <!-- Left: Primary Enterprise Config & Capabilities -->
        <div class="col-main">
          <section class="pm-card section-card">
            <div class="section-head">
              <div>
                <h2 class="section-title">阿里云效 OpenAPI 公共配置</h2>
                <p class="section-desc">
                  成员首次绑定个人访问令牌（PAT）时将默认预填此处配置的组织信息；支持随时按需调整。
                </p>
              </div>
              <a
                href="https://devops.aliyun.com/"
                target="_blank"
                rel="noopener noreferrer"
                class="ext-link"
              >
                <span>打开云效控制台</span>
                <el-icon :size="12"><TopRight /></el-icon>
              </a>
            </div>

            <div v-if="loadingConfig && !configLoaded" class="pt-2">
              <el-skeleton :rows="5" animated />
            </div>

            <el-form v-else label-position="top" class="mt-4">
              <el-form-item label="云效默认组织 ID（Organization ID）" required>
                <div class="flex gap-2 w-full">
                  <el-input
                    v-model="form.defaultOrgId"
                    class="font-mono-code"
                    placeholder="例如：65a1b2c3d4e5f67890123456"
                  />
                  <el-button
                    v-if="form.defaultOrgId.trim()"
                    :icon="CopyDocument"
                    title="复制组织 ID"
                    @click="handleCopyOrgId"
                  />
                </div>
                <div class="field-hint">
                  可在云效控制台「企业管理 → 基本信息」或浏览器地址栏组织路径中查看 24 位组织 ID。
                </div>
              </el-form-item>

              <el-form-item label="组织显示名称（可选）">
                <el-input
                  v-model="form.defaultOrgName"
                  placeholder="例如：GridFlow 研发中心（留空将在成员验证令牌时自动识别）"
                />
              </el-form-item>

              <el-form-item label="云效 OpenAPI 接入点域名（Endpoint）" required>
                <el-input
                  v-model="form.apiBaseUrl"
                  class="font-mono-code"
                  placeholder="https://openapi-rdc.aliyuncs.com"
                />
                <div class="endpoint-presets">
                  <span class="text-[11.5px] text-slate-400">快捷填入：</span>
                  <button
                    type="button"
                    class="preset-chip font-mono-code"
                    :class="{ 'is-active': form.apiBaseUrl.trim() === PUBLIC_ENDPOINT }"
                    @click="form.apiBaseUrl = PUBLIC_ENDPOINT"
                  >
                    公有云中心版 · openapi-rdc.aliyuncs.com
                  </button>
                </div>
                <div class="field-hint">
                  公有云默认固定为 <code class="font-mono-code">https://openapi-rdc.aliyuncs.com</code>；专有云 / Region 版可填写对应专属网关域名。
                </div>
              </el-form-item>

              <div class="form-footer">
                <span v-if="isDirty" class="dirty-hint">存在未保存的修改</span>
                <span v-else-if="isConfigured" class="saved-hint">
                  <el-icon :size="13"><Check /></el-icon>
                  <span>当前配置已生效</span>
                </span>
                <div class="flex items-center gap-2 ml-auto">
                  <el-button v-if="isDirty" @click="restoreSaved">恢复已保存值</el-button>
                  <el-button
                    type="primary"
                    :loading="savingConfig"
                    :disabled="!isDirty && isConfigured"
                    @click="handleSaveConfig"
                  >
                    保存企业配置
                  </el-button>
                </div>
              </div>
            </el-form>
          </section>

          <section class="pm-card section-card">
            <div class="section-head">
              <div>
                <h2 class="section-title">关联研发模块与推荐令牌权限</h2>
                <p class="section-desc">
                  完成企业配置并绑定个人 PAT 后，成员可在工作台无缝操作以下两个交付模块。
                </p>
              </div>
            </div>

            <div class="cap-grid mt-4">
              <div class="cap-item">
                <div class="cap-head">
                  <span class="cap-icon is-blue"><el-icon :size="16"><FolderOpened /></el-icon></span>
                  <div>
                    <div class="cap-title">代码管理 · Codeup</div>
                    <div class="cap-sub">代码分组、仓库检索、分支、提交记录与 MR 评审</div>
                  </div>
                </div>
                <div class="cap-foot">
                  <span class="scope-chip">Codeup 只读 / 读写</span>
                  <el-button size="small" link type="primary" @click="router.push('/code-repos')">
                    打开模块
                  </el-button>
                </div>
              </div>

              <div class="cap-item">
                <div class="cap-head">
                  <span class="cap-icon is-teal"><el-icon :size="16"><Promotion /></el-icon></span>
                  <div>
                    <div class="cap-title">服务部署 · Flow</div>
                    <div class="cap-sub">流水线分组、参数化触发发版、实时构建日志与终止</div>
                  </div>
                </div>
                <div class="cap-foot">
                  <span class="scope-chip">Flow 读写 · 组织管理只读</span>
                  <el-button size="small" link type="primary" @click="router.push('/deployments')">
                    打开模块
                  </el-button>
                </div>
              </div>
            </div>
          </section>
        </div>

        <!-- Right: Team Binding Coverage & Security Guide -->
        <div class="col-side">
          <section class="pm-card section-card">
            <div class="section-head">
              <div>
                <h2 class="section-title">团队 PAT 绑定覆盖</h2>
                <p class="section-desc">实时查看在职启用成员的云效接入情况，支持直接协助绑定</p>
              </div>
              <span class="coverage-pct font-mono-code">{{ bindingPercent }}%</span>
            </div>

            <div class="coverage-bar-wrap">
              <div class="coverage-bar">
                <div class="coverage-bar-fill" :style="{ width: `${bindingPercent}%` }" />
              </div>
              <div class="coverage-meta">
                <span>
                  已绑定 <strong class="font-mono-code text-emerald-700">{{ boundActiveUsers.length }}</strong> /
                  <strong class="font-mono-code text-slate-700">{{ activeUsers.length }}</strong> 位在职成员
                </span>
                <span v-if="unboundActiveUsers.length > 0" class="text-amber-600">
                  {{ unboundActiveUsers.length }} 人待绑定
                </span>
                <span v-else-if="activeUsers.length > 0" class="text-emerald-700">全员已接入</span>
              </div>
            </div>

            <div class="member-tabs">
              <button
                type="button"
                class="m-tab"
                :class="{ 'is-active': memberFilter === 'all' }"
                @click="memberFilter = 'all'"
              >
                全部 ({{ activeUsers.length }})
              </button>
              <button
                type="button"
                class="m-tab"
                :class="{ 'is-active': memberFilter === 'unbound' }"
                @click="memberFilter = 'unbound'"
              >
                待绑定 ({{ unboundActiveUsers.length }})
              </button>
              <button
                type="button"
                class="m-tab"
                :class="{ 'is-active': memberFilter === 'bound' }"
                @click="memberFilter = 'bound'"
              >
                已绑定 ({{ boundActiveUsers.length }})
              </button>
            </div>

            <div v-if="loadingUsers && users.length === 0" class="py-4">
              <el-skeleton :rows="4" animated />
            </div>

            <div v-else-if="visibleMembers.length === 0" class="member-empty">
              {{
                memberFilter === 'unbound'
                  ? '所有启用成员均已绑定云效账号'
                  : memberFilter === 'bound'
                    ? '暂无已绑定云效的成员'
                    : '暂无启用中的成员'
              }}
            </div>

            <div v-else class="member-list">
              <div v-for="u in visibleMembers" :key="u.id" class="member-row">
                <div class="member-row-left">
                  <span class="mini-avatar">{{ (u.realName || 'U').slice(0, 1) }}</span>
                  <div class="min-w-0">
                    <div class="member-row-name">{{ u.realName }}</div>
                    <div class="member-row-sub font-mono-code">
                      <template v-if="u.yunxiaoBinding">
                        {{ u.yunxiaoBinding.yunxiaoName || u.yunxiaoBinding.yunxiaoUsername || '已验证' }} ·
                        {{ u.yunxiaoBinding.tokenMask }}
                      </template>
                      <template v-else>{{ u.username }} · 未绑定</template>
                    </div>
                  </div>
                </div>
                <el-button
                  size="small"
                  link
                  :type="u.yunxiaoBinding ? 'info' : 'primary'"
                  :icon="Key"
                  @click="openMemberBind(u)"
                >
                  {{ u.yunxiaoBinding ? '改绑' : '绑定' }}
                </el-button>
              </div>
            </div>

            <div class="side-foot">
              <el-button size="small" link type="primary" @click="router.push('/system/users')">
                前往「团队成员」进行完整账号管理 →
              </el-button>
            </div>
          </section>

          <section class="pm-card section-card">
            <h2 class="section-title mb-3">安全与生效说明</h2>
            <ul class="policy-list">
              <li>
                <strong>个人权限隔离</strong>：代码浏览与流水线发版均通过成员本人绑定的 PAT 调用，严格沿用阿里云 RAM 与云效既有权限体系。
              </li>
              <li>
                <strong>密文加密存库</strong>：所有 PAT 令牌在服务端经 AES-256-GCM 加密后持久化，前端页面与审计日志仅展示脱敏掩码。
              </li>
              <li>
                <strong>平滑变更组织</strong>：更新默认组织 ID 仅影响后续绑定预填，不会自动中断或覆盖已绑定成员的组织设置。
              </li>
            </ul>
            <a
              href="https://account-devops.aliyun.com/settings/personalAccessToken"
              target="_blank"
              rel="noopener noreferrer"
              class="ext-link mt-3 inline-flex"
            >
              <el-icon :size="13"><Link /></el-icon>
              <span>前往阿里云效个人访问令牌管理页</span>
            </a>
          </section>
        </div>
      </div>
    </div>

    <YunxiaoBindDialog
      v-model="bindDialogVisible"
      :target-user="bindingTargetUser"
      :existing-binding="bindingTargetUser?.yunxiaoBinding"
      :enterprise-config="form"
      @saved="handleMemberBound"
    />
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

.sys-scroll-body {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  padding: 16px 20px 28px;
}

.content-grid {
  max-width: 1200px;
  display: grid;
  grid-template-columns: minmax(0, 7fr) minmax(0, 5fr);
  gap: 16px;
  align-items: start;
}

@media (max-width: 980px) {
  .content-grid {
    grid-template-columns: 1fr;
  }
}

.col-main,
.col-side {
  display: flex;
  flex-direction: column;
  gap: 16px;
  min-width: 0;
}

.section-card {
  padding: 20px;
}

.section-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
}

.section-title {
  margin: 0;
  font-size: 15px;
  font-weight: 700;
  color: var(--text-primary);
  letter-spacing: -0.01em;
}

.section-desc {
  margin: 4px 0 0;
  font-size: 12px;
  color: var(--text-muted);
  line-height: 1.5;
}

.ext-link {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  font-size: 12px;
  font-weight: 500;
  color: var(--brand-primary);
  text-decoration: none;
  white-space: nowrap;
}

.ext-link:hover {
  text-decoration: underline;
}

.field-hint {
  margin-top: 5px;
  font-size: 11.5px;
  color: var(--text-muted);
  line-height: 1.5;
}

.endpoint-presets {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
  margin-top: 8px;
}

.preset-chip {
  padding: 2px 8px;
  border-radius: 6px;
  border: 1px solid var(--border-default);
  background: oklch(0.98 0.005 250);
  font-size: 11px;
  color: var(--text-secondary);
  cursor: pointer;
  transition: border-color 120ms var(--ease-out-expo), background-color 120ms var(--ease-out-expo);
}

.preset-chip:hover {
  border-color: var(--brand-primary);
  color: var(--brand-primary);
}

.preset-chip.is-active {
  border-color: var(--brand-primary);
  background: var(--brand-soft);
  color: var(--brand-primary);
}

.form-footer {
  display: flex;
  align-items: center;
  gap: 12px;
  padding-top: 14px;
  margin-top: 6px;
  border-top: 1px solid var(--border-subtle);
}

.dirty-hint {
  font-size: 12px;
  font-weight: 500;
  color: #b45309;
}

.saved-hint {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  font-size: 12px;
  color: #15803d;
}

.cap-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 12px;
}

@media (max-width: 640px) {
  .cap-grid {
    grid-template-columns: 1fr;
  }
}

.cap-item {
  padding: 14px;
  border-radius: 10px;
  background: oklch(0.98 0.005 250);
  border: 1px solid var(--border-subtle);
  display: flex;
  flex-direction: column;
  justify-content: space-between;
  gap: 12px;
}

.cap-head {
  display: flex;
  align-items: flex-start;
  gap: 10px;
}

.cap-icon {
  width: 32px;
  height: 32px;
  border-radius: 8px;
  display: grid;
  place-items: center;
  flex-shrink: 0;
}

.cap-icon.is-blue {
  background: #eff6ff;
  color: #2563eb;
  border: 1px solid #bfdbfe;
}

.cap-icon.is-teal {
  background: #f0fdfa;
  color: #0d9488;
  border: 1px solid #99f6e4;
}

.cap-title {
  font-size: 13px;
  font-weight: 600;
  color: var(--text-primary);
}

.cap-sub {
  margin-top: 2px;
  font-size: 11.5px;
  color: var(--text-muted);
  line-height: 1.45;
}

.cap-foot {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.scope-chip {
  font-size: 11px;
  color: #1d4ed8;
  background: #eff6ff;
  border: 1px solid #bfdbfe;
  border-radius: 5px;
  padding: 1px 6px;
}

/* Right side coverage */
.coverage-pct {
  font-size: 20px;
  font-weight: 700;
  color: var(--brand-primary);
  line-height: 1;
}

.coverage-bar-wrap {
  margin-top: 14px;
}

.coverage-bar {
  height: 7px;
  border-radius: 999px;
  background: var(--surface-track);
  overflow: hidden;
}

.coverage-bar-fill {
  height: 100%;
  border-radius: 999px;
  background: linear-gradient(90deg, #2563eb, #0d9488);
  transition: width 320ms var(--ease-out-expo);
}

.coverage-meta {
  margin-top: 7px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  font-size: 12px;
  color: var(--text-secondary);
}

.member-tabs {
  display: flex;
  gap: 4px;
  margin-top: 14px;
  padding: 3px;
  border-radius: 8px;
  background: oklch(0.965 0.006 250);
}

.m-tab {
  flex: 1;
  height: 28px;
  border: none;
  border-radius: 6px;
  background: transparent;
  font-size: 11.5px;
  font-weight: 500;
  color: var(--text-secondary);
  cursor: pointer;
  font-family: inherit;
  transition: background-color 120ms var(--ease-out-expo), color 120ms var(--ease-out-expo);
}

.m-tab.is-active {
  background: var(--surface-card);
  color: var(--text-primary);
  font-weight: 600;
  box-shadow: 0 1px 2px oklch(0.2 0.02 250 / 0.06);
}

.member-list {
  margin-top: 10px;
  max-height: 280px;
  overflow-y: auto;
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.member-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 7px 8px;
  border-radius: 8px;
  transition: background-color 120ms var(--ease-out-expo);
}

.member-row:hover {
  background: var(--surface-hover);
}

.member-row-left {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}

.mini-avatar {
  width: 26px;
  height: 26px;
  border-radius: 7px;
  background: var(--brand-soft);
  color: var(--brand-primary);
  font-size: 12px;
  font-weight: 700;
  display: grid;
  place-items: center;
  flex-shrink: 0;
}

.member-row-name {
  font-size: 12.5px;
  font-weight: 600;
  color: var(--text-primary);
  line-height: 1.3;
}

.member-row-sub {
  font-size: 11px;
  color: var(--text-muted);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.member-empty {
  padding: 24px 12px;
  text-align: center;
  font-size: 12px;
  color: var(--text-muted);
}

.side-foot {
  margin-top: 12px;
  padding-top: 10px;
  border-top: 1px solid var(--border-subtle);
}

.policy-list {
  margin: 0;
  padding-left: 16px;
  display: flex;
  flex-direction: column;
  gap: 8px;
  font-size: 12px;
  color: var(--text-secondary);
  line-height: 1.6;
}

.policy-list strong {
  color: var(--text-primary);
}
</style>

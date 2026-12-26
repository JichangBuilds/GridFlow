<script setup lang="ts">
import { computed, nextTick, onMounted, reactive, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import dayjs from 'dayjs'
import { ElMessage, ElMessageBox } from 'element-plus'
import {
  Check,
  CopyDocument,
  Edit,
  Expand,
  Fold,
  FolderOpened,
  Key,
  Link,
  Lock,
  Promotion,
  Refresh,
  Tickets,
  TopRight,
  View
} from '@element-plus/icons-vue'
import {
  ALL_PERMISSION_CODES,
  type YunxiaoEnterpriseConfigDTO
} from '@proj-manager/shared'
import { authApi, yunxiaoApi } from '@/api'
import { useAuthStore } from '@/stores/auth'
import { useWorkspaceStore } from '@/stores/workspace'
import { useUiPreferences, type ThemeMode } from '@/composables/useUiPreferences'
import { getAvatarInitial, getAvatarTone } from '@/utils/avatar'
import { copyText } from '@/utils/clipboard'
import AppDrawer from '@/components/common/AppDrawer.vue'
import YunxiaoBindDialog from '@/components/yunxiao/YunxiaoBindDialog.vue'
import UserPermissionsDrawer from '@/components/system/UserPermissionsDrawer.vue'
import NavIcon from '@/components/layout/NavIcon.vue'

const route = useRoute()
const router = useRouter()
const auth = useAuthStore()
const workspace = useWorkspaceStore()
const { sidebarCollapsed, setSidebarCollapsed, themeMode, resolvedTheme, setThemeMode } = useUiPreferences()

const myPermsOpen = ref(false)
const refreshing = ref(false)
const yunxiaoSectionRef = ref<HTMLElement | null>(null)
const yunxiaoHighlight = ref(false)

// Avatar & identity computed
const avatarTone = computed(() => getAvatarTone(auth.user?.id))
const avatarInitial = computed(() => getAvatarInitial(auth.user?.realName || auth.user?.username))
const totalPermCount = ALL_PERMISSION_CODES.length
const effectivePermCount = computed(() =>
  auth.isSuperAdmin ? totalPermCount : auth.permissions.length
)

// Inline realName editing
const editingName = ref(false)
const realNameDraft = ref('')
const savingProfile = ref(false)
const nameInputRef = ref<{ focus?: () => void } | null>(null)

const isNameDirty = computed(
  () => realNameDraft.value.trim() !== (auth.user?.realName || '')
)

function startEditName() {
  realNameDraft.value = auth.user?.realName || ''
  editingName.value = true
  void nextTick(() => {
    nameInputRef.value?.focus?.()
  })
}

function cancelEditName() {
  editingName.value = false
  realNameDraft.value = auth.user?.realName || ''
}

async function handleSaveProfile() {
  const realName = realNameDraft.value.trim()
  if (!realName) {
    ElMessage.warning('显示姓名不能为空')
    return
  }
  if (!isNameDirty.value) {
    editingName.value = false
    return
  }
  savingProfile.value = true
  try {
    await authApi.updateProfile({ realName })
    await auth.fetchMe()
    realNameDraft.value = auth.user?.realName || realName
    editingName.value = false
    await workspace.refreshUsers()
    ElMessage.success('显示姓名已更新')
  } finally {
    savingProfile.value = false
  }
}

// Password drawer
const pwdDrawerOpen = ref(false)
const pwdForm = reactive({
  oldPassword: '',
  newPassword: '',
  confirmPassword: ''
})
const savingPwd = ref(false)

const pwdChecks = computed(() => ({
  minLen: pwdForm.newPassword.length >= 6,
  diffOld: Boolean(pwdForm.newPassword) && pwdForm.newPassword !== pwdForm.oldPassword,
  matched: Boolean(pwdForm.confirmPassword) && pwdForm.newPassword === pwdForm.confirmPassword
}))

function openPasswordDrawer() {
  Object.assign(pwdForm, { oldPassword: '', newPassword: '', confirmPassword: '' })
  pwdDrawerOpen.value = true
}

async function handleChangePassword() {
  if (!pwdForm.oldPassword || !pwdForm.newPassword) {
    ElMessage.warning('请填写当前密码和新密码')
    return
  }
  if (pwdForm.newPassword.length < 6) {
    ElMessage.warning('新密码长度至少需要 6 位字符')
    return
  }
  if (pwdForm.newPassword === pwdForm.oldPassword) {
    ElMessage.warning('新密码不能与当前密码相同')
    return
  }
  if (pwdForm.newPassword !== pwdForm.confirmPassword) {
    ElMessage.warning('两次输入的新密码不一致，请重新核对')
    return
  }
  savingPwd.value = true
  try {
    const res = await authApi.changePassword({
      oldPassword: pwdForm.oldPassword,
      newPassword: pwdForm.newPassword
    })
    if (res.token) {
      auth.setToken(res.token)
    }
    Object.assign(pwdForm, { oldPassword: '', newPassword: '', confirmPassword: '' })
    pwdDrawerOpen.value = false
    ElMessage.success('登录密码已更新，其余设备的旧登录态已自动失效')
  } finally {
    savingPwd.value = false
  }
}

// Yunxiao
const yunxiaoConfig = reactive<YunxiaoEnterpriseConfigDTO>({
  apiBaseUrl: 'https://openapi-rdc.aliyuncs.com',
  defaultOrgId: '',
  defaultOrgName: ''
})
const bindDialogVisible = ref(false)
const reverifyingYunxiao = ref(false)

async function loadYunxiaoConfig() {
  try {
    const res = await yunxiaoApi.getConfig()
    Object.assign(yunxiaoConfig, res.config)
  } catch {
    // ignore if unavailable
  }
}

async function handleRefresh() {
  refreshing.value = true
  try {
    await Promise.all([auth.fetchMe(), loadYunxiaoConfig()])
  } finally {
    refreshing.value = false
  }
}

async function handleCopy(text: string | null | undefined, label: string) {
  if (!text) return
  try {
    await copyText(text)
    ElMessage.success(`已复制${label}`)
  } catch {
    ElMessage.error('复制失败，请手动选中复制')
  }
}

async function handleYunxiaoBound() {
  await auth.fetchMe()
  await workspace.refreshUsers()
}

async function handleReverifyYunxiao() {
  reverifyingYunxiao.value = true
  try {
    const res = await yunxiaoApi.reverifyBinding()
    await auth.fetchMe()
    ElMessage.success(
      `令牌校验有效：${res.binding.yunxiaoName || res.binding.yunxiaoUsername || res.binding.orgId}`
    )
  } finally {
    reverifyingYunxiao.value = false
  }
}

async function handleUnbindYunxiao() {
  try {
    await ElMessageBox.confirm(
      '解除绑定后，「代码管理」与「服务部署」将需要重新输入 PAT 令牌才能访问。确定解绑吗？',
      '解除云效绑定',
      {
        type: 'warning',
        confirmButtonText: '解除绑定',
        cancelButtonText: '取消',
        confirmButtonClass: 'el-button--danger'
      }
    )
  } catch {
    return
  }
  await yunxiaoApi.unbind()
  await auth.fetchMe()
  ElMessage.success('已解除云效账号绑定')
}

function focusYunxiaoSection() {
  yunxiaoSectionRef.value?.scrollIntoView({ behavior: 'smooth', block: 'nearest' })
  yunxiaoHighlight.value = true
  window.setTimeout(() => {
    yunxiaoHighlight.value = false
  }, 1400)
}

// Workspace preferences
function handleSidebarModeChange(collapsedVal: boolean) {
  if (sidebarCollapsed.value === collapsedVal) return
  setSidebarCollapsed(collapsedVal)
}

function handleThemeModeChange(mode: ThemeMode) {
  if (themeMode.value === mode) return
  setThemeMode(mode)
}

function viewMyOperationLogs() {
  if (!auth.user?.id) return
  void router.push({
    name: 'system-login-logs',
    query: { tab: 'operation', userId: String(auth.user.id) }
  })
}

function formatDateTime(iso: string | null | undefined, fmt = 'YYYY-MM-DD HH:mm') {
  if (!iso) return '—'
  return dayjs(iso).format(fmt)
}

watch(
  () => route.query.section,
  (sec) => {
    if (sec === 'yunxiao') {
      void nextTick(() => focusYunxiaoSection())
    }
  }
)

onMounted(() => {
  void loadYunxiaoConfig()
  if (route.query.section === 'yunxiao') {
    void nextTick(() => focusYunxiaoSection())
  }
})
</script>

<template>
  <div class="sys-page">
    <!-- 统一双层通栏页头 -->
    <header class="sys-header">
      <div class="header-top">
        <div>
          <div class="title-row">
            <h1 class="page-title">个人设置</h1>
            <span class="pm-kicker">PERSONAL ACCOUNT</span>
            <span
              class="pm-pill compact-pill"
              style="color: var(--status-success-fg); background: var(--status-success-bg); border-color: var(--status-success-border)"
            >
              <span class="pm-pill-dot" style="background: #16a34a" />
              启用中
            </span>
          </div>
          <p class="page-sub">
            管理个人显示资料、账号登录密码、阿里云效个人访问令牌（PAT）与工作台界面偏好
          </p>
        </div>

        <div class="header-actions">
          <el-button size="small" :icon="View" @click="myPermsOpen = true">
            我的权限 ({{ effectivePermCount }}/{{ totalPermCount }})
          </el-button>
          <el-button size="small" :icon="Lock" @click="openPasswordDrawer">
            修改密码
          </el-button>
          <el-button size="small" :icon="Refresh" :loading="refreshing" @click="handleRefresh">
            刷新
          </el-button>
          <el-button size="small" type="primary" :icon="Key" @click="bindDialogVisible = true">
            {{ auth.user?.yunxiaoBinding ? '更换云效 PAT' : '绑定云效 PAT' }}
          </el-button>
        </div>
      </div>

      <!-- 统一指标摘要带（对齐其他系统页 summary-strip） -->
      <div class="summary-strip">
        <button
          type="button"
          class="sum-chip sum-chip-btn"
          title="点击复制登录账号"
          @click="handleCopy(auth.user?.username, '登录账号')"
        >
          <span class="sum-label">登录账号</span>
          <span class="sum-val-sm font-mono-code text-slate-900">
            @{{ auth.user?.username || '—' }}
          </span>
          <el-icon :size="11" class="text-slate-400"><CopyDocument /></el-icon>
        </button>

        <div class="sum-sep" />

        <div class="sum-chip">
          <span class="sum-label">绑定角色</span>
          <div class="flex items-center gap-1 flex-wrap">
            <span
              v-for="r in auth.roles"
              :key="r.id"
              class="pm-pill compact-pill"
              :style="{
                color: r.color,
                backgroundColor: `${r.color}14`,
                borderColor: `${r.color}3d`
              }"
            >
              <span class="pm-pill-dot" :style="{ background: r.color }" />
              {{ r.name }}
            </span>
            <span v-if="auth.roles.length === 0" class="text-xs text-slate-400">
              {{ auth.roleNamesLabel }}
            </span>
          </div>
        </div>

        <div class="sum-sep" />

        <button
          type="button"
          class="sum-chip sum-chip-btn"
          title="点击查看我的全部生效权限明细"
          @click="myPermsOpen = true"
        >
          <span class="sum-label">生效权限</span>
          <span class="sum-val font-mono-code text-blue-600">{{ effectivePermCount }}</span>
          <span class="sum-unit font-mono-code">/ {{ totalPermCount }} 项</span>
        </button>

        <div class="sum-sep" />

        <button
          type="button"
          class="sum-chip sum-chip-btn"
          title="定位至云效 PAT 凭据配置"
          @click="focusYunxiaoSection"
        >
          <span class="sum-label">云效 PAT</span>
          <span
            class="text-xs font-semibold"
            :class="auth.user?.yunxiaoBinding ? 'text-emerald-700' : 'text-amber-600'"
          >
            {{ auth.user?.yunxiaoBinding ? '已绑定' : '未绑定' }}
          </span>
        </button>

        <div class="sum-sep" />

        <div class="sum-chip">
          <span class="sum-label">加入时间</span>
          <span class="sum-val-sm font-mono-code text-slate-700">
            {{ formatDateTime(auth.user?.createdAt, 'YYYY-MM-DD') }}
          </span>
        </div>

        <div v-if="auth.can('system:log:view')" class="ml-auto flex items-center gap-1.5">
          <el-button size="small" link type="primary" :icon="Tickets" @click="viewMyOperationLogs">
            我的操作记录
          </el-button>
        </div>
      </div>
    </header>

    <!-- 通栏主体滚动区 -->
    <div class="sys-scroll-body">
      <div class="profile-panels">
        <!-- 1. 账号资料与安全（结构化设置行清单） -->
        <section class="panel-card">
          <div class="panel-head">
            <div class="panel-head-left">
              <h2 class="panel-title">账号资料与安全</h2>
              <span class="pm-kicker">ACCOUNT &amp; SECURITY</span>
            </div>
            <span class="panel-head-meta">当前登录身份与安全凭据维护</span>
          </div>

          <div class="setting-list">
            <!-- 显示姓名 -->
            <div class="setting-row">
              <div class="setting-label-col">
                <div class="setting-label">显示姓名</div>
                <div class="setting-hint">同步展示在需求负责人、操作日志与看板成员列表中</div>
              </div>

              <div class="setting-value-col">
                <template v-if="editingName">
                  <div class="inline-edit-wrap">
                    <el-input
                      ref="nameInputRef"
                      v-model="realNameDraft"
                      size="small"
                      maxlength="64"
                      placeholder="请输入您的真实姓名"
                      class="w-60"
                      @keyup.enter="handleSaveProfile"
                      @keyup.esc="cancelEditName"
                    />
                    <el-button
                      size="small"
                      type="primary"
                      :loading="savingProfile"
                      :disabled="!isNameDirty || !realNameDraft.trim()"
                      @click="handleSaveProfile"
                    >
                      保存
                    </el-button>
                    <el-button size="small" :disabled="savingProfile" @click="cancelEditName">
                      取消
                    </el-button>
                  </div>
                </template>
                <div v-else class="identity-inline">
                  <span
                    class="profile-avatar"
                    :style="{
                      background: avatarTone.bg,
                      color: avatarTone.fg,
                      borderColor: avatarTone.border
                    }"
                  >
                    {{ avatarInitial }}
                  </span>
                  <span class="setting-primary-val">{{ auth.user?.realName || '未设置姓名' }}</span>
                  <span class="self-tag">当前登录</span>
                </div>
              </div>

              <div class="setting-action-col">
                <el-button
                  v-if="!editingName"
                  size="small"
                  :icon="Edit"
                  @click="startEditName"
                >
                  修改姓名
                </el-button>
              </div>
            </div>

            <!-- 登录账号 -->
            <div class="setting-row">
              <div class="setting-label-col">
                <div class="setting-label">登录账号</div>
                <div class="setting-hint">由系统管理员在团队成员中统一维护，不支持自行修改</div>
              </div>

              <div class="setting-value-col">
                <div class="flex items-center gap-2.5 flex-wrap">
                  <code class="mono-chip font-mono-code">{{ auth.user?.username || '—' }}</code>
                  <span class="text-xs text-slate-400">
                    创建于 {{ formatDateTime(auth.user?.createdAt, 'YYYY-MM-DD HH:mm') }}
                  </span>
                </div>
              </div>

              <div class="setting-action-col">
                <el-button
                  size="small"
                  link
                  type="primary"
                  :icon="CopyDocument"
                  @click="handleCopy(auth.user?.username, '登录账号')"
                >
                  复制账号
                </el-button>
              </div>
            </div>

            <!-- 登录密码 -->
            <div class="setting-row">
              <div class="setting-label-col">
                <div class="setting-label">登录密码</div>
                <div class="setting-hint">建议定期更新密码，避免与外部系统重复使用</div>
              </div>

              <div class="setting-value-col">
                <div class="flex items-center gap-2.5 flex-wrap">
                  <span
                    class="pm-pill compact-pill"
                    style="color: var(--status-success-fg); background: var(--status-success-bg); border-color: var(--status-success-border)"
                  >
                    <span class="pm-pill-dot" style="background: #16a34a" />
                    已设置
                  </span>
                  <span class="text-xs text-slate-500">
                    密码经服务端安全哈希存库，支持 6 位以上字符组合
                  </span>
                </div>
              </div>

              <div class="setting-action-col">
                <el-button size="small" :icon="Lock" @click="openPasswordDrawer">
                  修改密码
                </el-button>
              </div>
            </div>

            <!-- 角色与生效权限 -->
            <div class="setting-row">
              <div class="setting-label-col">
                <div class="setting-label">角色与权限</div>
                <div class="setting-hint">多角色权限按并集自动生效，如需调整请联系系统管理员</div>
              </div>

              <div class="setting-value-col">
                <div class="flex items-center gap-1.5 flex-wrap">
                  <span
                    v-for="r in auth.roles"
                    :key="r.id"
                    class="pm-pill compact-pill"
                    :style="{
                      color: r.color,
                      backgroundColor: `${r.color}14`,
                      borderColor: `${r.color}3d`
                    }"
                  >
                    <span class="pm-pill-dot" :style="{ background: r.color }" />
                    {{ r.name }}
                  </span>
                  <span
                    v-if="auth.roles.length === 0"
                    class="pm-pill compact-pill"
                    style="color: #64748b; background: #f8fafc; border-color: #e2e8f0"
                  >
                    未分配角色
                  </span>
                  <span class="text-xs text-slate-400 ml-1 font-mono-code">
                    已生效 {{ effectivePermCount }} / {{ totalPermCount }} 项
                  </span>
                </div>
              </div>

              <div class="setting-action-col">
                <el-button size="small" link type="primary" @click="myPermsOpen = true">
                  查看生效权限
                </el-button>
              </div>
            </div>
          </div>
        </section>

        <!-- 2. 研发交付凭据 · 阿里云效 PAT -->
        <section
          ref="yunxiaoSectionRef"
          class="panel-card"
          :class="{ 'is-highlighted': yunxiaoHighlight }"
        >
          <div class="panel-head">
            <div class="panel-head-left">
              <h2 class="panel-title">阿里云效个人凭据（Codeup / Flow）</h2>
              <span class="pm-kicker">YUNXIAO PAT</span>
              <span
                class="pm-pill compact-pill"
                :style="
                  auth.user?.yunxiaoBinding
                    ? {
                        color: 'var(--status-success-fg)',
                        backgroundColor: 'var(--status-success-bg)',
                        borderColor: 'var(--status-success-border)'
                      }
                    : {
                        color: 'var(--status-warning-fg)',
                        backgroundColor: 'var(--status-warning-bg)',
                        borderColor: 'var(--status-warning-border)'
                      }
                "
              >
                <span
                  class="pm-pill-dot"
                  :style="{ background: auth.user?.yunxiaoBinding ? '#16a34a' : '#d97706' }"
                />
                {{ auth.user?.yunxiaoBinding ? '已绑定生效' : '尚未绑定' }}
              </span>
            </div>

            <div class="panel-head-actions">
              <template v-if="auth.user?.yunxiaoBinding">
                <el-button
                  size="small"
                  :icon="Refresh"
                  :loading="reverifyingYunxiao"
                  @click="handleReverifyYunxiao"
                >
                  重新校验
                </el-button>
                <el-button
                  size="small"
                  type="primary"
                  :icon="Key"
                  @click="bindDialogVisible = true"
                >
                  更换令牌 / 组织
                </el-button>
                <el-button size="small" type="danger" plain @click="handleUnbindYunxiao">
                  解除绑定
                </el-button>
              </template>
              <template v-else>
                <a
                  href="https://account-devops.aliyun.com/settings/personalAccessToken"
                  target="_blank"
                  rel="noopener noreferrer"
                  class="ext-link"
                >
                  <el-icon :size="12"><Link /></el-icon>
                  <span>去云效生成令牌</span>
                  <el-icon :size="11"><TopRight /></el-icon>
                </a>
                <el-button
                  size="small"
                  type="primary"
                  :icon="Key"
                  @click="bindDialogVisible = true"
                >
                  立即绑定 PAT
                </el-button>
              </template>
            </div>
          </div>

          <div class="panel-body">
            <!-- Bound State -->
            <template v-if="auth.user?.yunxiaoBinding">
              <div class="kv-grid">
                <div class="kv-cell">
                  <div class="kv-label">云效成员身份</div>
                  <div class="kv-value flex items-center gap-1.5 flex-wrap">
                    <el-icon class="text-emerald-600 shrink-0"><Check /></el-icon>
                    <span>{{ auth.user.yunxiaoBinding.yunxiaoName || '—' }}</span>
                    <span
                      v-if="auth.user.yunxiaoBinding.yunxiaoUsername"
                      class="font-mono-code text-xs font-normal text-slate-500"
                    >
                      ({{ auth.user.yunxiaoBinding.yunxiaoUsername }})
                    </span>
                  </div>
                </div>

                <div class="kv-cell">
                  <div class="kv-label">绑定企业组织</div>
                  <div class="kv-value">
                    <div>{{ auth.user.yunxiaoBinding.orgName || '企业组织' }}</div>
                    <button
                      type="button"
                      class="copy-mono-btn font-mono-code mt-0.5"
                      title="点击复制组织 ID"
                      @click="handleCopy(auth.user?.yunxiaoBinding?.orgId, '云效组织 ID')"
                    >
                      <span>{{ auth.user.yunxiaoBinding.orgId }}</span>
                      <el-icon :size="11" class="opacity-65"><CopyDocument /></el-icon>
                    </button>
                  </div>
                </div>

                <div class="kv-cell">
                  <div class="kv-label">个人访问令牌</div>
                  <div class="kv-value">
                    <div class="font-mono-code text-xs text-slate-800">
                      {{ auth.user.yunxiaoBinding.tokenMask }}
                    </div>
                    <div class="sec-inline mt-1">
                      <el-icon :size="11"><Lock /></el-icon>
                      <span>AES-256-GCM 加密托管</span>
                    </div>
                  </div>
                </div>

                <div class="kv-cell">
                  <div class="kv-label">最近校验时间</div>
                  <div class="kv-value font-mono-code text-xs text-slate-700">
                    {{ formatDateTime(auth.user.yunxiaoBinding.lastVerifiedAt) }}
                  </div>
                </div>
              </div>

              <div
                v-if="auth.can('devops:repo:view') || auth.can('devops:deploy:view')"
                class="panel-footer-bar"
              >
                <span class="text-xs text-slate-500">已授权研发交付模块：</span>
                <div class="flex items-center gap-2 flex-wrap">
                  <el-button
                    v-if="auth.can('devops:repo:view')"
                    size="small"
                    :icon="FolderOpened"
                    @click="router.push('/code-repos')"
                  >
                    代码管理（Codeup）
                  </el-button>
                  <el-button
                    v-if="auth.can('devops:deploy:view')"
                    size="small"
                    :icon="Promotion"
                    @click="router.push('/deployments')"
                  >
                    服务部署（Flow）
                  </el-button>
                </div>
              </div>
            </template>

            <!-- Unbound State -->
            <template v-else>
              <p class="text-xs text-slate-500 mt-0 mb-3">
                绑定阿里云 RAM 子账号对应的云效个人访问令牌（PAT）后，即可在本工作台使用个人权限浏览代码仓库并触发服务部署。
              </p>

              <div class="guide-grid">
                <div class="guide-card">
                  <div class="guide-step-head">
                    <span class="guide-step-num font-mono-code">01</span>
                    <span class="guide-step-title">登录云效创建令牌</span>
                  </div>
                  <p class="guide-step-desc">
                    使用公司分配的阿里云 RAM 子账号登录云效，进入右上角「个人设置 → 个人访问令牌 → 新建令牌」。
                  </p>
                </div>

                <div class="guide-card">
                  <div class="guide-step-head">
                    <span class="guide-step-num font-mono-code">02</span>
                    <span class="guide-step-title">勾选所需功能权限</span>
                  </div>
                  <div class="guide-step-scopes">
                    <span class="scope-tag">组织管理（只读）</span>
                    <span class="scope-tag">Codeup 代码管理</span>
                    <span class="scope-tag">Flow 流水线</span>
                  </div>
                </div>

                <div class="guide-card">
                  <div class="guide-step-head">
                    <span class="guide-step-num font-mono-code">03</span>
                    <span class="guide-step-title">粘贴验证并加密保存</span>
                  </div>
                  <p class="guide-step-desc">
                    点击右上角「立即绑定 PAT」粘贴令牌验证，服务端将以 AES-256-GCM 加密托管您的个人凭据。
                  </p>
                </div>
              </div>

              <div v-if="yunxiaoConfig.defaultOrgId" class="default-org-bar">
                <span class="text-slate-500">企业默认组织已配置：</span>
                <strong class="text-slate-800">{{ yunxiaoConfig.defaultOrgName || '默认企业组织' }}</strong>
                <span class="font-mono-code text-[11px] text-slate-500">
                  ({{ yunxiaoConfig.defaultOrgId }})
                </span>
              </div>
            </template>
          </div>
        </section>

        <!-- 3. 工作台界面偏好 -->
        <section class="panel-card">
          <div class="panel-head">
            <div class="panel-head-left">
              <h2 class="panel-title">工作台界面偏好</h2>
              <span class="pm-kicker">PREFERENCES</span>
            </div>
            <span class="panel-head-meta">仅保存在当前浏览器本地，切换即时生效</span>
          </div>

          <div class="setting-list">
            <div class="setting-row">
              <div class="setting-label-col">
                <div class="setting-label">左侧导航栏状态</div>
                <div class="setting-hint">
                  随时可通过快捷键 <code class="inline-kbd">⌘/Ctrl + B</code> 快速展开或收起
                </div>
              </div>

              <div class="setting-value-col">
                <span class="text-xs text-slate-600">
                  {{
                    sidebarCollapsed
                      ? '当前为紧凑图标模式，为表格与看板释放更多横向视野'
                      : '当前为完整展开模式，清晰展示全部分组菜单名称'
                  }}
                </span>
              </div>

              <div class="setting-action-col">
                <div class="pref-switch" role="tablist" aria-label="左侧导航栏状态">
                  <button
                    type="button"
                    role="tab"
                    class="pref-switch-btn"
                    :class="{ 'is-active': !sidebarCollapsed }"
                    :aria-selected="!sidebarCollapsed"
                    @click="handleSidebarModeChange(false)"
                  >
                    <el-icon :size="13"><Expand /></el-icon>
                    <span>展开导航</span>
                  </button>
                  <button
                    type="button"
                    role="tab"
                    class="pref-switch-btn"
                    :class="{ 'is-active': sidebarCollapsed }"
                    :aria-selected="sidebarCollapsed"
                    @click="handleSidebarModeChange(true)"
                  >
                    <el-icon :size="13"><Fold /></el-icon>
                    <span>收起为图标</span>
                  </button>
                </div>
              </div>
            </div>

            <div class="setting-row">
              <div class="setting-label-col">
                <div class="setting-label">界面外观主题</div>
                <div class="setting-hint">
                  随时可在顶栏右上角或账号菜单中切换浅色、深色或跟随系统，同步作用于全站与公开页面
                </div>
              </div>

              <div class="setting-value-col">
                <span class="text-xs text-slate-600">
                  {{
                    themeMode === 'dark'
                      ? '当前为全站深色模式，采用同源冷灰蓝色阶，夜间使用更护眼'
                      : themeMode === 'system'
                        ? `当前跟随操作系统外观自动切换（系统当前为${resolvedTheme === 'dark' ? '深色' : '浅色'}）`
                        : '当前为浅色模式，云雾白侧栏与内容区清澈融合'
                  }}
                </span>
              </div>

              <div class="setting-action-col">
                <div class="pref-switch" role="tablist" aria-label="界面外观主题">
                  <button
                    type="button"
                    role="tab"
                    class="pref-switch-btn"
                    :class="{ 'is-active': themeMode === 'light' }"
                    :aria-selected="themeMode === 'light'"
                    @click="handleThemeModeChange('light')"
                  >
                    <NavIcon name="sun" :size="13" />
                    <span>浅色</span>
                  </button>
                  <button
                    type="button"
                    role="tab"
                    class="pref-switch-btn"
                    :class="{ 'is-active': themeMode === 'dark' }"
                    :aria-selected="themeMode === 'dark'"
                    @click="handleThemeModeChange('dark')"
                  >
                    <NavIcon name="moon" :size="13" />
                    <span>深色</span>
                  </button>
                  <button
                    type="button"
                    role="tab"
                    class="pref-switch-btn"
                    :class="{ 'is-active': themeMode === 'system' }"
                    :aria-selected="themeMode === 'system'"
                    @click="handleThemeModeChange('system')"
                  >
                    <NavIcon name="monitor" :size="13" />
                    <span>跟随系统</span>
                  </button>
                </div>
              </div>
            </div>
          </div>
        </section>
      </div>
    </div>

    <!-- 修改登录密码（统一使用全局 AppDrawer） -->
    <AppDrawer
      v-model="pwdDrawerOpen"
      title="修改登录密码"
      subtitle="更新后立即生效，请避免与其他外部系统使用相同密码"
      size="sm"
      mode="form"
    >
      <div class="drawer-account-banner">
        <span
          class="profile-avatar"
          :style="{
            background: avatarTone.bg,
            color: avatarTone.fg,
            borderColor: avatarTone.border
          }"
        >
          {{ avatarInitial }}
        </span>
        <div class="min-w-0">
          <div class="text-xs font-semibold text-slate-800 truncate">
            {{ auth.user?.realName || '当前用户' }}
          </div>
          <div class="font-mono-code text-[11px] text-slate-500">
            @{{ auth.user?.username || '—' }}
          </div>
        </div>
      </div>

      <el-form label-position="top" class="mt-4">
        <el-form-item label="当前密码" required>
          <el-input
            v-model="pwdForm.oldPassword"
            type="password"
            show-password
            autocomplete="current-password"
            placeholder="请输入当前登录密码"
          />
        </el-form-item>

        <el-form-item label="新密码" required>
          <el-input
            v-model="pwdForm.newPassword"
            type="password"
            show-password
            autocomplete="new-password"
            placeholder="请输入至少 6 位的新密码"
          />
        </el-form-item>

        <el-form-item label="确认新密码" required>
          <el-input
            v-model="pwdForm.confirmPassword"
            type="password"
            show-password
            autocomplete="new-password"
            placeholder="请再次输入新密码"
            @keyup.enter="handleChangePassword"
          />
        </el-form-item>

        <div class="pwd-rules">
          <span class="pwd-rule" :class="{ 'is-ok': pwdChecks.minLen }">
            <el-icon :size="11"><Check /></el-icon>
            至少 6 位字符
          </span>
          <span class="pwd-rule" :class="{ 'is-ok': pwdChecks.diffOld }">
            <el-icon :size="11"><Check /></el-icon>
            与当前密码不同
          </span>
          <span class="pwd-rule" :class="{ 'is-ok': pwdChecks.matched }">
            <el-icon :size="11"><Check /></el-icon>
            两次输入一致
          </span>
        </div>
      </el-form>

      <template #footer>
        <el-button @click="pwdDrawerOpen = false">取消</el-button>
        <el-button type="primary" :loading="savingPwd" @click="handleChangePassword">
          确认更新密码
        </el-button>
      </template>
    </AppDrawer>

    <YunxiaoBindDialog
      v-model="bindDialogVisible"
      :existing-binding="auth.user?.yunxiaoBinding"
      :enterprise-config="yunxiaoConfig"
      @saved="handleYunxiaoBound"
    />

    <UserPermissionsDrawer
      v-model="myPermsOpen"
      :user-id="auth.user?.id ?? null"
      :user-name="auth.user?.realName"
      :username="auth.user?.username"
    />
  </div>
</template>

<style scoped>
.sys-page {
  height: 100%;
  display: flex;
  flex-direction: column;
  overflow: hidden;
  background: var(--surface-canvas);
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
  align-items: center;
  gap: 6px;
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

.sum-label {
  font-size: 12px;
  color: var(--text-muted);
}

.sum-val {
  font-size: 15px;
  font-weight: 700;
}

.sum-val-sm {
  font-size: 12.5px;
  font-weight: 600;
}

.sum-unit {
  font-size: 11px;
  color: var(--text-muted);
}

.sum-sep {
  width: 1px;
  height: 14px;
  background: var(--border-default);
}

/* Full-bleed scrolling body */
.sys-scroll-body {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  padding: 12px 20px 24px;
}

.profile-panels {
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.panel-card {
  background: var(--surface-card);
  border: 1px solid var(--border-subtle);
  border-radius: 10px;
  overflow: hidden;
  transition:
    border-color 240ms var(--ease-out-expo),
    box-shadow 240ms var(--ease-out-expo);
}

.panel-card.is-highlighted {
  border-color: var(--brand-primary);
  box-shadow: 0 0 0 3px oklch(0.6 0.2 250 / 0.14);
}

.panel-head {
  padding: 10px 16px;
  background: var(--surface-hover);
  border-bottom: 1px solid var(--border-subtle);
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
}

.panel-head-left {
  display: flex;
  align-items: center;
  gap: 9px;
  flex-wrap: wrap;
}

.panel-title {
  margin: 0;
  font-size: 13.5px;
  font-weight: 700;
  color: var(--text-primary);
  letter-spacing: -0.01em;
}

.panel-head-meta {
  font-size: 11.5px;
  color: var(--text-muted);
}

.panel-head-actions {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.panel-head-actions :deep(.el-button + .el-button) {
  margin-left: 0;
}

.panel-body {
  padding: 14px 16px 16px;
}

/* Setting Rows */
.setting-list {
  display: flex;
  flex-direction: column;
}

.setting-row {
  display: grid;
  grid-template-columns: 240px minmax(0, 1fr) auto;
  align-items: center;
  gap: 12px 20px;
  padding: 13px 16px;
  border-bottom: 1px solid var(--border-subtle);
  transition: background-color 120ms var(--ease-out-expo);
}

.setting-row:last-child {
  border-bottom: none;
}

.setting-row:hover {
  background: var(--surface-subtle);
}

@media (max-width: 860px) {
  .setting-row {
    grid-template-columns: 1fr;
    gap: 8px;
  }

  .setting-action-col {
    justify-self: start;
  }
}

.setting-label-col {
  min-width: 0;
}

.setting-label {
  font-size: 13px;
  font-weight: 600;
  color: var(--text-primary);
  line-height: 1.35;
}

.setting-hint {
  margin-top: 2px;
  font-size: 11.5px;
  color: var(--text-muted);
  line-height: 1.45;
}

.setting-value-col {
  min-width: 0;
}

.setting-action-col {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 8px;
  flex-shrink: 0;
}

.identity-inline {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
}

.profile-avatar {
  width: 30px;
  height: 30px;
  border-radius: 8px;
  border: 1px solid transparent;
  font-size: 12.5px;
  font-weight: 700;
  display: grid;
  place-items: center;
  flex-shrink: 0;
  line-height: 1;
}

.setting-primary-val {
  font-size: 13.5px;
  font-weight: 600;
  color: var(--text-primary);
}

.self-tag {
  font-size: 10.5px;
  font-weight: 600;
  padding: 0 6px;
  line-height: 18px;
  border-radius: 5px;
  color: var(--brand-primary);
  background: var(--brand-soft);
}

.inline-edit-wrap {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.inline-edit-wrap :deep(.el-button + .el-button) {
  margin-left: 0;
}

.mono-chip {
  display: inline-block;
  padding: 2px 8px;
  border-radius: 6px;
  background: var(--surface-hover);
  border: 1px solid var(--border-subtle);
  font-size: 12.5px;
  font-weight: 600;
  color: var(--text-primary);
}

.inline-kbd {
  font-family: var(--font-mono);
  font-size: 10.5px;
  padding: 0 5px;
  border-radius: 4px;
  background: var(--surface-hover);
  border: 1px solid var(--border-subtle);
  color: var(--text-secondary);
}

/* Yunxiao KV Strip */
.kv-grid {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 10px;
}

@media (max-width: 1120px) {
  .kv-grid {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
}

@media (max-width: 600px) {
  .kv-grid {
    grid-template-columns: 1fr;
  }
}

.kv-cell {
  padding: 11px 13px;
  border-radius: 8px;
  background: var(--surface-subtle);
  border: 1px solid var(--border-subtle);
  min-width: 0;
}

.kv-label {
  font-size: 11px;
  color: var(--text-muted);
  margin-bottom: 5px;
}

.kv-value {
  font-size: 13px;
  font-weight: 600;
  color: var(--text-primary);
  word-break: break-all;
}

.copy-mono-btn {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  border: none;
  background: transparent;
  padding: 0;
  font-size: 11.5px;
  font-weight: 400;
  color: var(--text-muted);
  cursor: pointer;
  transition: color 120ms var(--ease-out-expo);
}

.copy-mono-btn:hover {
  color: var(--brand-primary);
}

.sec-inline {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  font-size: 11px;
  font-weight: 500;
  color: var(--status-success-fg);
}

.panel-footer-bar {
  margin-top: 12px;
  padding-top: 12px;
  border-top: 1px solid var(--border-subtle);
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  flex-wrap: wrap;
}

.panel-footer-bar :deep(.el-button + .el-button) {
  margin-left: 0;
}

/* Unbound 3-step horizontal guide */
.guide-grid {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 10px;
}

@media (max-width: 960px) {
  .guide-grid {
    grid-template-columns: 1fr;
  }
}

.guide-card {
  padding: 12px 14px;
  border-radius: 8px;
  background: var(--surface-subtle);
  border: 1px solid var(--border-subtle);
}

.guide-step-head {
  display: flex;
  align-items: center;
  gap: 7px;
  margin-bottom: 6px;
}

.guide-step-num {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 20px;
  height: 20px;
  border-radius: 5px;
  background: var(--brand-soft);
  color: var(--brand-primary);
  font-size: 10.5px;
  font-weight: 700;
  flex-shrink: 0;
}

.guide-step-title {
  font-size: 12.5px;
  font-weight: 600;
  color: var(--text-primary);
}

.guide-step-desc {
  margin: 0;
  font-size: 12px;
  color: var(--text-secondary);
  line-height: 1.55;
}

.guide-step-scopes {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 5px;
}

.scope-tag {
  display: inline-block;
  padding: 1px 7px;
  border-radius: 5px;
  background: var(--status-info-bg);
  border: 1px solid var(--status-info-border);
  color: var(--status-info-fg);
  font-size: 11px;
  font-weight: 500;
}

.default-org-bar {
  margin-top: 10px;
  padding: 8px 12px;
  border-radius: 8px;
  background: var(--surface-subtle);
  border: 1px dashed var(--border-default);
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
  font-size: 12px;
}

.ext-link {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  font-size: 12px;
  font-weight: 500;
  color: var(--brand-primary);
  text-decoration: none;
  margin-right: 4px;
}

.ext-link:hover {
  text-decoration: underline;
}

/* Segmented preference switch (matching WorkbenchView wb-mode-switch) */
.pref-switch {
  display: inline-flex;
  align-items: center;
  padding: 3px;
  border-radius: 8px;
  background: var(--surface-hover);
  border: 1px solid var(--border-subtle);
}

.pref-switch-btn {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: 26px;
  padding: 0 10px;
  border: none;
  border-radius: 6px;
  background: transparent;
  color: var(--text-secondary);
  font-size: 12px;
  font-weight: 500;
  font-family: inherit;
  cursor: pointer;
  white-space: nowrap;
  transition: all 130ms var(--ease-out-expo);
}

.pref-switch-btn:hover {
  color: var(--text-primary);
}

.pref-switch-btn.is-active {
  background: var(--surface-card);
  color: var(--brand-primary);
  font-weight: 600;
  box-shadow: 0 1px 3px oklch(0.2 0.03 255 / 0.1);
}

/* Password drawer */
.drawer-account-banner {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 10px 12px;
  border-radius: 9px;
  background: var(--surface-subtle);
  border: 1px solid var(--border-subtle);
}

.pwd-rules {
  display: flex;
  align-items: center;
  gap: 12px;
  flex-wrap: wrap;
  padding: 8px 10px;
  border-radius: 8px;
  background: var(--surface-subtle);
  border: 1px solid var(--border-subtle);
}

.pwd-rule {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  font-size: 11.5px;
  color: var(--text-muted);
  transition: color 120ms var(--ease-out-expo);
}

.pwd-rule.is-ok {
  color: var(--status-success-fg);
  font-weight: 600;
}
</style>

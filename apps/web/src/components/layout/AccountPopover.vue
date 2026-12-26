<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { useRouter } from 'vue-router'
import { ElMessage, ElMessageBox } from 'element-plus'
import { useAuthStore } from '@/stores/auth'
import { prefetchRoute } from '@/router'
import { useUiPreferences, type ThemeMode } from '@/composables/useUiPreferences'
import { getAvatarInitial, getAvatarTone } from '@/utils/avatar'
import { copyText } from '@/utils/clipboard'
import NavIcon from './NavIcon.vue'

const props = defineProps<{
  collapsed: boolean
  darkSidebar: boolean
  isProfileActive: boolean
}>()

const emit = defineEmits<{
  'open-permissions': []
}>()

const router = useRouter()
const auth = useAuthStore()
const { themeMode, setThemeMode, toggleSidebarCollapsed } = useUiPreferences()

const open = ref(false)

watch(
  () => props.collapsed,
  () => {
    open.value = false
  }
)

const userAvatarTone = computed(() => getAvatarTone(auth.user?.id))
const userInitial = computed(() => getAvatarInitial(auth.user?.realName || auth.user?.username))
const primaryRoleLabel = computed(() => {
  if (auth.roles.length > 0) return auth.roles[0].name
  if (auth.isSuperAdmin) return '超级管理员'
  return '未分配角色'
})
const extraRoleCount = computed(() => Math.max(0, auth.roles.length - 1))

function goToProfile(section?: 'yunxiao') {
  open.value = false
  if (section) {
    void router.push({ path: '/system/profile', query: { section } })
    return
  }
  void router.push('/system/profile')
}

function handleOpenPermissions() {
  open.value = false
  emit('open-permissions')
}

function handleToggleSidebar() {
  open.value = false
  toggleSidebarCollapsed()
}

function handleSwitchTheme(theme: ThemeMode) {
  setThemeMode(theme)
}

async function handleCopyAccountUsername() {
  const username = auth.user?.username
  if (!username) return
  try {
    await copyText(username)
    ElMessage.success('已复制登录账号')
  } catch {
    ElMessage.error('复制失败，请手动选中复制')
  }
}

async function handleLogout() {
  open.value = false
  try {
    await ElMessageBox.confirm('确定退出当前登录账号吗？', '退出登录', {
      type: 'warning',
      confirmButtonText: '退出登录',
      cancelButtonText: '取消',
      confirmButtonClass: 'el-button--danger'
    })
  } catch {
    return
  }
  auth.logout()
  void router.replace('/login')
}
</script>

<template>
  <el-popover
    :key="collapsed ? 'collapsed' : 'expanded'"
    v-model:visible="open"
    :placement="collapsed ? 'right-end' : 'top-start'"
    :width="collapsed ? 264 : 252"
    :offset="8"
    :show-arrow="false"
    popper-class="pm-account-popover"
    trigger="click"
  >
    <template #reference>
      <button
        type="button"
        class="account-trigger"
        :class="{
          'is-collapsed': collapsed,
          'is-dark': darkSidebar,
          'is-active': isProfileActive,
          'is-open': open
        }"
        :title="`${auth.user?.realName || '当前用户'} (${auth.roleNamesLabel}) · 账号与偏好设置`"
        :aria-expanded="open"
        aria-label="当前账号与个人设置菜单"
        @mouseenter="prefetchRoute('system-profile')"
        @focus="prefetchRoute('system-profile')"
      >
        <span
          class="user-avatar"
          :style="{
            background: userAvatarTone.bg,
            color: userAvatarTone.fg,
            borderColor: userAvatarTone.border
          }"
        >
          {{ userInitial }}
        </span>
        <template v-if="!collapsed">
          <span class="user-meta">
            <span class="user-name">{{ auth.user?.realName || auth.user?.username || '当前用户' }}</span>
            <span class="user-role-line">
              <span class="user-role">{{ primaryRoleLabel }}</span>
              <span v-if="extraRoleCount > 0" class="user-role-extra font-mono-code">
                +{{ extraRoleCount }}
              </span>
            </span>
          </span>
          <NavIcon name="chevrons-ud" :size="13" class="account-caret" />
        </template>
      </button>
    </template>

    <div class="account-menu">
      <div class="account-menu-head">
        <div class="account-menu-identity">
          <span
            class="user-avatar is-lg"
            :style="{
              background: userAvatarTone.bg,
              color: userAvatarTone.fg,
              borderColor: userAvatarTone.border
            }"
          >
            {{ userInitial }}
          </span>
          <div class="account-menu-id-text">
            <div class="account-menu-name">
              {{ auth.user?.realName || auth.user?.username || '当前用户' }}
            </div>
            <button
              v-if="auth.user?.username"
              type="button"
              class="account-menu-username font-mono-code"
              title="点击复制登录账号"
              @click="handleCopyAccountUsername"
            >
              <span class="truncate">@{{ auth.user.username }}</span>
              <NavIcon name="copy" :size="11" class="shrink-0 opacity-70" />
            </button>
          </div>
        </div>

        <div class="account-menu-roles">
          <span
            v-for="r in auth.roles"
            :key="r.id"
            class="account-role-pill"
            :style="{
              color: r.color,
              backgroundColor: `${r.color}14`,
              borderColor: `${r.color}38`
            }"
          >
            <span class="account-role-dot" :style="{ background: r.color }" />
            {{ r.name }}
          </span>
          <span v-if="auth.roles.length === 0" class="account-role-pill is-muted">
            {{ auth.roleNamesLabel }}
          </span>
        </div>
      </div>

      <button
        type="button"
        class="account-status-row"
        :title="
          auth.user?.yunxiaoBinding
            ? `已绑定云效：${auth.user.yunxiaoBinding.yunxiaoName || auth.user.yunxiaoBinding.orgName || auth.user.yunxiaoBinding.orgId}`
            : '前往个人设置绑定云效 PAT'
        "
        @click="goToProfile('yunxiao')"
      >
        <span class="account-status-left">
          <span
            class="account-status-dot"
            :class="auth.user?.yunxiaoBinding ? 'is-ok' : 'is-warn'"
          />
          <span>云效 PAT</span>
        </span>
        <span
          class="account-status-val"
          :class="auth.user?.yunxiaoBinding ? 'is-ok' : 'is-warn'"
        >
          {{
            auth.user?.yunxiaoBinding
              ? auth.user.yunxiaoBinding.yunxiaoName || '已绑定'
              : '未绑定'
          }}
        </span>
      </button>

      <!-- 全站外观切换（浅色 / 深色 / 跟随系统） -->
      <div class="theme-switch-row">
        <span class="theme-switch-label">界面外观</span>
        <div class="theme-seg" role="radiogroup" aria-label="界面外观主题">
          <button
            type="button"
            class="theme-seg-btn"
            :class="{ 'is-active': themeMode === 'light' }"
            title="浅色模式"
            @click="handleSwitchTheme('light')"
          >
            <NavIcon name="sun" :size="11" />
            <span>浅色</span>
          </button>
          <button
            type="button"
            class="theme-seg-btn"
            :class="{ 'is-active': themeMode === 'dark' }"
            title="深色模式"
            @click="handleSwitchTheme('dark')"
          >
            <NavIcon name="moon" :size="11" />
            <span>深色</span>
          </button>
          <button
            type="button"
            class="theme-seg-btn"
            :class="{ 'is-active': themeMode === 'system' }"
            title="跟随操作系统深浅模式"
            @click="handleSwitchTheme('system')"
          >
            <NavIcon name="monitor" :size="11" />
            <span>系统</span>
          </button>
        </div>
      </div>

      <div class="account-menu-divider" />

      <div class="account-menu-group">
        <button
          type="button"
          class="account-menu-item"
          :class="{ 'is-active': isProfileActive }"
          @click="goToProfile()"
        >
          <NavIcon name="profile" :size="14" />
          <span class="account-menu-label">个人设置</span>
          <span v-if="isProfileActive" class="account-active-dot" aria-hidden="true" />
        </button>

        <button type="button" class="account-menu-item" @click="handleOpenPermissions">
          <NavIcon name="roles" :size="14" />
          <span class="account-menu-label">我的生效权限</span>
        </button>

        <button type="button" class="account-menu-item" @click="handleToggleSidebar">
          <NavIcon name="sidebar-panel" :size="14" />
          <span class="account-menu-label">{{ collapsed ? '展开侧边栏' : '收起侧边栏' }}</span>
          <kbd class="account-menu-kbd">⌘B</kbd>
        </button>
      </div>

      <div class="account-menu-divider" />

      <div class="account-menu-group">
        <button type="button" class="account-menu-item is-danger" @click="handleLogout">
          <NavIcon name="logout" :size="14" />
          <span class="account-menu-label">退出登录</span>
        </button>
      </div>
    </div>
  </el-popover>
</template>

<style scoped>
.account-trigger {
  width: 100%;
  display: flex;
  align-items: center;
  gap: 9px;
  padding: 6px 8px;
  border-radius: 9px;
  border: 1px solid transparent;
  background: transparent;
  text-align: left;
  font-family: inherit;
  cursor: pointer;
  transition:
    border-color 140ms var(--ease-out-expo),
    background-color 140ms var(--ease-out-expo),
    box-shadow 140ms var(--ease-out-expo);
}

.account-trigger:hover {
  background: var(--surface-sidebar-hover);
}

.account-trigger.is-open,
.account-trigger.is-active {
  background: var(--surface-sidebar-active);
  border-color: var(--surface-sidebar-active-border);
  box-shadow: none;
}

.account-trigger.is-dark:hover {
  background: var(--sb-dark-hover);
}

.account-trigger.is-dark.is-open,
.account-trigger.is-dark.is-active {
  background: var(--sb-dark-active-bg);
  border-color: var(--sb-dark-active-border);
  box-shadow: none;
}

.account-trigger.is-collapsed {
  justify-content: center;
  padding: 5px;
  height: 40px;
}

.user-avatar {
  width: 28px;
  height: 28px;
  border-radius: 8px;
  border: 1px solid transparent;
  font-weight: 700;
  font-size: 12px;
  display: grid;
  place-items: center;
  flex-shrink: 0;
  line-height: 1;
}

.user-avatar.is-lg {
  width: 34px;
  height: 34px;
  border-radius: 9px;
  font-size: 13.5px;
}

.user-meta {
  min-width: 0;
  flex: 1;
  display: flex;
  flex-direction: column;
  gap: 1px;
}

.user-name {
  font-size: 12.5px;
  font-weight: 600;
  line-height: 1.25;
  color: var(--text-primary);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.account-trigger.is-dark .user-name {
  color: var(--sb-dark-text-strong);
}

.user-role-line {
  display: flex;
  align-items: center;
  gap: 4px;
  min-width: 0;
}

.user-role {
  font-size: 11px;
  line-height: 1.25;
  color: var(--text-muted);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  min-width: 0;
}

.account-trigger.is-dark .user-role {
  color: #94a3b8;
}

.user-role-extra {
  flex-shrink: 0;
  font-size: 10px;
  line-height: 14px;
  padding: 0 4px;
  border-radius: 4px;
  background: oklch(0.92 0.01 250);
  color: var(--text-secondary);
}

.account-trigger.is-dark .user-role-extra {
  background: rgba(255, 255, 255, 0.1);
  color: #cbd5e1;
}

.account-caret {
  flex-shrink: 0;
  color: var(--text-muted);
  transition: color 120ms var(--ease-out-expo);
}

.account-trigger:hover .account-caret,
.account-trigger.is-open .account-caret {
  color: var(--text-primary);
}

.account-trigger.is-dark:hover .account-caret,
.account-trigger.is-dark.is-open .account-caret {
  color: #f8fafc;
}

/* Popover inner menu */
.account-menu {
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.account-menu-head {
  padding: 6px 6px 8px;
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.account-menu-identity {
  display: flex;
  align-items: center;
  gap: 9px;
  min-width: 0;
}

.account-menu-id-text {
  min-width: 0;
  flex: 1;
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.account-menu-name {
  font-size: 13px;
  font-weight: 700;
  line-height: 1.25;
  color: var(--text-primary);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.account-menu-username {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  max-width: 100%;
  padding: 0;
  border: none;
  background: transparent;
  font-size: 11px;
  color: var(--text-muted);
  cursor: pointer;
  transition: color 120ms var(--ease-out-expo);
}

.account-menu-username:hover {
  color: var(--brand-primary);
}

.account-menu-roles {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 4px;
}

.account-role-pill {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 1px 6px;
  border-radius: 5px;
  border: 1px solid transparent;
  font-size: 10.5px;
  font-weight: 500;
  line-height: 16px;
}

.account-role-pill.is-muted {
  color: var(--text-secondary);
  background: var(--surface-hover);
  border-color: var(--border-subtle);
}

.account-role-dot {
  width: 5px;
  height: 5px;
  border-radius: 50%;
  flex-shrink: 0;
}

.account-status-row {
  width: 100%;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 6px 8px;
  border-radius: 7px;
  border: 1px solid var(--border-subtle);
  background: var(--surface-subtle);
  font-size: 11.5px;
  font-family: inherit;
  cursor: pointer;
  transition:
    border-color 120ms var(--ease-out-expo),
    background-color 120ms var(--ease-out-expo);
}

.account-status-row:hover {
  border-color: var(--border-strong);
  background: var(--surface-hover);
}

.account-status-left {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  color: var(--text-secondary);
  font-weight: 500;
  flex-shrink: 0;
}

.account-status-dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  flex-shrink: 0;
}

.account-status-dot.is-ok {
  background: #16a34a;
  box-shadow: 0 0 0 2px var(--status-success-bg);
}

.account-status-dot.is-warn {
  background: #d97706;
}

.account-status-val {
  min-width: 0;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  font-weight: 600;
}

.account-status-val.is-ok {
  color: var(--status-success-fg);
}

.account-status-val.is-warn {
  color: var(--status-warning-fg);
}

.theme-switch-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 4px 6px;
}

.theme-switch-label {
  font-size: 11.5px;
  font-weight: 500;
  color: var(--text-secondary);
}

.theme-seg {
  display: inline-flex;
  padding: 2px;
  border-radius: 7px;
  background: var(--surface-track);
  border: 1px solid var(--border-subtle);
  gap: 2px;
}

.theme-seg-btn {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  height: 22px;
  padding: 0 6px;
  border: none;
  border-radius: 5px;
  background: transparent;
  color: var(--text-muted);
  font-size: 11px;
  font-weight: 500;
  font-family: inherit;
  cursor: pointer;
  white-space: nowrap;
  transition: all 120ms var(--ease-out-expo);
}

.theme-seg-btn:hover {
  color: var(--text-primary);
}

.theme-seg-btn.is-active {
  background: var(--surface-card);
  color: var(--text-primary);
  font-weight: 600;
  box-shadow: var(--shadow-card);
}

.account-menu-divider {
  height: 1px;
  background: var(--border-subtle);
  margin: 2px 4px;
}

.account-menu-group {
  display: flex;
  flex-direction: column;
  gap: 1px;
}

.account-menu-item {
  width: 100%;
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 7px 8px;
  border: none;
  border-radius: 7px;
  background: transparent;
  color: var(--text-primary);
  font-size: 12.5px;
  font-weight: 500;
  font-family: inherit;
  text-align: left;
  cursor: pointer;
  transition:
    background-color 120ms var(--ease-out-expo),
    color 120ms var(--ease-out-expo);
}

.account-menu-item:hover {
  background: var(--surface-hover);
}

.account-menu-item.is-active {
  background: var(--brand-soft);
  color: var(--brand-primary);
  font-weight: 600;
}

.account-menu-item.is-danger {
  color: var(--status-danger-solid);
}

.account-menu-item.is-danger:hover {
  background: var(--status-danger-bg);
}

.account-menu-label {
  flex: 1;
  min-width: 0;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.account-active-dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--brand-primary);
  flex-shrink: 0;
}

.account-menu-kbd {
  font-family: var(--font-mono);
  font-size: 10px;
  line-height: 1;
  padding: 2px 5px;
  border-radius: 4px;
  background: var(--surface-hover);
  border: 1px solid var(--border-subtle);
  color: var(--text-secondary);
  flex-shrink: 0;
}
</style>

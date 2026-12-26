<script setup lang="ts">
import { useRouter } from 'vue-router'
import { useAuthStore } from '@/stores/auth'
import { prefetchRoute } from '@/router'
import NavIcon from './NavIcon.vue'
import type { NavGroupDef } from './nav-config'

export interface SidebarWarningInfo {
  count: number
  danger: boolean
  title: string
}

defineProps<{
  navGroups: NavGroupDef[]
  activeRouteName: string
  darkSidebar: boolean
  isGroupActive: (group: NavGroupDef) => boolean
  getItemWarning: (name: string) => SidebarWarningInfo | null
  getGroupWarning: (group: NavGroupDef) => SidebarWarningInfo | null
}>()

const router = useRouter()
const auth = useAuthStore()

function navigate(path: string) {
  void router.push(path)
}
</script>

<template>
  <nav class="sb-rail-nav" :class="{ 'is-dark': darkSidebar }" aria-label="折叠主导航">
    <el-tooltip content="工作台 · 首页概览" placement="right" :show-after="80">
      <router-link
        to="/workbench"
        class="sb-rail-btn"
        :class="{ 'is-active': activeRouteName === 'workbench' }"
        aria-label="工作台"
        @mouseenter="prefetchRoute('workbench')"
        @focus="prefetchRoute('workbench')"
      >
        <NavIcon name="home" :size="17" />
      </router-link>
    </el-tooltip>

    <div class="sb-rail-divider" />

    <el-popover
      v-for="group in navGroups"
      :key="group.key"
      placement="right-start"
      :width="208"
      :offset="10"
      :show-arrow="false"
      :show-after="60"
      :hide-after="140"
      popper-class="pm-flyout-popover"
      trigger="hover"
    >
      <template #reference>
        <button
          type="button"
          class="sb-rail-btn"
          :class="{ 'is-active': isGroupActive(group) }"
          :aria-label="group.label"
          @click="navigate(group.children[0].path)"
        >
          <NavIcon :name="group.icon" :size="17" />
          <span
            v-if="getGroupWarning(group)"
            class="sb-rail-dot"
            :class="getGroupWarning(group)?.danger ? 'is-danger' : 'is-warning'"
            aria-hidden="true"
          />
          <span
            v-else-if="group.showYunxiaoStatus"
            class="sb-rail-dot"
            :class="auth.user?.yunxiaoBinding ? 'is-bound' : 'is-unbound'"
            aria-hidden="true"
          />
        </button>
      </template>

      <div class="flyout-menu">
        <div class="flyout-head">
          <span class="flyout-title">{{ group.label }}</span>
          <span
            v-if="group.showYunxiaoStatus"
            class="flyout-yx-chip"
            :class="auth.user?.yunxiaoBinding ? 'is-bound' : 'is-unbound'"
          >
            {{ auth.user?.yunxiaoBinding ? '云效已连' : '未绑云效' }}
          </span>
        </div>
        <div class="flyout-list">
          <div v-for="item in group.children" :key="item.name" class="flyout-row">
            <router-link
              :to="item.path"
              class="flyout-item"
              :class="{ 'is-active': activeRouteName === item.name }"
              @mouseenter="prefetchRoute(item.name)"
            >
              <NavIcon :name="item.icon" :size="14" class="flyout-ico" />
              <span class="flyout-label">{{ item.label }}</span>
              <span
                v-if="getItemWarning(item.name)"
                class="flyout-badge font-mono-code"
                :class="getItemWarning(item.name)?.danger ? 'is-danger' : 'is-warning'"
              >
                {{ getItemWarning(item.name)?.count }}
              </span>
            </router-link>
            <a
              v-if="item.quickExternal"
              :href="item.quickExternal.path"
              target="_blank"
              rel="noopener"
              class="flyout-ext"
              :title="item.quickExternal.title"
            >
              <NavIcon name="external" :size="12" />
            </a>
          </div>
        </div>
      </div>
    </el-popover>
  </nav>
</template>

<style scoped>
.sb-rail-nav {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 5px;
  padding-top: 2px;
}

.sb-rail-divider {
  width: 22px;
  height: 1px;
  background: var(--surface-sidebar-divider);
  margin: 3px 0;
  flex-shrink: 0;
}

.sb-rail-nav.is-dark .sb-rail-divider {
  background: var(--sb-dark-divider);
}

.sb-rail-btn {
  position: relative;
  width: 40px;
  height: 38px;
  border-radius: 9px;
  border: 1px solid transparent;
  background: transparent;
  color: var(--text-secondary);
  display: grid;
  place-items: center;
  cursor: pointer;
  text-decoration: none;
  flex-shrink: 0;
  transition:
    background-color 130ms var(--ease-out-expo),
    color 130ms var(--ease-out-expo),
    border-color 130ms var(--ease-out-expo),
    box-shadow 130ms var(--ease-out-expo);
}

.sb-rail-btn:hover {
  background: var(--surface-sidebar-hover);
  color: var(--text-primary);
}

.sb-rail-btn.is-active {
  background: var(--surface-sidebar-active);
  color: var(--brand-primary);
  border-color: var(--surface-sidebar-active-border);
  box-shadow: none;
}

.sb-rail-nav.is-dark .sb-rail-btn {
  color: #94a3b8;
}

.sb-rail-nav.is-dark .sb-rail-btn:hover {
  background: var(--sb-dark-hover);
  color: #ffffff;
}

.sb-rail-nav.is-dark .sb-rail-btn.is-active {
  background: var(--sb-dark-active-bg);
  color: var(--sb-dark-accent);
  border-color: var(--sb-dark-active-border);
  box-shadow: none;
}

.sb-rail-dot {
  position: absolute;
  top: 6px;
  right: 7px;
  width: 7px;
  height: 7px;
  border-radius: 50%;
  border: 1.5px solid var(--surface-shell);
}

.sb-rail-nav.is-dark .sb-rail-dot {
  border-color: var(--surface-sidebar);
}

.sb-rail-dot.is-danger {
  background: #dc2626;
}

.sb-rail-dot.is-warning {
  background: #d97706;
}

.sb-rail-dot.is-bound {
  background: #16a34a;
}

.sb-rail-dot.is-unbound {
  background: #94a3b8;
}

.flyout-menu {
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.flyout-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 4px 8px 6px;
  border-bottom: 1px solid var(--border-subtle);
}

.flyout-title {
  font-size: 11.5px;
  font-weight: 700;
  color: var(--text-primary);
  letter-spacing: 0.01em;
}

.flyout-yx-chip {
  font-size: 10px;
  font-weight: 600;
  padding: 1px 6px;
  border-radius: 999px;
}

.flyout-yx-chip.is-bound {
  background: var(--status-success-bg);
  color: var(--status-success-fg);
}

.flyout-yx-chip.is-unbound {
  background: var(--surface-hover);
  color: var(--text-muted);
}

.flyout-list {
  display: flex;
  flex-direction: column;
  gap: 2px;
  padding-top: 2px;
}

.flyout-row {
  display: flex;
  align-items: center;
  gap: 2px;
}

.flyout-item {
  flex: 1;
  min-width: 0;
  height: 33px;
  padding: 0 9px;
  border-radius: 7px;
  text-decoration: none;
  color: var(--text-secondary);
  font-size: 13.5px;
  font-weight: 500;
  display: flex;
  align-items: center;
  gap: 8px;
  transition:
    background-color 120ms var(--ease-out-expo),
    color 120ms var(--ease-out-expo);
}

.flyout-ico {
  color: var(--text-muted);
}

.flyout-item:hover {
  background: var(--surface-hover);
  color: var(--text-primary);
}

.flyout-item:hover .flyout-ico {
  color: var(--text-primary);
}

.flyout-item.is-active {
  background: var(--brand-soft);
  color: var(--brand-primary);
  font-weight: 600;
}

.flyout-item.is-active .flyout-ico {
  color: var(--brand-primary);
}

.flyout-label {
  flex: 1;
  min-width: 0;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.flyout-badge {
  margin-left: auto;
  min-width: 18px;
  height: 17px;
  padding: 0 5px;
  border-radius: 5px;
  font-size: 10.5px;
  font-weight: 600;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
}

.flyout-badge.is-danger {
  color: var(--status-danger-fg);
  background: var(--status-danger-bg);
}

.flyout-badge.is-warning {
  color: var(--status-warning-fg);
  background: var(--status-warning-bg);
}

.flyout-ext {
  width: 24px;
  height: 24px;
  border-radius: 6px;
  display: grid;
  place-items: center;
  color: var(--text-muted);
  flex-shrink: 0;
}

.flyout-ext:hover {
  background: var(--surface-hover);
  color: var(--brand-primary);
}
</style>

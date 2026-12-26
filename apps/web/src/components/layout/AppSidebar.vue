<script setup lang="ts">
import { computed, reactive, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { useAuthStore } from '@/stores/auth'
import { useAssetsStore } from '@/stores/assets'
import { useFeedbackStore } from '@/stores/feedback'
import { navigatingTo, prefetchRoute } from '@/router'
import { useUiPreferences } from '@/composables/useUiPreferences'
import gridflowLogo from '@/assets/gridflow-logo.svg'
import NavIcon from './NavIcon.vue'
import AccountPopover from './AccountPopover.vue'
import SidebarCollapsedRail, { type SidebarWarningInfo } from './SidebarCollapsedRail.vue'
import {
  ALL_NAV_GROUPS,
  normalizeActiveRouteName,
  readInitialOpenGroups,
  SIDEBAR_GROUPS_STORAGE_KEY,
  type NavGroupDef,
  type NavGroupKey
} from './nav-config'

const emit = defineEmits<{
  'open-permissions': []
  'open-command-palette': []
}>()

const route = useRoute()
const router = useRouter()
const auth = useAuthStore()
const assets = useAssetsStore()
const feedbackStore = useFeedbackStore()
const { sidebarCollapsed: collapsed, isDark } = useUiPreferences()

const navGroups = computed<NavGroupDef[]>(() =>
  ALL_NAV_GROUPS.map((group) => ({
    ...group,
    children: group.children.filter(
      (item) =>
        (!item.permission || auth.can(item.permission)) &&
        (!item.anyPermission || auth.canAny(item.anyPermission))
    )
  })).filter((group) => group.children.length > 0)
)

const openGroups = reactive<Record<NavGroupKey, boolean>>(readInitialOpenGroups())

watch(
  openGroups,
  (val) => {
    try {
      localStorage.setItem(SIDEBAR_GROUPS_STORAGE_KEY, JSON.stringify(val))
    } catch {
      // ignore storage quota errors
    }
  },
  { deep: true }
)

const activeRouteName = computed(() =>
  normalizeActiveRouteName(navigatingTo.value || String(route.name || ''))
)
const isProfileActive = computed(() => activeRouteName.value === 'system-profile')

watch(
  () => activeRouteName.value,
  (activeName) => {
    for (const group of navGroups.value) {
      if (group.children.some((item) => item.name === activeName)) {
        openGroups[group.key] = true
      }
    }
  },
  { immediate: true }
)

function isGroupActive(group: NavGroupDef): boolean {
  return group.children.some((item) => item.name === activeRouteName.value)
}

function toggleGroup(key: NavGroupKey) {
  openGroups[key] = !openGroups[key]
}

function getItemWarning(name: string): SidebarWarningInfo | null {
  if (name === 'customer-feedback') {
    const pending = feedbackStore.summary?.pendingCount ?? 0
    return pending > 0 ? { count: pending, danger: false, title: `${pending} 条客户反馈待确认` } : null
  }
  const summary = assets.summary
  const counts =
    name === 'assets-servers'
      ? summary?.servers
      : name === 'assets-miniprograms'
        ? summary?.miniPrograms
        : name === 'assets-domains'
          ? summary?.domains
          : null
  if (!counts) return null
  const total = counts.expiringCount + counts.expiredCount
  if (total <= 0) return null
  return {
    count: total,
    danger: counts.expiredCount > 0,
    title: `${total} 项到期预警`
  }
}

function getGroupWarning(group: NavGroupDef): SidebarWarningInfo | null {
  let count = 0
  let danger = false
  for (const child of group.children) {
    const w = getItemWarning(child.name)
    if (w) {
      count += w.count
      if (w.danger) danger = true
    }
  }
  if (count <= 0) return null
  return {
    count,
    danger,
    title: `${group.label} · 共 ${count} 项待处理或预警`
  }
}
</script>

<template>
  <aside
    class="pm-sidebar"
    :class="{
      'is-collapsed': collapsed,
      'is-dark': isDark
    }"
  >
    <!-- Brand Header (GridFlow · 格流) -->
    <div class="sb-brand-wrap">
      <button
        type="button"
        class="sb-brand"
        :title="collapsed ? 'GridFlow · 格流（返回工作台）' : '返回工作台首页'"
        @click="router.push('/workbench')"
      >
        <span class="sb-logo-badge">
          <img :src="gridflowLogo" alt="GridFlow" class="sb-logo-img" />
        </span>
        <span v-if="!collapsed" class="sb-brand-copy">
          <span class="sb-brand-name">GridFlow · 格流</span>
          <span class="sb-brand-sub font-mono-code">R&amp;D WORKSPACE</span>
        </span>
      </button>
    </div>

    <!-- Quick Jump / Global Search (⌘K) -->
    <div class="sb-quick-search">
      <el-tooltip v-if="collapsed" content="快速跳转与搜索 (⌘/Ctrl+K)" placement="right" :show-after="80">
        <button
          type="button"
          class="sb-search-icon-btn"
          aria-label="打开全局快速跳转"
          @click="emit('open-command-palette')"
        >
          <NavIcon name="search" :size="15" />
        </button>
      </el-tooltip>
      <button
        v-else
        type="button"
        class="sb-search-bar"
        title="快速跳转页面、切换迭代或检索需求 (⌘/Ctrl+K)"
        @click="emit('open-command-palette')"
      >
        <NavIcon name="search" :size="13" class="sb-search-ico" />
        <span class="sb-search-text">快速跳转 / 搜需求</span>
        <kbd class="sb-search-kbd font-mono-code">⌘K</kbd>
      </button>
    </div>

    <!-- Expanded Navigation (1A-Pro: Bold L1 Spine × Optical-Aligned L2 × Ceramic Active Pill) -->
    <nav v-if="!collapsed" class="sb-nav" aria-label="主导航">
      <router-link
        to="/workbench"
        class="sb-l1-row sb-home-link"
        :class="{ 'is-active': activeRouteName === 'workbench' }"
        @mouseenter="prefetchRoute('workbench')"
        @focus="prefetchRoute('workbench')"
      >
        <span class="sb-icon-slot" :class="{ 'is-cur': activeRouteName === 'workbench' }">
          <NavIcon name="home" :size="15" />
        </span>
        <span class="sb-l1-label">工作台</span>
      </router-link>

      <div class="sb-short-sep" aria-hidden="true" />

      <div
        v-for="group in navGroups"
        :key="group.key"
        class="sb-section"
        :class="{ 'is-open': openGroups[group.key] }"
      >
        <button
          type="button"
          class="sb-l1-row sb-sec-trigger"
          :class="{
            'is-closed': !openGroups[group.key],
            'has-active': isGroupActive(group)
          }"
          :aria-expanded="openGroups[group.key]"
          @click="toggleGroup(group.key)"
        >
          <span class="sb-icon-slot" :class="{ 'is-cur': isGroupActive(group) }">
            <NavIcon :name="group.icon" :size="15" />
          </span>
          <span class="sb-l1-label">{{ group.label }}</span>
          <span class="sb-sec-meta">
            <span
              v-if="!openGroups[group.key] && getGroupWarning(group)"
              class="sb-badge font-mono-code"
              :class="getGroupWarning(group)?.danger ? 'is-danger' : 'is-warning'"
              :title="getGroupWarning(group)?.title"
            >
              {{ getGroupWarning(group)?.count }}
            </span>
            <span
              v-else-if="group.showYunxiaoStatus && !openGroups[group.key]"
              class="sb-sec-yx-dot"
              :class="auth.user?.yunxiaoBinding ? 'is-bound' : 'is-unbound'"
              :title="auth.user?.yunxiaoBinding ? '已绑定云效' : '未绑定云效'"
            />
            <NavIcon
              name="chevron-down"
              :size="12"
              class="sb-sec-chevron"
              :class="{ 'is-closed': !openGroups[group.key] }"
            />
          </span>
        </button>

        <div
          class="sb-sec-body-wrap"
          :class="{ 'is-open': openGroups[group.key] }"
          :aria-hidden="!openGroups[group.key]"
        >
          <div class="sb-sec-body">
            <div v-for="item in group.children" :key="item.name" class="sb-item-row">
              <router-link
                :to="item.path"
                class="sb-l2-item"
                :class="{
                  'is-active': activeRouteName === item.name,
                  'has-quick-ext': Boolean(item.quickExternal)
                }"
                :tabindex="openGroups[group.key] ? 0 : -1"
                @mouseenter="prefetchRoute(item.name)"
                @focus="prefetchRoute(item.name)"
              >
                <span class="sb-l2-label">{{ item.label }}</span>
                <span
                  v-if="getItemWarning(item.name)"
                  class="sb-badge font-mono-code"
                  :class="getItemWarning(item.name)?.danger ? 'is-danger' : 'is-warning'"
                  :title="getItemWarning(item.name)?.title"
                >
                  {{ getItemWarning(item.name)?.count }}
                </span>
              </router-link>

              <a
                v-if="item.quickExternal"
                :href="item.quickExternal.path"
                target="_blank"
                rel="noopener"
                class="sb-quick-ext"
                :title="item.quickExternal.title"
                :aria-label="item.quickExternal.title"
                :tabindex="openGroups[group.key] ? 0 : -1"
              >
                <NavIcon name="external" :size="12" />
              </a>
            </div>
          </div>
        </div>
      </div>
    </nav>

    <!-- Collapsed Rail Navigation (Domain Icons + Frosted Flyout Popovers) -->
    <SidebarCollapsedRail
      v-else
      :nav-groups="navGroups"
      :active-route-name="activeRouteName"
      :dark-sidebar="isDark"
      :is-group-active="isGroupActive"
      :get-item-warning="getItemWarning"
      :get-group-warning="getGroupWarning"
    />

    <!-- Bottom Account Area -->
    <div class="sb-footer">
      <AccountPopover
        :collapsed="collapsed"
        :dark-sidebar="isDark"
        :is-profile-active="isProfileActive"
        @open-permissions="emit('open-permissions')"
      />
    </div>
  </aside>
</template>

<style scoped>
.pm-sidebar {
  width: var(--sidebar-width);
  flex-shrink: 0;
  background: var(--surface-sidebar);
  border-right: 1px solid var(--surface-shell-border);
  display: flex;
  flex-direction: column;
  padding: 10px 9px 10px 10px;
  transition:
    width 180ms var(--ease-out-expo),
    padding 180ms var(--ease-out-expo),
    background-color 180ms var(--ease-out-expo),
    border-color 180ms var(--ease-out-expo);
  user-select: none;
  min-height: 0;
}

.pm-sidebar.is-dark {
  background: var(--surface-sidebar);
  border-right-color: var(--surface-shell-border);
}

.pm-sidebar.is-collapsed {
  width: var(--sidebar-collapsed-width);
  padding: 10px 8px;
}

/* Brand Header — Baseline-Aligned Whisper Slash Lockup */
.sb-brand-wrap {
  height: 46px;
  display: flex;
  align-items: center;
  margin-bottom: 8px;
  flex-shrink: 0;
}

.sb-brand {
  width: 100%;
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 5px 6px;
  border: none;
  border-radius: 9px;
  background: transparent;
  cursor: pointer;
  text-align: left;
  font-family: inherit;
  transition: background-color 130ms var(--ease-out-expo);
}

.sb-brand:hover {
  background: var(--surface-sidebar-hover);
}

.pm-sidebar.is-dark .sb-brand:hover {
  background: var(--sb-dark-hover);
}

.pm-sidebar.is-collapsed .sb-brand {
  align-items: center;
  justify-content: center;
  padding: 4px 0;
}

.sb-logo-badge {
  width: 30px;
  height: 30px;
  border-radius: 9px;
  background: linear-gradient(180deg, #ffffff 0%, #f8fafc 100%);
  border: 1px solid oklch(0.89 0.012 250 / 0.9);
  box-shadow:
    0 1px 3px oklch(0.2 0.02 255 / 0.08),
    inset 0 1px 0 #ffffff;
  display: grid;
  place-items: center;
  flex-shrink: 0;
}

.pm-sidebar.is-dark .sb-logo-badge {
  background: rgba(59, 130, 246, 0.14);
  border-color: rgba(96, 165, 250, 0.28);
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.08);
}

.sb-logo-img {
  width: 22px;
  height: 22px;
  object-fit: contain;
}

.sb-brand-copy {
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 1px;
}

.sb-brand-name {
  font-size: 13.5px;
  font-weight: 700;
  line-height: 1.2;
  letter-spacing: -0.015em;
  color: var(--text-primary);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.pm-sidebar.is-dark .sb-brand-name {
  color: var(--sb-dark-text-strong);
}

.sb-brand-sub {
  font-size: 9px;
  letter-spacing: 0.12em;
  color: var(--text-muted);
  line-height: 1.2;
}

.pm-sidebar.is-dark .sb-brand-sub {
  color: #64748b;
}

/* Recessed Quick Search Bar (subtle concave contrast against elevated active pill) */
.sb-quick-search {
  margin-bottom: 10px;
  flex-shrink: 0;
  display: flex;
  justify-content: center;
}

.sb-search-bar {
  width: 100%;
  height: 32px;
  padding: 0 8px 0 9px;
  border-radius: 8px;
  border: 1px solid var(--surface-sidebar-input-border);
  background: var(--surface-sidebar-input-bg);
  box-shadow: 0 1px 2px rgba(15, 23, 42, 0.03);
  color: var(--text-muted);
  display: flex;
  align-items: center;
  gap: 7px;
  font-size: 12px;
  font-family: inherit;
  cursor: pointer;
  transition: all 130ms var(--ease-out-expo);
}

.sb-search-bar:hover {
  border-color: var(--border-strong);
  background: var(--surface-card);
  color: var(--text-primary);
  box-shadow: 0 1px 3px rgba(15, 23, 42, 0.06);
}

.pm-sidebar.is-dark .sb-search-bar {
  background: var(--surface-sidebar-input-bg);
  border-color: var(--surface-sidebar-input-border);
  box-shadow: inset 0 1px 2px rgba(2, 6, 23, 0.3);
  color: var(--text-muted);
}

.pm-sidebar.is-dark .sb-search-bar:hover {
  background: var(--surface-hover);
  border-color: var(--border-strong);
  color: var(--text-primary);
  box-shadow: none;
}

.sb-search-ico {
  flex-shrink: 0;
  opacity: 0.85;
}

.sb-search-text {
  flex: 1;
  text-align: left;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.sb-search-kbd {
  font-size: 10px;
  line-height: 1;
  padding: 2px 5px;
  border-radius: 4px;
  background: var(--surface-kbd);
  border: 1px solid var(--surface-sidebar-input-border);
  color: var(--text-secondary);
  flex-shrink: 0;
}

.pm-sidebar.is-dark .sb-search-kbd {
  background: var(--surface-kbd);
  border-color: var(--border-subtle);
  color: var(--text-secondary);
}

.sb-search-icon-btn {
  width: 40px;
  height: 34px;
  border-radius: 9px;
  border: 1px solid var(--surface-sidebar-input-border);
  background: var(--surface-sidebar-input-bg);
  color: var(--text-secondary);
  display: grid;
  place-items: center;
  cursor: pointer;
  transition: all 130ms var(--ease-out-expo);
}

.sb-search-icon-btn:hover {
  border-color: var(--brand-primary);
  background: var(--surface-card);
  color: var(--brand-primary);
  box-shadow: 0 1px 3px oklch(0.2 0.02 255 / 0.06);
}

.pm-sidebar.is-dark .sb-search-icon-btn {
  background: var(--surface-sidebar-input-bg);
  border-color: var(--surface-sidebar-input-border);
  color: var(--text-secondary);
}

.pm-sidebar.is-dark .sb-search-icon-btn:hover {
  background: var(--surface-sidebar-active);
  border-color: var(--surface-sidebar-active-border);
  color: var(--brand-primary);
}

/* Expanded Nav — 1A-Pro Swiss Optical Hierarchy */
.sb-nav {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  overflow-x: hidden;
  display: flex;
  flex-direction: column;
  gap: 2px;
  padding-right: 2px;
}

.sb-nav::-webkit-scrollbar {
  width: 4px;
}

.sb-nav::-webkit-scrollbar-thumb {
  background: oklch(0.8 0.01 250 / 0.55);
  border-radius: 999px;
}

.pm-sidebar.is-dark .sb-nav::-webkit-scrollbar-thumb {
  background: rgba(148, 163, 184, 0.25);
}

.sb-short-sep {
  height: 1px;
  flex-shrink: 0;
  margin: 5px 8px 7px;
  background: var(--surface-sidebar-divider);
}

.pm-sidebar.is-dark .sb-short-sep {
  background: var(--sb-dark-divider);
}

.sb-section {
  display: flex;
  flex-direction: column;
  flex-shrink: 0;
}

.sb-section.is-open {
  margin-bottom: 8px;
}

.sb-icon-slot {
  width: 22px;
  height: 22px;
  border-radius: 6px;
  display: grid;
  place-items: center;
  color: oklch(0.46 0.02 255);
  flex-shrink: 0;
  transition:
    background-color 140ms var(--ease-out-expo),
    color 140ms var(--ease-out-expo);
}

.pm-sidebar.is-dark .sb-icon-slot {
  color: #8394ae;
}

.sb-icon-slot.is-cur {
  background: oklch(0.92 0.045 255);
  color: var(--brand-primary);
}

.pm-sidebar.is-dark .sb-icon-slot.is-cur {
  background: rgba(96, 165, 250, 0.18);
  color: var(--sb-dark-accent);
}

/* L1 Spine Rows (Workstation Home + Domain Triggers) */
.sb-l1-row {
  position: relative;
  width: 100%;
  flex: 0 0 auto;
  height: 36px;
  padding: 0 7px 0 6px;
  border: 1px solid transparent;
  border-radius: 8px;
  background: transparent;
  text-decoration: none;
  color: oklch(0.24 0.02 255);
  font-size: 14px;
  font-weight: 600;
  letter-spacing: -0.01em;
  font-family: inherit;
  display: flex;
  align-items: center;
  gap: 9px;
  cursor: pointer;
  text-align: left;
  transition:
    background-color 130ms var(--ease-out-expo),
    color 130ms var(--ease-out-expo),
    border-color 130ms var(--ease-out-expo),
    box-shadow 130ms var(--ease-out-expo);
}

.sb-l1-row:hover {
  background: var(--surface-sidebar-hover);
  color: var(--text-primary);
}

.sb-l1-row:hover .sb-icon-slot:not(.is-cur) {
  color: var(--text-primary);
}

.sb-l1-row.has-active {
  color: var(--text-primary);
}

.pm-sidebar.is-dark .sb-l1-row {
  color: #cbd5e1;
}

.pm-sidebar.is-dark .sb-l1-row:hover {
  background: var(--sb-dark-hover);
  color: #f8fafc;
}

.pm-sidebar.is-dark .sb-l1-row:hover .sb-icon-slot:not(.is-cur) {
  color: #f8fafc;
}

.pm-sidebar.is-dark .sb-l1-row.has-active {
  color: #ffffff;
}

/* Active State for Top-Level Home Link (Seamless Mist Ice-Blue Pill) */
.sb-home-link.is-active {
  background: var(--surface-sidebar-active);
  color: #1d4ed8;
  border-color: var(--surface-sidebar-active-border);
  box-shadow: none;
}

.pm-sidebar.is-dark .sb-home-link.is-active {
  background: var(--sb-dark-active-bg);
  color: #ffffff;
  border-color: var(--sb-dark-active-border);
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.08);
}

.sb-l1-label {
  flex: 1;
  min-width: 0;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.sb-sec-meta {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  flex-shrink: 0;
}

.sb-sec-yx-dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
}

.sb-sec-yx-dot.is-bound {
  background: #16a34a;
}

.sb-sec-yx-dot.is-unbound {
  background: #94a3b8;
}

.sb-sec-chevron {
  color: var(--text-muted);
  opacity: 0.36;
  transition:
    transform 160ms var(--ease-out-expo),
    opacity 120ms ease;
}

.sb-sec-trigger.is-closed .sb-sec-chevron {
  opacity: 0.68;
}

.sb-sec-trigger:hover .sb-sec-chevron {
  opacity: 0.9;
}

.sb-sec-chevron.is-closed {
  transform: rotate(-90deg);
}

.sb-sec-body-wrap {
  display: grid;
  grid-template-rows: 0fr;
  opacity: 0;
  transition:
    grid-template-rows 180ms var(--ease-out-expo),
    opacity 140ms var(--ease-out-expo);
}

.sb-sec-body-wrap.is-open {
  grid-template-rows: 1fr;
  opacity: 1;
}

.sb-sec-body {
  min-height: 0;
  overflow: hidden;
  display: flex;
  flex-direction: column;
  gap: 1px;
  padding-top: 2px;
}

.sb-item-row {
  position: relative;
  display: flex;
  align-items: center;
  flex-shrink: 0;
}

/* L2 Items: Exact 37px Optical Alignment (6px pad + 22px icon-slot + 9px gap) */
.sb-l2-item {
  position: relative;
  flex: 1 1 auto;
  min-width: 0;
  height: 33px;
  padding: 0 9px 0 37px;
  border-radius: 8px;
  border: 1px solid transparent;
  text-decoration: none;
  color: oklch(0.38 0.02 255);
  font-size: 13.5px;
  font-weight: 500;
  display: flex;
  align-items: center;
  gap: 8px;
  transition:
    background-color 130ms var(--ease-out-expo),
    color 130ms var(--ease-out-expo),
    border-color 130ms var(--ease-out-expo),
    box-shadow 130ms var(--ease-out-expo);
}

.sb-l2-item.has-quick-ext {
  padding-right: 30px;
}

.sb-l2-item:hover {
  background: var(--surface-sidebar-hover);
  color: var(--text-primary);
}

/* Seamless Mist Ice-Blue Active Pill + Gradient Brand Vertical Indicator aligned to L1 Icon Center */
.sb-l2-item.is-active {
  background: var(--surface-sidebar-active);
  color: #1d4ed8;
  font-weight: 600;
  border-color: var(--surface-sidebar-active-border);
  box-shadow: none;
}

.sb-l2-item.is-active::before {
  content: '';
  position: absolute;
  left: 16px;
  top: 8px;
  bottom: 8px;
  width: 3px;
  border-radius: 999px;
  background: linear-gradient(180deg, #3b82f6 0%, #1d4ed8 100%);
}

.pm-sidebar.is-dark .sb-l2-item {
  color: #94a3b8;
}

.pm-sidebar.is-dark .sb-l2-item:hover {
  background: var(--sb-dark-hover);
  color: #f1f5f9;
}

.pm-sidebar.is-dark .sb-l2-item.is-active {
  background: var(--sb-dark-active-bg);
  color: #ffffff;
  border-color: var(--sb-dark-active-border);
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.08);
}

.pm-sidebar.is-dark .sb-l2-item.is-active::before {
  background: linear-gradient(180deg, #93c5fd 0%, #3b82f6 100%);
}

.sb-l2-label {
  flex: 1;
  min-width: 0;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

/* Unified Low-Saturation Tinted Mono Badges */
.sb-badge {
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

.sb-badge.is-danger {
  color: #dc2626;
  background: rgba(220, 38, 38, 0.1);
}

.sb-badge.is-warning {
  color: #b45309;
  background: rgba(217, 119, 6, 0.11);
}

.pm-sidebar.is-dark .sb-badge.is-danger {
  color: #f87171;
  background: rgba(239, 68, 68, 0.2);
}

.pm-sidebar.is-dark .sb-badge.is-warning {
  color: #fbbf24;
  background: rgba(245, 158, 11, 0.18);
}

.sb-quick-ext {
  position: absolute;
  right: 5px;
  width: 22px;
  height: 22px;
  border-radius: 5px;
  display: grid;
  place-items: center;
  color: var(--text-muted);
  opacity: 0.65;
  transition:
    opacity 120ms ease,
    background-color 120ms ease,
    color 120ms ease;
}

.sb-quick-ext:hover {
  opacity: 1;
  background: oklch(0.88 0.012 250 / 0.7);
  color: var(--brand-primary);
}

.pm-sidebar.is-dark .sb-quick-ext {
  color: #94a3b8;
}

.pm-sidebar.is-dark .sb-quick-ext:hover {
  background: rgba(255, 255, 255, 0.12);
  color: #93c5fd;
}

/* Footer */
.sb-footer {
  padding-top: 8px;
  margin-top: 6px;
  border-top: 1px solid var(--surface-sidebar-divider);
  flex-shrink: 0;
}

.pm-sidebar.is-dark .sb-footer {
  border-top-color: var(--sb-dark-divider);
}
</style>

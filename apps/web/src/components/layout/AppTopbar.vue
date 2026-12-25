<script setup lang="ts">
import { computed } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { useAuthStore } from '@/stores/auth'
import { useUiPreferences } from '@/composables/useUiPreferences'
import NavIcon from './NavIcon.vue'
import GlobalAlertPopover from './GlobalAlertPopover.vue'
import { resolveBreadcrumbMeta } from './nav-config'

const route = useRoute()
const router = useRouter()
const auth = useAuthStore()
const {
  sidebarCollapsed: collapsed,
  toggleSidebarCollapsed,
  sidebarTheme,
  toggleSidebarTheme
} = useUiPreferences()

const crumb = computed(() =>
  resolveBreadcrumbMeta(
    String(route.name || ''),
    typeof route.meta.title === 'string' ? route.meta.title : undefined
  )
)

const showYunxiaoStatus = computed(
  () => auth.can('devops:repo:view') || auth.can('devops:deploy:view')
)

const yunxiaoBound = computed(() => Boolean(auth.user?.yunxiaoBinding))
const yunxiaoTooltip = computed(() => {
  const b = auth.user?.yunxiaoBinding
  if (!b) return '尚未绑定云效 PAT，点击前往个人设置绑定'
  const who = b.yunxiaoName || b.yunxiaoUsername || b.orgName || b.orgId
  return `云效已连接（${who}）· 点击查看或切换绑定`
})

function openYunxiaoSettings() {
  void router.push({ path: '/system/profile', query: { section: 'yunxiao' } })
}
</script>

<template>
  <header class="pm-topbar">
    <div class="topbar-left">
      <el-tooltip
        :content="collapsed ? '展开侧边栏 (⌘/Ctrl+B)' : '收起侧边栏 (⌘/Ctrl+B)'"
        placement="bottom"
        :show-after="240"
      >
        <button
          type="button"
          class="pm-topbar-ghost-btn"
          :aria-label="collapsed ? '展开侧边栏' : '收起侧边栏'"
          @click="toggleSidebarCollapsed"
        >
          <NavIcon name="sidebar-panel" :size="15" />
        </button>
      </el-tooltip>

      <span class="topbar-sep" aria-hidden="true" />

      <div class="topbar-breadcrumb" aria-label="当前位置">
        <template v-if="crumb.groupLabel">
          <span class="crumb-group">{{ crumb.groupLabel }}</span>
          <span class="crumb-slash" aria-hidden="true">/</span>
        </template>
        <span class="crumb-page">{{ crumb.pageLabel }}</span>

        <el-tooltip
          v-if="crumb.description"
          :content="crumb.description"
          placement="bottom-start"
          :show-after="180"
        >
          <span class="crumb-help" tabindex="0" aria-label="页面说明">
            <NavIcon name="help-circle" :size="13" />
          </span>
        </el-tooltip>
      </div>

      <!-- Page-specific dynamic context (sprint selector, stats pill, warning chip...) -->
      <div id="pm-topbar-context" class="topbar-context-slot" />
    </div>

    <div class="topbar-right">
      <el-tooltip v-if="showYunxiaoStatus" :content="yunxiaoTooltip" placement="bottom" :show-after="200">
        <button
          type="button"
          class="topbar-yx-pill"
          :class="yunxiaoBound ? 'is-bound' : 'is-unbound'"
          @click="openYunxiaoSettings"
        >
          <span class="topbar-yx-dot" />
          <span class="topbar-yx-text">{{ yunxiaoBound ? '云效' : '绑云效' }}</span>
        </button>
      </el-tooltip>

      <el-tooltip
        :content="sidebarTheme === 'light' ? '切换为玄曜深色侧栏' : '切换为云雾白侧栏'"
        placement="bottom"
        :show-after="240"
      >
        <button
          type="button"
          class="pm-topbar-ghost-btn"
          :aria-label="sidebarTheme === 'light' ? '切换深色侧栏' : '切换浅色侧栏'"
          @click="toggleSidebarTheme"
        >
          <NavIcon :name="sidebarTheme === 'light' ? 'moon' : 'sun'" :size="15" />
        </button>
      </el-tooltip>

      <GlobalAlertPopover />

      <!-- Page-specific primary & overflow actions -->
      <div id="pm-topbar-actions" class="topbar-actions-slot" />
    </div>
  </header>
</template>

<style scoped>
.pm-topbar {
  height: var(--topbar-height);
  flex-shrink: 0;
  padding: 0 16px 0 12px;
  border-bottom: 1px solid var(--surface-shell-border);
  background: rgba(255, 255, 255, 0.96);
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  position: relative;
  z-index: 20;
}

.topbar-left {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
  flex: 1;
}

.topbar-sep {
  width: 1px;
  height: 15px;
  background: var(--border-subtle);
  flex-shrink: 0;
}

.topbar-breadcrumb {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 13px;
  min-width: 0;
  flex-shrink: 0;
}

.crumb-group {
  color: var(--text-muted);
  font-weight: 500;
  white-space: nowrap;
}

.crumb-slash {
  color: var(--border-strong);
  font-size: 12px;
  user-select: none;
}

.crumb-page {
  color: var(--text-primary);
  font-weight: 700;
  letter-spacing: -0.015em;
  white-space: nowrap;
}

.crumb-help {
  display: inline-grid;
  place-items: center;
  width: 18px;
  height: 18px;
  border-radius: 50%;
  color: var(--text-muted);
  opacity: 0.48;
  cursor: help;
  transition: opacity 120ms ease, color 120ms ease;
}

.crumb-help:hover,
.crumb-help:focus-visible {
  opacity: 1;
  color: var(--brand-primary);
}

.topbar-context-slot {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  min-width: 0;
  margin-left: 4px;
}

.topbar-context-slot:empty {
  display: none;
}

.topbar-right {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-shrink: 0;
}

.topbar-yx-pill {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: 26px;
  padding: 0 9px;
  border-radius: 999px;
  border: 1px solid transparent;
  font-size: 11.5px;
  font-weight: 600;
  font-family: inherit;
  cursor: pointer;
  white-space: nowrap;
  transition:
    filter 120ms var(--ease-out-expo),
    border-color 120ms var(--ease-out-expo);
}

.topbar-yx-pill:hover {
  filter: brightness(0.97);
}

.topbar-yx-pill.is-bound {
  background: var(--status-success-bg);
  border-color: var(--status-success-border);
  color: var(--status-success-fg);
}

.topbar-yx-pill.is-unbound {
  background: var(--status-warning-bg);
  border-color: var(--status-warning-border);
  color: var(--status-warning-fg);
}

.topbar-yx-dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: currentColor;
  flex-shrink: 0;
}

.topbar-yx-pill.is-bound .topbar-yx-dot {
  box-shadow: 0 0 0 2px rgb(22 163 74 / 0.18);
}

.topbar-actions-slot {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  flex-shrink: 0;
}

.topbar-actions-slot:empty {
  display: none;
}

.topbar-actions-slot:not(:empty)::before {
  content: '';
  width: 1px;
  height: 15px;
  background: var(--border-subtle);
  margin: 0 2px;
  flex-shrink: 0;
}

@media (max-width: 960px) {
  .crumb-group,
  .crumb-slash,
  .crumb-help {
    display: none;
  }
}
</style>

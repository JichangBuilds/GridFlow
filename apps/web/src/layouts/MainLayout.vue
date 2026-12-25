<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { useRoute } from 'vue-router'
import { ASSET_READ_PERMISSIONS } from '@proj-manager/shared'
import { useAuthStore } from '@/stores/auth'
import { useWorkspaceStore } from '@/stores/workspace'
import { useAssetsStore } from '@/stores/assets'
import { useFeedbackStore } from '@/stores/feedback'
import { navigatingTo } from '@/router'
import { useUiPreferences } from '@/composables/useUiPreferences'
import AppSidebar from '@/components/layout/AppSidebar.vue'
import AppTopbar from '@/components/layout/AppTopbar.vue'
import CommandPalette from '@/components/common/CommandPalette.vue'
import UserPermissionsDrawer from '@/components/system/UserPermissionsDrawer.vue'

const auth = useAuthStore()
const workspace = useWorkspaceStore()
const assets = useAssetsStore()
const feedbackStore = useFeedbackStore()
const route = useRoute()

const { toggleSidebarCollapsed, sidebarTheme } = useUiPreferences()
const myPermsDrawerOpen = ref(false)
const commandPaletteOpen = ref(false)

const isNavigating = computed(() => Boolean(navigatingTo.value && navigatingTo.value !== route.name))
const isDarkSidebar = computed(() => sidebarTheme.value === 'dark')

function handleSidebarShortcut(event: KeyboardEvent) {
  if (!(event.metaKey || event.ctrlKey) || event.altKey || event.shiftKey) return
  if (event.key.toLowerCase() !== 'b') return
  const target = event.target as HTMLElement | null
  if (
    target &&
    (target.tagName === 'INPUT' ||
      target.tagName === 'TEXTAREA' ||
      target.tagName === 'SELECT' ||
      target.isContentEditable)
  ) {
    return
  }
  event.preventDefault()
  toggleSidebarCollapsed()
}

onMounted(async () => {
  window.addEventListener('keydown', handleSidebarShortcut)
  try {
    await auth.fetchMe()
    const tasks: Array<Promise<unknown>> = [workspace.refreshAll()]
    if (auth.canAny(ASSET_READ_PERMISSIONS)) {
      tasks.push(assets.refreshSummary())
    }
    if (auth.can('feedback:view')) {
      tasks.push(feedbackStore.refreshSummary())
    }
    await Promise.all(tasks)
  } catch {
    // handled by interceptor
  }
})

onBeforeUnmount(() => {
  window.removeEventListener('keydown', handleSidebarShortcut)
})
</script>

<template>
  <div class="app-shell" :class="{ 'is-dark-shell': isDarkSidebar }">
    <AppSidebar
      @open-permissions="myPermsDrawerOpen = true"
      @open-command-palette="commandPaletteOpen = true"
    />

    <div class="app-canvas-wrap">
      <main class="app-main">
        <AppTopbar />
        <div v-if="isNavigating" class="route-progress-bar" aria-hidden="true" />
        <div class="app-view-host">
          <router-view />
        </div>
      </main>
    </div>

    <CommandPalette v-model="commandPaletteOpen" @toggle-sidebar="toggleSidebarCollapsed" />

    <UserPermissionsDrawer
      v-model="myPermsDrawerOpen"
      :user-id="auth.user?.id ?? null"
      :user-name="auth.user?.realName"
      :username="auth.user?.username"
    />
  </div>
</template>

<style scoped>
.app-shell {
  display: flex;
  height: 100vh;
  overflow: hidden;
  background: var(--surface-shell);
  transition: background 200ms var(--ease-out-expo);
}

.app-shell.is-dark-shell {
  background: var(--sb-dark-bg);
}

.app-canvas-wrap {
  flex: 1;
  min-width: 0;
  height: 100vh;
  padding: 0;
  display: flex;
  transition: padding 180ms var(--ease-out-expo);
}

.app-shell.is-dark-shell .app-canvas-wrap {
  padding: var(--shell-inset) var(--shell-inset) var(--shell-inset) 0;
}

.app-main {
  position: relative;
  flex: 1;
  min-width: 0;
  height: 100%;
  background: var(--surface-card);
  border-radius: 0;
  border: none;
  box-shadow: none;
  overflow: hidden;
  display: flex;
  flex-direction: column;
  transition:
    border-radius 180ms var(--ease-out-expo),
    box-shadow 180ms var(--ease-out-expo);
}

.app-shell.is-dark-shell .app-main {
  border-radius: var(--shell-canvas-radius);
  border: 1px solid rgba(255, 255, 255, 0.08);
  box-shadow:
    -6px 0 28px rgba(2, 6, 23, 0.34),
    0 1px 3px rgba(2, 6, 23, 0.2);
}

.app-view-host {
  flex: 1;
  min-height: 0;
  min-width: 0;
  display: flex;
  flex-direction: column;
  overflow: hidden;
}

.route-progress-bar {
  position: absolute;
  top: var(--topbar-height);
  left: 0;
  right: 0;
  height: 2px;
  z-index: 60;
  pointer-events: none;
  background: linear-gradient(90deg, transparent 0%, var(--brand-primary) 50%, transparent 100%);
  background-size: 200% 100%;
  animation: route-progress-slide 0.9s linear infinite;
}

@keyframes route-progress-slide {
  0% {
    background-position: 200% 0;
  }
  100% {
    background-position: -200% 0;
  }
}
</style>

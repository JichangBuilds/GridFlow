import { ref } from 'vue'

export const SIDEBAR_COLLAPSED_KEY = 'pm_sidebar_collapsed'
export const SIDEBAR_THEME_KEY = 'pm_sidebar_theme'

export type SidebarTheme = 'light' | 'dark'

function readInitialSidebarCollapsed(): boolean {
  try {
    const saved = localStorage.getItem(SIDEBAR_COLLAPSED_KEY)
    if (saved !== null) return saved === '1'
  } catch {
    // ignore storage errors
  }
  return typeof window !== 'undefined' ? window.innerWidth < 1080 : false
}

function readInitialSidebarTheme(): SidebarTheme {
  try {
    const saved = localStorage.getItem(SIDEBAR_THEME_KEY)
    if (saved === 'dark' || saved === 'light') return saved
  } catch {
    // ignore storage errors
  }
  return 'light'
}

const sidebarCollapsed = ref<boolean>(readInitialSidebarCollapsed())
const sidebarTheme = ref<SidebarTheme>(readInitialSidebarTheme())

export function setSidebarCollapsed(value: boolean) {
  sidebarCollapsed.value = value
  try {
    localStorage.setItem(SIDEBAR_COLLAPSED_KEY, value ? '1' : '0')
  } catch {
    // ignore storage errors
  }
}

export function toggleSidebarCollapsed() {
  setSidebarCollapsed(!sidebarCollapsed.value)
}

export function setSidebarTheme(theme: SidebarTheme) {
  sidebarTheme.value = theme
  try {
    localStorage.setItem(SIDEBAR_THEME_KEY, theme)
  } catch {
    // ignore storage errors
  }
}

export function toggleSidebarTheme() {
  setSidebarTheme(sidebarTheme.value === 'light' ? 'dark' : 'light')
}

export function useUiPreferences() {
  return {
    sidebarCollapsed,
    setSidebarCollapsed,
    toggleSidebarCollapsed,
    sidebarTheme,
    setSidebarTheme,
    toggleSidebarTheme
  }
}

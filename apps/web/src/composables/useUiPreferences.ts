import { computed, ref } from 'vue'

export const SIDEBAR_COLLAPSED_KEY = 'pm_sidebar_collapsed'
export const SIDEBAR_THEME_KEY = 'pm_sidebar_theme'
export const THEME_MODE_KEY = 'pm_theme_mode'

export type ThemeMode = 'light' | 'dark' | 'system'
export type ResolvedTheme = 'light' | 'dark'
/** @deprecated 请优先使用 ThemeMode / ResolvedTheme */
export type SidebarTheme = ResolvedTheme

function readInitialSidebarCollapsed(): boolean {
  try {
    const saved = localStorage.getItem(SIDEBAR_COLLAPSED_KEY)
    if (saved !== null) return saved === '1'
  } catch {
    // ignore storage errors
  }
  return typeof window !== 'undefined' ? window.innerWidth < 1080 : false
}

function readSystemTheme(): ResolvedTheme {
  if (typeof window === 'undefined' || !window.matchMedia) return 'light'
  return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'
}

function readInitialThemeMode(): ThemeMode {
  try {
    const saved = localStorage.getItem(THEME_MODE_KEY)
    if (saved === 'light' || saved === 'dark' || saved === 'system') {
      return saved
    }
    const legacy = localStorage.getItem(SIDEBAR_THEME_KEY)
    if (legacy === 'dark' || legacy === 'light') {
      return legacy
    }
  } catch {
    // ignore storage errors
  }
  return 'light'
}

const sidebarCollapsed = ref<boolean>(readInitialSidebarCollapsed())
const themeMode = ref<ThemeMode>(readInitialThemeMode())
const systemTheme = ref<ResolvedTheme>(readSystemTheme())

const resolvedTheme = computed<ResolvedTheme>(() =>
  themeMode.value === 'system' ? systemTheme.value : themeMode.value
)
const isDark = computed<boolean>(() => resolvedTheme.value === 'dark')

// 向后兼容旧引用
const sidebarTheme = computed<ResolvedTheme>(() => resolvedTheme.value)

function applyThemeToDom() {
  if (typeof document === 'undefined') return
  const root = document.documentElement
  if (!root) return
  const resolved = resolvedTheme.value
  root.classList?.toggle('dark', resolved === 'dark')
  if (root.dataset) {
    root.dataset.theme = resolved
    root.dataset.themeMode = themeMode.value
  }
  if (root.style) {
    root.style.colorScheme = resolved
  }
}

let mediaListenerBound = false

export function initThemeSync() {
  applyThemeToDom()
  if (mediaListenerBound || typeof window === 'undefined' || !window.matchMedia) return
  mediaListenerBound = true
  const mql = window.matchMedia('(prefers-color-scheme: dark)')
  const handleChange = (event: MediaQueryListEvent) => {
    systemTheme.value = event.matches ? 'dark' : 'light'
    applyThemeToDom()
  }
  if (typeof mql.addEventListener === 'function') {
    mql.addEventListener('change', handleChange)
  } else if (typeof mql.addListener === 'function') {
    mql.addListener(handleChange)
  }
}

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

export function setThemeMode(mode: ThemeMode) {
  themeMode.value = mode
  try {
    localStorage.setItem(THEME_MODE_KEY, mode)
    localStorage.removeItem(SIDEBAR_THEME_KEY)
  } catch {
    // ignore storage errors
  }
  applyThemeToDom()
}

export function cycleThemeMode() {
  const next: ThemeMode =
    themeMode.value === 'light' ? 'dark' : themeMode.value === 'dark' ? 'system' : 'light'
  setThemeMode(next)
}

export function setSidebarTheme(theme: ResolvedTheme) {
  setThemeMode(theme)
}

export function toggleSidebarTheme() {
  setThemeMode(resolvedTheme.value === 'light' ? 'dark' : 'light')
}

export function getThemeModeLabel(mode: ThemeMode): string {
  if (mode === 'dark') return '深色模式'
  if (mode === 'system') return '跟随系统'
  return '浅色模式'
}

export function useUiPreferences() {
  initThemeSync()
  return {
    sidebarCollapsed,
    setSidebarCollapsed,
    toggleSidebarCollapsed,
    themeMode,
    resolvedTheme,
    isDark,
    setThemeMode,
    cycleThemeMode,
    // legacy aliases
    sidebarTheme,
    setSidebarTheme,
    toggleSidebarTheme
  }
}

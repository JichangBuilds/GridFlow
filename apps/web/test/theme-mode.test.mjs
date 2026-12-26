import assert from 'node:assert/strict'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { after, before, test } from 'node:test'
import { createServer } from '../node_modules/vite/dist/node/index.js'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const WEB_ROOT = path.resolve(__dirname, '..')

function createMockDom({ systemDark = false, initialStorage = {} } = {}) {
  const storage = new Map(Object.entries(initialStorage))
  const classSet = new Set()
  const dataset = {}
  const style = {}
  let mediaMatches = systemDark
  const mediaListeners = new Set()

  const rootEl = {
    classList: {
      toggle(name, force) {
        if (force) classSet.add(name)
        else classSet.delete(name)
      },
      contains(name) {
        return classSet.has(name)
      }
    },
    dataset,
    style
  }

  globalThis.localStorage = {
    getItem: (k) => (storage.has(k) ? storage.get(k) : null),
    setItem: (k, v) => storage.set(k, String(v)),
    removeItem: (k) => storage.delete(k),
    clear: () => storage.clear()
  }

  globalThis.document = {
    documentElement: rootEl,
    createElement: () => ({ style: {} })
  }

  globalThis.window = {
    innerWidth: 1440,
    matchMedia: () => ({
      get matches() {
        return mediaMatches
      },
      addEventListener: (_ev, fn) => mediaListeners.add(fn),
      removeEventListener: (_ev, fn) => mediaListeners.delete(fn)
    })
  }

  return {
    storage,
    rootEl,
    emitSystemChange(dark) {
      mediaMatches = dark
      for (const fn of mediaListeners) {
        fn({ matches: dark })
      }
    }
  }
}

let viteServer

before(async () => {
  viteServer = await createServer({
    root: WEB_ROOT,
    configFile: false,
    resolve: { alias: { '@': path.join(WEB_ROOT, 'src') } },
    server: { middlewareMode: true, hmr: false },
    appType: 'custom',
    logLevel: 'silent',
    ssr: { external: ['vue'] }
  })
})

after(async () => {
  if (viteServer) await viteServer.close()
})

test('三档主题模式切换（浅色/深色/跟随系统）正确同步 html.dark、data-theme 与系统变化监听', async () => {
  const env = createMockDom({
    systemDark: true,
    initialStorage: { pm_sidebar_theme: 'dark' }
  })

  // 重新加载模块验证旧 key pm_sidebar_theme 迁移
  const mod = await viteServer.ssrLoadModule('/src/composables/useUiPreferences.ts')
  const {
    themeMode,
    resolvedTheme,
    isDark,
    setThemeMode,
    cycleThemeMode
  } = mod.useUiPreferences()

  mod.initThemeSync()
  assert.equal(themeMode.value, 'dark', '应兼容迁移旧 pm_sidebar_theme=dark 配置')
  assert.equal(resolvedTheme.value, 'dark')
  assert.equal(isDark.value, true)
  assert.equal(env.rootEl.classList.contains('dark'), true)
  assert.equal(env.rootEl.dataset.theme, 'dark')

  // 切换到跟随系统（当前系统为深色）
  setThemeMode('system')
  assert.equal(themeMode.value, 'system')
  assert.equal(resolvedTheme.value, 'dark')
  assert.equal(env.storage.get('pm_theme_mode'), 'system')
  assert.equal(env.storage.has('pm_sidebar_theme'), false, '写入新 key 后应清理旧缓存 key')
  assert.equal(env.rootEl.classList.contains('dark'), true)

  // 系统切换为浅色时自动响应
  env.emitSystemChange(false)
  assert.equal(resolvedTheme.value, 'light')
  assert.equal(isDark.value, false)
  assert.equal(env.rootEl.classList.contains('dark'), false)
  assert.equal(env.rootEl.dataset.theme, 'light')
  assert.equal(env.rootEl.style.colorScheme, 'light')

  // 系统切回深色时自动响应
  env.emitSystemChange(true)
  assert.equal(resolvedTheme.value, 'dark')
  assert.equal(env.rootEl.classList.contains('dark'), true)

  // 手动切换浅色后不再受系统主题影响
  setThemeMode('light')
  assert.equal(resolvedTheme.value, 'light')
  assert.equal(env.rootEl.classList.contains('dark'), false)
  env.emitSystemChange(true)
  assert.equal(resolvedTheme.value, 'light')

  // cycleThemeMode 依次在 light -> dark -> system -> light 循环
  cycleThemeMode()
  assert.equal(themeMode.value, 'dark')
  cycleThemeMode()
  assert.equal(themeMode.value, 'system')
  cycleThemeMode()
  assert.equal(themeMode.value, 'light')
})

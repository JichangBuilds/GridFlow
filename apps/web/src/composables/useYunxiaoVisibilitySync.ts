import { onBeforeUnmount, onMounted } from 'vue'

export interface YunxiaoVisibilitySyncOptions {
  /** 是否允许执行后台检测（如已绑定云效账号且未处于手动加载中） */
  isEnabled: () => boolean
  /** 返回最近一次成功同步的时间戳（毫秒），未同步返回 null */
  getLastSyncedAt: () => number | null
  /** 切回标签页/窗口时触发的静默云效变更检测回调 */
  onCheckUpdates: () => void | Promise<void>
  /** 距离上次同步至少间隔多少毫秒才自动检测，避免频繁切换重复请求 */
  minIntervalMs?: number
}

/**
 * 当用户从云效网页（如 flow.aliyun.com / codeup.aliyun.com）切回本系统标签页时，
 * 自动触发一次静默后台变更校验，无需手动点刷新即可感知外部改动。
 */
export function useYunxiaoVisibilitySync(options: YunxiaoVisibilitySyncOptions) {
  const minIntervalMs = options.minIntervalMs ?? 15_000
  let lastTriggerAt = 0

  function maybeCheck() {
    if (typeof document !== 'undefined' && document.visibilityState !== 'visible') return
    if (!options.isEnabled()) return
    const now = Date.now()
    if (now - lastTriggerAt < minIntervalMs) return
    const lastSynced = options.getLastSyncedAt()
    if (lastSynced !== null && now - lastSynced < minIntervalMs) return
    lastTriggerAt = now
    void options.onCheckUpdates()
  }

  function handleVisibilityChange() {
    if (document.visibilityState === 'visible') {
      maybeCheck()
    }
  }

  function handleWindowFocus() {
    maybeCheck()
  }

  onMounted(() => {
    if (typeof document === 'undefined' || typeof window === 'undefined') return
    document.addEventListener('visibilitychange', handleVisibilityChange)
    window.addEventListener('focus', handleWindowFocus)
  })

  onBeforeUnmount(() => {
    if (typeof document === 'undefined' || typeof window === 'undefined') return
    document.removeEventListener('visibilitychange', handleVisibilityChange)
    window.removeEventListener('focus', handleWindowFocus)
  })
}

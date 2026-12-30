<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import dayjs from 'dayjs'
import { Check, Refresh } from '@element-plus/icons-vue'
import { formatRelativeYunxiaoTime } from '@/utils/yunxiao-swr-cache'

const props = withDefaults(
  defineProps<{
    syncing: boolean
    syncedAt: number | null
    fromCache?: boolean
    updatedNotice?: string
  }>(),
  {
    fromCache: false,
    updatedNotice: ''
  }
)

const tickNow = ref(Date.now())
let ticker: number | null = null

onMounted(() => {
  ticker = window.setInterval(() => {
    tickNow.value = Date.now()
  }, 15_000)
})

onBeforeUnmount(() => {
  if (ticker) window.clearInterval(ticker)
})

const relativeText = computed(() =>
  props.syncedAt ? formatRelativeYunxiaoTime(props.syncedAt, tickNow.value) : ''
)

const exactTimeText = computed(() =>
  props.syncedAt ? dayjs(props.syncedAt).format('YYYY-MM-DD HH:mm:ss') : ''
)

const tooltipContent = computed(() => {
  if (props.syncing) return '正在后台校验最新快照，不中断当前列表浏览'
  if (props.updatedNotice) return `最近同步：${exactTimeText.value}`
  if (props.syncedAt) {
    return `上次与云效同步：${exactTimeText.value}。服务端已启用 Redis 持久缓存并定时增量同步云效变动，也可点「刷新」立即直连云效强刷。`
  }
  return ''
})
</script>

<template>
  <el-tooltip
    v-if="syncing || updatedNotice || syncedAt"
    :content="tooltipContent"
    placement="bottom"
    :show-after="260"
  >
    <span
      class="yx-sync-pill"
      :class="{
        'is-syncing': syncing,
        'is-updated': !syncing && Boolean(updatedNotice)
      }"
    >
      <el-icon v-if="syncing" :size="12" class="is-spin"><Refresh /></el-icon>
      <el-icon v-else-if="updatedNotice" :size="12"><Check /></el-icon>
      <span v-else class="yx-sync-dot" :class="{ 'is-cached': fromCache }" />
      <span class="yx-sync-text">
        <template v-if="syncing">同步校验中…</template>
        <template v-else-if="updatedNotice">{{ updatedNotice }}</template>
        <template v-else>同步于 {{ relativeText }}</template>
      </span>
    </span>
  </el-tooltip>
</template>

<style scoped>
.yx-sync-pill {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: 24px;
  padding: 0 9px;
  border-radius: 999px;
  border: 1px solid var(--border-subtle);
  background: var(--surface-subtle);
  color: var(--text-muted);
  font-size: 11.5px;
  line-height: 1;
  white-space: nowrap;
  user-select: none;
  transition:
    background-color 180ms ease,
    border-color 180ms ease,
    color 180ms ease;
}

.yx-sync-pill.is-syncing {
  border-color: var(--status-info-border);
  background: var(--status-info-bg);
  color: var(--status-info-fg);
}

.yx-sync-pill.is-updated {
  border-color: var(--status-success-border);
  background: var(--status-success-bg);
  color: var(--status-success-fg);
}

.yx-sync-dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: #22c55e;
  flex-shrink: 0;
}

.yx-sync-dot.is-cached {
  background: #3b82f6;
}

.is-spin {
  animation: yx-spin 0.9s linear infinite;
}

@keyframes yx-spin {
  to {
    transform: rotate(360deg);
  }
}
</style>

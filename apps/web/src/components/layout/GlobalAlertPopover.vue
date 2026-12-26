<script setup lang="ts">
import { computed, ref } from 'vue'
import { useRouter } from 'vue-router'
import { useAuthStore } from '@/stores/auth'
import { useAssetsStore } from '@/stores/assets'
import { useFeedbackStore } from '@/stores/feedback'
import NavIcon from './NavIcon.vue'

interface AlertEntry {
  key: string
  tone: 'danger' | 'warning' | 'info'
  label: string
  sub: string
  count: number
  route: { path: string; query?: Record<string, string> }
}

const router = useRouter()
const auth = useAuthStore()
const assets = useAssetsStore()
const feedbackStore = useFeedbackStore()

const open = ref(false)

const entries = computed<AlertEntry[]>(() => {
  const list: AlertEntry[] = []
  const summary = assets.summary

  if (auth.can('asset:server:view') && summary?.servers) {
    const { expiredCount, expiringCount } = summary.servers
    const total = expiredCount + expiringCount
    if (total > 0) {
      list.push({
        key: 'assets-servers',
        tone: expiredCount > 0 ? 'danger' : 'warning',
        label: '服务器到期预警',
        sub:
          expiredCount > 0 && expiringCount > 0
            ? `${expiredCount} 台已过期 · ${expiringCount} 台临期`
            : expiredCount > 0
              ? `${expiredCount} 台已过期，请尽快续费处理`
              : `${expiringCount} 台即将到期`,
        count: total,
        route: { path: '/assets/servers', query: { onlyWarning: 'true' } }
      })
    }
  }

  if (auth.can('asset:domain:view') && summary?.domains) {
    const { expiredCount, expiringCount } = summary.domains
    const total = expiredCount + expiringCount
    if (total > 0) {
      list.push({
        key: 'assets-domains',
        tone: expiredCount > 0 ? 'danger' : 'warning',
        label: '域名到期预警',
        sub:
          expiredCount > 0 && expiringCount > 0
            ? `${expiredCount} 个已过期 · ${expiringCount} 个临期`
            : expiredCount > 0
              ? `${expiredCount} 个已过期，存在解析中断风险`
              : `${expiringCount} 个 30 天内到期`,
        count: total,
        route: { path: '/assets/domains', query: { onlyWarning: 'true' } }
      })
    }
  }

  if (auth.can('asset:miniprogram:view') && summary?.miniPrograms) {
    const { expiredCount, expiringCount } = summary.miniPrograms
    const total = expiredCount + expiringCount
    if (total > 0) {
      list.push({
        key: 'assets-miniprograms',
        tone: expiredCount > 0 ? 'danger' : 'warning',
        label: '微信小程序年审提醒',
        sub:
          expiredCount > 0 && expiringCount > 0
            ? `${expiredCount} 个已逾期 · ${expiringCount} 个临期`
            : expiredCount > 0
              ? `${expiredCount} 个年审已逾期`
              : `${expiringCount} 个 30 天内年审到期`,
        count: total,
        route: { path: '/assets/miniprograms', query: { urgency: 'warning' } }
      })
    }
  }

  if (auth.can('feedback:view') && feedbackStore.summary) {
    const { pendingCount, confirmedUnlinkedCount } = feedbackStore.summary
    if (pendingCount > 0) {
      list.push({
        key: 'feedback-pending',
        tone: 'warning',
        label: '客户反馈待确认',
        sub: '待评估归类或回复客户处理意见',
        count: pendingCount,
        route: { path: '/customer-feedback', query: { statusTab: 'pending' } }
      })
    }
    if (confirmedUnlinkedCount > 0) {
      list.push({
        key: 'feedback-unlinked',
        tone: 'info',
        label: '已确认反馈待转排期',
        sub: '已确认纳入需求，等待关联双周迭代或待办',
        count: confirmedUnlinkedCount,
        route: { path: '/customer-feedback', query: { statusTab: 'unlinked_confirmed' } }
      })
    }
  }

  const order: Record<AlertEntry['tone'], number> = { danger: 0, warning: 1, info: 2 }
  return list.sort((a, b) => order[a.tone] - order[b.tone])
})

const totalCount = computed(() => entries.value.reduce((acc, item) => acc + item.count, 0))
const hasDanger = computed(() => entries.value.some((item) => item.tone === 'danger'))
const badgeLabel = computed(() => (totalCount.value > 99 ? '99+' : String(totalCount.value)))

function handleNavigate(entry: AlertEntry) {
  open.value = false
  void router.push(entry.route)
}
</script>

<template>
  <el-popover
    v-model:visible="open"
    placement="bottom-end"
    :width="304"
    :offset="8"
    :show-arrow="false"
    popper-class="pm-alert-popover"
    trigger="click"
  >
    <template #reference>
      <button
        type="button"
        class="alert-trigger pm-topbar-ghost-btn"
        :class="{ 'is-active': open }"
        :title="totalCount > 0 ? `全局待处理与到期预警（共 ${totalCount} 项）` : '全局待处理与预警（暂无告警）'"
        aria-label="全局告警与待办中心"
      >
        <NavIcon name="bell" :size="15" />
        <span
          v-if="totalCount > 0"
          class="alert-badge font-mono-code"
          :class="{ 'is-danger': hasDanger }"
        >
          {{ badgeLabel }}
        </span>
      </button>
    </template>

    <div class="alert-panel">
      <div class="alert-panel-head">
        <span class="alert-panel-title">待处理与预警中心</span>
        <span v-if="totalCount > 0" class="alert-panel-total font-mono-code">
          共 {{ totalCount }} 项
        </span>
      </div>

      <div v-if="entries.length === 0" class="alert-empty">
        <NavIcon name="check-circle" :size="20" class="alert-empty-ico" />
        <div class="alert-empty-title">全站运行平稳</div>
        <div class="alert-empty-sub">当前无资产到期预警或待确认客户反馈</div>
      </div>

      <div v-else class="alert-list">
        <button
          v-for="item in entries"
          :key="item.key"
          type="button"
          class="alert-item"
          @click="handleNavigate(item)"
        >
          <span class="alert-dot" :class="`tone-${item.tone}`" />
          <span class="alert-item-main">
            <span class="alert-item-label">{{ item.label }}</span>
            <span class="alert-item-sub">{{ item.sub }}</span>
          </span>
          <span class="alert-item-count font-mono-code" :class="`tone-${item.tone}`">
            {{ item.count }}
          </span>
        </button>
      </div>
    </div>
  </el-popover>
</template>

<style scoped>
.alert-trigger {
  position: relative;
}

.alert-badge {
  position: absolute;
  top: -1px;
  right: -3px;
  min-width: 15px;
  height: 15px;
  padding: 0 4px;
  border-radius: 999px;
  background: #d97706;
  color: #ffffff;
  font-size: 9px;
  font-weight: 700;
  line-height: 15px;
  text-align: center;
  border: 1.5px solid var(--surface-card);
  pointer-events: none;
}

.alert-badge.is-danger {
  background: #dc2626;
}

.alert-panel {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.alert-panel-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 4px 6px 8px;
  border-bottom: 1px solid var(--border-subtle);
}

.alert-panel-title {
  font-size: 12.5px;
  font-weight: 700;
  color: var(--text-primary);
}

.alert-panel-total {
  font-size: 11px;
  font-weight: 600;
  color: var(--text-muted);
}

.alert-empty {
  padding: 20px 12px;
  display: flex;
  flex-direction: column;
  align-items: center;
  text-align: center;
  gap: 4px;
}

.alert-empty-ico {
  color: #16a34a;
  margin-bottom: 2px;
}

.alert-empty-title {
  font-size: 12.5px;
  font-weight: 600;
  color: var(--text-primary);
}

.alert-empty-sub {
  font-size: 11.5px;
  color: var(--text-muted);
}

.alert-list {
  display: flex;
  flex-direction: column;
  gap: 3px;
}

.alert-item {
  width: 100%;
  display: flex;
  align-items: center;
  gap: 9px;
  padding: 8px 8px;
  border: none;
  border-radius: 8px;
  background: transparent;
  text-align: left;
  font-family: inherit;
  cursor: pointer;
  transition: background-color 120ms var(--ease-out-expo);
}

.alert-item:hover {
  background: var(--surface-hover);
}

.alert-dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  flex-shrink: 0;
}

.alert-dot.tone-danger {
  background: #ef4444;
  box-shadow: 0 0 0 3px var(--status-danger-bg);
}

.alert-dot.tone-warning {
  background: #f59e0b;
  box-shadow: 0 0 0 3px var(--status-warning-bg);
}

.alert-dot.tone-info {
  background: #3b82f6;
  box-shadow: 0 0 0 3px var(--status-info-bg);
}

.alert-item-main {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 1px;
}

.alert-item-label {
  font-size: 12.5px;
  font-weight: 600;
  color: var(--text-primary);
  line-height: 1.3;
}

.alert-item-sub {
  font-size: 11px;
  color: var(--text-muted);
  line-height: 1.35;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.alert-item-count {
  min-width: 22px;
  height: 20px;
  padding: 0 6px;
  border-radius: 999px;
  font-size: 11px;
  font-weight: 700;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
}

.alert-item-count.tone-danger {
  color: var(--status-danger-fg);
  background: var(--status-danger-bg);
}

.alert-item-count.tone-warning {
  color: var(--status-warning-fg);
  background: var(--status-warning-bg);
}

.alert-item-count.tone-info {
  color: var(--status-info-fg);
  background: var(--status-info-bg);
}
</style>

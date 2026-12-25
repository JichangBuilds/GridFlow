<script setup lang="ts">
import { computed, ref } from 'vue'
import { Document, Download, MoreFilled, Refresh, Upload } from '@element-plus/icons-vue'
import type { AssetPageKind } from '@proj-manager/shared'
import { useAssetsStore } from '@/stores/assets'
import { useAuthStore } from '@/stores/auth'
import { assetApi } from '@/api'
import TopbarPortal from '@/components/layout/TopbarPortal.vue'
import AssetExcelImportDialog from './AssetExcelImportDialog.vue'
import AssetAuditDrawer from './AssetAuditDrawer.vue'

const props = defineProps<{
  kind: AssetPageKind
  loading?: boolean
  warningActive?: boolean
}>()

const emit = defineEmits<{
  refresh: []
  'toggle-warning': []
}>()

const assets = useAssetsStore()
const auth = useAuthStore()

const importing = ref(false)
const audit = ref(false)
const downloading = ref(false)

const statusPill = computed<{ text: string; tone: 'danger' | 'warning' | 'ok' | 'neutral' } | null>(() => {
  const s = assets.summary
  if (!s) return null

  if (props.kind === 'servers') {
    const { total, active, deprecated, expiredCount, expiringCount } = s.servers
    if (expiredCount > 0) {
      return {
        text: expiringCount > 0 ? `${total} 台 · ${expiredCount} 已过期 / ${expiringCount} 临期` : `${total} 台 · ${expiredCount} 已过期`,
        tone: 'danger'
      }
    }
    if (expiringCount > 0) {
      return { text: `${total} 台 · ${expiringCount} 临期`, tone: 'warning' }
    }
    return {
      text: deprecated > 0 ? `${total} 台 · ${active} 运行中 / ${deprecated} 废弃` : `${total} 台运行中`,
      tone: 'ok'
    }
  }

  if (props.kind === 'services') {
    return { text: `${s.services.total} 个服务 · ${s.services.hostCount} 台宿主机`, tone: 'neutral' }
  }

  if (props.kind === 'databases') {
    const { total, onlineCount, failedCount } = s.databases
    if (failedCount > 0) {
      return { text: `${total} 个库 · ${failedCount} 个连接异常`, tone: 'danger' }
    }
    if (onlineCount > 0) {
      return { text: `${total} 个库 · ${onlineCount} 个在线`, tone: 'ok' }
    }
    return { text: `${total} 个数据库连接`, tone: 'neutral' }
  }

  if (props.kind === 'miniPrograms') {
    const { total, expiredCount, expiringCount } = s.miniPrograms
    if (expiredCount > 0) {
      return {
        text: expiringCount > 0 ? `${total} 个 · ${expiredCount} 已逾期 / ${expiringCount} 临期` : `${total} 个 · ${expiredCount} 已逾期`,
        tone: 'danger'
      }
    }
    if (expiringCount > 0) {
      return { text: `${total} 个 · ${expiringCount} 个 30 天内到期`, tone: 'warning' }
    }
    return { text: `${total} 个 · 年审全部正常`, tone: 'ok' }
  }

  if (props.kind === 'domains') {
    const { total, accountCount, expiredCount, expiringCount } = s.domains
    const accPart = accountCount > 0 ? ` · ${accountCount} 个主体` : ''
    if (expiredCount > 0) {
      return {
        text:
          expiringCount > 0
            ? `${total} 个域名${accPart} · ${expiredCount} 已过期 / ${expiringCount} 临期`
            : `${total} 个域名${accPart} · ${expiredCount} 已过期`,
        tone: 'danger'
      }
    }
    if (expiringCount > 0) {
      return { text: `${total} 个域名${accPart} · ${expiringCount} 临期`, tone: 'warning' }
    }
    return { text: `${total} 个域名${accPart || ' · 阿里云多主体聚合'}`, tone: total > 0 ? 'ok' : 'neutral' }
  }

  const cloudTotal = s.cloudAccounts?.total
  return cloudTotal != null
    ? { text: `${cloudTotal} 个账号 · AES-256 加密托管`, tone: 'neutral' }
    : { text: 'AES-256 加密托管', tone: 'neutral' }
})

const canToggleWarning = computed(
  () =>
    (props.kind === 'servers' || props.kind === 'miniPrograms' || props.kind === 'domains') &&
    (statusPill.value?.tone === 'danger' || statusPill.value?.tone === 'warning')
)

const hasOverflowActions = computed(
  () =>
    (auth.can('asset:import') && props.kind !== 'domains' && props.kind !== 'databases') ||
    auth.can('asset:export_full') ||
    auth.can('asset:export') ||
    auth.can('asset:audit:view')
)

async function handleDownload(mode: 'masked' | 'full') {
  if (downloading.value) return
  downloading.value = true
  try {
    await assetApi.download(mode)
  } finally {
    downloading.value = false
  }
}

function handleOverflowCommand(cmd: string) {
  if (cmd === 'import') importing.value = true
  else if (cmd === 'export-masked') void handleDownload('masked')
  else if (cmd === 'export-full') void handleDownload('full')
  else if (cmd === 'audit') audit.value = true
}
</script>

<template>
  <TopbarPortal target="context">
    <button
      v-if="statusPill && canToggleWarning"
      type="button"
      class="pm-topbar-chip is-clickable font-mono-code"
      :class="[`tone-${statusPill.tone}`, { 'is-active': warningActive }]"
      :aria-pressed="Boolean(warningActive)"
      :title="warningActive ? '点击取消仅看预警筛选' : '点击一键筛选到期预警项'"
      @click="emit('toggle-warning')"
    >
      <span class="pm-topbar-chip-dot" />
      <span>{{ statusPill.text }}</span>
    </button>
    <span
      v-else-if="statusPill"
      class="pm-topbar-chip font-mono-code"
      :class="`tone-${statusPill.tone}`"
    >
      <span v-if="statusPill.tone !== 'neutral'" class="pm-topbar-chip-dot" />
      <span>{{ statusPill.text }}</span>
    </span>
  </TopbarPortal>

  <TopbarPortal target="actions">
    <div class="pm-topbar-btn-group">
      <slot name="actions" />

      <el-tooltip content="刷新数据" placement="bottom" :show-after="200">
        <button
          type="button"
          class="pm-topbar-ghost-btn"
          :class="{ 'is-spinning': loading }"
          aria-label="刷新数据"
          @click="emit('refresh')"
        >
          <el-icon :size="15"><Refresh /></el-icon>
        </button>
      </el-tooltip>

      <el-dropdown
        v-if="hasOverflowActions"
        trigger="click"
        @command="handleOverflowCommand"
      >
        <button
          type="button"
          class="pm-topbar-ghost-btn"
          title="导入、导出与审计日志"
          aria-label="更多操作"
        >
          <el-icon :size="15"><MoreFilled /></el-icon>
        </button>
        <template #dropdown>
          <el-dropdown-menu>
            <el-dropdown-item
              v-if="auth.can('asset:import') && kind !== 'domains' && kind !== 'databases'"
              command="import"
              :icon="Upload"
            >
              导入 Excel 台账
            </el-dropdown-item>
            <el-dropdown-item
              v-if="auth.can('asset:export_full') || auth.can('asset:export')"
              command="export-masked"
              :icon="Download"
              :disabled="downloading"
            >
              导出脱敏版（安全外发）
            </el-dropdown-item>
            <el-dropdown-item
              v-if="auth.can('asset:export_full')"
              command="export-full"
              :icon="Download"
              :disabled="downloading"
            >
              导出完整备份版（含明文凭据）
            </el-dropdown-item>
            <el-dropdown-item
              v-if="auth.can('asset:audit:view')"
              command="audit"
              :icon="Document"
              divided
            >
              资产审计日志
            </el-dropdown-item>
          </el-dropdown-menu>
        </template>
      </el-dropdown>
    </div>
  </TopbarPortal>

  <AssetExcelImportDialog v-if="importing" @close="importing = false" />
  <AssetAuditDrawer v-if="audit" @close="audit = false" />
</template>

<style scoped>
.is-spinning :deep(svg) {
  animation: assets-refresh-spin 0.8s linear infinite;
}

@keyframes assets-refresh-spin {
  from {
    transform: rotate(0deg);
  }
  to {
    transform: rotate(360deg);
  }
}
</style>

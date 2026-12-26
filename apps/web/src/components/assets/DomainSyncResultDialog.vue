<script setup lang="ts">
import { CircleCheck, CircleClose } from '@element-plus/icons-vue'
import type { AliyunSyncSummaryDTO } from '@proj-manager/shared'
import AppDialog from '@/components/common/AppDialog.vue'

defineProps<{
  summary: AliyunSyncSummaryDTO | null
}>()

const emit = defineEmits<{
  close: []
}>()
</script>

<template>
  <AppDialog
    :model-value="Boolean(summary)"
    title="阿里云多主体域名同步结果"
    size="sm"
    mode="info"
    @closed="emit('close')"
  >
    <div v-if="summary" class="sync-result-body">
      <div class="sync-overview">
        <span>同步主体：<strong>{{ summary.succeededAccounts }} / {{ summary.totalAccounts }}</strong> 成功</span>
        <span>新增：<strong class="text-emerald-700 font-mono-code">{{ summary.created }}</strong></span>
        <span>更新：<strong class="text-blue-600 font-mono-code">{{ summary.updated }}</strong></span>
        <span>云端移除：<strong class="text-slate-500 font-mono-code">{{ summary.removed }}</strong></span>
      </div>

      <div class="sync-acc-list">
        <div v-for="acc in summary.accounts" :key="acc.cloudAccountId" class="sync-acc-card">
          <div class="sync-acc-head">
            <div class="flex items-center gap-2">
              <el-icon :size="16" :class="acc.ok ? 'text-emerald-600' : 'text-red-500'">
                <CircleCheck v-if="acc.ok" />
                <CircleClose v-else />
              </el-icon>
              <span class="font-semibold text-sm text-slate-800">{{ acc.entityName }}</span>
            </div>
            <span v-if="acc.ok" class="text-xs text-slate-500 font-mono-code">
              云解析 {{ acc.alidnsCount }} · 注册域 {{ acc.domainCount }} ｜ +{{ acc.created }} / ~{{ acc.updated }} / -{{ acc.removed }}
            </span>
          </div>
          <div v-if="acc.error" class="sync-err">{{ acc.error }}</div>
          <div v-for="w in acc.warnings" :key="w" class="sync-warn">{{ w }}</div>
        </div>
      </div>
    </div>

    <template #footer>
      <el-button type="primary" @click="emit('close')">我知道了</el-button>
    </template>
  </AppDialog>
</template>

<style scoped>
.sync-result-body {
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.sync-overview {
  display: flex;
  align-items: center;
  gap: 16px;
  flex-wrap: wrap;
  padding: 10px 14px;
  border-radius: 8px;
  background: var(--surface-subtle);
  border: 1px solid var(--border-subtle);
  font-size: 12.5px;
  color: var(--text-secondary);
}

.sync-acc-list {
  display: flex;
  flex-direction: column;
  gap: 8px;
  max-height: 360px;
  overflow-y: auto;
}

.sync-acc-card {
  padding: 10px 12px;
  border-radius: 8px;
  border: 1px solid var(--border-subtle);
  background: var(--surface-card);
  display: flex;
  flex-direction: column;
  gap: 5px;
}

.sync-acc-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex-wrap: wrap;
}

.sync-err {
  font-size: 12px;
  color: var(--status-danger-fg);
  background: var(--status-danger-bg);
  padding: 6px 8px;
  border-radius: 6px;
}

.sync-warn {
  font-size: 11.5px;
  color: var(--status-warning-fg);
  background: var(--status-warning-bg);
  padding: 5px 8px;
  border-radius: 6px;
}
</style>

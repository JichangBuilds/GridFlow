<script setup lang="ts">
import { computed, ref } from 'vue'
import {
  formatFileSize,
  getDemoDocKindMeta,
  type PublicDemoProductDocDTO
} from '@proj-manager/shared'

const COLLAPSE_THRESHOLD = 4

const props = defineProps<{
  unlocked: boolean
  documentCount: number
  documents?: PublicDemoProductDocDTO[]
}>()

const emit = defineEmits<{
  (e: 'request-unlock'): void
}>()

const expanded = ref(false)

const docList = computed(() => props.documents ?? [])
const hasOverflow = computed(() => docList.value.length > COLLAPSE_THRESHOLD)
const visibleDocs = computed(() =>
  expanded.value || !hasOverflow.value ? docList.value : docList.value.slice(0, COLLAPSE_THRESHOLD)
)
</script>

<template>
  <section v-if="documentCount > 0" class="materials-section">
    <div class="materials-micro-label">
      <span>PRODUCT MATERIALS · 产品资料</span>
      <span class="materials-count tabular">共 {{ documentCount }} 份</span>
    </div>

    <!-- 未解锁：口令保护态，不暴露任何文档名称与下载链接 -->
    <div v-if="!unlocked" class="materials-lock-bar">
      <div>
        <div class="materials-lock-title">产品资料列表受内部口令保护</div>
        <div class="materials-lock-sub">
          已归档 {{ documentCount }} 份产品 PPT / 方案书 / 宣传资料，输入口令解锁后可查看下载
        </div>
      </div>
      <button type="button" class="materials-unlock-btn" @click="emit('request-unlock')">
        解锁查看资料
      </button>
    </div>

    <!-- 已解锁：极简瑞士网格文档行列表 -->
    <div v-else class="materials-list">
      <div v-for="doc in visibleDocs" :key="doc.id" class="material-row">
        <div class="material-left">
          <span
            class="material-badge tabular"
            :style="{
              color: getDemoDocKindMeta(doc.fileExt).color,
              backgroundColor: getDemoDocKindMeta(doc.fileExt).bgColor,
              borderColor: getDemoDocKindMeta(doc.fileExt).borderColor
            }"
          >
            {{ getDemoDocKindMeta(doc.fileExt).badge }}
          </span>
          <span class="material-title" :title="doc.title">{{ doc.title }}</span>
        </div>

        <div class="material-right">
          <span v-if="doc.fileSize > 0" class="material-size tabular">
            {{ formatFileSize(doc.fileSize) }}
          </span>
          <a
            v-if="doc.previewUrl"
            :href="doc.previewUrl"
            target="_blank"
            rel="noopener"
            class="material-action subtle"
          >
            预览
          </a>
          <a :href="doc.downloadUrl" class="material-action" download>下载 ↓</a>
        </div>
      </div>

      <button
        v-if="hasOverflow"
        type="button"
        class="materials-toggle-btn"
        @click="expanded = !expanded"
      >
        {{ expanded ? '收起资料列表 ▴' : `展开全部 ${docList.length} 份产品资料 ▾` }}
      </button>
    </div>
  </section>
</template>

<style scoped>
.materials-section {
  margin-bottom: 24px;
}

.materials-micro-label {
  font-family: var(--portal-mono);
  font-size: 11px;
  letter-spacing: 0.14em;
  text-transform: uppercase;
  color: var(--ink-tertiary);
  margin-bottom: 10px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.materials-count {
  font-family: var(--portal-mono);
  font-size: 11px;
  color: var(--ink-tertiary);
}

.materials-lock-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 14px 0;
  border-top: 1px solid var(--hairline);
  border-bottom: 1px solid var(--hairline);
}

.materials-lock-title {
  font-size: 13px;
  font-weight: 600;
  color: var(--ink);
  margin-bottom: 2px;
}

.materials-lock-sub {
  font-size: 12px;
  color: var(--ink-tertiary);
  line-height: 1.45;
}

.materials-unlock-btn {
  font-size: 12px;
  font-weight: 600;
  color: var(--cobalt);
  background: var(--paper);
  border: 1px solid var(--hairline-strong);
  padding: 6px 12px;
  border-radius: 6px;
  white-space: nowrap;
  flex-shrink: 0;
  cursor: pointer;
  transition: all 0.16s ease;
}

.materials-unlock-btn:hover {
  border-color: var(--cobalt);
  background: var(--paper-muted);
}

.materials-list {
  border-top: 1px solid var(--hairline);
}

.material-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  min-height: 42px;
  padding: 7px 0;
  border-bottom: 1px solid var(--hairline);
}

.material-left {
  display: flex;
  align-items: center;
  gap: 9px;
  min-width: 0;
  flex: 1;
}

.material-badge {
  flex-shrink: 0;
  min-width: 34px;
  height: 20px;
  padding: 0 5px;
  border-radius: 4px;
  border: 1px solid var(--hairline-strong);
  font-family: var(--portal-mono);
  font-size: 10px;
  font-weight: 700;
  letter-spacing: 0.02em;
  display: inline-flex;
  align-items: center;
  justify-content: center;
}

.material-title {
  font-size: 13px;
  font-weight: 500;
  color: var(--ink);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.material-right {
  display: flex;
  align-items: center;
  gap: 12px;
  flex-shrink: 0;
}

.material-size {
  font-family: var(--portal-mono);
  font-size: 11.5px;
  color: var(--ink-tertiary);
}

.material-action {
  font-size: 12px;
  font-weight: 600;
  color: var(--cobalt);
  white-space: nowrap;
  transition: opacity 0.15s ease;
}

.material-action:hover {
  opacity: 0.72;
}

.material-action.subtle {
  color: var(--ink-secondary);
  font-weight: 500;
}

.material-action.subtle:hover {
  color: var(--ink);
  opacity: 1;
}

.materials-toggle-btn {
  width: 100%;
  padding: 9px 0 4px;
  font-size: 12px;
  font-weight: 500;
  color: var(--ink-secondary);
  text-align: center;
  cursor: pointer;
  transition: color 0.15s ease;
}

.materials-toggle-btn:hover {
  color: var(--cobalt);
}

@media (max-width: 640px) {
  .materials-lock-bar {
    flex-direction: column;
    align-items: flex-start;
  }
  .material-size {
    display: none;
  }
}

:global(.demo-portal-root.is-dark) .material-badge {
  filter: brightness(0.92) saturate(0.92);
  opacity: 0.92;
}
</style>

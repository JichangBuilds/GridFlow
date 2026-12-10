<script setup lang="ts">
import { computed } from 'vue'
import { parseEmbeddedImages } from '@proj-manager/shared'

const props = withDefaults(
  defineProps<{
    content: string | null | undefined
    emptyText?: string
    compact?: boolean
    maxThumbs?: number
  }>(),
  {
    emptyText: '—',
    compact: false,
    maxThumbs: 4
  }
)

const parsed = computed(() => parseEmbeddedImages(props.content))
const previewUrls = computed(() => parsed.value.images.map((i) => i.url))
const visibleImages = computed(() => parsed.value.images.slice(0, props.maxThumbs))
const extraCount = computed(() => Math.max(0, parsed.value.images.length - props.maxThumbs))
</script>

<template>
  <div class="rich-cell" :class="{ 'is-compact': compact }">
    <div v-if="parsed.text" class="rich-cell-text">{{ parsed.text }}</div>
    <span v-else-if="parsed.images.length === 0" class="rich-cell-empty">{{ emptyText }}</span>

    <div
      v-if="parsed.images.length > 0"
      class="rich-cell-thumbs"
      :class="{ 'mt-1.5': Boolean(parsed.text) }"
      @click.stop
      @dblclick.stop
    >
      <div
        v-for="(img, idx) in visibleImages"
        :key="`${img.url}-${idx}`"
        class="mini-thumb"
        :title="`点击查看大图 (${idx + 1}/${parsed.images.length})`"
      >
        <el-image
          :src="img.url"
          :preview-src-list="previewUrls"
          :initial-index="idx"
          fit="cover"
          preview-teleported
          hide-on-click-modal
          class="mini-thumb-img"
        />
      </div>
      <span v-if="extraCount > 0" class="extra-badge font-mono-code">
        +{{ extraCount }}
      </span>
    </div>
  </div>
</template>

<style scoped>
.rich-cell {
  min-width: 0;
}

.rich-cell-text {
  font-size: 13px;
  line-height: 1.45;
  color: var(--text-primary);
  white-space: pre-wrap;
  word-break: break-word;
}

.rich-cell.is-compact .rich-cell-text {
  font-size: 12px;
  color: var(--text-secondary);
}

.rich-cell-empty {
  color: #cbd5e1;
  font-size: 12px;
}

.rich-cell-thumbs {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 5px;
}

.mini-thumb {
  width: 34px;
  height: 34px;
  border-radius: 5px;
  overflow: hidden;
  border: 1px solid var(--border-subtle);
  background: #f8fafc;
  flex-shrink: 0;
  transition: border-color 120ms ease, transform 120ms ease;
}

.rich-cell.is-compact .mini-thumb {
  width: 28px;
  height: 28px;
}

.mini-thumb:hover {
  border-color: var(--brand-primary);
  transform: translateY(-1px);
}

.mini-thumb-img {
  width: 100%;
  height: 100%;
  display: block;
  cursor: zoom-in;
}

.extra-badge {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  height: 22px;
  padding: 0 6px;
  border-radius: 5px;
  background: var(--brand-soft);
  color: var(--brand-primary);
  font-size: 11px;
  font-weight: 600;
}
</style>

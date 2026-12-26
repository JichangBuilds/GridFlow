<script setup lang="ts">
import { onBeforeUnmount, ref } from 'vue'
import { Check, CopyDocument } from '@element-plus/icons-vue'
import { ElMessage } from 'element-plus'
import { copyText } from '@/utils/clipboard'

const props = withDefaults(
  defineProps<{
    value: string | number
    prefix?: string
    subtle?: boolean
    iconOnly?: boolean
    clickToCopy?: boolean
  }>(),
  {
    prefix: '',
    subtle: false,
    iconOnly: false,
    clickToCopy: false
  }
)

const copied = ref(false)
let resetTimer: ReturnType<typeof setTimeout> | undefined

onBeforeUnmount(() => {
  if (resetTimer) clearTimeout(resetTimer)
})

async function copy() {
  try {
    await copyText(String(props.value))
    copied.value = true
    ElMessage.success('已复制到剪贴板')
    if (resetTimer) clearTimeout(resetTimer)
    resetTimer = setTimeout(() => {
      copied.value = false
    }, 1500)
  } catch {
    ElMessage.error('浏览器未允许访问剪贴板')
  }
}
</script>

<template>
  <span class="copy-wrap" :class="{ 'is-subtle': subtle, 'is-icon-only': iconOnly }">
    <span
      v-if="!iconOnly"
      class="copy-text font-mono-code"
      :class="{ 'is-clickable': clickToCopy }"
      :title="clickToCopy ? `点击复制 ${value}` : String(value)"
      :role="clickToCopy ? 'button' : undefined"
      :tabindex="clickToCopy ? 0 : undefined"
      @click="clickToCopy && ($event.stopPropagation(), copy())"
      @keydown.enter.prevent="clickToCopy && copy()"
    >
      <span v-if="prefix" class="copy-prefix">{{ prefix }}</span>{{ value }}
    </span>
    <button
      type="button"
      class="copy-btn"
      :class="{ 'is-copied': copied }"
      :title="copied ? '已复制' : `复制 ${value}`"
      :aria-label="copied ? '已复制' : `复制 ${value}`"
      @click.stop="copy"
    >
      <el-icon :size="12">
        <Check v-if="copied" />
        <CopyDocument v-else />
      </el-icon>
    </button>
  </span>
</template>

<style scoped>
.copy-wrap {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  max-width: 100%;
  min-width: 0;
  vertical-align: middle;
}

.copy-text {
  font-size: 12.5px;
  color: var(--text-primary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  min-width: 0;
}

.copy-text.is-clickable {
  cursor: pointer;
  transition: color 120ms var(--ease-out-expo);
}

.copy-text.is-clickable:hover {
  color: var(--brand-primary);
}

.copy-wrap.is-subtle .copy-text {
  font-size: 12px;
  color: var(--text-secondary);
}

.copy-prefix {
  color: var(--text-muted);
  margin-right: 1px;
}

.copy-btn {
  width: 20px;
  height: 20px;
  padding: 0;
  border: none;
  border-radius: 5px;
  background: transparent;
  color: var(--text-muted);
  display: inline-grid;
  place-items: center;
  cursor: pointer;
  flex-shrink: 0;
  opacity: var(--copy-btn-idle-opacity, 0.5);
  transition:
    opacity 120ms var(--ease-out-expo),
    background-color 120ms var(--ease-out-expo),
    color 120ms var(--ease-out-expo);
}

.copy-wrap:hover .copy-btn,
.copy-btn:focus-visible,
.copy-btn.is-copied {
  opacity: 1;
}

.copy-btn:hover {
  background: var(--brand-soft);
  color: var(--brand-primary);
}

.copy-btn.is-copied {
  background: var(--status-success-bg);
  color: #16a34a;
}
</style>

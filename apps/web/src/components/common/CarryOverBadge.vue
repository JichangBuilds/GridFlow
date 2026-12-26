<script setup lang="ts">
import { computed } from 'vue'

const props = withDefaults(
  defineProps<{
    count: number
    compact?: boolean
    size?: 'sm' | 'md'
    clickable?: boolean
  }>(),
  {
    compact: false,
    size: 'sm',
    clickable: false
  }
)

const emit = defineEmits<{
  (e: 'click', event: MouseEvent): void
}>()

const levelClass = computed(() => {
  if (props.count >= 3) return 'is-level-3'
  if (props.count === 2) return 'is-level-2'
  return 'is-level-1'
})

const tooltipText = computed(() => {
  const base = `已跨迭代结转 ${props.count} 次`
  return props.clickable ? `${base}，点击查看结转记录` : base
})
</script>

<template>
  <component
    :is="clickable ? 'button' : 'span'"
    v-if="count > 0"
    :type="clickable ? 'button' : undefined"
    class="pm-carry-badge"
    :class="[levelClass, `is-${size}`, { 'is-clickable': clickable }]"
    :title="tooltipText"
    @click="clickable ? emit('click', $event) : undefined"
  >
    <svg class="carry-icon" viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <path
        d="M12.75 8A4.75 4.75 0 1 1 11.4 4.68L12.75 6"
        stroke="currentColor"
        stroke-width="1.65"
        stroke-linecap="round"
        stroke-linejoin="round"
      />
      <path
        d="M12.75 2.75V6H9.5"
        stroke="currentColor"
        stroke-width="1.65"
        stroke-linecap="round"
        stroke-linejoin="round"
      />
    </svg>
    <span v-if="compact" class="carry-text">
      延<span class="carry-num font-mono-code">{{ count }}</span>
    </span>
    <span v-else class="carry-text">
      结转 <span class="carry-num font-mono-code">{{ count }}</span> 次
    </span>
  </component>
</template>

<style scoped>
.pm-carry-badge {
  display: inline-flex;
  align-items: center;
  gap: 3.5px;
  margin: 0;
  appearance: none;
  max-width: 100%;
  border-radius: 999px;
  border: 1px solid transparent;
  font-family: var(--font-sans);
  font-weight: 500;
  white-space: nowrap;
  vertical-align: middle;
  flex-shrink: 0;
  transition:
    background-color 120ms var(--ease-out-expo),
    border-color 120ms var(--ease-out-expo),
    transform 120ms var(--ease-out-expo);
}

.pm-carry-badge.is-sm {
  height: 19px;
  padding: 0 7px 0 5px;
  font-size: 11px;
  line-height: 1;
}

.pm-carry-badge.is-md {
  height: 24px;
  padding: 0 9px 0 7px;
  font-size: 12px;
  line-height: 1;
}

.pm-carry-badge.is-level-1 {
  background: var(--status-warning-bg);
  color: var(--status-warning-fg);
  border-color: var(--status-warning-border);
}

.pm-carry-badge.is-level-2 {
  background: var(--status-warning-bg);
  color: var(--status-warning-fg);
  border-color: var(--status-warning-border);
}

.pm-carry-badge.is-level-3 {
  background: var(--status-danger-bg);
  color: var(--status-danger-fg);
  border-color: var(--status-danger-border);
}

.pm-carry-badge.is-clickable {
  cursor: pointer;
}

.pm-carry-badge.is-clickable:hover {
  filter: brightness(0.96);
  transform: translateY(-0.5px);
}

.carry-icon {
  width: 11px;
  height: 11px;
  flex-shrink: 0;
  opacity: 0.9;
}

.pm-carry-badge.is-md .carry-icon {
  width: 12.5px;
  height: 12.5px;
}

.carry-text {
  display: inline-flex;
  align-items: baseline;
  gap: 2px;
}

.carry-num {
  font-weight: 600;
}
</style>

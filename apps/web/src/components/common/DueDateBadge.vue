<script setup lang="ts">
import { computed } from 'vue'
import { getWorkItemDueMeta, type SprintStatus, type WorkItemStatus } from '@proj-manager/shared'

const props = withDefaults(
  defineProps<{
    item: {
      dueDate?: string | null
      completedAt?: string | null
      status: WorkItemStatus
      sprint?: { status?: SprintStatus; endDate?: string | null } | null
    }
    compact?: boolean
    clickable?: boolean
    showEmptyPlaceholder?: boolean
  }>(),
  {
    compact: false,
    clickable: false,
    showEmptyPlaceholder: false
  }
)

const emit = defineEmits<{
  (e: 'click', event: MouseEvent): void
}>()

const meta = computed(() => getWorkItemDueMeta(props.item))
const shouldRender = computed(
  () => props.showEmptyPlaceholder || meta.value.source === 'EXPLICIT'
)
</script>

<template>
  <component
    :is="clickable ? 'button' : 'span'"
    v-if="shouldRender"
    :type="clickable ? 'button' : undefined"
    class="pm-due-badge"
    :class="[
      meta.isMuted ? 'is-muted' : '',
      meta.isSolid ? 'is-solid' : '',
      compact ? 'is-compact' : '',
      clickable ? 'is-clickable' : ''
    ]"
    :style="
      meta.isMuted && meta.state === 'NONE'
        ? undefined
        : {
            color: meta.color,
            backgroundColor: meta.bgColor,
            borderColor: meta.borderColor
          }
    "
    :title="meta.tooltip"
    @click="clickable ? emit('click', $event) : undefined"
  >
    <template v-if="meta.source === 'EXPLICIT'">
      <span v-if="!meta.isMuted" class="due-dot" :style="{ background: meta.dotColor }" />
      <span class="font-mono-code">{{ compact ? meta.shortLabel : meta.label }}</span>
    </template>
    <template v-else>
      <span class="due-empty">—</span>
    </template>
  </component>
</template>

<style scoped>
.pm-due-badge {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  margin: 0;
  padding: 1px 7px;
  height: 20px;
  border-radius: 999px;
  border: 1px solid transparent;
  font-family: var(--font-sans);
  font-size: 11px;
  font-weight: 500;
  line-height: 1;
  white-space: nowrap;
  vertical-align: middle;
  flex-shrink: 0;
  appearance: none;
  background: transparent;
  transition:
    background-color 120ms var(--ease-out-expo),
    border-color 120ms var(--ease-out-expo),
    color 120ms var(--ease-out-expo);
}

.pm-due-badge.is-compact {
  height: 18px;
  padding: 0 6px;
  font-size: 10.5px;
  gap: 3px;
}

.pm-due-badge.is-solid {
  font-weight: 600;
  box-shadow: 0 1px 2px rgb(185 28 28 / 0.16);
}

.pm-due-badge.is-muted {
  color: var(--text-muted);
}

.pm-due-badge.is-clickable {
  cursor: pointer;
}

.pm-due-badge.is-clickable:hover {
  border-color: var(--brand-primary);
  background: var(--brand-soft);
  color: var(--brand-primary);
}

.pm-due-badge.is-solid.is-clickable:hover {
  filter: brightness(0.95);
  color: #ffffff;
  background: #b91c1c;
  border-color: #991b1b;
}

.due-dot {
  width: 5px;
  height: 5px;
  border-radius: 50%;
  flex-shrink: 0;
}

.due-empty {
  color: var(--text-muted);
  opacity: 0.65;
  font-size: 12px;
}
</style>

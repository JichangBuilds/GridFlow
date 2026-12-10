<script setup lang="ts">
import { computed } from 'vue'
import type { AssetUrgency } from '@proj-manager/shared'
import { getUrgencyMeta } from './ui'

const props = defineProps<{
  state: AssetUrgency
  days: number | null
  date: string | null
  review?: boolean
}>()

const meta = computed(() => getUrgencyMeta(props.state, props.days, props.date, props.review))
</script>

<template>
  <div class="expiry-cell">
    <div v-if="date" class="expiry-date font-mono-code">{{ date }}</div>
    <span v-if="meta.isMuted" class="expiry-muted font-mono-code">{{ meta.label }}</span>
    <span
      v-else
      class="pm-pill expiry-pill font-mono-code"
      :class="{ 'is-solid': meta.isSolid }"
      :style="{
        color: meta.color,
        backgroundColor: meta.bg,
        borderColor: meta.border
      }"
    >
      <span class="pm-pill-dot" :style="{ background: meta.dot }" />
      <span>{{ meta.label }}</span>
    </span>
  </div>
</template>

<style scoped>
.expiry-cell {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 3px;
}

.expiry-date {
  font-size: 12px;
  color: var(--text-primary);
  line-height: 1.25;
}

.expiry-pill {
  padding: 1px 7px;
  font-size: 11.5px;
  line-height: 17px;
}

.expiry-pill.is-solid {
  font-weight: 600;
  box-shadow: 0 1px 2px rgb(185 28 28 / 0.18);
}

.expiry-muted {
  font-size: 11.5px;
  color: var(--text-muted);
}
</style>

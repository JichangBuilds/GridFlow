<script setup lang="ts">
import { nextTick, onBeforeUnmount, onMounted, ref } from 'vue'

const props = defineProps<{
  target: 'context' | 'actions'
}>()

const ready = ref(false)
let unmounted = false
const selector = props.target === 'context' ? '#pm-topbar-context' : '#pm-topbar-actions'

function tryMount() {
  if (unmounted || typeof document === 'undefined') return false
  if (document.querySelector(selector)) {
    ready.value = true
    return true
  }
  return false
}

onMounted(() => {
  if (!tryMount()) {
    void nextTick(() => {
      tryMount()
    })
  }
})

onBeforeUnmount(() => {
  unmounted = true
  ready.value = false
})
</script>

<template>
  <Teleport v-if="ready" :to="selector">
    <slot />
  </Teleport>
</template>

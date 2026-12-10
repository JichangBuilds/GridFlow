import { defineStore } from 'pinia'
import { ref } from 'vue'
import type { AssetSummary } from '@proj-manager/shared'
import { assetApi } from '@/api'

export const useAssetsStore = defineStore('assets', () => {
  const summary = ref<AssetSummary>()
  const revision = ref(0)
  let sequence = 0
  async function refreshSummary() {
    const request = ++sequence
    const data = await assetApi.summary()
    if (request === sequence) summary.value = data
  }
  async function changed() {
    revision.value++
    await refreshSummary()
  }
  return { summary, revision, refreshSummary, changed }
})

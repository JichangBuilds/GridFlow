import type {
  BailianCatalogInput,
  ModelConfigCreateInput,
  ModelConfigItemDTO,
  ModelConfigListDTO,
  ModelConfigTestInput,
  ModelConfigTestResultDTO,
  ModelConfigUpdateInput
} from '@proj-manager/shared'
import { apiClient } from './client'

const base = '/system/model'

export const modelApi = {
  async listConfigs() {
    return (await apiClient.get<ModelConfigListDTO>(`${base}/configs`)).data
  },
  async createConfig(input: ModelConfigCreateInput) {
    return (await apiClient.post<{ item: ModelConfigItemDTO }>(`${base}/configs`, input)).data.item
  },
  async updateConfig(id: number, input: ModelConfigUpdateInput) {
    return (await apiClient.patch<{ item: ModelConfigItemDTO }>(`${base}/configs/${id}`, input)).data.item
  },
  async setPrimaryConfig(id: number) {
    return (await apiClient.post<{ item: ModelConfigItemDTO }>(`${base}/configs/${id}/set-primary`)).data.item
  },
  async testConfigItem(id: number) {
    return (
      await apiClient.post<{ result: ModelConfigTestResultDTO; item: ModelConfigItemDTO }>(
        `${base}/configs/${id}/test`
      )
    ).data
  },
  async deleteConfig(id: number) {
    await apiClient.delete(`${base}/configs/${id}`)
  },
  async models(input: BailianCatalogInput, signal: AbortSignal) {
    return (
      await apiClient.post<{ models: string[] }>(`${base}/models`, input, { silentError: true, signal })
    ).data.models
  },
  async testDraft(input: ModelConfigTestInput) {
    return (await apiClient.post<ModelConfigTestResultDTO>(`${base}/test`, input, { silentError: true })).data
  }
}

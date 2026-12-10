import type {
  AliyunApiTestResultDTO,
  AliyunSyncSummaryDTO,
  AssetAuditDTO,
  AssetDomainAccountSummaryDTO,
  AssetDomainDTO,
  AssetImportResult,
  AssetKind,
  AssetPreview,
  AssetRows,
  AssetServerDTO,
  AssetServiceDTO,
  AssetSummary,
  DnsRecordDTO,
  DnsRecordProbeResultDTO,
  DomainNsCheckResultDTO,
  RedisHostDTO
} from '@proj-manager/shared'
import { assetPaths } from '@proj-manager/shared'
import { apiClient } from './client'

const endpoint = (kind: AssetKind) => '/assets/' + assetPaths[kind]
export const assetApi = {
  async summary() {
    return (await apiClient.get<AssetSummary>('/assets/summary')).data
  },
  async list<K extends AssetKind>(kind: K, params: Record<string, unknown> = {}) {
    return (await apiClient.get<{ items: AssetRows[K][] }>(endpoint(kind), { params })).data.items
  },
  async detail(id: number) {
    return (
      await apiClient.get<{ server: AssetServerDTO; services: AssetServiceDTO[] }>(
        endpoint('servers') + '/' + id + '/detail'
      )
    ).data
  },
  async save(kind: AssetKind, id: number | undefined, values: Record<string, unknown>) {
    if (id) return apiClient.patch(endpoint(kind) + '/' + id, values, { silentError: true })
    return apiClient.post(endpoint(kind), values, { silentError: true })
  },
  async remove(kind: AssetKind, id: number) {
    await apiClient.delete(endpoint(kind) + '/' + id)
  },
  async reveal(kind: AssetKind, id: number, field: string, action: 'VIEW' | 'COPY') {
    return (await apiClient.post<{ value: string }>(endpoint(kind) + '/' + id + '/reveal', { field, action }))
      .data.value
  },
  async completeReview(id: number, nextReviewDate?: string) {
    return apiClient.post(endpoint('miniPrograms') + '/' + id + '/complete-review', { nextReviewDate })
  },
  async redisMap() {
    return (await apiClient.get<{ hosts: RedisHostDTO[] }>('/assets/services/redis-map')).data.hosts
  },
  async preview(file: File) {
    const form = new FormData()
    form.append('file', file)
    return (await apiClient.post<AssetPreview>('/assets/excel/import/preview', form)).data
  },
  async commit(previewToken: string, conflictStrategy: 'skip' | 'overwrite') {
    return (
      await apiClient.post<AssetImportResult>(
        '/assets/excel/import/commit',
        { previewToken, conflictStrategy },
        { timeout: 90000 }
      )
    ).data
  },
  async download(mode: 'masked' | 'full') {
    const { data } = await apiClient.get<Blob>('/assets/excel/export', {
      params: { mode },
      responseType: 'blob'
    })
    const url = URL.createObjectURL(data)
    const link = document.createElement('a')
    link.href = url
    link.download = `资源台账-${mode === 'full' ? '完整备份' : '脱敏版'}.xlsx`
    link.click()
    setTimeout(() => URL.revokeObjectURL(url), 1000)
  },
  async audit(params: Record<string, unknown>) {
    return (await apiClient.get<{ total: number; items: AssetAuditDTO[] }>('/assets/audit-logs', { params }))
      .data
  },
  // Cloud account Aliyun OpenAPI
  async getAliyunPolicy() {
    return (await apiClient.get<{ policyJson: string }>('/assets/cloud-accounts/aliyun-policy')).data
      .policyJson
  },
  async saveCloudApiConfig(
    id: number,
    payload: {
      apiEnabled: boolean
      apiAccessKeyId?: string | null
      apiAccessKeySecret?: string | null
      clearApiKey?: boolean
      apiDnsReadOnly?: boolean
    }
  ) {
    return (
      await apiClient.patch(`/assets/cloud-accounts/${id}/api-config`, payload, { silentError: true })
    ).data
  },
  async testCloudApi(id: number, payload?: { accessKeyId?: string; accessKeySecret?: string }) {
    return (
      await apiClient.post<AliyunApiTestResultDTO>(`/assets/cloud-accounts/${id}/test-api`, payload ?? {}, {
        timeout: 25000,
        silentError: true
      })
    ).data
  },
  // Domains & DNS
  async listDomainAccounts() {
    return (
      await apiClient.get<{ items: AssetDomainAccountSummaryDTO[]; manualCount: number }>(
        '/assets/domains/accounts'
      )
    ).data
  },
  async listDomains(params: Record<string, unknown> = {}) {
    return (await apiClient.get<{ items: AssetDomainDTO[] }>('/assets/domains', { params })).data.items
  },
  async createDomain(payload: Record<string, unknown>) {
    return (await apiClient.post<{ id: number }>('/assets/domains', payload, { silentError: true })).data
  },
  async updateDomain(id: number, payload: Record<string, unknown>) {
    return (await apiClient.patch<{ id: number }>(`/assets/domains/${id}`, payload, { silentError: true })).data
  },
  async deleteDomain(id: number) {
    await apiClient.delete(`/assets/domains/${id}`)
  },
  async syncDomains(cloudAccountId?: number) {
    return (
      await apiClient.post<AliyunSyncSummaryDTO>(
        '/assets/domains/sync',
        cloudAccountId ? { cloudAccountId } : {},
        { timeout: 60000 }
      )
    ).data
  },
  async checkDomainNs(id: number, options: { silentError?: boolean } = {}) {
    return (
      await apiClient.post<DomainNsCheckResultDTO>(
        `/assets/domains/${id}/check-ns`,
        {},
        { timeout: 15000, silentError: options.silentError }
      )
    ).data
  },
  async probeDnsRecord(
    id: number,
    payload: { rr: string; type: string; value: string; priority?: number | null }
  ) {
    return (
      await apiClient.post<DnsRecordProbeResultDTO>(`/assets/domains/${id}/probe-record`, payload, {
        timeout: 15000
      })
    ).data
  },
  async listDnsRecords(id: number, params: Record<string, unknown> = {}) {
    return (
      await apiClient.get<{
        domain: AssetDomainDTO
        total: number
        page: number
        pageSize: number
        items: DnsRecordDTO[]
      }>(`/assets/domains/${id}/records`, { params, timeout: 25000, silentError: true })
    ).data
  },
  async createDnsRecord(id: number, payload: Record<string, unknown>) {
    return (
      await apiClient.post<{ recordId: string; remarkWarning?: string }>(
        `/assets/domains/${id}/records`,
        payload,
        { timeout: 25000, silentError: true }
      )
    ).data
  },
  async updateDnsRecord(id: number, recordId: string, payload: Record<string, unknown>) {
    return (
      await apiClient.patch<{ recordId: string; unchanged?: boolean; remarkWarning?: string }>(
        `/assets/domains/${id}/records/${encodeURIComponent(recordId)}`,
        payload,
        { timeout: 25000, silentError: true }
      )
    ).data
  },
  async setDnsRecordStatus(id: number, recordId: string, status: 'ENABLE' | 'DISABLE') {
    return (
      await apiClient.patch<{ recordId: string; status: 'ENABLE' | 'DISABLE' }>(
        `/assets/domains/${id}/records/${encodeURIComponent(recordId)}/status`,
        { status },
        { timeout: 25000 }
      )
    ).data
  },
  async deleteDnsRecord(id: number, recordId: string) {
    await apiClient.delete(`/assets/domains/${id}/records/${encodeURIComponent(recordId)}`, {
      timeout: 25000
    })
  }
}

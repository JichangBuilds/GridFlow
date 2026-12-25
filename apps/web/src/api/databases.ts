import type {
  AssetDatabaseDTO,
  DatabaseConnectionStringsDTO,
  DatabaseConnectionTestResultDTO,
  DatabaseQueryLogDTO,
  DatabaseQueryResultDTO,
  DatabaseSchemaInfoDTO,
  DatabaseServiceBindingInput,
  DatabaseSnippetDTO,
  DatabaseSnippetScope,
  DatabaseTableInfoDTO,
  DatabaseTableMetaDTO,
  DatabaseTablePreviewResultDTO
} from '@proj-manager/shared'
import { apiClient } from './client'

function triggerBlobDownload(blob: Blob, fallbackName: string, contentDisposition?: string) {
  let fileName = fallbackName
  if (contentDisposition) {
    const utf8Match = contentDisposition.match(/filename\*=UTF-8''([^;]+)/i)
    const plainMatch = contentDisposition.match(/filename="?([^";]+)"?/i)
    if (utf8Match?.[1]) {
      try {
        fileName = decodeURIComponent(utf8Match[1])
      } catch {
        fileName = utf8Match[1]
      }
    } else if (plainMatch?.[1]) {
      fileName = plainMatch[1]
    }
  }
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = fileName
  link.click()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}

export const databaseApi = {
  async list(params: Record<string, unknown> = {}) {
    return (await apiClient.get<{ items: AssetDatabaseDTO[] }>('/assets/databases', { params })).data.items
  },

  async detail(id: number) {
    return (await apiClient.get<{ database: AssetDatabaseDTO }>(`/assets/databases/${id}`)).data.database
  },

  async create(payload: Record<string, unknown>) {
    return (await apiClient.post<{ id: number }>('/assets/databases', payload, { silentError: true })).data
  },

  async update(id: number, payload: Record<string, unknown>) {
    return (await apiClient.patch<{ id: number }>(`/assets/databases/${id}`, payload, { silentError: true })).data
  },

  async syncServices(id: number, serviceBindings: DatabaseServiceBindingInput[]) {
    return (
      await apiClient.put<{ id: number; count: number }>(`/assets/databases/${id}/services`, {
        serviceBindings
      })
    ).data
  },

  async remove(id: number, force = false) {
    return (
      await apiClient.delete<{ id: number; name: string }>(`/assets/databases/${id}`, {
        params: force ? { force: 'true' } : undefined,
        silentError: !force
      })
    ).data
  },

  async reveal(id: number, field: 'password' | 'sshPassword', action: 'VIEW' | 'COPY') {
    return (
      await apiClient.post<{ value: string }>(`/assets/databases/${id}/reveal`, { field, action })
    ).data.value
  },

  async connectionStrings(id: number, includePassword = false) {
    return (
      await apiClient.post<DatabaseConnectionStringsDTO>(`/assets/databases/${id}/connection-strings`, {
        includePassword
      })
    ).data
  },

  async testConnection(id: number) {
    return (
      await apiClient.post<DatabaseConnectionTestResultDTO>(
        `/assets/databases/${id}/test`,
        {},
        { timeout: 25000, silentError: true }
      )
    ).data
  },

  async testDraft(payload: Record<string, unknown>) {
    return (
      await apiClient.post<DatabaseConnectionTestResultDTO>('/assets/databases/test-draft', payload, {
        timeout: 25000,
        silentError: true
      })
    ).data
  },

  async testBatch(ids?: number[]) {
    return (
      await apiClient.post<{
        total: number
        online: number
        failed: number
        results: Array<{ id: number; name: string; ok: boolean; latencyMs: number; message: string }>
      }>('/assets/databases/test-batch', ids && ids.length > 0 ? { ids } : {}, { timeout: 90000 })
    ).data
  },

  // SQL Console APIs
  async listSchemas(id: number) {
    return (
      await apiClient.get<{ items: DatabaseSchemaInfoDTO[] }>(`/assets/databases/${id}/schemas`, {
        timeout: 25000,
        silentError: true
      })
    ).data.items
  },

  async listTables(id: number, schema: string) {
    return (
      await apiClient.get<{ items: DatabaseTableInfoDTO[] }>(`/assets/databases/${id}/tables`, {
        params: { schema },
        timeout: 25000,
        silentError: true
      })
    ).data.items
  },

  async getTableMeta(id: number, schema: string, table: string) {
    return (
      await apiClient.get<{ meta: DatabaseTableMetaDTO }>(
        `/assets/databases/${id}/tables/${encodeURIComponent(table)}/meta`,
        {
          params: { schema },
          timeout: 25000,
          silentError: true
        }
      )
    ).data.meta
  },

  async previewTable(
    id: number,
    table: string,
    params: {
      schema: string
      page?: number
      pageSize?: number
      orderBy?: string | null
      orderDir?: 'ASC' | 'DESC'
      filterColumn?: string | null
      filterOp?: 'CONTAINS' | 'EQUALS' | 'IS_NULL' | 'NOT_NULL'
      filterValue?: string
    }
  ) {
    return (
      await apiClient.get<DatabaseTablePreviewResultDTO>(
        `/assets/databases/${id}/tables/${encodeURIComponent(table)}/preview`,
        {
          params,
          timeout: 30000,
          silentError: true
        }
      )
    ).data
  },

  async executeQuery(
    id: number,
    payload: {
      schema?: string | null
      sql: string
      maxRows?: number
      timeoutSec?: number
      confirmed?: boolean
      confirmDatabaseName?: string
    },
    signal?: AbortSignal
  ) {
    return (
      await apiClient.post<DatabaseQueryResultDTO>(`/assets/databases/${id}/query`, payload, {
        timeout: 70000,
        silentError: true,
        signal
      })
    ).data
  },

  async cancelQuery(id: number, queryId: string) {
    return (
      await apiClient.post<{ cancelled: boolean; message: string }>(
        `/assets/databases/${id}/query/${encodeURIComponent(queryId)}/cancel`,
        {},
        { silentError: true }
      )
    ).data
  },

  async explainQuery(id: number, payload: { schema?: string | null; sql: string }) {
    return (
      await apiClient.post<DatabaseQueryResultDTO>(`/assets/databases/${id}/explain`, payload, {
        timeout: 30000,
        silentError: true
      })
    ).data
  },

  async exportQuery(
    id: number,
    payload: {
      schema?: string | null
      sql: string
      format: 'csv' | 'xlsx' | 'json'
      maxRows?: number
      fileName?: string
    }
  ) {
    const res = await apiClient.post<Blob>(`/assets/databases/${id}/export`, payload, {
      responseType: 'blob',
      timeout: 70000
    })
    triggerBlobDownload(
      res.data,
      `${payload.fileName || 'query-result'}.${payload.format}`,
      res.headers['content-disposition'] as string | undefined
    )
  },

  async exportDataDict(
    id: number,
    payload: { schema: string; tables?: string[]; format: 'markdown' | 'xlsx' }
  ) {
    const res = await apiClient.post<Blob>(`/assets/databases/${id}/dict/export`, payload, {
      responseType: 'blob',
      timeout: 90000
    })
    const ext = payload.format === 'markdown' ? 'md' : 'xlsx'
    triggerBlobDownload(
      res.data,
      `${payload.schema}-数据字典.${ext}`,
      res.headers['content-disposition'] as string | undefined
    )
  },

  async listHistory(id: number, params: { scope?: 'MINE' | 'ALL'; page?: number; pageSize?: number } = {}) {
    return (
      await apiClient.get<{ total: number; canViewAll: boolean; items: DatabaseQueryLogDTO[] }>(
        `/assets/databases/${id}/history`,
        { params }
      )
    ).data
  },

  async listSnippets(params: { databaseId?: number; projectId?: number; scope?: DatabaseSnippetScope; keyword?: string } = {}) {
    return (
      await apiClient.get<{ items: DatabaseSnippetDTO[] }>('/assets/databases/snippets', { params })
    ).data.items
  },

  async createSnippet(payload: {
    title: string
    databaseId?: number | null
    projectId?: number | null
    sqlText: string
    scope: DatabaseSnippetScope
    remark?: string | null
  }) {
    return (
      await apiClient.post<{ snippet: DatabaseSnippetDTO }>('/assets/databases/snippets', payload)
    ).data.snippet
  },

  async updateSnippet(
    snippetId: number,
    payload: Partial<{
      title: string
      databaseId: number | null
      projectId: number | null
      sqlText: string
      scope: DatabaseSnippetScope
      remark: string | null
    }>
  ) {
    return (
      await apiClient.patch<{ snippet: DatabaseSnippetDTO }>(`/assets/databases/snippets/${snippetId}`, payload)
    ).data.snippet
  },

  async deleteSnippet(snippetId: number) {
    await apiClient.delete(`/assets/databases/snippets/${snippetId}`)
  }
}

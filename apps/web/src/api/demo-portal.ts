import type {
  DemoCompanyProfileDTO,
  DemoCredentialTestPayload,
  DemoCredentialTestResultDTO,
  DemoHealthStatusDTO,
  DemoPortalBootstrapDTO,
  DemoPortalProductDocDTO,
  DemoPortalProductDocInput,
  DemoPortalProductDTO,
  DemoPortalProductUpsertPayload,
  DemoPortalSecurityUpdatePayload,
  DemoUploadedProductDocDTO,
  PublicDemoPortalResponse
} from '@proj-manager/shared'
import { apiClient } from './client'

/** 公开演示门户请求（独立于 apiClient，避免 401 触发工作台登录跳转，且显式携带 Cookie） */
async function publicRequest<T>(url: string, init: RequestInit = {}): Promise<T> {
  const headers = new Headers(init.headers || {})
  if (init.body && !(init.body instanceof FormData) && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json')
  }
  const res = await fetch(url, {
    ...init,
    headers,
    credentials: 'include'
  })
  const data = (await res.json().catch(() => ({}))) as { message?: string; error?: string }
  if (!res.ok) {
    throw new Error(data.message || data.error || `请求失败 (${res.status})`)
  }
  return data as T
}

export const publicDemoPortalApi = {
  getPortal: (options?: { refresh?: boolean }) =>
    publicRequest<PublicDemoPortalResponse>(
      options?.refresh ? '/api/public/demo/portal?refresh=1' : '/api/public/demo/portal'
    ),
  unlock: (code: string) =>
    publicRequest<{ ok: boolean; unlocked: boolean }>('/api/public/demo/unlock', {
      method: 'POST',
      body: JSON.stringify({ code })
    }),
  lock: () =>
    publicRequest<{ ok: boolean; unlocked: boolean }>('/api/public/demo/lock', {
      method: 'POST'
    })
}

export const demoPortalApi = {
  bootstrap: () =>
    apiClient.get<DemoPortalBootstrapDTO>('/demo-portal/bootstrap').then((r) => r.data),

  createProduct: (payload: DemoPortalProductUpsertPayload & { code: string }) =>
    apiClient
      .post<{ item: DemoPortalProductDTO }>('/demo-portal/products', payload)
      .then((r) => r.data),

  updateProduct: (code: string, payload: DemoPortalProductUpsertPayload) =>
    apiClient
      .put<{ ok: boolean; item: DemoPortalProductDTO }>(
        `/demo-portal/products/${encodeURIComponent(code)}`,
        payload
      )
      .then((r) => r.data),

  deleteProduct: (code: string) =>
    apiClient
      .delete<{ ok: boolean }>(`/demo-portal/products/${encodeURIComponent(code)}`)
      .then((r) => r.data),

  updateCompany: (payload: DemoCompanyProfileDTO) =>
    apiClient
      .put<{ ok: boolean; company: DemoCompanyProfileDTO }>('/demo-portal/company', payload)
      .then((r) => r.data),

  updateSecurity: (payload: DemoPortalSecurityUpdatePayload) =>
    apiClient
      .put<{ ok: boolean; changed: string[] }>('/demo-portal/security', payload)
      .then((r) => r.data),

  uploadAsset: (file: File) => {
    const fd = new FormData()
    fd.append('file', file)
    return apiClient
      .post<{ ok: boolean; url: string; filename: string; size: number; contentType: string }>(
        '/demo-portal/upload',
        fd,
        { timeout: 120_000 }
      )
      .then((r) => r.data)
  },

  uploadProductDoc: (file: File, onProgress?: (percent: number) => void) => {
    const fd = new FormData()
    fd.append('file', file)
    return apiClient
      .post<DemoUploadedProductDocDTO>('/demo-portal/upload-doc', fd, {
        timeout: 300_000,
        onUploadProgress: (evt) => {
          if (!onProgress || !evt.total) return
          const pct = Math.min(99, Math.max(1, Math.round((evt.loaded / evt.total) * 100)))
          onProgress(pct)
        }
      })
      .then((r) => {
        onProgress?.(100)
        return r.data
      })
  },

  updateProductDocuments: (code: string, documents: DemoPortalProductDocInput[]) =>
    apiClient
      .put<{ ok: boolean; documents: DemoPortalProductDocDTO[] }>(
        `/demo-portal/products/${encodeURIComponent(code)}/documents`,
        { documents }
      )
      .then((r) => r.data),

  fetchAdminDocBlob: async (
    doc: {
      id?: number
      obsConfigId?: number | null
      obsKey: string
      title: string
      fileExt: string
    },
    preview = false
  ): Promise<{ blob: Blob; filename: string }> => {
    const url = doc.id
      ? `/demo-portal/docs/${doc.id}/download${preview ? '?preview=1' : ''}`
      : `/demo-portal/docs/preview-temp`
    const params = doc.id
      ? undefined
      : {
          obsConfigId: doc.obsConfigId ?? undefined,
          obsKey: doc.obsKey,
          title: doc.title || '产品资料',
          fileExt: doc.fileExt,
          preview: preview ? '1' : '0'
        }
    const res = await apiClient.get<Blob>(url, {
      params,
      responseType: 'blob',
      timeout: 180_000
    })
    const ext = (doc.fileExt || '').trim().toLowerCase()
    const cleanTitle = (doc.title || '产品资料').trim() || '产品资料'
    const filename =
      ext && !cleanTitle.toLowerCase().endsWith(`.${ext}`) ? `${cleanTitle}.${ext}` : cleanTitle
    return { blob: res.data, filename }
  },

  runHealthCheck: () =>
    apiClient
      .post<{ ok: boolean; snapshot: Record<string, DemoHealthStatusDTO> }>(
        '/demo-portal/health/run',
        {}
      )
      .then((r) => r.data),

  testWebhook: (webhookUrl?: string) =>
    apiClient
      .post<{ ok: boolean }>('/demo-portal/webhook/test', { webhookUrl })
      .then((r) => r.data),

  testCredentialSync: (payload: DemoCredentialTestPayload) =>
    apiClient
      .post<DemoCredentialTestResultDTO>('/demo-portal/credential/test', payload)
      .then((r) => r.data)
}

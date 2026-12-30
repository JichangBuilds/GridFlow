import { getAttachmentKindMeta, type AttachmentKindMeta } from './storage.js'

/** 产品演示门户（公开展示与后台配置共用类型） */

export type DemoPortalTheme = 'light' | 'tint'
export type DemoCredentialMode = 'STATIC' | 'REMOTE_API'

export const DEMO_DOC_UPLOAD_DEFAULT_MAX_MB = 100
export const DEMO_DOC_UPLOAD_MIN_MAX_MB = 1
export const DEMO_DOC_UPLOAD_MAX_MAX_MB = 500
export const DEMO_PRODUCT_DOCS_MAX_COUNT = 50

export const ALLOWED_DEMO_DOC_EXTS = [
  'ppt',
  'pptx',
  'pdf',
  'doc',
  'docx',
  'xls',
  'xlsx',
  'csv',
  'md',
  'markdown',
  'txt',
  'zip',
  'png',
  'jpg',
  'jpeg',
  'webp',
  'gif',
  'bmp'
] as const

export type AllowedDemoDocExt = (typeof ALLOWED_DEMO_DOC_EXTS)[number]

export const ALLOWED_DEMO_DOC_EXT_SET: ReadonlySet<string> = new Set(ALLOWED_DEMO_DOC_EXTS)

export const DEMO_DOC_IMAGE_EXTS = ['png', 'jpg', 'jpeg', 'webp', 'gif', 'bmp'] as const
export const DEMO_DOC_IMAGE_EXT_SET: ReadonlySet<string> = new Set(DEMO_DOC_IMAGE_EXTS)

export const DEMO_DOC_ACCEPT_ATTR = ALLOWED_DEMO_DOC_EXTS.map((ext) => `.${ext}`).join(',')

export function isAllowedDemoDocExt(ext: string | null | undefined): ext is AllowedDemoDocExt {
  return Boolean(ext && ALLOWED_DEMO_DOC_EXT_SET.has(ext.toLowerCase()))
}

export function isDemoDocImageExt(ext: string | null | undefined): boolean {
  return Boolean(ext && DEMO_DOC_IMAGE_EXT_SET.has(ext.toLowerCase()))
}

export function isDemoDocPreviewableExt(ext: string | null | undefined): boolean {
  const normalized = (ext || '').toLowerCase()
  return normalized === 'pdf' || DEMO_DOC_IMAGE_EXT_SET.has(normalized)
}

export interface DemoDocKindMeta {
  kind: AttachmentKindMeta['kind'] | 'image'
  badge: string
  label: string
  color: string
  bgColor: string
  borderColor: string
  previewable: boolean
}

export function getDemoDocKindMeta(extRaw: string | null | undefined): DemoDocKindMeta {
  const ext = (extRaw || '').toLowerCase()
  if (DEMO_DOC_IMAGE_EXT_SET.has(ext)) {
    return {
      kind: 'image',
      badge: ext === 'jpeg' ? 'JPG' : ext.toUpperCase(),
      label: '图片文件',
      color: '#0f766e',
      bgColor: '#f0fdfa',
      borderColor: '#99f6e4',
      previewable: true
    }
  }
  const base = getAttachmentKindMeta(ext)
  return {
    kind: base.kind,
    badge: base.badge,
    label: base.label,
    color: base.color,
    bgColor: base.bgColor,
    borderColor: base.borderColor,
    previewable: ext === 'pdf'
  }
}

export interface DemoPortalProductDocDTO {
  id: number
  productId: number
  title: string
  fileName: string
  fileExt: string
  fileSize: number
  contentType: string
  obsConfigId: number | null
  obsKey: string
  sortOrder: number
  downloadUrl: string
  previewUrl: string | null
  createdAt: string
  updatedAt: string
}

export interface DemoPortalProductDocInput {
  id?: number
  title: string
  fileName: string
  fileExt: string
  fileSize: number
  contentType: string
  obsConfigId?: number | null
  obsKey: string
  sortOrder?: number
}

export interface DemoUploadedProductDocDTO {
  ok: true
  fileName: string
  fileExt: string
  fileSize: number
  contentType: string
  obsConfigId: number
  obsKey: string
  suggestedTitle: string
}

export interface PublicDemoProductDocDTO {
  id: number
  title: string
  fileExt: string
  fileSize: number
  downloadUrl: string
  previewUrl: string | null
  updatedAt: string
}

export interface DemoValuePoint {
  head: string
  sub: string
}

export interface DemoSubLink {
  label: string
  url: string
}

export interface DemoCompanyMetric {
  value: string
  suffix?: string
  label: string
}

export interface DemoCompanyProfileDTO {
  name: string
  bio: string
  qualifications: string[]
  metrics: DemoCompanyMetric[]
  clients: string
  address: string
  hotline: string
  helpUrl: string
  brochureUrl: string
}

export interface DemoHealthStatusDTO {
  code: string
  targetUrl: string
  httpStatus: number
  latencyMs: number
  isHealthy: boolean
  errorMsg: string
  checkedAt: string
}

export interface PublicDemoProductDTO {
  code: string
  theme: DemoPortalTheme
  indexLabel: string
  audience: string
  productName: string
  thesis: string
  valuePoints: DemoValuePoint[]
  pcUrl: string
  pcEntryUrl: string
  subLinks: DemoSubLink[]
  tenantName: string
  miniappName: string
  miniappDesc: string
  miniappQrUrl: string
  health: DemoHealthStatusDTO | null
  credentialMode: DemoCredentialMode
  credentialsConfigured: boolean
  /** 始终返回文档总数；未解锁时用于展示口令保护提示 */
  documentCount: number
  /** 仅通过内部口令解锁后下发，未解锁不下发文档名称与下载链接 */
  documents?: PublicDemoProductDocDTO[]
  /** 仅通过内部口令解锁后下发 */
  demoUsername?: string
  /** 仅通过内部口令解锁后下发 */
  demoPassword?: string
  /** 动态同步模式且已解锁后下发 */
  passwordVersion?: number
  lastResetTime?: string
  nextResetTime?: string
  credentialSyncedAt?: string
  credentialError?: string
}

export interface PublicDemoPortalResponse {
  unlocked: boolean
  company: DemoCompanyProfileDTO
  products: PublicDemoProductDTO[]
}

export interface DemoPortalProductDTO {
  id: number
  code: string
  theme: DemoPortalTheme
  indexLabel: string
  audience: string
  productName: string
  thesis: string
  valuePoints: DemoValuePoint[]
  pcUrl: string
  pcEntryUrl: string
  subLinks: DemoSubLink[]
  tenantName: string
  demoUsername: string
  hasPassword: boolean
  credentialMode: DemoCredentialMode
  credentialApiUrl: string
  hasCredentialAuthCode: boolean
  credentialCacheTtlSec: number
  miniappName: string
  miniappDesc: string
  miniappQrUrl: string
  documents: DemoPortalProductDocDTO[]
  sortOrder: number
  isEnabled: boolean
  createdAt: string
  updatedAt: string
}

export interface DemoHealthLogDTO {
  id: number
  productCode: string
  targetUrl: string
  httpStatus: number
  latencyMs: number
  isHealthy: boolean
  errorMsg: string
  checkedAt: string
}

export interface DemoAuditLogDTO {
  id: number
  action: string
  clientIp: string
  userAgent: string
  detail: string
  createdAt: string
}

export interface DemoPortalBootstrapDTO {
  products: DemoPortalProductDTO[]
  company: DemoCompanyProfileDTO
  security: {
    hasAccessCode: boolean
    alertWebhookUrl: string
    docUploadMaxMb: number
  }
  healthSnapshot: Record<string, DemoHealthStatusDTO>
  healthLogs: DemoHealthLogDTO[]
  auditLogs: DemoAuditLogDTO[]
}

export interface DemoPortalProductUpsertPayload {
  code?: string
  theme?: DemoPortalTheme
  indexLabel?: string
  audience?: string
  productName: string
  thesis?: string
  valuePoints?: DemoValuePoint[]
  pcUrl: string
  pcEntryUrl?: string
  subLinks?: DemoSubLink[]
  tenantName?: string
  demoUsername?: string
  demoPassword?: string
  clearPassword?: boolean
  credentialMode?: DemoCredentialMode
  credentialApiUrl?: string
  credentialAuthCode?: string
  clearCredentialAuthCode?: boolean
  credentialCacheTtlSec?: number
  miniappName?: string
  miniappDesc?: string
  miniappQrUrl?: string
  documents?: DemoPortalProductDocInput[]
  sortOrder?: number
  isEnabled?: boolean
}

export interface DemoPortalProductDocsUpdatePayload {
  documents: DemoPortalProductDocInput[]
}

export interface DemoPortalSecurityUpdatePayload {
  newAccessCode?: string
  alertWebhookUrl?: string
  docUploadMaxMb?: number
}

export interface DemoCredentialTestPayload {
  productCode?: string
  credentialApiUrl: string
  credentialAuthCode?: string
}

export interface DemoCredentialTestResultDTO {
  ok: true
  tenantId: number | null
  tenantName: string
  username: string
  nickname: string
  passwordMasked: string
  passwordVersion: number | null
  lastResetTime: string
  nextResetTime: string
  latencyMs: number
}

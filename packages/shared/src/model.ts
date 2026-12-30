export const BAILIAN_REGIONS = ['cn-beijing', 'ap-southeast-1', 'us-east-1', 'ap-northeast-1'] as const
export type BailianRegion = (typeof BAILIAN_REGIONS)[number]
export const BAILIAN_REGION_NAMES: Record<BailianRegion, string> = {
  'cn-beijing': '华北 2（北京）',
  'ap-southeast-1': '新加坡',
  'us-east-1': '美国（弗吉尼亚）',
  'ap-northeast-1': '日本（东京）'
}

export type ModelProvider = 'bailian' | 'environment'

export const MODEL_PROVIDER_NAMES: Record<ModelProvider, string> = {
  bailian: '阿里云百炼（DashScope）',
  environment: '服务端环境变量'
}

export interface ModelConfigItemDTO {
  id: number
  name: string
  provider: ModelProvider
  enabled: boolean
  isPrimary: boolean
  region: BailianRegion
  workspace: string
  model: string
  baseUrl: string
  hasKey: boolean
  lastTestAt: string | null
  lastTestOk: boolean | null
  lastTestMessage: string | null
  remark: string | null
  createdAt: string
  updatedAt: string
}

export interface ModelConfigListDTO {
  items: ModelConfigItemDTO[]
  environmentModel: string
}

export interface ModelConfigCreateInput {
  name: string
  provider: ModelProvider
  enabled: boolean
  isPrimary?: boolean
  region: BailianRegion
  workspace: string
  model: string
  apiKey?: string
  remark?: string | null
}

export interface ModelConfigUpdateInput {
  name?: string
  provider?: ModelProvider
  enabled?: boolean
  isPrimary?: boolean
  region?: BailianRegion
  workspace?: string
  model?: string
  apiKey?: string
  clearKey?: boolean
  remark?: string | null
}

export interface ModelConfigTestInput {
  configId?: number
  provider: ModelProvider
  region: BailianRegion
  workspace: string
  model: string
  apiKey?: string
  clearKey?: boolean
}

export interface ModelConfigTestResultDTO {
  ok: boolean
  elapsedMs?: number
  message: string
}

export interface BailianCatalogInput {
  configId?: number
  region: BailianRegion
  workspace: string
  apiKey?: string
}

export function isBailianWorkspace(value: string) {
  return value.length <= 63 && /^(?!sk-)(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)?$/.test(value)
}

export function bailianBaseUrl(region: BailianRegion, workspace: string) {
  if (!isBailianWorkspace(workspace)) return ''
  if (workspace) return 'https://' + workspace + '.' + region + '.maas.aliyuncs.com/compatible-mode/v1'
  if (region === 'cn-beijing') return 'https://dashscope.aliyuncs.com/compatible-mode/v1'
  if (region === 'ap-southeast-1') return 'https://dashscope-intl.aliyuncs.com/compatible-mode/v1'
  return ''
}

// 只提取控制台 OpenAI 地址的地域和空间，实际请求地址始终由服务端重新构造。
export function parseBailianBaseUrl(value: string) {
  const url = value.trim().replace(/\/$/, '')
  if (!url.startsWith('https://')) return
  const workspace = url.slice('https://'.length).split('.')[0]
  for (const region of BAILIAN_REGIONS) {
    if (url === bailianBaseUrl(region, '')) return { region, workspace: '' }
    if (url === bailianBaseUrl(region, workspace)) return { region, workspace }
  }
}

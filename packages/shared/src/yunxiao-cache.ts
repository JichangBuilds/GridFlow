import type { YunxiaoPipelineDTO, YunxiaoPipelineRunSummaryDTO } from './index.js'

/** 云效代理接口的缓存与同步状态元信息（供前端 SWR 展示与无感校验使用） */
export interface YunxiaoCacheMetaDTO {
  /** 本次响应是否命中服务端缓存 */
  hit: boolean
  /** 是否已超过新鲜期（服务端已异步触发后台回源刷新，前端可跟进一次无感同步） */
  stale: boolean
  /** 本份数据与云效完成同步的毫秒时间戳 */
  syncedAt: number
  /** 数据内容指纹，用于检测云效外部是否发生变动 */
  fingerprint: string
}

export type YunxiaoRecentWindowDays = 1 | 7 | 30

export interface YunxiaoRecentPipelinesResponseDTO {
  items: YunxiaoPipelineDTO[]
  total: number
  page: number
  perPage: number
  /** 请求的时间窗口（天） */
  windowDays: YunxiaoRecentWindowDays
  /** 实际生效的时间窗口（如近 7 天无记录自动放宽至 30 天） */
  actualWindowDays: YunxiaoRecentWindowDays
  /** 是否触发了空结果自动放宽时间窗 */
  fallbackApplied: boolean
  /** 窗口内活跃流水线数量是否超过扫描保护上限 */
  truncated: boolean
  /** 当前运行中/等待中的流水线数量 */
  runningCount: number
  cache: YunxiaoCacheMetaDTO
}

export interface YunxiaoPipelinesByIdsResponseDTO {
  items: YunxiaoPipelineDTO[]
  total: number
  page: number
  perPage: number
  /** 已置顶但当前账号不再可见或已被删除的流水线 ID */
  missingIds: string[]
  cache: YunxiaoCacheMetaDTO
}

export interface YunxiaoLatestRunsResponseDTO {
  items: Record<string, YunxiaoPipelineRunSummaryDTO | null>
  syncedAt: number
}

import type {
  AssetDomainSource,
  AssetEnv,
  AssetPageKind,
  AssetPanelType,
  AssetServerStatus,
  AssetUrgency
} from '@proj-manager/shared'

export interface PillPalette {
  label: string
  color: string
  bg: string
  border: string
  dot: string
}

export const ASSET_VIEW_META: Record<
  AssetPageKind,
  { title: string; subtitle: string; createLabel: string; searchPlaceholder: string }
> = {
  servers: {
    title: '服务器与面板',
    subtitle: '集中维护云主机 IP、到期续费状态、SSH 凭据与 1Panel / 宝塔运维面板入口',
    createLabel: '新增服务器',
    searchPlaceholder: '搜索服务器名称、IP、用途...'
  },
  services: {
    title: '服务与端口',
    subtitle: '管理各环境后端服务端口分配与 Redis 数据库槽位，防端口冲突与库号碰撞',
    createLabel: '新增服务',
    searchPlaceholder: '搜索服务名、所属模块、IP 或端口...'
  },
  miniPrograms: {
    title: '微信小程序',
    subtitle: '跟踪各客户小程序 AppID、加密 AppSecret 及年审到期倒计时提醒',
    createLabel: '新增小程序',
    searchPlaceholder: '搜索客户名称、小程序名、AppID、管理员...'
  },
  domains: {
    title: '域名与解析',
    subtitle: '聚合多阿里云主体域名台账、到期倒计时与实时云解析 DNS 管理，支持公网 NS 归属校验与生效探活',
    createLabel: '手工登记域名',
    searchPlaceholder: '搜索域名、所属主体、备注...'
  },
  databases: {
    title: '数据库管理',
    subtitle: '加密托管数据库连接信息与 SSH 隧道、双向关联后端服务，提供受控只读/读写 SQL 查询工作台',
    createLabel: '新增数据库',
    searchPlaceholder: '搜索连接名、主机地址、库名、账号或关联服务...'
  },
  cloudAccounts: {
    title: '云账号',
    subtitle: '仅管理员可见 · 集中保管各云厂商主账号与子账号控制台入口、登录凭据及阿里云 OpenAPI 配置',
    createLabel: '新增云账号',
    searchPlaceholder: '搜索实名主体、登录账号、联系方式...'
  }
}

export const DOMAIN_SOURCE_META: Record<AssetDomainSource, PillPalette> = {
  BOTH: {
    label: '注册 + 解析',
    color: '#15803d',
    bg: '#f0fdf4',
    border: '#bbf7d0',
    dot: '#16a34a'
  },
  ALIDNS_ONLY: {
    label: '仅解析托管',
    color: '#1d4ed8',
    bg: '#eff6ff',
    border: '#bfdbfe',
    dot: '#2563eb'
  },
  DOMAIN_ONLY: {
    label: '仅注册域名',
    color: '#b45309',
    bg: '#fffbeb',
    border: '#fde68a',
    dot: '#d97706'
  },
  MANUAL: {
    label: '手工登记',
    color: '#475569',
    bg: '#f8fafc',
    border: '#cbd5e1',
    dot: '#64748b'
  }
}

export const DNS_TYPE_META: Record<string, PillPalette> = {
  A: { label: 'A', color: '#1d4ed8', bg: '#eff6ff', border: '#bfdbfe', dot: '#2563eb' },
  CNAME: { label: 'CNAME', color: '#6d28d9', bg: '#f5f3ff', border: '#ddd6fe', dot: '#7c3aed' },
  TXT: { label: 'TXT', color: '#0f766e', bg: '#f0fdfa', border: '#99f6e4', dot: '#0d9488' },
  MX: { label: 'MX', color: '#c2410c', bg: '#fff7ed', border: '#fed7aa', dot: '#ea580c' },
  AAAA: { label: 'AAAA', color: '#4338ca', bg: '#eef2ff', border: '#c7d2fe', dot: '#4f46e5' },
  NS: { label: 'NS', color: '#0369a1', bg: '#f0f9ff', border: '#bae6fd', dot: '#0284c7' },
  SRV: { label: 'SRV', color: '#a16207', bg: '#fefce8', border: '#fef08a', dot: '#ca8a04' },
  CAA: { label: 'CAA', color: '#be123c', bg: '#fff1f2', border: '#fecdd3', dot: '#e11d48' },
  REDIRECT_URL: { label: '显性URL', color: '#b45309', bg: '#fffbeb', border: '#fde68a', dot: '#d97706' },
  FORWARD_URL: { label: '隐性URL', color: '#b45309', bg: '#fffbeb', border: '#fde68a', dot: '#d97706' }
}

const SUBJECT_PALETTES: Array<Omit<PillPalette, 'label'>> = [
  { color: '#1d4ed8', bg: '#eff6ff', border: '#bfdbfe', dot: '#2563eb' },
  { color: '#0f766e', bg: '#f0fdfa', border: '#99f6e4', dot: '#0d9488' },
  { color: '#6d28d9', bg: '#f5f3ff', border: '#ddd6fe', dot: '#7c3aed' },
  { color: '#c2410c', bg: '#fff7ed', border: '#fed7aa', dot: '#ea580c' },
  { color: '#be123c', bg: '#fff1f2', border: '#fecdd3', dot: '#e11d48' },
  { color: '#0369a1', bg: '#f0f9ff', border: '#bae6fd', dot: '#0284c7' }
]

export function getSubjectPalette(accountId: number | null | undefined, label = '手工登记'): PillPalette {
  if (!accountId) {
    return { label, color: '#475569', bg: '#f8fafc', border: '#cbd5e1', dot: '#94a3b8' }
  }
  const palette = SUBJECT_PALETTES[Math.abs(accountId) % SUBJECT_PALETTES.length]
  return { label, ...palette }
}

export function getDnsTypeMeta(type: string): PillPalette {
  const key = type.toUpperCase()
  return (
    DNS_TYPE_META[key] ?? {
      label: key,
      color: '#475569',
      bg: '#f8fafc',
      border: '#cbd5e1',
      dot: '#64748b'
    }
  )
}

export const ENV_META: Record<AssetEnv, PillPalette> = {
  PROD: {
    label: '生产',
    color: '#b91c1c',
    bg: '#fef2f2',
    border: '#fecaca',
    dot: '#dc2626'
  },
  STAGING: {
    label: '预发布',
    color: '#b45309',
    bg: '#fffbeb',
    border: '#fde68a',
    dot: '#d97706'
  },
  TEST: {
    label: '测试',
    color: '#1d4ed8',
    bg: '#eff6ff',
    border: '#bfdbfe',
    dot: '#2563eb'
  },
  GRAY: {
    label: '灰度',
    color: '#6d28d9',
    bg: '#f5f3ff',
    border: '#ddd6fe',
    dot: '#7c3aed'
  }
}

export const SERVER_STATUS_META: Record<AssetServerStatus, PillPalette> = {
  ACTIVE: {
    label: '运行中',
    color: '#15803d',
    bg: '#f0fdf4',
    border: '#bbf7d0',
    dot: '#16a34a'
  },
  DEPRECATED: {
    label: '已废弃',
    color: '#64748b',
    bg: '#f1f5f9',
    border: '#cbd5e1',
    dot: '#94a3b8'
  }
}

export const PANEL_META: Record<AssetPanelType, PillPalette> = {
  ONE_PANEL: {
    label: '1Panel',
    color: '#1d4ed8',
    bg: '#eff6ff',
    border: '#bfdbfe',
    dot: '#2563eb'
  },
  BT: {
    label: '宝塔',
    color: '#0f766e',
    bg: '#f0fdfa',
    border: '#99f6e4',
    dot: '#0d9488'
  },
  NONE: {
    label: '无面板',
    color: '#64748b',
    bg: '#f8fafc',
    border: '#e2e8f0',
    dot: '#94a3b8'
  }
}

export function getProviderMeta(provider: string): PillPalette {
  const p = provider.trim()
  if (p.includes('华为')) {
    return {
      label: p,
      color: '#be123c',
      bg: '#fff1f2',
      border: '#fecdd3',
      dot: '#e11d48'
    }
  }
  if (p.includes('阿里')) {
    return {
      label: p,
      color: '#c2410c',
      bg: '#fff7ed',
      border: '#fed7aa',
      dot: '#ea580c'
    }
  }
  if (p.includes('腾讯')) {
    return {
      label: p,
      color: '#0369a1',
      bg: '#f0f9ff',
      border: '#bae6fd',
      dot: '#0284c7'
    }
  }
  return {
    label: p || '其他',
    color: '#475569',
    bg: '#f8fafc',
    border: '#cbd5e1',
    dot: '#64748b'
  }
}

export function getUrgencyMeta(
  state: AssetUrgency,
  days: number | null,
  date: string | null,
  review = false
): PillPalette & { isMuted?: boolean; isSolid?: boolean } {
  if (state === 'NONE') {
    return {
      label: date ? '无需预警' : '未设置',
      color: '#64748b',
      bg: '#f8fafc',
      border: '#e2e8f0',
      dot: '#94a3b8',
      isMuted: true
    }
  }
  if (state === 'EXPIRED') {
    const abs = Math.abs(days ?? 0)
    return {
      label: `${review ? '已逾期' : '已过期'} ${abs} 天`,
      color: '#ffffff',
      bg: '#dc2626',
      border: '#b91c1c',
      dot: '#fecaca',
      isSolid: true
    }
  }
  if (state === 'URGENT') {
    return {
      label: days === 0 ? '今日到期' : `剩 ${days} 天`,
      color: '#b91c1c',
      bg: '#fef2f2',
      border: '#fecaca',
      dot: '#dc2626'
    }
  }
  if (state === 'WARNING' || state === 'EXPIRING') {
    return {
      label: days === 0 ? '今日到期' : `剩 ${days} 天`,
      color: '#b45309',
      bg: '#fffbeb',
      border: '#fde68a',
      dot: '#d97706'
    }
  }
  return {
    label: days != null ? `剩 ${days} 天` : '正常',
    color: '#64748b',
    bg: 'transparent',
    border: 'transparent',
    dot: '#94a3b8',
    isMuted: true
  }
}

export const AUDIT_TARGET_LABELS: Record<string, string> = {
  SERVER: '服务器与面板',
  SERVICE: '服务与端口',
  DATABASE: '数据库管理',
  MINI_PROGRAM: '微信小程序',
  CLOUD_ACCOUNT: '云账号',
  DOMAIN: '域名台账',
  DNS_RECORD: '域名解析',
  LEDGER: '台账全局'
}

export const AUDIT_ACTION_META: Record<string, PillPalette & { sensitive?: boolean }> = {
  CREATE: {
    label: '新增资产',
    color: '#15803d',
    bg: '#f0fdf4',
    border: '#bbf7d0',
    dot: '#16a34a'
  },
  UPDATE: {
    label: '更新资产',
    color: '#1d4ed8',
    bg: '#eff6ff',
    border: '#bfdbfe',
    dot: '#2563eb'
  },
  DELETE: {
    label: '删除资产',
    color: '#b91c1c',
    bg: '#fef2f2',
    border: '#fecaca',
    dot: '#dc2626'
  },
  COMPLETE_REVIEW: {
    label: '完成年审',
    color: '#0f766e',
    bg: '#f0fdfa',
    border: '#99f6e4',
    dot: '#0d9488'
  },
  CONFIG_API: {
    label: '配置云 API',
    color: '#6d28d9',
    bg: '#f5f3ff',
    border: '#ddd6fe',
    dot: '#7c3aed',
    sensitive: true
  },
  SYNC: {
    label: '同步阿里云域名',
    color: '#0369a1',
    bg: '#f0f9ff',
    border: '#bae6fd',
    dot: '#0284c7'
  },
  DNS_CREATE: {
    label: '新增解析',
    color: '#15803d',
    bg: '#f0fdf4',
    border: '#bbf7d0',
    dot: '#16a34a'
  },
  DNS_UPDATE: {
    label: '修改解析',
    color: '#1d4ed8',
    bg: '#eff6ff',
    border: '#bfdbfe',
    dot: '#2563eb'
  },
  DNS_ENABLE: {
    label: '启用解析',
    color: '#0f766e',
    bg: '#f0fdfa',
    border: '#99f6e4',
    dot: '#0d9488'
  },
  DNS_DISABLE: {
    label: '暂停解析',
    color: '#b45309',
    bg: '#fffbeb',
    border: '#fde68a',
    dot: '#d97706'
  },
  DNS_DELETE: {
    label: '删除解析',
    color: '#b91c1c',
    bg: '#fef2f2',
    border: '#fca5a5',
    dot: '#dc2626',
    sensitive: true
  },
  REVEAL_SECRET: {
    label: '查看明文凭据',
    color: '#b91c1c',
    bg: '#fef2f2',
    border: '#fca5a5',
    dot: '#dc2626',
    sensitive: true
  },
  COPY_SECRET: {
    label: '复制明文凭据',
    color: '#c2410c',
    bg: '#fff7ed',
    border: '#fdba74',
    dot: '#ea580c',
    sensitive: true
  },
  IMPORT: {
    label: 'Excel 导入',
    color: '#6d28d9',
    bg: '#f5f3ff',
    border: '#ddd6fe',
    dot: '#7c3aed'
  },
  EXPORT_FULL: {
    label: '完整备份导出',
    color: '#b91c1c',
    bg: '#fef2f2',
    border: '#fca5a5',
    dot: '#dc2626',
    sensitive: true
  },
  TEST_CONNECTION: {
    label: '连通性测试',
    color: '#0369a1',
    bg: '#f0f9ff',
    border: '#bae6fd',
    dot: '#0284c7'
  },
  SQL_WRITE: {
    label: 'SQL 写操作',
    color: '#b91c1c',
    bg: '#fef2f2',
    border: '#fca5a5',
    dot: '#dc2626',
    sensitive: true
  },
  SQL_EXPORT: {
    label: '导出查询结果',
    color: '#c2410c',
    bg: '#fff7ed',
    border: '#fdba74',
    dot: '#ea580c',
    sensitive: true
  },
  DICT_EXPORT: {
    label: '导出数据字典',
    color: '#0f766e',
    bg: '#f0fdfa',
    border: '#99f6e4',
    dot: '#0d9488'
  }
}

export function getAuditActionMeta(action: string): PillPalette & { sensitive?: boolean } {
  return (
    AUDIT_ACTION_META[action] ?? {
      label: action,
      color: '#475569',
      bg: '#f8fafc',
      border: '#cbd5e1',
      dot: '#64748b'
    }
  )
}

export function extractHostLabel(url: string | null | undefined): string {
  if (!url) return ''
  try {
    const parsed = new URL(url)
    return parsed.host
  } catch {
    return url.replace(/^https?:\/\//, '').split('/')[0] || url
  }
}

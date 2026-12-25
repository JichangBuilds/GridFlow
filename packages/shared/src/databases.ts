import type { AssetEnv } from './assets.js'

export const DATABASE_ENGINE_LIST = [
  'MYSQL',
  'MARIADB',
  'POSTGRESQL',
  'SQLSERVER',
  'ORACLE',
  'DM',
  'KINGBASE',
  'CLICKHOUSE',
  'MONGODB',
  'REDIS',
  'OTHER'
] as const

export type DatabaseEngine = (typeof DATABASE_ENGINE_LIST)[number]

export interface DatabaseEngineMeta {
  value: DatabaseEngine
  label: string
  shortLabel: string
  defaultPort: number
  onlineSupported: boolean
  color: string
  bg: string
  border: string
  dot: string
}

export const DATABASE_ENGINE_META: Record<DatabaseEngine, DatabaseEngineMeta> = {
  MYSQL: {
    value: 'MYSQL',
    label: 'MySQL',
    shortLabel: 'MySQL',
    defaultPort: 3306,
    onlineSupported: true,
    color: '#0369a1',
    bg: '#f0f9ff',
    border: '#bae6fd',
    dot: '#0284c7'
  },
  MARIADB: {
    value: 'MARIADB',
    label: 'MariaDB',
    shortLabel: 'MariaDB',
    defaultPort: 3306,
    onlineSupported: true,
    color: '#0f766e',
    bg: '#f0fdfa',
    border: '#99f6e4',
    dot: '#0d9488'
  },
  POSTGRESQL: {
    value: 'POSTGRESQL',
    label: 'PostgreSQL',
    shortLabel: 'PG',
    defaultPort: 5432,
    onlineSupported: false,
    color: '#1d4ed8',
    bg: '#eff6ff',
    border: '#bfdbfe',
    dot: '#2563eb'
  },
  SQLSERVER: {
    value: 'SQLSERVER',
    label: 'SQL Server',
    shortLabel: 'MSSQL',
    defaultPort: 1433,
    onlineSupported: false,
    color: '#b91c1c',
    bg: '#fef2f2',
    border: '#fecaca',
    dot: '#dc2626'
  },
  ORACLE: {
    value: 'ORACLE',
    label: 'Oracle',
    shortLabel: 'Oracle',
    defaultPort: 1521,
    onlineSupported: false,
    color: '#c2410c',
    bg: '#fff7ed',
    border: '#fed7aa',
    dot: '#ea580c'
  },
  DM: {
    value: 'DM',
    label: '达梦 (DM)',
    shortLabel: '达梦',
    defaultPort: 5236,
    onlineSupported: false,
    color: '#7c2d12',
    bg: '#fff7ed',
    border: '#fdba74',
    dot: '#c2410c'
  },
  KINGBASE: {
    value: 'KINGBASE',
    label: '人大金仓',
    shortLabel: '金仓',
    defaultPort: 54321,
    onlineSupported: false,
    color: '#9f1239',
    bg: '#fff1f2',
    border: '#fecdd3',
    dot: '#e11d48'
  },
  CLICKHOUSE: {
    value: 'CLICKHOUSE',
    label: 'ClickHouse',
    shortLabel: 'CH',
    defaultPort: 8123,
    onlineSupported: false,
    color: '#a16207',
    bg: '#fefce8',
    border: '#fef08a',
    dot: '#ca8a04'
  },
  MONGODB: {
    value: 'MONGODB',
    label: 'MongoDB',
    shortLabel: 'Mongo',
    defaultPort: 27017,
    onlineSupported: false,
    color: '#15803d',
    bg: '#f0fdf4',
    border: '#bbf7d0',
    dot: '#16a34a'
  },
  REDIS: {
    value: 'REDIS',
    label: 'Redis',
    shortLabel: 'Redis',
    defaultPort: 6379,
    onlineSupported: false,
    color: '#be123c',
    bg: '#fff1f2',
    border: '#fecdd3',
    dot: '#e11d48'
  },
  OTHER: {
    value: 'OTHER',
    label: '其他数据库',
    shortLabel: '其他',
    defaultPort: 3306,
    onlineSupported: false,
    color: '#475569',
    bg: '#f8fafc',
    border: '#cbd5e1',
    dot: '#64748b'
  }
}

export function isDatabaseOnlineSupported(engine: DatabaseEngine): boolean {
  return DATABASE_ENGINE_META[engine]?.onlineSupported ?? false
}

export const DATABASE_CONNECTION_MODE_LIST = ['DIRECT', 'SSH_SERVER', 'SSH_CUSTOM'] as const
export type DatabaseConnectionMode = (typeof DATABASE_CONNECTION_MODE_LIST)[number]

export const databaseConnectionModeLabels: Record<DatabaseConnectionMode, string> = {
  DIRECT: '直连数据库',
  SSH_SERVER: '台账服务器 SSH 隧道',
  SSH_CUSTOM: '自定义跳板机 SSH 隧道'
}

export const SERVICE_DATABASE_ROLE_LIST = ['PRIMARY', 'READONLY', 'ANALYTICS', 'ARCHIVE', 'OTHER'] as const
export type ServiceDatabaseRole = (typeof SERVICE_DATABASE_ROLE_LIST)[number]

export const serviceDatabaseRoleLabels: Record<ServiceDatabaseRole, string> = {
  PRIMARY: '主库',
  READONLY: '只读库',
  ANALYTICS: '分析库',
  ARCHIVE: '归档库',
  OTHER: '其他'
}

export const DATABASE_QUERY_STATUS_LIST = ['SUCCESS', 'ERROR', 'BLOCKED', 'TIMEOUT', 'CANCELLED'] as const
export type DatabaseQueryStatus = (typeof DATABASE_QUERY_STATUS_LIST)[number]

export const DATABASE_STATEMENT_TYPE_LIST = ['SELECT', 'SHOW', 'EXPLAIN', 'DML', 'DDL', 'OTHER'] as const
export type DatabaseStatementType = (typeof DATABASE_STATEMENT_TYPE_LIST)[number]

export const DATABASE_SNIPPET_SCOPE_LIST = ['PERSONAL', 'TEAM'] as const
export type DatabaseSnippetScope = (typeof DATABASE_SNIPPET_SCOPE_LIST)[number]

export interface ServiceLinkedDatabaseDTO {
  databaseId: number
  name: string
  engine: DatabaseEngine
  env: AssetEnv
  host: string
  port: number
  databaseName: string | null
  usageRole: ServiceDatabaseRole
  isReadOnly: boolean
  onlineSupported: boolean
  lastCheckOk: boolean | null
  remark: string | null
}

export interface DatabaseLinkedServiceDTO {
  serviceId: number
  name: string
  hostIp: string
  port: number
  env: AssetEnv
  usageRole: ServiceDatabaseRole
  projectName: string | null
  remark: string | null
  envMismatch: boolean
}

export interface AssetDatabaseDTO {
  /** 仅超级管理员可读取和修改授权名单 */
  accessUserIds?: number[]
  exportUserIds?: number[]
  canExport: boolean
  id: number
  name: string
  engine: DatabaseEngine
  env: AssetEnv
  host: string
  port: number
  databaseName: string | null
  username: string
  hasPassword: boolean
  passwordMask: string | null
  useSsl: boolean
  connectionMode: DatabaseConnectionMode
  serverId: number | null
  sshServerId: number | null
  sshHost: string | null
  sshPort: number | null
  sshAccount: string | null
  hasSshPassword: boolean
  sshPasswordMask: string | null
  cloudAccountId: number | null
  projectId: number | null
  isReadOnly: boolean
  maxQueryRows: number
  queryTimeoutSec: number
  lastCheckAt: string | null
  lastCheckOk: boolean | null
  lastCheckLatencyMs: number | null
  lastCheckVersion: string | null
  lastCheckError: string | null
  remark: string | null
  onlineSupported: boolean
  serviceCount: number
  envMismatchCount: number
  services: DatabaseLinkedServiceDTO[]
  project: { id: number; name: string } | null
  server: { id: number; name: string; ip: string; internalIp: string | null; env: AssetEnv } | null
  sshServer: { id: number; name: string; ip: string; internalIp: string | null; sshPort: number } | null
  cloudAccount: { id: number; entityName: string; provider: string } | null
  createdAt: string
  updatedAt: string
}

export interface DatabaseConnectionTestResultDTO {
  ok: boolean
  latencyMs: number
  version: string | null
  message: string
  checkedAt: string
  usedSshTunnel?: boolean
  sshHost?: string | null
}

export interface DatabaseSchemaInfoDTO {
  name: string
  charset: string | null
  collation: string | null
  tableCount: number
  isSystem: boolean
}

export interface DatabaseTableInfoDTO {
  name: string
  type: 'TABLE' | 'VIEW'
  engine: string | null
  rows: number | null
  dataLength: number | null
  indexLength: number | null
  comment: string | null
  updatedAt: string | null
}

export interface DatabaseColumnMetaDTO {
  name: string
  type: string
  dataType: string
  nullable: boolean
  key: string
  defaultValue: string | null
  extra: string
  comment: string | null
  ordinalPosition: number
}

export interface DatabaseIndexMetaDTO {
  name: string
  unique: boolean
  type: string
  columns: string[]
  comment: string | null
}

export interface DatabaseTableMetaDTO {
  schema: string
  table: string
  tableType: 'TABLE' | 'VIEW'
  engine: string | null
  comment: string | null
  ddl: string
  columns: DatabaseColumnMetaDTO[]
  indexes: DatabaseIndexMetaDTO[]
}

export interface DatabaseQueryColumnDTO {
  name: string
  type: string
}

export interface DatabaseQueryResultDTO {
  queryId: string
  schema: string | null
  statementType: DatabaseStatementType
  columns: DatabaseQueryColumnDTO[]
  rows: Array<Record<string, unknown>>
  rowCount: number
  affectedRows: number | null
  truncated: boolean
  maxRows: number
  durationMs: number
  warnings?: string[]
}

export interface DatabaseTablePreviewResultDTO {
  schema: string
  table: string
  columns: DatabaseQueryColumnDTO[]
  rows: Array<Record<string, unknown>>
  total: number | null
  page: number
  pageSize: number
  durationMs: number
}

export interface DatabaseQueryLogDTO {
  id: number
  databaseId: number
  databaseName: string
  operatorId: number | null
  operatorName: string
  schemaName: string | null
  sqlText: string
  statementType: DatabaseStatementType
  status: DatabaseQueryStatus
  durationMs: number
  rowCount: number | null
  affectedRows: number | null
  errorMessage: string | null
  clientIp: string | null
  createdAt: string
}

export interface DatabaseSnippetDTO {
  id: number
  title: string
  databaseId: number | null
  projectId: number | null
  sqlText: string
  scope: DatabaseSnippetScope
  ownerId: number | null
  ownerName: string
  remark: string | null
  canEdit: boolean
  createdAt: string
  updatedAt: string
}

export interface DatabaseConnectionStringsDTO {
  cli: string
  jdbc: string
  prismaUrl: string
  springYaml: string
  masked: boolean
}

export interface ServiceDatabaseBindingInput {
  databaseId: number
  usageRole?: ServiceDatabaseRole
  remark?: string | null
}

export interface DatabaseServiceBindingInput {
  serviceId: number
  usageRole?: ServiceDatabaseRole
  remark?: string | null
}

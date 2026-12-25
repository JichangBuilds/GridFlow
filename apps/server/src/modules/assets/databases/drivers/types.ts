import type { Duplex } from 'node:stream'
import type {
  DatabaseConnectionMode,
  AssetEnv,
  DatabaseConnectionTestResultDTO,
  DatabaseEngine,
  DatabaseQueryResultDTO,
  DatabaseSchemaInfoDTO,
  DatabaseStatementType,
  DatabaseTableInfoDTO,
  DatabaseTableMetaDTO,
  DatabaseTablePreviewResultDTO
} from '@proj-manager/shared'

export interface ResolvedDatabaseTarget {
  databaseId?: number
  env: AssetEnv
  restrictSchema?: boolean
  allowWriteAccount?: boolean
  engine: DatabaseEngine
  host: string
  port: number
  databaseName: string | null
  username: string
  password: string
  useSsl: boolean
  connectionMode: DatabaseConnectionMode
  sshServerId: number | null
  sshHost: string | null
  sshPort: number | null
  sshAccount: string | null
  sshPassword: string | null
  userId: number
  /** 由 connector 注入的 SSH 隧道流（存在时驱动优先复用该流而非直连 host:port） */
  tunnelStream?: Duplex
  usedSshTunnel?: boolean
  connectedSshHost?: string | null
}

export interface TablePreviewOptions {
  page: number
  pageSize: number
  orderBy?: string | null
  orderDir: 'ASC' | 'DESC'
  filterColumn?: string | null
  filterOp: 'CONTAINS' | 'EQUALS' | 'IS_NULL' | 'NOT_NULL'
  filterValue?: string
}

export interface ExecuteQueryOptions {
  queryId: string
  schema: string | null
  sql: string
  statementType: DatabaseStatementType
  readOnlySession: boolean
  maxRows: number
  timeoutSec: number
  onThreadId?: (threadId: number) => void
  onKill?: () => Promise<void>
}

export interface DatabaseDriver {
  readonly engines: readonly DatabaseEngine[]
  testConnection(target: ResolvedDatabaseTarget): Promise<DatabaseConnectionTestResultDTO>
  listSchemas(target: ResolvedDatabaseTarget): Promise<DatabaseSchemaInfoDTO[]>
  listTables(target: ResolvedDatabaseTarget, schema: string): Promise<DatabaseTableInfoDTO[]>
  getTableMeta(target: ResolvedDatabaseTarget, schema: string, table: string): Promise<DatabaseTableMetaDTO>
  previewTable(
    target: ResolvedDatabaseTarget,
    schema: string,
    table: string,
    options: TablePreviewOptions
  ): Promise<DatabaseTablePreviewResultDTO>
  executeQuery(
    target: ResolvedDatabaseTarget,
    options: ExecuteQueryOptions
  ): Promise<DatabaseQueryResultDTO>
  explainQuery(
    target: ResolvedDatabaseTarget,
    schema: string | null,
    sql: string,
    timeoutSec: number
  ): Promise<DatabaseQueryResultDTO>
  killQuery(target: ResolvedDatabaseTarget, threadId: number): Promise<void>
}

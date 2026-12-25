import mysql, { type Connection, type ConnectionOptions, type FieldPacket, type OkPacket, type RowDataPacket } from 'mysql2'
import { connect as connectTcp } from 'node:net'
import { validateTransport } from '../connection-policy.js'
import { assertSchema, assertScopedGrants, protectedValue, sensitiveColumn } from './mysql-privacy.js'
import dayjs from 'dayjs'
import type {
  DatabaseColumnMetaDTO,
  DatabaseConnectionTestResultDTO,
  DatabaseIndexMetaDTO,
  DatabaseQueryColumnDTO,
  DatabaseQueryResultDTO,
  DatabaseSchemaInfoDTO,
  DatabaseTableInfoDTO,
  DatabaseTableMetaDTO,
  DatabaseTablePreviewResultDTO
} from '@proj-manager/shared'
import { DatabaseOpError } from '../sql-guard.js'
import type { DatabaseDriver, ExecuteQueryOptions, ResolvedDatabaseTarget, TablePreviewOptions } from './types.js'

const CONNECT_TIMEOUT_MS = 10_000
const SYSTEM_SCHEMAS = new Set(['information_schema', 'mysql', 'performance_schema', 'sys'])

const MYSQL_FIELD_TYPE_NAMES: Record<number, string> = {
  0: 'DECIMAL',
  1: 'TINYINT',
  2: 'SMALLINT',
  3: 'INT',
  4: 'FLOAT',
  5: 'DOUBLE',
  6: 'NULL',
  7: 'TIMESTAMP',
  8: 'BIGINT',
  9: 'MEDIUMINT',
  10: 'DATE',
  11: 'TIME',
  12: 'DATETIME',
  13: 'YEAR',
  14: 'NEWDATE',
  15: 'VARCHAR',
  16: 'BIT',
  245: 'JSON',
  246: 'DECIMAL',
  247: 'ENUM',
  248: 'SET',
  249: 'TINYBLOB',
  250: 'MEDIUMBLOB',
  251: 'LONGBLOB',
  252: 'TEXT/BLOB',
  253: 'VARCHAR',
  254: 'CHAR',
  255: 'GEOMETRY'
}

function escapeId(identifier: string): string {
  return `\`${identifier.replace(/`/g, '``')}\``
}

function validateIdentifier(value: string, label: string): string {
  const trimmed = value.trim()
  if (!trimmed || trimmed.length > 128 || /[\0\r\n]/.test(trimmed)) {
    throw Object.assign(new Error(`${label}无效`), { statusCode: 400 })
  }
  return trimmed
}

function fieldTypeName(field: FieldPacket): string {
  const code = (field as unknown as { columnType?: number; type?: number }).columnType ??
    (field as unknown as { type?: number }).type
  if (typeof code === 'number' && MYSQL_FIELD_TYPE_NAMES[code]) {
    return MYSQL_FIELD_TYPE_NAMES[code]
  }
  return 'VALUE'
}

function serializeCell(val: unknown): unknown {
  if (val === null || val === undefined) return null
  if (typeof val === 'bigint') return val.toString()
  if (val instanceof Date) {
    if (Number.isNaN(val.getTime())) return null
    return val.getMilliseconds() > 0
      ? dayjs(val).format('YYYY-MM-DD HH:mm:ss.SSS')
      : dayjs(val).format('YYYY-MM-DD HH:mm:ss')
  }
  if (Buffer.isBuffer(val)) {
    if (val.length === 1 && (val[0] === 0 || val[0] === 1)) {
      return val[0]
    }
    if (val.length <= 32) {
      return `0x${val.toString('hex')}`
    }
    return `[Binary ${val.length} bytes]`
  }
  return val
}

function mapMysqlError(err: unknown, host: string, port: number): DatabaseOpError {
  if (err instanceof DatabaseOpError) return err
  const e = err as { code?: string; errno?: number; sqlMessage?: string; message?: string }
  const code = e?.code || ''
  const rawMsg = e?.sqlMessage || e?.message || String(err)

  if (code === 'ER_ACCESS_DENIED_ERROR' || e?.errno === 1045) {
    return new DatabaseOpError(400, 'DB_AUTH_FAILED', `数据库认证失败（${host}:${port}），请检查账号或密码`)
  }
  if (code === 'ER_BAD_DB_ERROR' || e?.errno === 1049) {
    return new DatabaseOpError(400, 'DB_CONNECT_FAILED', '指定的数据库不存在或无权访问')
  }
  if (code === 'ER_QUERY_INTERRUPTED' || code === 'ER_QUERY_TIMEOUT' || e?.errno === 3024 || e?.errno === 1317) {
    return new DatabaseOpError(408, 'DB_QUERY_TIMEOUT', 'SQL 执行超时或已被中止')
  }
  if (code === 'ER_CANT_EXECUTE_IN_READ_ONLY_TRANSACTION' || e?.errno === 1792) {
    return new DatabaseOpError(403, 'SQL_READONLY', '数据库会话处于只读事务保护模式，已拦截写操作')
  }
  if (code === 'ECONNREFUSED') {
    return new DatabaseOpError(502, 'DB_CONNECT_FAILED', `连接被拒绝（${host}:${port}），请确认数据库已启动且端口放行`)
  }
  if (code === 'ETIMEDOUT' || code === 'EHOSTUNREACH' || /timeout/i.test(rawMsg)) {
    return new DatabaseOpError(504, 'DB_CONNECT_FAILED', `连接 ${host}:${port} 超时，请检查网络连通性、白名单或启用 SSH 隧道`)
  }
  if (code === 'ENOTFOUND') {
    return new DatabaseOpError(502, 'DB_CONNECT_FAILED', `无法解析主机地址 ${host}`)
  }
  if (/CERT|TLS|SSL/.test(code)) return new DatabaseOpError(400, 'DB_CONNECT_FAILED', '数据库 TLS 验证失败，请检查证书和主机名')
  if (code === 'ER_PARSE_ERROR') return new DatabaseOpError(400, 'DB_CONNECT_FAILED', 'SQL 语法有误，请检查语句')
  return new DatabaseOpError(400, 'DB_CONNECT_FAILED', '数据库操作失败，请检查连接、权限或语句')
}

function openConnection(
  target: ResolvedDatabaseTarget,
  schemaOverride?: string | null
): Promise<Connection> {
  return new Promise((resolve, reject) => {
    assertSchema(target, schemaOverride)
    const host = validateTransport(target)
    const dbName = target.restrictSchema ? target.databaseName : schemaOverride !== undefined ? schemaOverride : target.databaseName
    const opts: ConnectionOptions = {
      host,
      port: target.port,
      user: target.username,
      password: target.password,
      database: dbName || undefined,
      connectTimeout: CONNECT_TIMEOUT_MS,
      multipleStatements: false,
      dateStrings: true,
      supportBigNumbers: true,
      bigNumberStrings: true,
      charset: 'utf8mb4',
      ssl: target.useSsl ? { rejectUnauthorized: true, verifyIdentity: true, minVersion: 'TLSv1.2' } : undefined
    }

    if (target.tunnelStream) {
      opts.stream = target.tunnelStream as unknown as ConnectionOptions['stream']
    } else if (host !== target.host) {
      // TCP 仍连接获批 IP，TLS 只使用受信配置中的证书域名。
      opts.stream = connectTcp(target.port, target.host)
    }

    const conn = mysql.createConnection(opts)
    const timer = setTimeout(() => {
      try {
        conn.destroy()
      } catch {
        // ignore
      }
      reject(mapMysqlError({ code: 'ETIMEDOUT', message: 'connect timeout' }, target.host, target.port))
    }, CONNECT_TIMEOUT_MS + 1000)

    conn.connect((err) => {
      clearTimeout(timer)
      if (err) {
        try {
          conn.destroy()
        } catch {
          // ignore
        }
        reject(mapMysqlError(err, target.host, target.port))
        return
      }
      if (!target.restrictSchema) return resolve(conn)
      conn.query<RowDataPacket[]>({ sql: 'SHOW GRANTS', timeout: CONNECT_TIMEOUT_MS }, (grantError, rows) => {
        try {
          if (grantError) throw grantError
          assertScopedGrants(rows.map(row => String(Object.values(row)[0])), target.databaseName!, Boolean(target.allowWriteAccount))
          resolve(conn)
        } catch (error) {
          conn.destroy()
          reject(mapMysqlError(error, target.host, target.port))
        }
      })
    })
  })
}

function queryRows<T extends RowDataPacket[]>(
  conn: Connection,
  sql: string,
  params?: unknown[]
): Promise<{ rows: T; fields: FieldPacket[] }> {
  return new Promise((resolve, reject) => {
    conn.query(sql, params ?? [], (err, results, fields) => {
      if (err) {
        reject(err)
        return
      }
      resolve({ rows: results as T, fields: (fields ?? []) as FieldPacket[] })
    })
  })
}

async function withMysqlConn<T>(
  target: ResolvedDatabaseTarget,
  schemaOverride: string | null | undefined,
  fn: (conn: Connection) => Promise<T>
): Promise<T> {
  const conn = await openConnection(target, schemaOverride)
  try {
    return await fn(conn)
  } catch (err) {
    throw mapMysqlError(err, target.host, target.port)
  } finally {
    try {
      conn.end(() => {})
    } catch {
      try {
        conn.destroy()
      } catch {
        // ignore
      }
    }
  }
}

export const mysqlDriver: DatabaseDriver = {
  engines: ['MYSQL', 'MARIADB'],

  async testConnection(target: ResolvedDatabaseTarget): Promise<DatabaseConnectionTestResultDTO> {
    const start = Date.now()
    const checkedAt = new Date().toISOString()
    try {
      const version = await withMysqlConn(target, target.databaseName, async (conn) => {
        const { rows } = await queryRows<RowDataPacket[]>(conn, 'SELECT VERSION() AS version')
        return String(rows[0]?.version ?? '').match(/^\d{1,3}\.\d{1,3}\.\d{1,4}/)?.[0] ?? null
      })
      const latencyMs = Math.max(1, Date.now() - start)
      return {
        ok: true,
        latencyMs,
        version,
        message: version ? `连接成功（${version}，耗时 ${latencyMs}ms）` : `连接成功（耗时 ${latencyMs}ms）`,
        checkedAt,
        usedSshTunnel: Boolean(target.usedSshTunnel),
        sshHost: target.connectedSshHost ?? null
      }
    } catch (err) {
      const mapped = mapMysqlError(err, target.host, target.port)
      return {
        ok: false,
        latencyMs: Math.max(1, Date.now() - start),
        version: null,
        message: mapped.message,
        checkedAt,
        usedSshTunnel: Boolean(target.usedSshTunnel),
        sshHost: target.connectedSshHost ?? null
      }
    }
  },

  async listSchemas(target: ResolvedDatabaseTarget): Promise<DatabaseSchemaInfoDTO[]> {
    return withMysqlConn(target, null, async (conn) => {
      const { rows } = await queryRows<RowDataPacket[]>(
        conn,
        `SELECT
           s.SCHEMA_NAME AS name,
           s.DEFAULT_CHARACTER_SET_NAME AS charset,
           s.DEFAULT_COLLATION_NAME AS collation,
           COUNT(t.TABLE_NAME) AS tableCount
         FROM information_schema.SCHEMATA s
         LEFT JOIN information_schema.TABLES t ON t.TABLE_SCHEMA = s.SCHEMA_NAME
         GROUP BY s.SCHEMA_NAME, s.DEFAULT_CHARACTER_SET_NAME, s.DEFAULT_COLLATION_NAME
         ORDER BY s.SCHEMA_NAME ASC`
      )
      return rows
        .filter(r => !target.restrictSchema || r.name === target.databaseName)
        .map((r) => {
          const name = String(r.name)
          return {
            name,
            charset: r.charset ? String(r.charset) : null,
            collation: r.collation ? String(r.collation) : null,
            tableCount: Number(r.tableCount ?? 0),
            isSystem: SYSTEM_SCHEMAS.has(name.toLowerCase())
          }
        })
        .sort((a, b) => Number(a.isSystem) - Number(b.isSystem) || a.name.localeCompare(b.name))
    })
  },

  async listTables(target: ResolvedDatabaseTarget, schema: string): Promise<DatabaseTableInfoDTO[]> {
    const safeSchema = validateIdentifier(schema, '数据库名')
    return withMysqlConn(target, safeSchema, async (conn) => {
      const { rows } = await queryRows<RowDataPacket[]>(
        conn,
        `SELECT
           TABLE_NAME AS name,
           TABLE_TYPE AS tableType,
           ENGINE AS engine,
           TABLE_ROWS AS tableRows,
           DATA_LENGTH AS dataLength,
           INDEX_LENGTH AS indexLength,
           TABLE_COMMENT AS comment,
           UPDATE_TIME AS updatedAt
         FROM information_schema.TABLES
         WHERE TABLE_SCHEMA = ?
         ORDER BY TABLE_TYPE ASC, TABLE_NAME ASC`,
        [safeSchema]
      )
      return rows.map((r) => ({
        name: String(r.name),
        type: String(r.tableType || '').toUpperCase().includes('VIEW') ? 'VIEW' : 'TABLE',
        engine: r.engine ? String(r.engine) : null,
        rows: r.tableRows != null ? Number(r.tableRows) : null,
        dataLength: r.dataLength != null ? Number(r.dataLength) : null,
        indexLength: r.indexLength != null ? Number(r.indexLength) : null,
        comment: r.comment ? String(r.comment) : null,
        updatedAt: r.updatedAt ? String(serializeCell(r.updatedAt)) : null
      }))
    })
  },

  async getTableMeta(
    target: ResolvedDatabaseTarget,
    schema: string,
    table: string
  ): Promise<DatabaseTableMetaDTO> {
    const safeSchema = validateIdentifier(schema, '数据库名')
    const safeTable = validateIdentifier(table, '表名')
    return withMysqlConn(target, safeSchema, async (conn) => {
      const [tableInfoRes, colsRes, idxRes, ddlRes] = await Promise.all([
        queryRows<RowDataPacket[]>(
          conn,
          `SELECT TABLE_TYPE AS tableType, ENGINE AS engine, TABLE_COMMENT AS comment
           FROM information_schema.TABLES
           WHERE TABLE_SCHEMA = ? AND TABLE_NAME = ?`,
          [safeSchema, safeTable]
        ),
        queryRows<RowDataPacket[]>(
          conn,
          `SELECT
             COLUMN_NAME AS name,
             COLUMN_TYPE AS type,
             DATA_TYPE AS dataType,
             IS_NULLABLE AS isNullable,
             COLUMN_KEY AS columnKey,
             COLUMN_DEFAULT AS defaultValue,
             EXTRA AS extra,
             COLUMN_COMMENT AS comment,
             ORDINAL_POSITION AS ordinalPosition
           FROM information_schema.COLUMNS
           WHERE TABLE_SCHEMA = ? AND TABLE_NAME = ?
           ORDER BY ORDINAL_POSITION ASC`,
          [safeSchema, safeTable]
        ),
        queryRows<RowDataPacket[]>(
          conn,
          `SELECT
             INDEX_NAME AS name,
             NON_UNIQUE AS nonUnique,
             INDEX_TYPE AS type,
             COLUMN_NAME AS columnName,
             SEQ_IN_INDEX AS seqInIndex,
             INDEX_COMMENT AS comment
           FROM information_schema.STATISTICS
           WHERE TABLE_SCHEMA = ? AND TABLE_NAME = ?
           ORDER BY INDEX_NAME ASC, SEQ_IN_INDEX ASC`,
          [safeSchema, safeTable]
        ),
        queryRows<RowDataPacket[]>(
          conn,
          `SHOW CREATE TABLE ${escapeId(safeSchema)}.${escapeId(safeTable)}`
        ).catch(() => ({ rows: [] as RowDataPacket[], fields: [] as FieldPacket[] }))
      ])

      const tableInfo = tableInfoRes.rows[0]
      if (!tableInfo) {
        throw Object.assign(new Error(`表或视图 ${safeSchema}.${safeTable} 不存在`), { statusCode: 404 })
      }

      const columns: DatabaseColumnMetaDTO[] = colsRes.rows.map((r) => ({
        name: String(r.name),
        type: String(r.type ?? ''),
        dataType: String(r.dataType ?? ''),
        nullable: String(r.isNullable ?? '').toUpperCase() === 'YES',
        key: String(r.columnKey ?? ''),
        defaultValue: target.restrictSchema || sensitiveColumn(String(r.name)) || r.defaultValue === null || r.defaultValue === undefined ? null : String(r.defaultValue),
        extra: String(r.extra ?? ''),
        comment: r.comment ? String(r.comment) : null,
        ordinalPosition: Number(r.ordinalPosition ?? 0)
      }))

      const idxMap = new Map<string, DatabaseIndexMetaDTO>()
      for (const r of idxRes.rows) {
        const name = String(r.name)
        const existing = idxMap.get(name)
        if (existing) {
          existing.columns.push(String(r.columnName))
        } else {
          idxMap.set(name, {
            name,
            unique: Number(r.nonUnique) === 0,
            type: String(r.type ?? 'BTREE'),
            columns: [String(r.columnName)],
            comment: r.comment ? String(r.comment) : null
          })
        }
      }

      const ddlRow = ddlRes.rows[0] as Record<string, unknown> | undefined
      const ddl = ddlRow
        ? String(ddlRow['Create Table'] ?? ddlRow['Create View'] ?? '')
        : ''

      return {
        schema: safeSchema,
        table: safeTable,
        tableType: String(tableInfo.tableType ?? '').toUpperCase().includes('VIEW') ? 'VIEW' : 'TABLE',
        engine: tableInfo.engine ? String(tableInfo.engine) : null,
        comment: tableInfo.comment ? String(tableInfo.comment) : null,
        ddl: target.restrictSchema || columns.some(c => sensitiveColumn(c.name)) ? '' : ddl,
        columns,
        indexes: Array.from(idxMap.values())
      }
    })
  },

  async previewTable(
    target: ResolvedDatabaseTarget,
    schema: string,
    table: string,
    options: TablePreviewOptions
  ): Promise<DatabaseTablePreviewResultDTO> {
    const safeSchema = validateIdentifier(schema, '数据库名')
    const safeTable = validateIdentifier(table, '表名')
    const start = Date.now()

    return withMysqlConn(target, safeSchema, async (conn) => {
      await queryRows(conn, 'SET SESSION TRANSACTION READ ONLY')

      // Validate column names against actual table schema to guarantee zero injection
      const { rows: colRows } = await queryRows<RowDataPacket[]>(
        conn,
        `SELECT COLUMN_NAME AS name FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = ? AND TABLE_NAME = ?`,
        [safeSchema, safeTable]
      )
      const validCols = new Set(colRows.map((c) => String(c.name)))
      if (validCols.size === 0) {
        throw Object.assign(new Error(`表 ${safeSchema}.${safeTable} 不存在或无权读取`), { statusCode: 404 })
      }

      const params: unknown[] = []
      let whereClause = ''
      if (options.filterColumn) {
        if (sensitiveColumn(options.filterColumn)) throw new DatabaseOpError(403, 'SQL_READONLY', '敏感列不可筛选')
        if (!validCols.has(options.filterColumn)) {
          throw Object.assign(new Error(`筛选列 ${options.filterColumn} 不存在`), { statusCode: 400 })
        }
        const colSql = escapeId(options.filterColumn)
        if (options.filterOp === 'IS_NULL') {
          whereClause = ` WHERE ${colSql} IS NULL`
        } else if (options.filterOp === 'NOT_NULL') {
          whereClause = ` WHERE ${colSql} IS NOT NULL`
        } else if (options.filterOp === 'EQUALS') {
          whereClause = ` WHERE ${colSql} = ?`
          params.push(options.filterValue ?? '')
        } else {
          whereClause = ` WHERE CAST(${colSql} AS CHAR) LIKE ?`
          params.push(`%${options.filterValue ?? ''}%`)
        }
      }

      let orderClause = ''
      if (options.orderBy) {
        if (sensitiveColumn(options.orderBy)) throw new DatabaseOpError(403, 'SQL_READONLY', '敏感列不可排序')
        if (!validCols.has(options.orderBy)) {
          throw Object.assign(new Error(`排序列 ${options.orderBy} 不存在`), { statusCode: 400 })
        }
        const dir = options.orderDir === 'DESC' ? 'DESC' : 'ASC'
        orderClause = ` ORDER BY ${escapeId(options.orderBy)} ${dir}`
      }

      const offset = (options.page - 1) * options.pageSize
      const tableRef = `${escapeId(safeSchema)}.${escapeId(safeTable)}`

      // Total count: fast estimate for unfiltered huge tables, exact count when filtered or small
      let total: number | null = null
      if (!whereClause) {
        const { rows: estRows } = await queryRows<RowDataPacket[]>(
          conn,
          `SELECT TABLE_ROWS AS est FROM information_schema.TABLES WHERE TABLE_SCHEMA = ? AND TABLE_NAME = ?`,
          [safeSchema, safeTable]
        )
        const est = estRows[0]?.est != null ? Number(estRows[0].est) : null
        if (est !== null && est <= 100_000) {
          const { rows: cntRows } = await queryRows<RowDataPacket[]>(
            conn,
            `SELECT COUNT(*) AS cnt FROM ${tableRef}`
          )
          total = Number(cntRows[0]?.cnt ?? est)
        } else {
          total = est
        }
      } else {
        const { rows: cntRows } = await queryRows<RowDataPacket[]>(
          conn,
          `SELECT COUNT(*) AS cnt FROM ${tableRef}${whereClause}`,
          params
        )
        total = Number(cntRows[0]?.cnt ?? 0)
      }

      const { rows, fields } = await queryRows<RowDataPacket[]>(
        conn,
        `SELECT * FROM ${tableRef}${whereClause}${orderClause} LIMIT ? OFFSET ?`,
        [...params, options.pageSize, offset]
      )

      const columns: DatabaseQueryColumnDTO[] = fields.map((f) => ({
        name: f.name,
        type: fieldTypeName(f)
      }))
      const serialized = rows.map((row) => {
        const out: Record<string, unknown> = {}
        for (const field of fields) {
          out[field.name] = serializeCell(protectedValue(row[field.name], field, Boolean(target.restrictSchema)))
        }
        return out
      })

      return {
        schema: safeSchema,
        table: safeTable,
        columns,
        rows: serialized,
        total,
        page: options.page,
        pageSize: options.pageSize,
        durationMs: Math.max(1, Date.now() - start)
      }
    })
  },

  async executeQuery(
    target: ResolvedDatabaseTarget,
    options: ExecuteQueryOptions
  ): Promise<DatabaseQueryResultDTO> {
    const start = Date.now()
    const conn = await openConnection(target, options.schema)
    const threadId = conn.threadId
    if (threadId && options.onThreadId) {
      options.onThreadId(threadId)
    }

    let timeoutTimer: NodeJS.Timeout | null = null
    let timedOut = false

    try {
      if (options.readOnlySession) {
        await queryRows(conn, 'SET SESSION TRANSACTION READ ONLY')
      }
      // Best-effort MySQL 5.7.8+ server-side query timeout (silently ignored on MariaDB / older MySQL)
      const timeoutMs = Math.max(1000, options.timeoutSec * 1000)
      await queryRows(conn, `SET SESSION max_execution_time = ${timeoutMs}`).catch(() => {})

      const result = await new Promise<{
        columns: DatabaseQueryColumnDTO[]
        rows: Array<Record<string, unknown>>
        affectedRows: number | null
        truncated: boolean
        warnings: string[]
      }>((resolve, reject) => {
        const columns: DatabaseQueryColumnDTO[] = []
        const rows: Array<Record<string, unknown>> = []
        let affectedRows: number | null = null
        let truncated = false
        const warnings: string[] = []
        let settled = false

        const done = (err?: Error) => {
          if (settled) return
          settled = true
          if (timeoutTimer) {
            clearTimeout(timeoutTimer)
            timeoutTimer = null
          }
          if (err) reject(err)
          else resolve({ columns, rows, affectedRows, truncated, warnings })
        }

        timeoutTimer = setTimeout(() => {
          timedOut = true
          void options.onKill?.().catch(() => {})
          try {
            conn.destroy()
          } catch {
            // ignore
          }
          done(
            new DatabaseOpError(
              408,
              'DB_QUERY_TIMEOUT',
              `SQL 执行超过 ${options.timeoutSec} 秒已自动中止，请优化查询条件或添加索引/LIMIT`
            )
          )
        }, timeoutMs)

        let metadata: FieldPacket[] = []
        const q = conn.query({ sql: options.sql, rowsAsArray: true })

        q.on('fields', (fields: FieldPacket[]) => {
          if (!Array.isArray(fields)) return
          metadata = fields
          columns.length = 0
          const seen = new Map<string, number>()
          for (const f of fields) {
            const base = f.name || 'col'
            const count = seen.get(base) ?? 0
            seen.set(base, count + 1)
            columns.push({
              name: count === 0 ? base : `${base}_${count}`,
              type: fieldTypeName(f)
            })
          }
        })

        q.on('result', (row: RowDataPacket | OkPacket) => {
          if (settled) return
          if ('affectedRows' in row && columns.length === 0) {
            affectedRows = Number(row.affectedRows ?? 0)
            const warnCount = Number(
              (row as unknown as { warningStatus?: number; warningCount?: number }).warningStatus ??
                (row as unknown as { warningCount?: number }).warningCount ??
                0
            )
            if (warnCount > 0) {
              warnings.push(`数据库返回 ${warnCount} 条警告`)
            }
            return
          }
          if (rows.length >= options.maxRows) {
            if (!truncated) {
              truncated = true
              warnings.push(`查询结果超过单次上限 ${options.maxRows} 行，已自动截断`)
            }
            return
          }
          if (!Array.isArray(row) || row.length !== metadata.length) {
            done(new DatabaseOpError(400, 'DB_CONNECT_FAILED', '结果列信息不完整，已停止返回数据'))
            return
          }
          const out: Record<string, unknown> = Object.create(null)
          for (let i = 0; i < metadata.length; i++) {
            out[columns[i].name] = serializeCell(protectedValue(row[i], metadata[i], Boolean(target.restrictSchema)))
          }
          rows.push(out)
        })

        q.on('error', (err: Error) => {
          if (timedOut) return
          done(mapMysqlError(err, target.host, target.port))
        })

        q.on('end', () => {
          done()
        })
      })

      return {
        queryId: options.queryId,
        schema: options.schema ?? target.databaseName,
        statementType: options.statementType,
        columns: result.columns,
        rows: result.rows,
        rowCount: result.rows.length,
        affectedRows: result.affectedRows,
        truncated: result.truncated,
        maxRows: options.maxRows,
        durationMs: Math.max(1, Date.now() - start),
        warnings: result.warnings.length > 0 ? result.warnings : undefined
      }
    } finally {
      if (timeoutTimer) clearTimeout(timeoutTimer)
      try {
        conn.end(() => {})
      } catch {
        try {
          conn.destroy()
        } catch {
          // ignore
        }
      }
    }
  },

  async explainQuery(
    target: ResolvedDatabaseTarget,
    schema: string | null,
    sql: string,
    timeoutSec: number
  ): Promise<DatabaseQueryResultDTO> {
    return this.executeQuery(target, {
      queryId: `explain-${Date.now()}`,
      schema,
      sql: `EXPLAIN ${sql}`,
      statementType: 'EXPLAIN',
      readOnlySession: true,
      maxRows: 200,
      timeoutSec: Math.min(timeoutSec, 15)
    })
  },

  async killQuery(target: ResolvedDatabaseTarget, threadId: number): Promise<void> {
    if (!Number.isInteger(threadId) || threadId <= 0) return
    await withMysqlConn(target, null, async (conn) => {
      await queryRows(conn, `KILL QUERY ${threadId}`).catch(() => {})
    })
  }
}

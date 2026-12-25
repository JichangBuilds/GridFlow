import type { AssetEnv, DatabaseStatementType } from '@proj-manager/shared'

export type DatabaseOpErrorCode =
  | 'DB_ENGINE_UNSUPPORTED'
  | 'DB_CONNECT_FAILED'
  | 'DB_AUTH_FAILED'
  | 'DB_SSH_FAILED'
  | 'DB_QUERY_TIMEOUT'
  | 'DB_QUERY_CANCELLED'
  | 'DB_CONCURRENCY_LIMIT'
  | 'SQL_SYNTAX_EMPTY'
  | 'SQL_MULTI_STATEMENT'
  | 'SQL_READONLY'
  | 'SQL_WRITE_FORBIDDEN'
  | 'SQL_DANGEROUS_BLOCKED'
  | 'SQL_CONFIRM_REQUIRED'
  | 'DB_IN_USE'

export class DatabaseOpError extends Error {
  statusCode: number
  code: DatabaseOpErrorCode
  meta?: Record<string, unknown>

  constructor(
    statusCode: number,
    code: DatabaseOpErrorCode,
    message: string,
    meta?: Record<string, unknown>
  ) {
    super(message)
    this.name = 'DatabaseOpError'
    this.statusCode = statusCode
    this.code = code
    this.meta = meta
  }
}

export interface SqlInspectionResult {
  normalizedSql: string
  statementType: DatabaseStatementType
  firstKeyword: string
  isReadOnly: boolean
  requiresConfirmation: boolean
  isHighRisk: boolean
  blockReason: string | null
  blockCode: DatabaseOpErrorCode | null
}

/**
 * 词法扫描 SQL，按分号分割非字符串/非注释内的语句，同时检测是否存在 MySQL 可执行条件注释（如 /*!50000 ... *\/）。
 */
export function scanSqlStatements(rawSql: string): {
  statements: string[]
  hasExecutableComment: boolean
  strippedNoComments: string
} {
  const statements: string[] = []
  let hasExecutableComment = false
  let current = ''
  let stripped = ''

  let inSingle = false
  let inDouble = false
  let inBacktick = false
  let inLineComment = false
  let inBlockComment = false

  for (let i = 0; i < rawSql.length; i++) {
    const ch = rawSql[i]
    const next = rawSql[i + 1] ?? ''

    if (inLineComment) {
      current += ch
      if (ch === '\n') {
        inLineComment = false
        stripped += '\n'
      }
      continue
    }

    if (inBlockComment) {
      current += ch
      if (ch === '*' && next === '/') {
        current += '/'
        i++
        inBlockComment = false
        stripped += ' '
      }
      continue
    }

    if (inSingle) {
      current += ch
      stripped += ' '
      if (ch === '\\' && i + 1 < rawSql.length) {
        current += next
        i++
      } else if (ch === "'" && next === "'") {
        current += "'"
        i++
      } else if (ch === "'") {
        inSingle = false
      }
      continue
    }

    if (inDouble) {
      current += ch
      stripped += ' '
      if (ch === '\\' && i + 1 < rawSql.length) {
        current += next
        i++
      } else if (ch === '"' && next === '"') {
        current += '"'
        i++
      } else if (ch === '"') {
        inDouble = false
      }
      continue
    }

    if (inBacktick) {
      current += ch
      stripped += ch
      if (ch === '`' && next === '`') {
        current += '`'
        stripped += '`'
        i++
      } else if (ch === '`') {
        inBacktick = false
      }
      continue
    }

    // Detect start of comments
    if (ch === '-' && next === '-' && (i + 2 >= rawSql.length || /\s/.test(rawSql[i + 2]))) {
      inLineComment = true
      current += '--'
      i++
      continue
    }
    if (ch === '#') {
      inLineComment = true
      current += '#'
      continue
    }
    if (ch === '/' && next === '*') {
      if (rawSql[i + 2] === '!') {
        hasExecutableComment = true
      }
      inBlockComment = true
      current += '/*'
      i++
      continue
    }

    // Detect string / identifier quotes
    if (ch === "'") {
      inSingle = true
      current += ch
      stripped += ' '
      continue
    }
    if (ch === '"') {
      inDouble = true
      current += ch
      stripped += ' '
      continue
    }
    if (ch === '`') {
      inBacktick = true
      current += ch
      stripped += ch
      continue
    }

    // Statement terminator
    if (ch === ';') {
      const trimmed = current.trim()
      if (trimmed) {
        statements.push(trimmed)
      }
      current = ''
      stripped += ';'
      continue
    }

    current += ch
    stripped += ch
  }

  const tail = current.trim()
  if (tail) {
    // Exclude comment-only tails
    const strippedTail = stripAllComments(tail).trim()
    if (strippedTail) {
      statements.push(tail)
    }
  }

  return {
    statements,
    hasExecutableComment,
    strippedNoComments: stripped
  }
}

export function stripAllComments(sql: string): string {
  let out = ''
  let inSingle = false
  let inDouble = false
  let inBacktick = false
  let inLineComment = false
  let inBlockComment = false

  for (let i = 0; i < sql.length; i++) {
    const ch = sql[i]
    const next = sql[i + 1] ?? ''

    if (inLineComment) {
      if (ch === '\n') {
        inLineComment = false
        out += '\n'
      }
      continue
    }
    if (inBlockComment) {
      if (ch === '*' && next === '/') {
        inBlockComment = false
        out += ' '
        i++
      }
      continue
    }
    if (inSingle) {
      out += ch
      if (ch === '\\' && i + 1 < sql.length) {
        out += next
        i++
      } else if (ch === "'" && next === "'") {
        out += "'"
        i++
      } else if (ch === "'") {
        inSingle = false
      }
      continue
    }
    if (inDouble) {
      out += ch
      if (ch === '\\' && i + 1 < sql.length) {
        out += next
        i++
      } else if (ch === '"' && next === '"') {
        out += '"'
        i++
      } else if (ch === '"') {
        inDouble = false
      }
      continue
    }
    if (inBacktick) {
      out += ch
      if (ch === '`' && next === '`') {
        out += '`'
        i++
      } else if (ch === '`') {
        inBacktick = false
      }
      continue
    }
    if (ch === '-' && next === '-' && (i + 2 >= sql.length || /\s/.test(sql[i + 2]))) {
      inLineComment = true
      i++
      continue
    }
    if (ch === '#') {
      inLineComment = true
      continue
    }
    if (ch === '/' && next === '*') {
      inBlockComment = true
      i++
      continue
    }
    if (ch === "'") inSingle = true
    else if (ch === '"') inDouble = true
    else if (ch === '`') inBacktick = true
    out += ch
  }
  return out
}

function stripQuotedStringsForKeywordScan(sqlNoComments: string): string {
  let out = ''
  let inSingle = false
  let inDouble = false

  for (let i = 0; i < sqlNoComments.length; i++) {
    const ch = sqlNoComments[i]
    const next = sqlNoComments[i + 1] ?? ''
    if (inSingle) {
      if (ch === '\\' && i + 1 < sqlNoComments.length) {
        i++
      } else if (ch === "'" && next === "'") {
        i++
      } else if (ch === "'") {
        inSingle = false
        out += ' '
      }
      continue
    }
    if (inDouble) {
      if (ch === '\\' && i + 1 < sqlNoComments.length) {
        i++
      } else if (ch === '"' && next === '"') {
        i++
      } else if (ch === '"') {
        inDouble = false
        out += ' '
      }
      continue
    }
    if (ch === "'") {
      inSingle = true
      out += ' '
      continue
    }
    if (ch === '"') {
      inDouble = true
      out += ' '
      continue
    }
    out += ch
  }
  return out
}

/**
 * 检查顶层 UPDATE / DELETE 是否包含 WHERE 子句（基于括号深度 = 0 扫描，避免子查询内 WHERE 欺骗）。
 */
function hasTopLevelWhere(keywordScanSql: string): boolean {
  let depth = 0
  const tokens: Array<{ word: string; depth: number }> = []
  let i = 0
  while (i < keywordScanSql.length) {
    const ch = keywordScanSql[i]
    if (ch === '(') {
      depth++
      i++
      continue
    }
    if (ch === ')') {
      depth = Math.max(0, depth - 1)
      i++
      continue
    }
    if (/[A-Za-z_]/.test(ch)) {
      let j = i + 1
      while (j < keywordScanSql.length && /[A-Za-z0-9_]/.test(keywordScanSql[j])) j++
      tokens.push({ word: keywordScanSql.slice(i, j).toUpperCase(), depth })
      i = j
      continue
    }
    i++
  }
  return tokens.some((t) => t.depth === 0 && t.word === 'WHERE')
}

const ABSOLUTELY_FORBIDDEN_PATTERNS: Array<{ re: RegExp; reason: string }> = [
  { re: /\bINTO\s+(?:OUTFILE|DUMPFILE)\b/i, reason: '安全策略禁止使用 INTO OUTFILE / DUMPFILE 写服务器文件' },
  { re: /\bLOAD_FILE\s*\(/i, reason: '安全策略禁止调用 LOAD_FILE 读取服务器本地文件' },
  { re: /\bLOAD\s+DATA\b/i, reason: '安全策略禁止执行 LOAD DATA 导入本地文件' },
  { re: /\bDROP\s+(?:DATABASE|SCHEMA)\b/i, reason: '安全策略硬性拦截 DROP DATABASE / SCHEMA 删库操作' },
  { re: /\b(?:GRANT|REVOKE)\b/i, reason: '安全策略禁止在线执行权限授予或回收语句（GRANT/REVOKE）' },
  { re: /\b(?:CREATE|ALTER|DROP|RENAME)\s+USER\b/i, reason: '安全策略禁止在线变更数据库账号体系' },
  { re: /\bSHUTDOWN\b/i, reason: '安全策略禁止执行 SHUTDOWN 停机命令' },
  { re: /\bFLUSH\s+PRIVILEGES\b/i, reason: '安全策略禁止执行 FLUSH PRIVILEGES' },
  { re: /\bSET\s+(?:GLOBAL|PERSIST)\b/i, reason: '安全策略禁止在线修改数据库全局系统参数' },
  { re: /\bRESET\s+(?:MASTER|SLAVE|REPLICA)\b/i, reason: '安全策略禁止重置主从复制状态' }
]

const READ_ONLY_LOCK_UNSAFE_PATTERNS: Array<{ re: RegExp; reason: string }> = [
  { re: /\bFOR\s+(?:UPDATE|SHARE)\b/i, reason: '只读模式下禁止使用 FOR UPDATE / FOR SHARE 加锁查询' },
  { re: /\bLOCK\s+IN\s+SHARE\s+MODE\b/i, reason: '只读模式下禁止使用 LOCK IN SHARE MODE' }
]

export function inspectSql(rawSql: string): SqlInspectionResult {
  const { statements, hasExecutableComment } = scanSqlStatements(rawSql)

  if (statements.length === 0) {
    throw new DatabaseOpError(400, 'SQL_SYNTAX_EMPTY', '请输入有效的 SQL 语句')
  }
  if (statements.length > 1) {
    throw new DatabaseOpError(
      400,
      'SQL_MULTI_STATEMENT',
      `检测到 ${statements.length} 条语句：为保障安全，单次仅允许执行一条 SQL，请选中目标语句后再执行`
    )
  }
  if (hasExecutableComment) {
    throw new DatabaseOpError(
      400,
      'SQL_DANGEROUS_BLOCKED',
      '安全策略禁止在 SQL 中使用 MySQL 条件执行注释（/*!...*/）'
    )
  }

  const normalizedSql = statements[0]
  const noComments = stripAllComments(normalizedSql).trim()
  const keywordSql = stripQuotedStringsForKeywordScan(noComments)

  // Check absolute forbidden patterns first
  for (const rule of ABSOLUTELY_FORBIDDEN_PATTERNS) {
    if (rule.re.test(keywordSql)) {
      return {
        normalizedSql,
        statementType: 'OTHER',
        firstKeyword: 'FORBIDDEN',
        isReadOnly: false,
        requiresConfirmation: true,
        isHighRisk: true,
        blockReason: rule.reason,
        blockCode: 'SQL_DANGEROUS_BLOCKED'
      }
    }
  }

  const firstMatch = keywordSql.replace(/^\(+/, '').match(/^([A-Za-z_]+)/)
  const firstKeyword = firstMatch ? firstMatch[1].toUpperCase() : 'UNKNOWN'

  let statementType: DatabaseStatementType = 'OTHER'
  let isReadOnly = false
  let requiresConfirmation = true
  let isHighRisk = false
  let blockReason: string | null = null
  let blockCode: DatabaseOpErrorCode | null = null

  if (firstKeyword === 'SELECT' || firstKeyword === 'VALUES' || firstKeyword === 'TABLE') {
    statementType = 'SELECT'
    isReadOnly = true
    requiresConfirmation = false
  } else if (firstKeyword === 'WITH') {
    // CTE can wrap SELECT or (in some dialects) UPDATE/DELETE/INSERT
    const hasMutationInCte = /\b(?:INSERT|UPDATE|DELETE|REPLACE|MERGE)\b/i.test(keywordSql)
    if (hasMutationInCte) {
      statementType = 'DML'
      isReadOnly = false
      requiresConfirmation = true
      isHighRisk = true
    } else {
      statementType = 'SELECT'
      isReadOnly = true
      requiresConfirmation = false
    }
  } else if (firstKeyword === 'SHOW' || firstKeyword === 'DESCRIBE' || firstKeyword === 'DESC') {
    statementType = 'SHOW'
    isReadOnly = true
    requiresConfirmation = false
  } else if (firstKeyword === 'EXPLAIN') {
    // Prevent EXPLAIN ANALYZE running DML mutations
    const hasWriteAfterExplain = /\b(?:INSERT|UPDATE|DELETE|REPLACE|DROP|ALTER|TRUNCATE)\b/i.test(keywordSql)
    if (hasWriteAfterExplain) {
      statementType = 'DML'
      isReadOnly = false
      requiresConfirmation = true
      isHighRisk = true
    } else {
      statementType = 'EXPLAIN'
      isReadOnly = true
      requiresConfirmation = false
    }
  } else if (['INSERT', 'UPDATE', 'DELETE', 'REPLACE', 'MERGE'].includes(firstKeyword)) {
    statementType = 'DML'
    isReadOnly = false
    requiresConfirmation = true
    isHighRisk = firstKeyword === 'DELETE' || firstKeyword === 'UPDATE'
    if ((firstKeyword === 'UPDATE' || firstKeyword === 'DELETE') && !hasTopLevelWhere(keywordSql)) {
      blockReason = `安全策略拦截：禁止执行无 WHERE 条件的全表 ${firstKeyword} 语句`
      blockCode = 'SQL_DANGEROUS_BLOCKED'
    }
  } else if (['CREATE', 'ALTER', 'DROP', 'TRUNCATE', 'RENAME', 'COMMENT'].includes(firstKeyword)) {
    statementType = 'DDL'
    isReadOnly = false
    requiresConfirmation = true
    isHighRisk = true
    if (firstKeyword === 'TRUNCATE' || firstKeyword === 'DROP') {
      isHighRisk = true
    }
  } else {
    statementType = 'OTHER'
    isReadOnly = false
    requiresConfirmation = true
    isHighRisk = true
  }

  return {
    normalizedSql,
    statementType,
    firstKeyword,
    isReadOnly,
    requiresConfirmation,
    isHighRisk,
    blockReason,
    blockCode
  }
}

export function validateSqlForExecution(
  rawSql: string,
  options: {
    dbReadOnly: boolean
    allowWritePermission: boolean
    confirmed?: boolean
    confirmDatabaseName?: string
    databaseDisplayName?: string
    env: AssetEnv
  }
): SqlInspectionResult {
  const inspected = inspectSql(rawSql)

  if (inspected.blockReason && inspected.blockCode) {
    throw new DatabaseOpError(400, inspected.blockCode, inspected.blockReason, {
      statementType: inspected.statementType
    })
  }

  if (inspected.isReadOnly) {
    // Check read-only unsafe lock clauses when read-only enforced
    if (options.dbReadOnly || !options.allowWritePermission) {
      const noComments = stripAllComments(inspected.normalizedSql)
      const keywordSql = stripQuotedStringsForKeywordScan(noComments)
      for (const rule of READ_ONLY_LOCK_UNSAFE_PATTERNS) {
        if (rule.re.test(keywordSql)) {
          throw new DatabaseOpError(403, 'SQL_READONLY', rule.reason, {
            statementType: inspected.statementType
          })
        }
      }
    }
    return inspected
  }

  // Write / non-readonly statement
  if (options.dbReadOnly) {
    throw new DatabaseOpError(
      403,
      'SQL_READONLY',
      '当前数据库已开启「只读保护锁」，仅允许执行只读查询（SELECT / SHOW / DESC / EXPLAIN）',
      { statementType: inspected.statementType }
    )
  }

  if (!options.allowWritePermission) {
    throw new DatabaseOpError(
      403,
      'SQL_WRITE_FORBIDDEN',
      '当前账号缺少「执行 SQL 写操作 (asset:database:execute)」权限，仅可执行只读查询',
      { statementType: inspected.statementType }
    )
  }

  if (!options.confirmed) {
    throw new DatabaseOpError(
      409,
      'SQL_CONFIRM_REQUIRED',
      options.env === 'PROD'
        ? '生产库变更操作必须进行二次风险确认并核对数据库名称'
        : '数据/结构变更操作需要二次确认后再执行',
      {
        statementType: inspected.statementType,
        firstKeyword: inspected.firstKeyword,
        isHighRisk: inspected.isHighRisk,
        requireNameMatch: options.env === 'PROD'
      }
    )
  }

  if (options.env === 'PROD' && options.databaseDisplayName) {
    const typed = (options.confirmDatabaseName ?? '').trim()
    if (typed !== options.databaseDisplayName.trim()) {
      throw new DatabaseOpError(
        400,
        'SQL_CONFIRM_REQUIRED',
        `生产库写操作二次校验未通过：请输入完整的连接名称「${options.databaseDisplayName}」以确认执行`,
        {
          statementType: inspected.statementType,
          requireNameMatch: true
        }
      )
    }
  }

  return inspected
}

export function validateExplainSql(rawSql: string): string {
  const inspected = inspectSql(rawSql)
  if (inspected.blockReason && inspected.blockCode) {
    throw new DatabaseOpError(400, inspected.blockCode, inspected.blockReason)
  }
  if (inspected.statementType !== 'SELECT') {
    throw new DatabaseOpError(400, 'SQL_READONLY', '仅支持对 SELECT 查询语句执行 EXPLAIN 执行计划分析')
  }
  return inspected.normalizedSql
}

import { z } from 'zod'
import {
  ASSET_ENV_LIST,
  DATABASE_CONNECTION_MODE_LIST,
  DATABASE_ENGINE_LIST,
  DATABASE_SNIPPET_SCOPE_LIST,
  SERVICE_DATABASE_ROLE_LIST,
  type DatabaseConnectionStringsDTO,
  type DatabaseEngine
} from '@proj-manager/shared'
import { isIP } from 'node:net'
import { secretFields } from '../schema.js'

const required = (n: number, msg?: string) =>
  z.string().trim().min(1, msg).max(n)
const optionalStr = (n: number) =>
  z
    .string()
    .trim()
    .max(n)
    .nullish()
    .transform((v) => (v === '' ? null : v))
const secret = z.string().max(4096).nullish()
const port = z.coerce.number().int().min(1).max(65535)
const refId = z.coerce.number().int().positive().nullish()

const BLOCKED_HOSTS = new Set([
  '169.254.169.254',
  'metadata.google.internal',
  'metadata.goog',
  '100.100.100.200'
])

export function assertSafeHost(host: string, label = '主机地址'): string {
  const trimmed = host.trim()
  if (!isIP(trimmed) && (!/^[a-z0-9.-]+$/i.test(trimmed) ||
      trimmed.split('.').some(label => !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i.test(label)))) {
    throw Object.assign(new Error(`${label}格式无效，请填写纯 IP 或域名`), { statusCode: 400 })
  }
  const lower = trimmed.toLowerCase()
  if (BLOCKED_HOSTS.has(lower) || lower.startsWith('169.254.') || /^(?:fe[89ab][0-9a-f]:|::ffff:)/.test(lower)) {
    throw Object.assign(new Error(`安全策略禁止连接云元数据或链路本地地址（${trimmed}）`), {
      statusCode: 400
    })
  }
  return trimmed
}

export const serviceDatabaseBindingSchema = z.object({
  databaseId: z.coerce.number().int().positive(),
  usageRole: z.enum(SERVICE_DATABASE_ROLE_LIST).default('PRIMARY'),
  remark: optionalStr(255)
})

export const databaseServiceBindingSchema = z.object({
  serviceId: z.coerce.number().int().positive(),
  usageRole: z.enum(SERVICE_DATABASE_ROLE_LIST).default('PRIMARY'),
  remark: optionalStr(255)
})

const databaseBaseSchema = z.object({
  name: required(128, '请填写数据库连接名称'),
  engine: z.enum(DATABASE_ENGINE_LIST).default('MYSQL'),
  env: z.enum(ASSET_ENV_LIST).default('PROD'),
  host: required(191, '请填写数据库主机地址'),
  port: port.default(3306),
  databaseName: optionalStr(128),
  username: required(128, '请填写数据库账号'),
  password: secret,
  useSsl: z.boolean().default(false),
  connectionMode: z.enum(DATABASE_CONNECTION_MODE_LIST).default('DIRECT'),
  serverId: refId,
  sshServerId: refId,
  sshHost: optionalStr(191),
  sshPort: port.nullish(),
  sshAccount: optionalStr(64),
  sshPassword: secret,
  cloudAccountId: refId,
  projectId: refId,
  isReadOnly: z.boolean().optional(),
  maxQueryRows: z.coerce.number().int().min(10).max(2000).default(500),
  queryTimeoutSec: z.coerce.number().int().min(3).max(60).default(15),
  remark: optionalStr(8000),
  accessUserIds: z.array(z.number().int().positive()).max(500).optional(),
  exportUserIds: z.array(z.number().int().positive()).max(500).optional(),
  serviceBindings: z.array(databaseServiceBindingSchema).max(200).optional()
})

export const databaseCreateSchema = databaseBaseSchema.superRefine((data, ctx) => {
  if (data.connectionMode === 'SSH_SERVER' && !data.sshServerId) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['sshServerId'],
      message: '选择「台账服务器 SSH 隧道」时必须指定跳板服务器'
    })
  }
  if (data.connectionMode === 'SSH_CUSTOM') {
    if (!data.sshHost) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['sshHost'],
        message: '选择「自定义跳板机」时必须填写跳板机地址'
      })
    }
    if (!data.sshAccount) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['sshAccount'],
        message: '选择「自定义跳板机」时必须填写跳板机账号'
      })
    }
  }
})

export const databasePatchSchema = databaseBaseSchema.partial()

export const databaseTestDraftSchema = z.object({
  id: refId,
  isReadOnly: z.boolean().optional(),
  env: z.enum(ASSET_ENV_LIST).default('PROD'),
  engine: z.enum(DATABASE_ENGINE_LIST).default('MYSQL'),
  host: required(191, '请填写数据库主机地址'),
  port: port.default(3306),
  databaseName: optionalStr(128),
  username: required(128, '请填写数据库账号'),
  password: secret,
  useSsl: z.boolean().default(false),
  connectionMode: z.enum(DATABASE_CONNECTION_MODE_LIST).default('DIRECT'),
  sshServerId: refId,
  sshHost: optionalStr(191),
  sshPort: port.nullish(),
  sshAccount: optionalStr(64),
  sshPassword: secret
})

export const databaseServicesSyncSchema = z.object({
  serviceBindings: z.array(databaseServiceBindingSchema).max(200)
})

export const databaseQueryExecuteSchema = z.object({
  schema: optionalStr(128),
  sql: z.string().trim().min(1, '请输入需要执行的 SQL 语句').max(200_000, 'SQL 语句过长（上限 200KB）'),
  maxRows: z.coerce.number().int().min(10).max(2000).optional(),
  timeoutSec: z.coerce.number().int().min(3).max(60).optional(),
  confirmed: z.boolean().optional(),
  confirmDatabaseName: z.string().trim().max(128).optional()
})

export const databaseExplainSchema = z.object({
  schema: optionalStr(128),
  sql: z.string().trim().min(1, '请输入需要分析的 SQL 语句').max(200_000)
})

export const databaseTablePreviewSchema = z.object({
  schema: required(128, '请指定数据库名称'),
  page: z.coerce.number().int().min(1).max(10_000).default(1),
  pageSize: z.coerce.number().int().min(10).max(200).default(50),
  orderBy: optionalStr(128),
  orderDir: z.enum(['ASC', 'DESC']).default('ASC'),
  filterColumn: optionalStr(128),
  filterOp: z.enum(['CONTAINS', 'EQUALS', 'IS_NULL', 'NOT_NULL']).default('CONTAINS'),
  filterValue: z.string().max(500).optional()
})

export const databaseExportQuerySchema = z.object({
  schema: optionalStr(128),
  sql: z.string().trim().min(1, '请输入需要导出的 SQL 语句').max(200_000),
  format: z.enum(['csv', 'xlsx', 'json']).default('xlsx'),
  maxRows: z.coerce.number().int().min(10).max(5000).default(2000),
  fileName: optionalStr(120)
})

export const databaseDictExportSchema = z.object({
  schema: required(128, '请指定需要导出的数据库名称'),
  tables: z.array(z.string().trim().min(1).max(128)).max(500).optional(),
  format: z.enum(['markdown', 'xlsx']).default('markdown')
})

export const databaseSnippetCreateSchema = z.object({
  title: required(120, '请填写 SQL 片段标题'),
  databaseId: refId,
  projectId: refId,
  sqlText: z.string().trim().min(1, '请填写 SQL 内容').max(200_000),
  scope: z.enum(DATABASE_SNIPPET_SCOPE_LIST).default('PERSONAL'),
  remark: optionalStr(255)
})

export const databaseSnippetPatchSchema = databaseSnippetCreateSchema.partial()

export function databaseData<T extends Partial<z.infer<typeof databaseBaseSchema>>>(input: T) {
  const { password, sshPassword, accessUserIds: _access, exportUserIds: _exports, serviceBindings: _ignored, ...rest } = input
  if (rest.host) assertSafeHost(rest.host, '数据库主机地址')
  if (rest.sshHost) assertSafeHost(rest.sshHost, '跳板机主机地址')
  return {
    ...rest,
    ...secretFields('password', password),
    ...secretFields('sshPassword', sshPassword)
  }
}

export function buildConnectionStrings(
  db: {
    engine: DatabaseEngine
    host: string
    port: number
    databaseName: string | null
    username: string
    useSsl: boolean
  }
): DatabaseConnectionStringsDTO {
  const masked = true
  const pwd = '******'
  const encUser = encodeURIComponent(db.username)
  const encPwd = encodeURIComponent(pwd)
  const dbName = db.databaseName?.trim() || 'your_database'
  // 连接示例不嵌入任何密码，且命令行只拼接受限的单个参数。
  assertSafeHost(db.host)
  if (![db.username, dbName].every(v => /^[a-zA-Z0-9_\u4e00-\u9fa5][a-zA-Z0-9_.@\u4e00-\u9fa5-]*$/.test(v))) {
    throw Object.assign(new Error('账号或库名含特殊字符，请在客户端手动配置连接'), { statusCode: 400 })
  }

  if (db.engine === 'POSTGRESQL' || db.engine === 'KINGBASE') {
    const sslParam = db.useSsl ? '?sslmode=verify-full' : ''
    return {
      masked,
      cli: `${db.useSsl ? 'PGSSLMODE=verify-full ' : ''}psql -h ${db.host} -p ${db.port} -U ${db.username} -d ${dbName} -W`,
      jdbc: `jdbc:postgresql://${db.host}:${db.port}/${dbName}${sslParam}`,
      prismaUrl: `postgresql://${encUser}:${encPwd}@${db.host}:${db.port}/${dbName}${sslParam}`,
      springYaml: [
        'spring:',
        '  datasource:',
        `    url: jdbc:postgresql://${db.host}:${db.port}/${dbName}${sslParam}`,
        `    username: ${db.username}`,
        `    password: ${pwd}`
      ].join('\n')
    }
  }

  if (db.engine === 'REDIS') {
    return {
      masked,
      cli: `redis-cli${db.useSsl ? ' --tls' : ''} -h ${db.host} -p ${db.port} --user ${db.username} --askpass`,
      jdbc: `redis://${encUser}:${encPwd}@${db.host}:${db.port}/${db.databaseName || '0'}`,
      prismaUrl: `redis://${encUser}:${encPwd}@${db.host}:${db.port}/${db.databaseName || '0'}`,
      springYaml: [
        'spring:',
        '  data:',
        '    redis:',
        `      host: ${db.host}`,
        `      port: ${db.port}`,
        `      password: ${pwd}`,
        `      database: ${db.databaseName || '0'}`
      ].join('\n')
    }
  }

  if (db.engine === 'MONGODB') {
    return {
      masked,
      cli: `mongosh "mongodb://${encUser}:${encPwd}@${db.host}:${db.port}/${dbName}"`,
      jdbc: `mongodb://${encUser}:${encPwd}@${db.host}:${db.port}/${dbName}`,
      prismaUrl: `mongodb://${encUser}:${encPwd}@${db.host}:${db.port}/${dbName}`,
      springYaml: [
        'spring:',
        '  data:',
        '    mongodb:',
        `      uri: mongodb://${encUser}:${encPwd}@${db.host}:${db.port}/${dbName}`
      ].join('\n')
    }
  }

  if (db.engine === 'SQLSERVER') {
    return {
      masked,
      cli: `sqlcmd -S ${db.host},${db.port} -U ${db.username} -d ${dbName}`,
      jdbc: `jdbc:sqlserver://${db.host}:${db.port};databaseName=${dbName};encrypt=${db.useSsl ? 'true' : 'false'}`,
      prismaUrl: `sqlserver://${db.host}:${db.port};database=${dbName};user=${encUser};password=${encPwd};encrypt=${db.useSsl ? 'true' : 'false'}`,
      springYaml: [
        'spring:',
        '  datasource:',
        `    url: jdbc:sqlserver://${db.host}:${db.port};databaseName=${dbName}`,
        `    username: ${db.username}`,
        `    password: ${pwd}`
      ].join('\n')
    }
  }

  if (db.engine === 'ORACLE') {
    return {
      masked,
      cli: `sqlplus ${db.username}@${db.host}:${db.port}/${dbName}`,
      jdbc: `jdbc:oracle:thin:@//${db.host}:${db.port}/${dbName}`,
      prismaUrl: `oracle://${encUser}:${encPwd}@${db.host}:${db.port}/${dbName}`,
      springYaml: [
        'spring:',
        '  datasource:',
        `    url: jdbc:oracle:thin:@//${db.host}:${db.port}/${dbName}`,
        `    username: ${db.username}`,
        `    password: ${pwd}`
      ].join('\n')
    }
  }

  if (db.engine === 'DM') {
    return {
      masked,
      cli: `disql ${db.username}@${db.host}:${db.port}`,
      jdbc: `jdbc:dm://${db.host}:${db.port}/${dbName}`,
      prismaUrl: `dm://${encUser}:${encPwd}@${db.host}:${db.port}/${dbName}`,
      springYaml: [
        'spring:',
        '  datasource:',
        `    url: jdbc:dm://${db.host}:${db.port}/${dbName}`,
        `    username: ${db.username}`,
        `    password: ${pwd}`
      ].join('\n')
    }
  }

  // Default: MySQL / MariaDB / ClickHouse / Other
  const mysqlJdbcParams = `useUnicode=true&characterEncoding=utf8&sslMode=${db.useSsl ? 'VERIFY_IDENTITY' : 'DISABLED'}&serverTimezone=Asia/Shanghai`
  return {
    masked,
    cli: `mysql${db.useSsl ? ' --ssl-mode=VERIFY_IDENTITY' : ''} -h ${db.host} -P ${db.port} -u ${db.username} -p${db.databaseName ? ` ${db.databaseName}` : ''}`,
    jdbc: `jdbc:mysql://${db.host}:${db.port}/${dbName}?${mysqlJdbcParams}`,
    prismaUrl: `mysql://${encUser}:${encPwd}@${db.host}:${db.port}/${dbName}${db.useSsl ? '?sslaccept=strict' : ''}`,
    springYaml: [
      'spring:',
      '  datasource:',
      `    url: jdbc:mysql://${db.host}:${db.port}/${dbName}?${mysqlJdbcParams}`,
      `    username: ${db.username}`,
      `    password: ${pwd}`
    ].join('\n')
  }
}

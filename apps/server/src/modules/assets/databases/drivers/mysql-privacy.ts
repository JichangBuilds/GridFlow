import type { FieldPacket } from 'mysql2'
import { ASSET_SECRET_MASK } from '../../../../lib/crypto.js'
import { DatabaseOpError } from '../sql-guard.js'
import type { ResolvedDatabaseTarget } from './types.js'

const SYSTEM = new Set(['mysql', 'sys', 'performance_schema', 'information_schema'])
const SENSITIVE = /password|passwd|passphrase|pwd|secret|token|credential|privatekey|accesskey|apikey|authorization|cookie|sessionid|salt|authstring|authenticationstring|idcard|identitynumber|nationalid|phone|mobile|email|身份证|手机号|电话|密码|密钥|令牌|邮箱/i

export function sensitiveColumn(name: string) {
  return SENSITIVE.test(name.replace(/[\s_.-]/g, ''))
}

export function maskField(field: Pick<FieldPacket, 'name' | 'orgName'>) {
  return sensitiveColumn(field.name) || Boolean(field.orgName && sensitiveColumn(field.orgName))
}

export function protectedValue(value: unknown, field: Pick<FieldPacket, 'name' | 'orgName'>, restricted: boolean) {
  if (value == null) return null
  if (maskField(field)) return ASSET_SECRET_MASK
  // 受限账号无法核对来源的计算文本、JSON 和二进制列不返回原值。
  if (restricted && ((!field.orgName && typeof value !== 'number') ||
      (typeof value === 'object' && !(value instanceof Date)))) return ASSET_SECRET_MASK
  if (typeof value === 'object' && !(value instanceof Date) && !Buffer.isBuffer(value)) {
    return ASSET_SECRET_MASK
  }
  return value
}

export function assertSchema(target: ResolvedDatabaseTarget, schema: string | null | undefined) {
  if (!target.restrictSchema) return
  const allowed = target.databaseName
  if (!allowed || SYSTEM.has(allowed.toLowerCase()) || (schema && schema !== allowed)) {
    throw new DatabaseOpError(403, 'DB_AUTH_FAILED', '该连接仅允许访问已授权的业务库')
  }
}

// 默认库参数不会限制 SQL 中的全限定表名。对受限账号逐连接核验实际授权，
// 不接受全局权限、角色继承、跨库授权或无法确认范围的授权格式。
export function assertScopedGrants(grants: string[], schema: string, allowWrite: boolean) {
  const privileges = new Set(['SELECT', 'SHOW VIEW'])
  if (allowWrite) {
    for (const name of ['INSERT', 'UPDATE', 'DELETE', 'CREATE', 'ALTER', 'INDEX', 'DROP']) privileges.add(name)
  }
  let canRead = false
  const deny = () => {
    throw new DatabaseOpError(403, 'DB_AUTH_FAILED', '请使用仅获目标库授权的专用账号，检查全局权限、读写范围和库名通配符')
  }
  for (const line of grants) {
    if (/^GRANT USAGE ON \*\.\* TO /i.test(line) && !/WITH GRANT OPTION/i.test(line)) continue
    const match = /^GRANT ([A-Z ,]+) ON `([^`]+)`\.(\*|`[^`]+`) TO /i.exec(line)
    if (!match || /WITH GRANT OPTION/i.test(line)) return deny()
    const [, names, database, table] = match
    if (table === '*' && /(^|[^\\])[_%]/.test(database)) return deny()
    if (database.replace(/\\([_%])/g, '$1') !== schema) return deny()
    for (const name of names.toUpperCase().split(/,\s*/)) {
      if (!privileges.has(name)) return deny()
      if (name === 'SELECT') canRead = true
    }
  }
  if (!canRead) deny()
}

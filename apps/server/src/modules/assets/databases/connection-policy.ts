import type { AssetDatabase } from '@prisma/client'
import type { z } from 'zod'
import { hasPermission } from '@proj-manager/shared'
import { isIP } from 'node:net'
import { env } from '../../../config/env.js'
import { decryptAssetSecret } from '../../../lib/crypto.js'
import { fail } from '../schema.js'
import { configuredHostValue, endpoint } from '../trusted-hosts.js'
import { assertSafeHost, type databasePatchSchema, type databaseTestDraftSchema } from './schema.js'
import type { ResolvedDatabaseTarget } from './drivers/types.js'
import { assertDatabasePermissions, type DatabaseActor } from './access.js'

type Patch = z.infer<typeof databasePatchSchema>
type Draft = z.infer<typeof databaseTestDraftSchema>
type Connection = Pick<AssetDatabase, 'engine' | 'env' | 'host' | 'port' | 'username' | 'useSsl' | 'connectionMode'>
  & Partial<Pick<AssetDatabase, 'databaseName' | 'sshServerId' | 'sshHost' | 'sshPort' | 'sshAccount'>>

export function productionConnection(environment: Connection['env']) {
  return environment === 'PROD' || env.NODE_ENV.trim().toLowerCase() === 'production'
}

function binding(t: Connection) {
  return [
    t.engine, t.env, t.host.toLowerCase(), t.port, t.databaseName ?? null, t.username, t.useSsl, t.connectionMode,
    t.connectionMode === 'SSH_SERVER' ? t.sshServerId : null,
    ...(t.connectionMode === 'SSH_CUSTOM' ? [t.sshHost?.toLowerCase(), t.sshPort ?? 22, t.sshAccount] : [])
  ]
}

export function validateBinding(
  old: AssetDatabase | null, next: Connection, input: Patch | Draft, actor: DatabaseActor
) {
  assertDatabasePermissions(actor, next)
  assertSafeHost(next.host, '数据库主机地址')
  if (next.connectionMode === 'SSH_CUSTOM') {
    if (!next.sshHost || !next.sshAccount) fail(400, '自定义跳板机必须填写主机和账号')
    assertSafeHost(next.sshHost, '跳板机主机地址')
  } else if (input.sshPassword) {
    fail(400, '仅自定义跳板机可录入 SSH 密码')
  }
  if (next.connectionMode === 'SSH_SERVER' && !next.sshServerId) fail(400, '请选择台账跳板服务器')
  if (productionConnection(next.env) && !next.useSsl && ['MYSQL', 'MARIADB'].includes(next.engine)) {
    fail(400, '生产数据库必须启用 TLS 身份验证')
  }
  const changed = old !== null && JSON.stringify(binding(old)) !== JSON.stringify(binding(next))
  if (changed && old.passwordEncrypted && !input.password) {
    fail(400, '连接目标或安全配置已改变，请重新输入数据库密码')
  }
  if (changed && old.sshPasswordEncrypted && next.connectionMode === 'SSH_CUSTOM' && !input.sshPassword) {
    fail(400, '连接目标或安全配置已改变，请重新输入跳板机密码')
  }
  return changed
}

export function draftTarget(p: Draft, old: AssetDatabase | null, actor: DatabaseActor): ResolvedDatabaseTarget {
  validateBinding(old, p, p, actor)
  // 只有省略字段才沿用同一目标的密文，明确的 null 或空字符串一律表示清空。
  const password = p.password === undefined && old?.passwordEncrypted
    ? decryptAssetSecret(old.passwordEncrypted) : p.password ?? ''
  const sshPassword = p.connectionMode !== 'SSH_CUSTOM' ? null :
    p.sshPassword === undefined && old?.connectionMode === 'SSH_CUSTOM' && old.sshPasswordEncrypted
      ? decryptAssetSecret(old.sshPasswordEncrypted) : p.sshPassword ?? null
  return {
    restrictSchema: !actor.isSuperAdmin || productionConnection(p.env),
    allowWriteAccount: !(p.isReadOnly ?? old?.isReadOnly ?? true) && hasPermission(actor, 'asset:database:execute'),
    engine: p.engine, env: p.env, host: p.host, port: p.port, databaseName: p.databaseName ?? null,
    username: p.username, password, useSsl: p.useSsl, connectionMode: p.connectionMode,
    sshServerId: p.sshServerId ?? null, sshHost: p.sshHost ?? null, sshPort: p.sshPort ?? 22,
    sshAccount: p.sshAccount ?? null, sshPassword, userId: actor.id
  }
}

export function validateTransport(target: ResolvedDatabaseTarget) {
  assertSafeHost(target.host)
  const key = endpoint(target.host, target.port)
  const production = productionConnection(target.env)
  const allowed = env.ASSET_DB_ALLOWED_TARGETS.split(',').map(value => value.trim())
  if ((production || env.ASSET_DB_ALLOWED_TARGETS.trim()) && !allowed.includes(`${target.env}/${key}`)) {
    fail(403, '目标地址、端口和环境尚未列入数据库连接白名单')
  }
  if (!target.useSsl && production) fail(400, '生产环境必须启用数据库 TLS 验证')
  if (!target.useSsl) return target.host
  // mysql2 的主机名验证要求 DNS 名。IP 连接需独立配置证书所载的可信名称。
  if (!isIP(target.host)) return target.host
  const name = configuredHostValue(env.ASSET_DB_TLS_NAMES, key)
  if (!name || isIP(name)) fail(400, '请配置此 IP 对应的证书域名，或直接填写匹配证书的域名')
  return assertSafeHost(name, 'TLS 证书域名')
}

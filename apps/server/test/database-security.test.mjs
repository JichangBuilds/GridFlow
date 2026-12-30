import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { PassThrough } from 'node:stream'
import { test } from 'node:test'
import { Client } from 'ssh2'
import { env, validateRuntimeSecurity } from '../src/config/env.ts'
import { ASSET_SECRET_MASK, decryptAssetSecret, encryptAssetSecret, maskAssetSecret } from '../src/lib/crypto.ts'
import { buildRequestSummary } from '../src/lib/request-meta.ts'
import { databaseScope, assertDatabasePermissions } from '../src/modules/assets/databases/access.ts'
import { draftTarget, validateBinding, validateTransport } from '../src/modules/assets/databases/connection-policy.ts'
import { assertSchema, assertScopedGrants, protectedValue } from '../src/modules/assets/databases/drivers/mysql-privacy.ts'
import { buildConnectionStrings, databaseCreateSchema, databaseData } from '../src/modules/assets/databases/schema.ts'
import { databaseDTO, queryLogDTO } from '../src/modules/assets/databases/service.ts'
import { withDatabaseTransport } from '../src/modules/assets/databases/connector.ts'
import { connectSsh } from '../src/modules/assets/server-logs.ts'

const makeSecret = () => randomBytes(32).toString('hex')
const superAdmin = { id: 11, isSuperAdmin: true }
const reader = { id: 12, permissions: ['asset:database:view'] }
const direct = {
  engine: 'MYSQL', env: 'TEST', host: 'db.example.org', port: 3306, databaseName: 'reports',
  username: 'reader', useSsl: true, connectionMode: 'DIRECT'
}
const isDenied = error => error.statusCode === 403
const invalid = error => error.statusCode === 400

function configure(t, options) {
  const previous = Object.fromEntries(Object.keys(options).map(k => [k, env[k]]))
  t.after(() => Object.assign(env, previous))
  Object.assign(env, options)
}

test('逐库访问、导出、生产和隧道分别授权，服务维护权限不隐含数据库权限', () => {
  assert.deepEqual(databaseScope(superAdmin, true), {})
  assert.deepEqual(databaseScope({ id: 13, permissions: ['asset:service:manage'] }), { id: { in: [] } })
  assert.deepEqual(databaseScope(reader), { access: { some: { userId: reader.id } }, env: { not: 'PROD' } })
  assert.deepEqual(databaseScope(reader, true).access.some, { userId: reader.id, allowExport: true })
  assert.throws(() => assertDatabasePermissions(reader, { ...direct, env: 'PROD' }), isDenied)
  assert.throws(() => assertDatabasePermissions(reader, { ...direct, connectionMode: 'SSH_CUSTOM' }), isDenied)
  assert.throws(() => assertDatabasePermissions({ ...reader, permissions: ['asset:database:tunnel'] },
    { ...direct, connectionMode: 'SSH_SERVER' }), isDenied)
})

test('草稿及更新仅允许原目标复用旧密文，清空值不回填，连接身份变化后须重新输入', t => {
  configure(t, { ASSET_SECRET_KEY: makeSecret() })
  const password = makeSecret()
  const sshPassword = makeSecret()
  const draft = { ...direct, connectionMode: 'SSH_CUSTOM', sshHost: 'jump.example.org', sshPort: 22, sshAccount: 'tunnel' }
  const old = { ...draft, passwordEncrypted: encryptAssetSecret(password), sshPasswordEncrypted: encryptAssetSecret(sshPassword) }
  const resolved = draftTarget(draft, old, superAdmin)
  assert.ok(resolved.password === password && resolved.sshPassword === sshPassword)
  for (const clear of [null, '']) {
    const target = draftTarget({ ...draft, password: clear, sshPassword: clear }, old, superAdmin)
    assert.ok(!target.password && !target.sshPassword)
    assert.equal(databaseData({ password: clear }).passwordEncrypted, null)
  }
  assert.deepEqual(databaseData({}), {})
  for (const change of [{ host: 'new.example.org' }, { port: 3307 }, { env: 'PROD' }, { databaseName: 'orders' },
    { username: 'other' }, { engine: 'MARIADB' }, { useSsl: false }, { connectionMode: 'DIRECT' },
    { sshPort: 2200 }, { sshHost: 'other.example.org' }, { sshAccount: 'other' }]) {
    assert.throws(() => validateBinding(old, { ...old, ...change }, change, superAdmin), invalid)
    assert.throws(() => draftTarget({ ...draft, ...change }, old, superAdmin), invalid)
  }
  assert.throws(() => draftTarget({ ...draft, port: 3307, password: makeSecret() }, old, superAdmin), invalid)
  const updated = draftTarget({ ...draft, port: 3307, password: makeSecret(), sshPassword: makeSecret() }, old, superAdmin)
  assert.ok(updated.password !== password && updated.sshPassword !== sshPassword)
  assert.equal(draftTarget(direct, null, reader).restrictSchema, true)
  configure(t, { NODE_ENV: 'production' })
  assert.equal(draftTarget({ ...direct, env: 'PROD', databaseName: null }, null, superAdmin).restrictSchema, false)
  assert.equal(draftTarget({ ...direct, env: 'PROD' }, null, { ...reader, permissions: ['asset:database:view', 'asset:database:production'] }).restrictSchema, true)
})

test('数据库连接支持自由开关 TLS；启用 TLS 时仍严格校验证书与 IP 证书域名映射', t => {
  configure(t, { NODE_ENV: 'production', ASSET_DB_TLS_NAMES: '{}' })
  assert.equal(databaseCreateSchema.parse({ name: '示例', ...direct, useSsl: undefined }).useSsl, false)
  assert.equal(validateTransport(direct), direct.host)
  assert.equal(validateTransport({ ...direct, env: 'PROD' }), direct.host)
  assert.equal(validateTransport({ ...direct, port: 3307 }), direct.host)
  assert.equal(validateTransport({ ...direct, useSsl: false }), direct.host)
  const ip = { ...direct, env: 'PROD', host: '192.0.2.9' }
  assert.equal(validateTransport({ ...ip, useSsl: false }), ip.host)
  assert.equal(validateBinding(null, { ...ip, useSsl: false }, {}, superAdmin), false)
  assert.throws(() => validateTransport(ip), invalid)
  env.ASSET_DB_TLS_NAMES = JSON.stringify({ '192.0.2.9:3306': 'db.example.org' })
  assert.equal(validateTransport(ip), 'db.example.org')
})

test('沿用台账 SSH 登录和自定义跳板机，开启 TLS 时的传输校验仍在建立隧道前检查', async t => {
  configure(t, { NODE_ENV: 'production', ASSET_DB_TLS_NAMES: '{}' })
  const hosts = []
  t.mock.method(Client.prototype, 'connect', function ({ host }) {
    hosts.push(host)
    this.emit('ready')
    return this
  })
  t.mock.method(Client.prototype, 'end', () => {})
  t.mock.method(Client.prototype, 'forwardOut', (_src, _port, _dest, _targetPort, done) => done(null, new PassThrough()))

  const ctx = { id: 3, ip: 'server.example.org', internalIp: '192.0.2.1', port: 22,
    username: 'test', password: makeSecret(), credentialSource: 'PERSONAL' }
  const connection = await connectSsh(ctx)
  connection.end()
  assert.equal(ctx.connectedHost, ctx.internalIp)
  const target = { ...direct, connectionMode: 'SSH_CUSTOM', sshHost: 'jump.example.org',
    sshAccount: 'tunnel', sshPassword: makeSecret() }
  await assert.rejects(withDatabaseTransport({ ...target, host: '192.0.2.9', useSsl: true }, () => assert.fail()), invalid)
  assert.deepEqual(hosts, [ctx.internalIp])
  const result = await withDatabaseTransport({ ...target, host: '192.0.2.9', useSsl: false }, async resolved => resolved)
  assert.equal(result.usedSshTunnel, true)
  assert.equal(result.tunnelStream.destroyed, true)
  assert.deepEqual(hosts, [ctx.internalIp, target.sshHost])
})

test('只读、写入专用账号校验实际授权，拒绝跨库、系统库、全局权限与未知角色', () => {
  const target = { ...direct, restrictSchema: true }
  assertSchema(target, 'reports')
  assert.throws(() => assertSchema(target, 'another'), isDenied)
  assert.throws(() => assertSchema({ ...target, databaseName: 'mysql' }, null), isDenied)
  const usage = 'GRANT USAGE ON *.* TO reader'
  const select = 'GRANT SELECT, SHOW VIEW ON `reports`.* TO reader'
  const write = 'GRANT SELECT, UPDATE ON `reports`.`items` TO writer'
  assertScopedGrants([usage, select], 'reports', false)
  assertScopedGrants([usage, write], 'reports', true)
  assertScopedGrants(['GRANT SELECT ON `team\\_data`.* TO reader'], 'team_data', false)
  assert.throws(() => assertScopedGrants(['GRANT SELECT ON `team_data`.* TO reader'], 'team_data', false), isDenied)
  for (const grants of [[], [usage], [write], [select + ' WITH GRANT OPTION'], [select, 'GRANT SELECT ON *.* TO reader'],
    [select, 'GRANT ALL PRIVILEGES ON `reports`.* TO reader'], [select, 'GRANT SELECT ON `other`.* TO reader'],
    [select, 'GRANT another_role TO reader']]) {
    assert.throws(() => assertScopedGrants(grants, 'reports', false), isDenied)
  }
})

test('结果脱敏校验原始列与别名，受限连接隐藏来源不明的文本、JSON 和二进制值', () => {
  for (const name of ['password_hash', 'accessToken', 'api_key', 'privateKey', '手机号', 'email']) {
    assert.equal(protectedValue('value', { orgName: name, name: 'display' }, false), ASSET_SECRET_MASK)
    assert.equal(protectedValue('value', { orgName: 'display', name }, true), ASSET_SECRET_MASK)
  }
  assert.equal(protectedValue('derived', { name: 'label', orgName: '' }, true), ASSET_SECRET_MASK)
  assert.equal(protectedValue('derived', { name: 'label', orgName: '' }, false), 'derived')
  assert.equal(protectedValue({ key: 'value' }, { name: 'record', orgName: 'record' }, true), ASSET_SECRET_MASK)
  assert.deepEqual(protectedValue({ key: 'value' }, { name: 'record', orgName: 'record' }, false), { key: 'value' })
  assert.equal(protectedValue(Buffer.from('data'), { name: 'data', orgName: 'data' }, true), ASSET_SECRET_MASK)
  assert.equal(protectedValue('ok', { name: 'label', orgName: 'label' }, true), 'ok')
  assert.equal(protectedValue(5, { name: 'count', orgName: '' }, true), 5)
})

test('旧掩码、连接示例、查询历史、预览与二次验证均不回显输入内容', () => {
  const marker = makeSecret()
  assert.equal(maskAssetSecret(marker), ASSET_SECRET_MASK)
  const row = { ...direct, serviceLinks: [], access: [], passwordEncrypted: marker, sshPasswordEncrypted: marker,
    passwordMask: marker, sshPasswordMask: marker, lastCheckError: marker, createdAt: new Date(), updatedAt: new Date() }
  const dto = databaseDTO(row, false, reader)
  assert.ok(!JSON.stringify(dto).includes(marker))
  assert.equal(dto.sshPasswordMask, ASSET_SECRET_MASK)
  const history = queryLogDTO({ sqlText: marker, errorMessage: marker, createdAt: new Date(),
    statementType: 'DML', database: { name: 'reports' } })
  assert.ok(!JSON.stringify(history).includes(marker))
  for (const engine of ['MYSQL', 'POSTGRESQL', 'MARIADB', 'REDIS', 'MONGODB', 'SQLSERVER', 'ORACLE', 'DM']) {
    const strings = buildConnectionStrings({ ...direct, engine }, marker)
    assert.ok(strings.masked && !JSON.stringify(strings).includes(marker))
  }
  assert.throws(() => buildConnectionStrings({ ...direct, username: 'invalid name' }), invalid)
  for (const method of ['GET', 'POST']) {
    const summary = buildRequestSummary({ method, query: { filterValue: marker }, isMultipart: () => false,
      routeOptions: { url: '/api/assets/databases/:id/tables/:table/preview' },
      body: { sql: marker, loginPassword: marker, filterValue: marker } })
    assert.ok(!summary.includes(marker))
  }
})

test('生产启动缺少独立资产密钥只提示，旧凭据可读且仍加密存储', t => {
  configure(t, { NODE_ENV: 'production', JWT_SECRET: makeSecret(), YUNXIAO_TOKEN_SECRET: makeSecret(),
    ASSET_SECRET_KEY: '', CORS_ORIGIN: '', TRUST_PROXY: true })
  const { errors, warnings } = validateRuntimeSecurity()
  assert.deepEqual(errors, [])
  assert.equal(warnings.length, 1)
  assert.match(warnings[0], /ASSET_SECRET_KEY/)
  const secret = makeSecret()
  const encrypted = encryptAssetSecret(secret)
  assert.ok(!encrypted.includes(secret))
  assert.ok(decryptAssetSecret(encrypted) === secret)
  env.ASSET_SECRET_KEY = makeSecret()
  assert.ok(decryptAssetSecret(encrypted) === secret)
  env.YUNXIAO_TOKEN_SECRET = makeSecret()
  assert.throws(() => decryptAssetSecret(encrypted))
})

import assert from 'node:assert/strict'
import { createHash, randomBytes } from 'node:crypto'
import { test } from 'node:test'
import { env, validateProductionSecurityEnv } from '../src/config/env.ts'
import { ASSET_SECRET_MASK, encryptAssetSecret, maskAssetSecret, reencryptLegacyAssetSecret } from '../src/lib/crypto.ts'
import { buildRequestSummary } from '../src/lib/request-meta.ts'
import { databaseScope, assertDatabasePermissions } from '../src/modules/assets/databases/access.ts'
import { draftTarget, validateBinding, validateTransport } from '../src/modules/assets/databases/connection-policy.ts'
import { assertSchema, assertScopedGrants, protectedValue } from '../src/modules/assets/databases/drivers/mysql-privacy.ts'
import { buildConnectionStrings, databaseCreateSchema, databaseData } from '../src/modules/assets/databases/schema.ts'
import { databaseDTO, queryLogDTO } from '../src/modules/assets/databases/service.ts'
import { sshHostVerifier } from '../src/modules/assets/trusted-hosts.ts'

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
})

test('生产连接按环境与目标精确匹配，强制 TLS 和证书域名，禁止关闭验证', t => {
  configure(t, { NODE_ENV: 'production', ASSET_DB_ALLOWED_TARGETS: '', ASSET_DB_TLS_NAMES: '{}' })
  assert.equal(databaseCreateSchema.parse({ name: '示例', ...direct, useSsl: undefined }).useSsl, true)
  assert.throws(() => validateTransport(direct), isDenied)
  env.ASSET_DB_ALLOWED_TARGETS = 'TEST/db.example.org:3306,PROD/192.0.2.9:3306'
  assert.equal(validateTransport(direct), direct.host)
  assert.throws(() => validateTransport({ ...direct, env: 'PROD' }), isDenied)
  assert.throws(() => validateTransport({ ...direct, port: 3307 }), isDenied)
  assert.throws(() => validateTransport({ ...direct, useSsl: false }), invalid)
  const ip = { ...direct, env: 'PROD', host: '192.0.2.9' }
  assert.throws(() => validateTransport(ip), invalid)
  env.ASSET_DB_TLS_NAMES = JSON.stringify({ '192.0.2.9:3306': 'db.example.org' })
  assert.equal(validateTransport(ip), 'db.example.org')
  assert.throws(() => validateBinding(null, { ...ip, useSsl: false }, {}, superAdmin), invalid)
})

test('SSH 主机密钥按服务器身份和地址绑定，缺失、错误或串用指纹均拒绝', t => {
  const key = randomBytes(48)
  const fingerprint = 'SHA256:' + createHash('sha256').update(key).digest('base64').replace(/=+$/, '')
  configure(t, { ASSET_SSH_HOST_KEYS: JSON.stringify({ 'server/3@jump.example.org:22': fingerprint }) })
  const verify = sshHostVerifier('jump.example.org', 22, 3)
  assert.ok(verify(key))
  assert.equal(verify(randomBytes(48)), false)
  for (const id of [4, undefined]) assert.throws(() => sshHostVerifier('jump.example.org', 22, id), invalid)
  assert.throws(() => sshHostVerifier('jump.example.org', 2200, 3), invalid)
  env.ASSET_SSH_HOST_KEYS = '{'
  assert.throws(() => sshHostVerifier('jump.example.org', 22, 3), error => error.statusCode === 503)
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
  assert.equal(protectedValue({ key: 'value' }, { name: 'record', orgName: 'record' }, true), ASSET_SECRET_MASK)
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

test('生产环境拒绝复用其他用途的密钥，无法认证的旧密文不能被覆盖', t => {
  const cfg = { nodeEnv: 'production', jwtSecret: makeSecret(), yunxiaoTokenSecret: makeSecret(), trustProxy: true }
  for (const assetSecretKey of [cfg.jwtSecret, cfg.yunxiaoTokenSecret, cfg.jwtSecret + ':asset-secret-key-v1']) {
    assert.ok(validateProductionSecurityEnv({ ...cfg, assetSecretKey }).errors.length)
  }
  configure(t, { ASSET_SECRET_KEY: makeSecret() })
  const encrypted = encryptAssetSecret(makeSecret())
  assert.equal(reencryptLegacyAssetSecret(encrypted), null)
  env.ASSET_SECRET_KEY = makeSecret()
  assert.throws(() => reencryptLegacyAssetSecret(encrypted))
})

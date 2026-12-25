// 仅显式运行。所有迁移、写入和驱动测试仅在本轮创建并校验归属的本地隔离库内执行。
import 'dotenv/config'
import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { test } from 'node:test'
import Fastify from 'fastify'
import bcrypt from 'bcryptjs'
import ExcelJS from 'exceljs'
import mysql from 'mysql2/promise'
import { withIsolatedTempDatabase } from './isolated-temp-db.mjs'

const fresh = () => randomBytes(32).toString('hex')
test('数据库安全升级、逐库授权、二次验证、导出和驱动脱敏', async () => {
  const url = new URL(process.env.DATABASE_URL)
  assert.ok(['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname))
  assert.notEqual(process.env.NODE_ENV?.trim().toLowerCase(), 'production')
  const host = url.hostname.replace(/^\[|\]$/g, '')
  const port = Number(url.port || 3306)
  const user = decodeURIComponent(url.username)
  const password = decodeURIComponent(url.password)
  const admin = await mysql.createConnection({ host, port, user, password })
  try {
    const result = await withIsolatedTempDatabase(admin, async ({ dbName }) => {
      url.pathname = '/' + dbName
      process.env.DATABASE_URL = url.href
      process.env.JWT_SECRET = fresh()
      process.env.YUNXIAO_TOKEN_SECRET = fresh()
      process.env.ASSET_SECRET_KEY = ''
      process.env.ASSET_DB_ALLOWED_TARGETS = ''
      const { ensureDatabaseSchema } = await import('../src/lib/db-bootstrap.ts')
      const { DDL_MIGRATIONS } = await import('../src/lib/db-migrations.ts')
      const { databaseSecurityMigration } = await import('../src/lib/db-database-security.ts')
      const upgrade = () => ensureDatabaseSchema({ databaseUrl: url.href, autoMigrate: true })
      // 模拟旧版首次安装，再按正式启动流程升级。
      const pending = DDL_MIGRATIONS.splice(DDL_MIGRATIONS.indexOf(databaseSecurityMigration))
      assert.equal(pending[0], databaseSecurityMigration)
      try {
        await upgrade()
      } finally {
        DDL_MIGRATIONS.push(...pending)
      }
      const { prisma } = await import('../src/lib/prisma.ts')
      const app = Fastify()
      try {
        assert.equal((await prisma.$queryRaw`SELECT DATABASE() AS db`)[0].db, dbName)
        const { env } = await import('../src/config/env.ts')
        const { migrateSnippetText } = await import('../src/modules/assets/databases/snippets.ts')
        const { migrateDatabaseCredentials } = await import('../src/modules/assets/databases/credential-migration.ts')
        const { encryptAssetSecret, decryptAssetSecret, ASSET_SECRET_MASK } = await import('../src/lib/crypto.ts')
        const { registerAuthPlugin } = await import('../src/plugins/auth.ts')
        const { registerErrorHandler } = await import('../src/lib/errors.ts')
        const { markUserLoggedInToday } = await import('../src/lib/login-session.ts')
        const { assetRoutes } = await import('../src/modules/assets/routes.ts')
        const { mysqlDriver } = await import('../src/modules/assets/databases/drivers/mysql.ts')
        const { loadResolvedDatabaseTarget } = await import('../src/modules/assets/databases/connector.ts')
        const actors = new Map()
        const loginPassword = fresh()
        const dbSecret = fresh()
        const passwordHash = await bcrypt.hash(loginPassword, 4)
        const makeActor = async (permissions, isSuperAdmin = false) => {
          const row = await prisma.user.create({
            data: { username: fresh().slice(0, 16), realName: '权限测试', passwordHash }
          })
          const actor = { ...row, permissions, isSuperAdmin, roles: [] }
          markUserLoggedInToday(row.id)
          actors.set(row.id, actor)
          return actor
        }
        const owner = await makeActor([], true)
        const member = await makeActor(['asset:database:view', 'asset:database:query', 'asset:database:manage',
          'asset:database:export', 'asset:export', 'asset:secret:reveal', 'asset:audit:view'])
        const other = await makeActor(member.permissions)
        const service = await makeActor(['asset:service:manage', 'asset:service:view'])
        const role = await prisma.role.create({ data: { name: '普通成员', code: 'MEMBER' } })
        await prisma.rolePermission.createMany({ data: ['view', 'query', 'export'].map(action => ({
          roleId: role.id, permissionCode: 'asset:database:' + action
        })) })
        const marker = fresh()
        const base = { host: 'db.invalid', username: 'test_reader', databaseName: 'reports', port: 3306 }
        const legacy = await prisma.assetDatabase.create({
          data: { ...base, name: '原有连接', env: 'PROD', useSsl: false, passwordEncrypted: encryptAssetSecret(dbSecret),
            passwordMask: marker, lastCheckError: marker }
        })
        await prisma.assetDatabaseQueryLog.create({ data: { sqlText: marker, errorMessage: marker, databaseId: legacy.id } })
        await prisma.assetAuditLog.create({ data: { targetType: 'DATABASE', targetId: legacy.id,
          targetLabel: legacy.name, action: 'SQL_WRITE', detail: marker } })
        await prisma.operationLog.create({ data: { module: '资源台账', action: '预览', method: 'GET',
          route: '/api/assets/databases/:id/tables/:table/preview', statusCode: 200, durationMs: 1, summary: marker } })
        env.ASSET_SECRET_KEY = fresh()
        assert.ok((await upgrade()).executedMigrations.includes(databaseSecurityMigration.id))
        const migrated = await prisma.assetDatabase.findUniqueOrThrow({ where: { id: legacy.id } })
        assert.equal(migrated.passwordMask, ASSET_SECRET_MASK)
        assert.equal(migrated.lastCheckError, null)
        assert.ok(migrated.passwordEncrypted === legacy.passwordEncrypted)
        assert.equal(migrated.useSsl, true)
        const [sslDefault] = await prisma.$queryRaw`SELECT COLUMN_DEFAULT AS enabled FROM information_schema.COLUMNS
          WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'asset_databases' AND COLUMN_NAME = 'use_ssl'`
        assert.equal(Number(sslDefault.enabled), 1)
        assert.deepEqual(await migrateDatabaseCredentials(prisma), { migrated: 1, unreadable: 0 })
        env.YUNXIAO_TOKEN_SECRET = fresh()
        const rotated = await prisma.assetDatabase.findUniqueOrThrow({ where: { id: legacy.id } })
        assert.ok(rotated.passwordEncrypted !== legacy.passwordEncrypted)
        assert.ok(decryptAssetSecret(rotated.passwordEncrypted) === dbSecret)
        assert.deepEqual(await migrateDatabaseCredentials(prisma), { migrated: 0, unreadable: 0 })
        assert.equal(await prisma.assetDatabaseAccess.count(), 0)
        assert.equal((await prisma.assetDatabaseQueryLog.findFirst()).errorMessage, null)
        assert.equal((await prisma.assetDatabaseQueryLog.findFirst()).sqlText, '[SELECT] 已脱敏')
        assert.equal((await prisma.assetAuditLog.findFirst()).detail, null)
        assert.equal((await prisma.operationLog.findFirst()).summary, null)
        assert.deepEqual((await prisma.rolePermission.findMany()).map(p => p.permissionCode), ['asset:database:view'])

        registerErrorHandler(app)
        await registerAuthPlugin(app, async id => actors.get(id))
        await assetRoutes(app)
        const request = async (actor, method, path, payload, status = 200) => {
          const headers = { authorization: 'Bearer ' + app.jwt.sign({ id: actor.id, tv: 0 }) }
          const res = await app.inject({ method, url: '/api/assets/' + path, headers, payload })
          assert.equal(res.statusCode, status, method + ' ' + path + ' returned ' + res.statusCode)
          assert.equal(res.headers['cache-control'], 'no-store')
          return res
        }
        const input = { ...base, env: 'TEST', useSsl: false, name: '授权连接' }
        const { id } = (await request(owner, 'POST', 'databases', {
          ...input, password: dbSecret, accessUserIds: [member.id], exportUserIds: []
        })).json()
        const path = 'databases/' + id
        const productionPath = 'databases/' + legacy.id
        await request(owner, 'PATCH', productionPath, { accessUserIds: [member.id] })
        await request(member, 'GET', productionPath, undefined, 404)
        const related = await prisma.assetService.create({ data: { name: '服务', hostIp: '192.0.2.11', port: 8901 } })
        await prisma.assetServiceDatabase.createMany({ data: [id, legacy.id].map(databaseId => ({
          databaseId, serviceId: related.id
        })) })
        await request(service, 'GET', 'databases', undefined, 403)
        const linked = async actor => (await request(actor, 'GET', 'services')).json().items[0].databases
        assert.equal((await linked(service)).length, 0)
        assert.equal((await linked(other)).length, 0)
        assert.deepEqual((await linked(member)).map(d => d.databaseId), [id])
        assert.equal((await linked(owner)).length, 2)
        assert.equal((await request(other, 'GET', 'databases')).json().items.length, 0)
        assert.equal((await request(member, 'GET', 'summary')).json().databases.total, 1)
        const list = (await request(member, 'GET', 'databases')).json().items
        assert.equal(list.length, 1)
        assert.equal(list[0].canExport, false)
        assert.equal(list[0].accessUserIds, undefined)
        assert.equal(list[0].passwordMask, ASSET_SECRET_MASK)
        assert.ok(!JSON.stringify(list).includes(dbSecret))
        await request(other, 'GET', path, undefined, 404)
        await request(other, 'POST', path + '/query', { sql: 'SELECT 1' }, 404)
        await request(other, 'POST', path + '/reveal', { loginPassword }, 404)
        await request(member, 'POST', path + '/export', { sql: 'SELECT 1' }, 404)
        await request(member, 'PATCH', path, { accessUserIds: [other.id] }, 403)
        await request(member, 'POST', path + '/connection-strings', { includePassword: true }, 403)
        assert.ok(!(await request(owner, 'POST', path + '/connection-strings', {})).body.includes(dbSecret))
        await request(member, 'POST', path + '/reveal', {}, 400)
        await request(member, 'POST', path + '/reveal', { loginPassword: fresh() }, 403)
        assert.ok((await request(member, 'POST', path + '/reveal', { loginPassword })).json().value === dbSecret)
        await request(owner, 'POST', 'databases/test-draft', { ...input, id, port: 3307 }, 400)
        await request(owner, 'PATCH', path, { host: 'new.invalid' }, 400)
        await request(member, 'PATCH', path, { port: 3307, password: fresh() }, 403)
        await request(member, 'POST', path + '/query', { sql: "DELETE FROM reports WHERE note = '" + marker + "'" }, 403)
        const history = (await request(member, 'GET', path + '/history')).json()
        assert.equal(history.items[0].status, 'BLOCKED')
        assert.ok(!JSON.stringify(history).includes(marker))
        await request(member, 'POST', 'databases/snippets', { databaseId: id, title: '共享', sqlText: 'SELECT 1', scope: 'TEAM' })
        assert.equal((await request(other, 'POST', 'databases/snippets/search', {})).json().items.length, 0)
        const saved = await prisma.assetDatabaseSnippet.findFirstOrThrow()
        const oldSnippet = await prisma.assetDatabaseSnippet.create({
          data: { databaseId: id, sqlText: 'SELECT 3', title: '旧收藏', scope: 'PERSONAL', ownerId: member.id }
        })
        await migrateSnippetText(prisma)
        const readSaved = () => prisma.assetDatabaseSnippet.findUniqueOrThrow({ where: { id: oldSnippet.id } })
        const migratedSnippet = await readSaved()
        assert.ok(!migratedSnippet.sqlText.includes('SELECT'))
        await migrateSnippetText(prisma)
        assert.ok((await readSaved()).sqlText === migratedSnippet.sqlText)
        const matched = await request(member, 'POST', 'databases/snippets/search', { keyword: 'select 3' })
        assert.equal(matched.json().items[0].sqlText, 'SELECT 3')
        assert.ok(!saved.sqlText.includes('SELECT'))
        const find = (await request(member, 'POST', 'databases/snippets/search', { keyword: 'select 1' })).json()
        assert.equal(find.items[0].sqlText, 'SELECT 1')
        const personal = (await request(member, 'POST', 'databases/snippets', {
          databaseId: id, title: '私人', sqlText: 'SELECT 2', scope: 'PERSONAL'
        })).json().snippet
        await request(owner, 'PATCH', 'databases/snippets/' + personal.id, { title: '修改' }, 404)
        await request(owner, 'DELETE', 'databases/snippets/' + personal.id, undefined, 404)
        await request(owner, 'GET', 'excel/export?mode=full', undefined, 403)
        const exportSheet = async () => {
          const wb = new ExcelJS.Workbook()
          await wb.xlsx.load((await request(member, 'GET', 'excel/export?mode=masked')).rawPayload)
          assert.ok(!JSON.stringify(wb.worksheets.map(s => s.getSheetValues())).includes(dbSecret))
          return wb.getWorksheet('数据库管理')
        }
        assert.equal(await exportSheet(), undefined)
        await request(owner, 'PATCH', path, { accessUserIds: [member.id], exportUserIds: [member.id] })
        assert.equal((await exportSheet()).rowCount, 2)
        assert.ok(!(await upgrade()).executedMigrations.includes(databaseSecurityMigration.id))
        assert.ok((await loadResolvedDatabaseTarget(id, member, true)).password === dbSecret)
        for (let i = 0; i < 5; i++) await request(member, 'POST', path + '/reveal', { loginPassword: fresh() }, 403)
        await request(member, 'POST', path + '/reveal', { loginPassword }, 429)
        await request(owner, 'PATCH', path, { host: 'new.invalid', password: fresh() })
        await request(member, 'GET', path, undefined, 404)
        assert.equal((await request(owner, 'POST', 'databases/snippets/search', {})).json().items.length, 0)
        const detached = (await request(member, 'POST', 'databases/snippets/search', {})).json()
        assert.equal(detached.items.length, 3)
        assert.ok(detached.items.every(sn => sn.databaseId === null && sn.scope === 'PERSONAL'))
        await request(owner, 'PATCH', path, { password: null })
        assert.equal((await request(owner, 'GET', path)).json().database.hasPassword, false)

        // 仅在隔离库内用本机连接核对 mysql2 的列来源、重名列及结果序列化，连接凭据不入库。
        const target = { host, port, username: user, password, env: 'TEST', useSsl: false,
          databaseName: dbName, connectionMode: 'DIRECT', engine: 'MYSQL', userId: owner.id }
        const query = await mysqlDriver.executeQuery(target, {
          schema: dbName, queryId: 'local', readOnlySession: true, maxRows: 10, timeoutSec: 5,
          statementType: 'SELECT', sql: 'SELECT id AS shown, password_hash AS shown, real_name FROM users LIMIT 1'
        })
        assert.equal(typeof query.rows[0].shown, 'number')
        assert.equal(query.rows[0].shown_1, ASSET_SECRET_MASK)
        assert.equal(query.rows[0].real_name, '权限测试')
        const preview = await mysqlDriver.previewTable(target, dbName, 'users', { page: 1, pageSize: 10 })
        assert.equal(preview.rows[0].password_hash, ASSET_SECRET_MASK)
      } finally {
        await app.close()
        await prisma.$disconnect()
      }
    })
    assert.ok(result.getCleanupResult().dropped)
  } finally {
    await admin.end()
  }
})

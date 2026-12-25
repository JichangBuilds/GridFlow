import assert from 'node:assert/strict'
import { test } from 'node:test'
import Fastify from 'fastify'
import {
  ASSET_READ_PERMISSIONS,
  expandPermissionDependencies,
  isDatabaseOnlineSupported,
  MEMBER_DEFAULT_PERMISSIONS,
  OPS_DEFAULT_PERMISSIONS
} from '@proj-manager/shared'
import { registerErrorHandler } from '../src/lib/errors.ts'
import { registerDatabaseRoutes } from '../src/modules/assets/databases/routes.ts'
import {
  DatabaseOpError,
  inspectSql,
  scanSqlStatements,
  validateExplainSql,
  validateSqlForExecution
} from '../src/modules/assets/databases/sql-guard.ts'
import { assertSafeHost, buildConnectionStrings } from '../src/modules/assets/databases/schema.ts'
import {
  exportDataDictToMarkdown,
  exportDataDictToXlsx,
  exportQueryToCsv,
  exportQueryToJson,
  exportQueryToXlsx
} from '../src/modules/assets/databases/exporter.ts'
import { allocateQuerySlot, cancelActiveQuery } from '../src/modules/assets/databases/connector.ts'
import { buildRequestSummary } from '../src/lib/request-meta.ts'
import { resolveOperationMeta } from '../src/modules/system/operation-catalog.ts'

test('sql-guard: 词法扫描正确处理字符串分号、注释与多语句堆叠攻击', () => {
  const okSingle = scanSqlStatements("-- 查询用户\nSELECT 'a; DROP TABLE users' AS txt, id FROM users WHERE name = 'x/*y*/'; ")
  assert.equal(okSingle.statements.length, 1)
  assert.equal(okSingle.hasExecutableComment, false)

  const multi = scanSqlStatements('SELECT 1; DELETE FROM users WHERE id = 1')
  assert.equal(multi.statements.length, 2)
  assert.throws(
    () => inspectSql('SELECT 1; DELETE FROM users WHERE id = 1'),
    (err) => err instanceof DatabaseOpError && err.code === 'SQL_MULTI_STATEMENT'
  )

  assert.throws(
    () => inspectSql('SELECT /*!50000 1 */'),
    (err) => err instanceof DatabaseOpError && err.code === 'SQL_DANGEROUS_BLOCKED'
  )
})

test('sql-guard: 只读语句识别、高危语句硬拦截与无 WHERE 写操作拦截', () => {
  // 合法只读
  for (const [sql, expectedType] of [
    ['SELECT * FROM orders LIMIT 10', 'SELECT'],
    ['WITH cte AS (SELECT id FROM orders) SELECT * FROM cte', 'SELECT'],
    ['SHOW TABLES', 'SHOW'],
    ['DESC users', 'SHOW'],
    ['EXPLAIN SELECT * FROM users WHERE id = 1', 'EXPLAIN']
  ]) {
    const res = inspectSql(sql)
    assert.equal(res.isReadOnly, true, sql)
    assert.equal(res.statementType, expectedType, sql)
    assert.equal(res.blockReason, null, sql)
  }

  // 绝对禁止语句
  for (const dangerous of [
    "SELECT * FROM users INTO OUTFILE '/tmp/x'",
    "SELECT LOAD_FILE('/etc/passwd')",
    'DROP DATABASE prod_db',
    'GRANT ALL ON *.* TO root',
    'SHUTDOWN',
    'SET GLOBAL max_connections = 1000',
    'UPDATE users SET active = 0',
    'DELETE FROM users',
    // 子查询里藏 WHERE 但顶层无 WHERE，同样必须拦截
    'UPDATE users SET name = (SELECT name FROM other WHERE id = 1)'
  ]) {
    const res = inspectSql(dangerous)
    assert.equal(res.blockCode, 'SQL_DANGEROUS_BLOCKED', `应硬拦截: ${dangerous}`)
  }

  // 合法带顶层 WHERE 的 UPDATE
  const safeUpdate = inspectSql("UPDATE users SET name = 'a' WHERE id = 1")
  assert.equal(safeUpdate.statementType, 'DML')
  assert.equal(safeUpdate.isReadOnly, false)
  assert.equal(safeUpdate.blockReason, null)
})

test('sql-guard: 只读锁、写权限、生产库名称二次校验与 EXPLAIN 限制', () => {
  // 只读锁拦截 FOR UPDATE 与 DML
  assert.throws(
    () =>
      validateSqlForExecution('SELECT * FROM users WHERE id = 1 FOR UPDATE', {
        dbReadOnly: true,
        allowWritePermission: true,
        env: 'PROD'
      }),
    (err) => err instanceof DatabaseOpError && err.code === 'SQL_READONLY'
  )
  assert.throws(
    () =>
      validateSqlForExecution('UPDATE users SET active = 1 WHERE id = 1', {
        dbReadOnly: true,
        allowWritePermission: true,
        confirmed: true,
        env: 'TEST'
      }),
    (err) => err instanceof DatabaseOpError && err.code === 'SQL_READONLY'
  )

  // 未授权写权限
  assert.throws(
    () =>
      validateSqlForExecution('UPDATE users SET active = 1 WHERE id = 1', {
        dbReadOnly: false,
        allowWritePermission: false,
        confirmed: true,
        env: 'TEST'
      }),
    (err) => err instanceof DatabaseOpError && err.code === 'SQL_WRITE_FORBIDDEN'
  )

  // 未二次确认返回 409 SQL_CONFIRM_REQUIRED
  assert.throws(
    () =>
      validateSqlForExecution('UPDATE users SET active = 1 WHERE id = 1', {
        dbReadOnly: false,
        allowWritePermission: true,
        confirmed: false,
        env: 'PROD',
        databaseDisplayName: '核心平台生产主库'
      }),
    (err) =>
      err instanceof DatabaseOpError &&
      err.statusCode === 409 &&
      err.code === 'SQL_CONFIRM_REQUIRED' &&
      err.meta?.requireNameMatch === true
  )

  // 生产库核对连接名错误拦截，核对一致放行
  assert.throws(
    () =>
      validateSqlForExecution('UPDATE users SET active = 1 WHERE id = 1', {
        dbReadOnly: false,
        allowWritePermission: true,
        confirmed: true,
        confirmDatabaseName: '错误名称',
        databaseDisplayName: '核心平台生产主库',
        env: 'PROD'
      }),
    (err) => err instanceof DatabaseOpError && err.code === 'SQL_CONFIRM_REQUIRED'
  )

  const passed = validateSqlForExecution('UPDATE users SET active = 1 WHERE id = 1', {
    dbReadOnly: false,
    allowWritePermission: true,
    confirmed: true,
    confirmDatabaseName: '核心平台生产主库',
    databaseDisplayName: '核心平台生产主库',
    env: 'PROD'
  })
  assert.equal(passed.statementType, 'DML')

  // EXPLAIN 仅允许 SELECT
  assert.equal(validateExplainSql('SELECT * FROM users WHERE id = 1;'), 'SELECT * FROM users WHERE id = 1')
  assert.throws(
    () => validateExplainSql('DELETE FROM users WHERE id = 1'),
    (err) => err instanceof DatabaseOpError && err.code === 'SQL_READONLY'
  )
})

test('schema: SSRF 主机校验与多引擎脱敏连接串生成', () => {
  assert.equal(assertSafeHost('10.0.1.25'), '10.0.1.25')
  assert.equal(assertSafeHost('rm-test.mysql.rds.aliyuncs.com'), 'rm-test.mysql.rds.aliyuncs.com')

  for (const bad of ['169.254.169.254', '169.254.10.1', 'metadata.google.internal', '127.0.0.1;rm -rf', 'bad host']) {
    assert.throws(() => assertSafeHost(bad), `应拦截非法/元数据集地址: ${bad}`)
  }

  const masked = buildConnectionStrings(
    { engine: 'MYSQL', host: '10.0.0.8', port: 3306, databaseName: 'his_prod', username: 'readonly', useSsl: false }
  )
  assert.equal(masked.masked, true)
  assert.match(masked.cli, /mysql -h 10\.0\.0\.8 -P 3306 -u readonly -p his_prod/)
  assert.match(masked.prismaUrl, /mysql:\/\/readonly:\*\*\*\*\*\*@10\.0\.0\.8:3306\/his_prod/)

  const secure = buildConnectionStrings(
    { engine: 'MYSQL', host: 'db.local', port: 3306, databaseName: 'his_prod', username: 'readonly', useSsl: true }
  )
  assert.equal(secure.masked, true)
  assert.match(secure.jdbc, /sslMode=VERIFY_IDENTITY/)
  assert.match(secure.cli, /--ssl-mode=VERIFY_IDENTITY .* -p his_prod$/)
  assert.match(secure.springYaml, /password: \*{6}/)

  const pg = buildConnectionStrings(
    { engine: 'POSTGRESQL', host: 'pg.local', port: 5432, databaseName: 'analytics', username: 'pguser', useSsl: true }
  )
  assert.match(pg.jdbc, /^jdbc:postgresql:\/\/pg\.local:5432\/analytics\?sslmode=verify-full$/)
})

test('exporter: 查询结果 CSV/JSON/XLSX 导出（防公式注入）与数据字典导出', async () => {
  const cols = [
    { name: 'id', type: 'INT' },
    { name: 'note', type: 'VARCHAR' }
  ]
  const rows = [
    { id: 1, note: '=CMD("calc")' },
    { id: 2, note: '正常,带逗号"引号"' },
    { id: 3, note: null }
  ]

  const csvBuf = exportQueryToCsv(cols, rows)
  const csvStr = csvBuf.toString('utf8')
  assert.ok(csvStr.startsWith('\uFEFFid,note'), 'CSV 应带 UTF-8 BOM')
  assert.match(csvStr, /"'=CMD\(""calc""\)"/, '应防御 CSV 公式注入并转义引号')

  const jsonBuf = exportQueryToJson(rows)
  assert.equal(JSON.parse(jsonBuf.toString('utf8')).length, 3)

  const xlsxBuf = await exportQueryToXlsx(cols, rows, 'orders')
  assert.ok(xlsxBuf.length > 500)

  const tableMetas = [
    {
      schema: 'his_prod',
      table: 'users',
      tableType: 'TABLE',
      engine: 'InnoDB',
      comment: '用户表',
      ddl: 'CREATE TABLE `users` (`id` int PRIMARY KEY);',
      columns: [
        {
          name: 'id',
          type: 'int(11)',
          dataType: 'int',
          nullable: false,
          key: 'PRI',
          defaultValue: null,
          extra: 'auto_increment',
          comment: '主键',
          ordinalPosition: 1
        }
      ],
      indexes: [
        { name: 'PRIMARY', unique: true, type: 'BTREE', columns: ['id'], comment: null }
      ]
    }
  ]

  const md = exportDataDictToMarkdown('测试库', 'his_prod', tableMetas).toString('utf8')
  assert.match(md, /# 测试库 · 数据字典（his_prod）/)
  assert.match(md, /\| 1 \| `id` \| `int\(11\)` \| NO \| PRI \|/)

  const dictXlsx = await exportDataDictToXlsx('his_prod', tableMetas)
  assert.ok(dictXlsx.length > 500)
})

test('connector: 并发查询槽位限制（每用户上限 2）与手动取消标记', async () => {
  let killCalled = false
  const s1 = allocateQuerySlot(9901, 1, async () => {
    killCalled = true
  })
  const s2 = allocateQuerySlot(9901, 1, async () => {})
  try {
    assert.throws(
      () => allocateQuerySlot(9901, 1, async () => {}),
      (err) => err instanceof DatabaseOpError && err.statusCode === 429 && err.code === 'DB_CONCURRENCY_LIMIT'
    )
    const cancelRes = await cancelActiveQuery(s1.queryId, 9901, false)
    assert.equal(cancelRes.cancelled, true)
    assert.equal(killCalled, true)
    assert.equal(s1.isCancelled(), true)
  } finally {
    s1.release()
    s2.release()
  }
})

test('RBAC 权限依赖链、操作日志目录与请求摘要脱敏保护完整', () => {
  assert.ok(ASSET_READ_PERMISSIONS.includes('asset:database:view'))
  assert.equal(MEMBER_DEFAULT_PERMISSIONS.includes('asset:database:query'), false)
  assert.equal(MEMBER_DEFAULT_PERMISSIONS.includes('asset:database:export'), false)
  assert.equal(MEMBER_DEFAULT_PERMISSIONS.includes('asset:database:execute'), false)
  assert.equal(OPS_DEFAULT_PERMISSIONS.includes('asset:database:execute'), false)

  const expanded = expandPermissionDependencies(['asset:database:execute'])
  assert.ok(expanded.includes('asset:database:query'))
  assert.ok(expanded.includes('asset:database:view'))

  assert.equal(isDatabaseOnlineSupported('MYSQL'), true)
  assert.equal(isDatabaseOnlineSupported('MARIADB'), true)
  assert.equal(isDatabaseOnlineSupported('POSTGRESQL'), false)

  assert.deepEqual(resolveOperationMeta('POST', '/api/assets/databases/:id/query'), {
    module: '资源台账',
    action: '在线执行 SQL 查询'
  })

  for (const url of ['/api/assets/databases', '/api/assets/databases/test-draft', '/api/assets/databases/:id/query']) {
    const summary = buildRequestSummary({
      method: 'POST',
      isMultipart: () => false,
      routeOptions: { url },
      body: { password: 'raw-db-password', sshPassword: 'raw-ssh-pwd', sql: 'SELECT secret FROM t' }
    })
    assert.doesNotMatch(summary ?? '', /raw-db-password|raw-ssh-pwd|SELECT secret/)
    assert.match(summary ?? '', /"fields"/)
  }
})

test('routes: 静态子路由与参数路由不冲突，DatabaseOpError 正确返回状态码与业务错误码', async (t) => {
  const app = Fastify()
  t.after(() => app.close())
  registerErrorHandler(app)
  app.setErrorHandler((err, _req, reply) => {
    if (err instanceof DatabaseOpError) {
      return reply.code(err.statusCode).send({ message: err.message, code: err.code, meta: err.meta })
    }
    throw err
  })

  const actor = {
    id: 1,
    username: 'admin',
    realName: '管理员',
    role: 'ADMIN',
    isSuperAdmin: true,
    permissions: [
      'asset:database:view',
      'asset:database:manage',
      'asset:database:query',
      'asset:database:execute',
      'asset:database:export'
    ]
  }
  const auth = async (req) => {
    req.user = actor
  }
  app.decorate('authenticate', auth)
  app.decorate('requirePermission', () => auth)
  app.decorate('requireAnyPermission', () => auth)
  app.decorate('requireAllPermissions', () => auth)

  registerDatabaseRoutes(app)

  // /databases/test-draft 对不支持的引擎直接返回 400 DB_ENGINE_UNSUPPORTED（验证静态路由命中而非 :id）
  const unsupportedRes = await app.inject({
    method: 'POST',
    url: '/databases/test-draft',
    payload: {
      engine: 'ORACLE',
      host: '10.0.0.1',
      port: 1521,
      username: 'scott'
    }
  })
  assert.equal(unsupportedRes.statusCode, 400)
  assert.equal(unsupportedRes.json().code, 'DB_ENGINE_UNSUPPORTED')

  // /databases/test-draft 拦截元数据地址（SSRF）
  const ssrfRes = await app.inject({
    method: 'POST',
    url: '/databases/test-draft',
    payload: {
      engine: 'MYSQL',
      host: '169.254.169.254',
      port: 3306,
      username: 'root'
    }
  })
  assert.equal(ssrfRes.statusCode, 400)
  assert.match(ssrfRes.json().message, /元数据/)
})


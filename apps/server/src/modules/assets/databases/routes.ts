import type { FastifyInstance } from 'fastify'
import { Prisma } from '@prisma/client'
import { z } from 'zod'
import {
  ASSET_ENV_LIST,
  DATABASE_ENGINE_LIST,
  DATABASE_SNIPPET_SCOPE_LIST,
  hasPermission,
  isAdminUser,
  type DatabaseTableMetaDTO,
  type PermissionCode
} from '@proj-manager/shared'
import { prisma } from '../../../lib/prisma.js'
import { decryptAssetSecret } from '../../../lib/crypto.js'
import { clientIp } from '../../../lib/request-meta.js'
import { databaseKey, databaseScope, lockDatabase, requireDatabaseAccess, updateAccess } from './access.js'
import { changeSnippet, editableSnippet, findSnippets, sealSnippet, snippetDTO } from './snippets.js'
import { draftTarget, validateBinding } from './connection-policy.js'
import { limitSensitiveOperation, verifyDatabaseReveal } from './sensitive-access.js'
import { recordAssetAudit } from '../formatters.js'
import { fail } from '../schema.js'
import {
  allocateQuerySlot,
  cancelActiveQuery,
  getActiveQueryThreadId,
  getDriverForEngine,
  loadResolvedDatabaseTarget,
  withDatabaseTransport
} from './connector.js'
import {
  exportDataDictToMarkdown,
  exportDataDictToXlsx,
  exportQueryToCsv,
  exportQueryToJson,
  exportQueryToXlsx
} from './exporter.js'
import {
  assertSafeHost,
  buildConnectionStrings,
  databaseCreateSchema,
  databaseData,
  databaseDictExportSchema,
  databaseExplainSchema,
  databaseExportQuerySchema,
  databasePatchSchema,
  databaseQueryExecuteSchema,
  databaseServicesSyncSchema,
  databaseSnippetCreateSchema,
  databaseSnippetPatchSchema,
  databaseTablePreviewSchema,
  databaseTestDraftSchema
} from './schema.js'
import {
  compareDatabasesDefault,
  databaseDTO,
  databaseInclude,
  deleteDatabaseRecord,
  queryLogDTO,
  recordQueryLog,
  syncDatabaseServiceBindings,
  testAndPersistDatabaseConnection,
  validateDatabaseReferences
} from './service.js'
import { DatabaseOpError, validateExplainSql, validateSqlForExecution } from './sql-guard.js'

const idParam = (params: unknown) => z.object({ id: z.coerce.number().int().positive() }).parse(params).id
const idQuery = z.coerce.number().int().positive().optional()
const keywordSchema = z.string().trim().max(191).optional()

export function registerDatabaseRoutes(app: FastifyInstance) {
  const perm = (code: PermissionCode) => ({
    preHandler: [app.requireAllPermissions(['asset:database:view', code])]
  })
  const permAny = (codes: readonly PermissionCode[], hint?: string) => ({
    preHandler: [app.requireAnyPermission(codes, hint)]
  })
  const permAll = (codes: readonly PermissionCode[]) => ({
    preHandler: [app.requireAllPermissions(codes)]
  })

  // 1. 关联选择器与台账使用相同的逐库授权
  app.get('/databases', perm('asset:database:view'), async (req) => {
    const q = z
      .object({
        keyword: keywordSchema,
        engine: z.enum(DATABASE_ENGINE_LIST).optional(),
        env: z.enum(ASSET_ENV_LIST).optional(),
        projectId: idQuery,
        serverId: idQuery,
        health: z.enum(['ONLINE', 'FAILED', 'UNCHECKED']).optional(),
        onlyOnlineSupported: z.enum(['true', 'false']).optional()
      })
      .parse(req.query)

    const { keyword: k, health, onlyOnlineSupported, ...where } = q
    const rows = await prisma.assetDatabase.findMany({
      where: {
        ...where,
        AND: databaseScope(req.user),
        lastCheckOk: health === 'ONLINE' ? true : health === 'FAILED' ? false : health === 'UNCHECKED' ? null : undefined
      },
      include: databaseInclude,
      orderBy: { id: 'asc' }
    })

    const canViewCloud = hasPermission(req.user, 'asset:cloud_account:view')
    const list = rows
      .map((r) => databaseDTO(r, canViewCloud, req.user))
      .filter((item) => {
        if (onlyOnlineSupported === 'true' && !item.onlineSupported) return false
        if (!k) return true
        const needle = k.toLowerCase()
        return [
          item.name,
          item.host,
          item.port,
          item.databaseName,
          item.username,
          item.engine,
          item.project?.name,
          item.server?.name,
          item.remark,
          ...item.services.map((s) => s.name)
        ].some((v) => String(v ?? '').toLowerCase().includes(needle))
      })
      .sort(compareDatabasesDefault)

    return { items: list }
  })

  // 2. 单条详情
  app.get('/databases/:id', perm('asset:database:view'), async (req) => {
    const id = idParam(req.params)
    const row = await prisma.assetDatabase.findUnique({ where: databaseKey(id, req.user), include: databaseInclude })
    if (!row) fail(404, '数据库连接记录不存在')
    return {
      database: databaseDTO(row, hasPermission(req.user, 'asset:cloud_account:view'), req.user)
    }
  })

  // 3. 新增数据库
  app.post('/databases', perm('asset:database:manage'), async (req) => {
    const p = databaseCreateSchema.parse(req.body)
    validateBinding(null, p, p, req.user)
    const isReadOnly = p.isReadOnly ?? true
    try {
      return await prisma.$transaction(async (tx) => {
        await validateDatabaseReferences(tx, p)
        const data = databaseData(p)
        const row = await tx.assetDatabase.create({
          data: {
            ...data,
            name: p.name,
            host: assertSafeHost(p.host, '数据库主机地址'),
            username: p.username,
            isReadOnly
          }
        })
        await updateAccess(tx, row.id, req.user, p, 'create')
        if (p.serviceBindings && p.serviceBindings.length > 0) {
          await syncDatabaseServiceBindings(tx, row.id, p.serviceBindings)
        }
        await recordAssetAudit(tx, req.user.id, 'DATABASE', row.id, row.name, 'CREATE')
        return { id: row.id }
      })
    } catch (err) {
      if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
        fail(409, `数据库连接名称「${p.name}」已存在，请更换名称`)
      }
      throw err
    }
  })

  // 4. 编辑数据库
  app.patch('/databases/:id', perm('asset:database:manage'), async (req) => {
    const id = idParam(req.params)
    const p = databasePatchSchema.parse(req.body)
    try {
      return await prisma.$transaction(async (tx) => {
        const old = await lockDatabase(tx, id, req.user)
        const next = { ...old, ...p }
        const changed = validateBinding(old, next, p, req.user)
        const rebind = changed || next.projectId !== old.projectId
        if (!req.user.isSuperAdmin && (rebind || next.isReadOnly !== old.isReadOnly)) {
          fail(403, '仅超级管理员可以更换连接目标、项目或只读策略')
        }
        await validateDatabaseReferences(tx, p)
        const data = databaseData(next.connectionMode === 'SSH_CUSTOM' ? p : {
          ...p, sshPassword: null, sshHost: null, sshAccount: null, sshPort: null
        })
        const row = await tx.assetDatabase.update({ where: { id }, data: {
          ...data,
          ...(next.connectionMode !== 'SSH_SERVER' ? { sshServerId: null } : {}),
          ...(changed ? { lastCheckOk: null, lastCheckAt: null, lastCheckError: null, lastCheckVersion: null } : {})
        } })
        await updateAccess(tx, id, req.user, p, rebind ? 'rebind' : 'update')
        if (rebind) {
          // 原连接的收藏保留给作者，禁止转交给新连接的访问者。
          await tx.assetDatabaseSnippet.updateMany({
            where: { databaseId: id }, data: { databaseId: null, scope: 'PERSONAL' }
          })
        }
        if (p.serviceBindings !== undefined) {
          await syncDatabaseServiceBindings(tx, id, p.serviceBindings)
        }
        await recordAssetAudit(tx, req.user.id, 'DATABASE', id, row.name, 'UPDATE')
        return { id }
      })
    } catch (err) {
      if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
        fail(409, `数据库连接名称「${p.name}」已存在，请更换名称`)
      }
      throw err
    }
  })

  // 5. 单独维护数据库关联服务
  app.put('/databases/:id/services', perm('asset:database:manage'), async (req) => {
    const id = idParam(req.params)
    const { serviceBindings } = databaseServicesSyncSchema.parse(req.body)
    return prisma.$transaction(async (tx) => {
      const row = await lockDatabase(tx, id, req.user)
      if (!row) fail(404, '数据库连接记录不存在')
      await syncDatabaseServiceBindings(tx, id, serviceBindings)
      await recordAssetAudit(
        tx,
        req.user.id,
        'DATABASE',
        id,
        row.name,
        'UPDATE',
        `更新关联服务（共 ${serviceBindings.length} 个）`
      )
      return { id, count: serviceBindings.length }
    })
  })

  // 6. 删除数据库（带服务引用检查）
  app.delete('/databases/:id', perm('asset:database:manage'), async (req) => {
    const id = idParam(req.params)
    const { force } = z.object({ force: z.enum(['true', 'false']).optional() }).parse(req.query)
    return deleteDatabaseRecord(id, req.user, force === 'true')
  })

  // 7. 密码明文揭露/复制（复刻 SecretCell 协议）
  app.post(
    '/databases/:id/reveal',
    permAll(['asset:database:view', 'asset:secret:reveal']),
    async (req) => {
      const id = idParam(req.params)
      const { field, action, loginPassword } = z
        .object({
          loginPassword: z.string().min(1, '请先验证当前登录密码').max(512),
          field: z.enum(['password', 'sshPassword']).default('password'),
          action: z.enum(['VIEW', 'COPY']).default('VIEW')
        })
        .parse(req.body ?? {})

      await requireDatabaseAccess(prisma, id, req.user)
      await verifyDatabaseReveal(req, loginPassword)
      return prisma.$transaction(async (tx) => {
        const row = await lockDatabase(tx, id, req.user)
        if (field === 'sshPassword' && !hasPermission(req.user, 'asset:database:tunnel')) fail(403, '缺少数据库 SSH 隧道使用权限')
        if (field === 'sshPassword' && row.connectionMode !== 'SSH_CUSTOM') fail(404, '无自定义跳板凭据')
        const cipher = field === 'sshPassword' ? row.sshPasswordEncrypted : row.passwordEncrypted
        if (!cipher) fail(404, '凭据未录入')
        await recordAssetAudit(
          tx,
          req.user.id,
          'DATABASE',
          id,
          row.name,
          action === 'COPY' ? 'COPY_SECRET' : 'REVEAL_SECRET',
          field
        )
        return { value: decryptAssetSecret(cipher) }
      })
    }
  )

  // 连接串永远只提供模板，凭据单独按次验证。
  app.post('/databases/:id/connection-strings', perm('asset:database:view'), async (req) => {
    const id = idParam(req.params)
    if (z.object({ includePassword: z.boolean().optional() }).parse(req.body ?? {}).includePassword) {
      fail(403, '仅提供脱敏连接串，请通过单条凭据验证后查看密码')
    }
    const row = await prisma.assetDatabase.findUnique({
      where: databaseKey(id, req.user),
      select: { engine: true, host: true, port: true, databaseName: true, username: true, useSsl: true }
    })
    if (!row) fail(404, '数据库连接记录不存在')
    return buildConnectionStrings(row)
  })

  // 9. 单条连通性测试并持久化探活状态
  app.post('/databases/:id/test', permAny(['asset:database:manage', 'asset:database:query'], '数据库'), async (req) => {
    const id = idParam(req.params)
    limitSensitiveOperation(req, 'test')
    return testAndPersistDatabaseConnection(id, req.user)
  })

  // 10. 表单保存前草稿连通性测试（编辑态未重填密码时可回退复用已存密文）
  app.post('/databases/test-draft', perm('asset:database:manage'), async (req) => {
    const p = databaseTestDraftSchema.parse(req.body)
    const driver = getDriverForEngine(p.engine)
    assertSafeHost(p.host, '数据库主机地址')
    if (p.sshHost) assertSafeHost(p.sshHost, '跳板机主机地址')

    limitSensitiveOperation(req, 'test')
    const existing = p.id ? await prisma.assetDatabase.findUnique({ where: databaseKey(p.id, req.user) }) : null
    if (p.id && !existing) fail(404, '连接不存在或未获授权')
    const target = draftTarget(p, existing, req.user)
    return withDatabaseTransport(target, (resolved) => driver.testConnection(resolved))
  })

  // 11. 批量探活（所有支持在线连接的库）
  app.post('/databases/test-batch', perm('asset:database:manage'), async (req) => {
    limitSensitiveOperation(req, 'test')
    const { ids } = z
      .object({ ids: z.array(z.coerce.number().int().positive()).max(50).optional() })
      .parse(req.body ?? {})

    const rows = await prisma.assetDatabase.findMany({
      where: {
        AND: databaseScope(req.user),
        id: ids && ids.length > 0 ? { in: ids } : undefined,
        engine: { in: ['MYSQL', 'MARIADB'] }
      },
      select: { id: true, name: true },
      take: 50
    })

    const results: Array<{ id: number; name: string; ok: boolean; latencyMs: number; message: string }> = []
    // Limit concurrency to 3 to avoid burst load
    for (let i = 0; i < rows.length; i += 3) {
      const slice = rows.slice(i, i + 3)
      const batch = await Promise.all(
        slice.map(async (r) => {
          const res = await testAndPersistDatabaseConnection(r.id, req.user)
          return { id: r.id, name: r.name, ok: res.ok, latencyMs: res.latencyMs, message: res.message }
        })
      )
      results.push(...batch)
    }

    return {
      total: results.length,
      online: results.filter((r) => r.ok).length,
      failed: results.filter((r) => !r.ok).length,
      results
    }
  })

  // ============================================================
  // SQL 在线工作台：对象浏览、查询执行、取消、EXPLAIN、导出与片段
  // ============================================================

  app.get('/databases/:id/schemas', perm('asset:database:query'), async (req) => {
    const id = idParam(req.params)
    const target = await loadResolvedDatabaseTarget(id, req.user)
    const driver = getDriverForEngine(target.engine)
    const items = await withDatabaseTransport(target, (resolved) => driver.listSchemas(resolved))
    return { items }
  })

  app.get('/databases/:id/tables', perm('asset:database:query'), async (req) => {
    const id = idParam(req.params)
    const { schema } = z.object({ schema: z.string().trim().min(1).max(128) }).parse(req.query)
    const target = await loadResolvedDatabaseTarget(id, req.user)
    const driver = getDriverForEngine(target.engine)
    const items = await withDatabaseTransport(target, (resolved) => driver.listTables(resolved, schema))
    return { items }
  })

  app.get('/databases/:id/tables/:table/meta', perm('asset:database:query'), async (req) => {
    const id = idParam(req.params)
    const { table } = z.object({ table: z.string().trim().min(1).max(128) }).parse(req.params)
    const { schema } = z.object({ schema: z.string().trim().min(1).max(128) }).parse(req.query)
    const target = await loadResolvedDatabaseTarget(id, req.user)
    const driver = getDriverForEngine(target.engine)
    const meta = await withDatabaseTransport(target, (resolved) => driver.getTableMeta(resolved, schema, table))
    return { meta }
  })

  app.post('/databases/:id/tables/:table/preview', perm('asset:database:query'), async (req) => {
    const id = idParam(req.params)
    const { table } = z.object({ table: z.string().trim().min(1).max(128) }).parse(req.params)
    const q = databaseTablePreviewSchema.parse(req.body)
    const target = await loadResolvedDatabaseTarget(id, req.user)
    const driver = getDriverForEngine(target.engine)
    return withDatabaseTransport(target, (resolved) =>
      driver.previewTable(resolved, q.schema, table, {
        page: q.page,
        pageSize: Math.min(q.pageSize, target.dbRecord.maxQueryRows),
        orderBy: q.orderBy,
        orderDir: q.orderDir,
        filterColumn: q.filterColumn,
        filterOp: q.filterOp,
        filterValue: q.filterValue
      })
    )
  })

  // 执行 SQL
  app.post('/databases/:id/query', perm('asset:database:query'), async (req) => {
    const id = idParam(req.params)
    const body = databaseQueryExecuteSchema.parse(req.body)
    const target = await loadResolvedDatabaseTarget(id, req.user)
    const driver = getDriverForEngine(target.engine)
    const ip = clientIp(req)
    const allowWritePermission = hasPermission(req.user, 'asset:database:execute')
    const activeSchema = body.schema ?? target.databaseName

    let inspected
    try {
      inspected = validateSqlForExecution(body.sql, {
        dbReadOnly: target.dbRecord.isReadOnly,
        allowWritePermission,
        confirmed: body.confirmed,
        confirmDatabaseName: body.confirmDatabaseName,
        databaseDisplayName: target.dbRecord.name,
        env: target.dbRecord.env
      })
    } catch (err) {
      if (err instanceof DatabaseOpError && err.code !== 'SQL_CONFIRM_REQUIRED') {
        await recordQueryLog({
          databaseId: id,
          operatorId: req.user.id,
          schemaName: null,
          statementType: (err.meta?.statementType as 'SELECT' | 'SHOW' | 'EXPLAIN' | 'DML' | 'DDL' | 'OTHER') ?? 'OTHER',
          status: 'BLOCKED',
          durationMs: 0,
          clientIp: ip
        })
      }
      throw err
    }

    const maxRows = Math.min(body.maxRows ?? 2000, target.dbRecord.maxQueryRows, 2000)
    const timeoutSec = Math.min(body.timeoutSec ?? 60, target.dbRecord.queryTimeoutSec, 60)
    const readOnlySession = target.dbRecord.isReadOnly || !allowWritePermission || inspected.isReadOnly

    let activeQueryId = ''
    const killCurrent = async () => {
      const tid = getActiveQueryThreadId(activeQueryId)
      if (!tid) return
      await withDatabaseTransport(target, (resolved) => driver.killQuery(resolved, tid))
    }

    const slot = allocateQuerySlot(req.user.id, id, killCurrent)
    activeQueryId = slot.queryId
    const start = Date.now()

    try {
      const res = await withDatabaseTransport(target, (resolved) =>
        driver.executeQuery(resolved, {
          queryId: slot.queryId,
          schema: activeSchema,
          sql: inspected.normalizedSql,
          statementType: inspected.statementType,
          readOnlySession,
          maxRows,
          timeoutSec,
          onThreadId: slot.setThreadId,
          onKill: killCurrent
        })
      )

      await recordQueryLog({
        databaseId: id,
        operatorId: req.user.id,
        schemaName: target.databaseName,
        statementType: inspected.statementType,
        status: 'SUCCESS',
        durationMs: res.durationMs,
        rowCount: res.columns.length > 0 ? res.rowCount : null,
        affectedRows: res.affectedRows,
        clientIp: ip
      })

      if (!inspected.isReadOnly) {
        await recordAssetAudit(
          prisma,
          req.user.id,
          'DATABASE',
          id,
          target.dbRecord.name,
          'SQL_WRITE',
          `[${inspected.statementType}] 影响 ${res.affectedRows ?? 0} 行`
        )
      }

      return res
    } catch (err) {
      const durationMs = Math.max(1, Date.now() - start)
      const cancelled = slot.isCancelled()
      const isTimeout = err instanceof DatabaseOpError && err.code === 'DB_QUERY_TIMEOUT'
      const status = cancelled ? 'CANCELLED' : isTimeout ? 'TIMEOUT' : 'ERROR'
      await recordQueryLog({
        databaseId: id,
        operatorId: req.user.id,
        schemaName: target.databaseName,
        statementType: inspected.statementType,
        status,
        durationMs,
        clientIp: ip
      })

      if (cancelled) {
        throw new DatabaseOpError(499, 'DB_QUERY_CANCELLED', '查询已被手动取消')
      }
      throw err
    } finally {
      slot.release()
    }
  })

  // 取消正在运行的查询
  app.post('/databases/:id/query/:queryId/cancel', perm('asset:database:query'), async (req) => {
    const { queryId } = z.object({ queryId: z.string().trim().min(1).max(64) }).parse(req.params)
    return cancelActiveQuery(queryId, req.user.id, isAdminUser(req.user))
  })

  // EXPLAIN 执行计划
  app.post('/databases/:id/explain', perm('asset:database:query'), async (req) => {
    const id = idParam(req.params)
    const body = databaseExplainSchema.parse(req.body)
    const normalizedSql = validateExplainSql(body.sql)
    const target = await loadResolvedDatabaseTarget(id, req.user)
    const driver = getDriverForEngine(target.engine)
    return withDatabaseTransport(target, (resolved) =>
      driver.explainQuery(resolved, body.schema ?? target.databaseName, normalizedSql, target.dbRecord.queryTimeoutSec)
    )
  })

  // 导出 SQL 查询结果（仅允许只读查询导出）
  app.post('/databases/:id/export', permAll(['asset:database:view', 'asset:database:query', 'asset:database:export']), async (req, reply) => {
    limitSensitiveOperation(req, 'export')
    const id = idParam(req.params)
    const body = databaseExportQuerySchema.parse(req.body)
    const target = await loadResolvedDatabaseTarget(id, req.user, true)
    const inspected = validateSqlForExecution(body.sql, {
      dbReadOnly: true, allowWritePermission: false, env: target.env
    })
    const driver = getDriverForEngine(target.engine)
    const activeSchema = body.schema ?? target.databaseName

    const result = await withDatabaseTransport(target, (resolved) =>
      driver.executeQuery(resolved, {
        queryId: `export-${Date.now()}`,
        schema: activeSchema,
        sql: inspected.normalizedSql,
        statementType: inspected.statementType,
        readOnlySession: true,
        maxRows: Math.min(body.maxRows, target.dbRecord.maxQueryRows, 5000),
        timeoutSec: Math.min(target.dbRecord.queryTimeoutSec, 60)
      })
    )

    await recordAssetAudit(
      prisma,
      req.user.id,
      'DATABASE',
      id,
      target.dbRecord.name,
      'SQL_EXPORT',
      `导出 ${body.format.toUpperCase()} (${result.rowCount} 行)`
    )

    const baseName = (body.fileName || `${target.dbRecord.name}-query`).replace(/[^\w\u4e00-\u9fa5.-]+/g, '_')
    if (body.format === 'csv') {
      const buf = exportQueryToCsv(result.columns, result.rows)
      return reply
        .type('text/csv; charset=utf-8')
        .header('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(baseName + '.csv')}`)
        .send(buf)
    }
    if (body.format === 'json') {
      const buf = exportQueryToJson(result.rows)
      return reply
        .type('application/json; charset=utf-8')
        .header('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(baseName + '.json')}`)
        .send(buf)
    }
    const buf = await exportQueryToXlsx(result.columns, result.rows, activeSchema || '查询结果')
    return reply
      .type('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
      .header('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(baseName + '.xlsx')}`)
      .send(buf)
  })

  // 导出表结构数据字典（Markdown / Excel）
  app.post('/databases/:id/dict/export', permAll(['asset:database:view', 'asset:database:query', 'asset:database:export']), async (req, reply) => {
    limitSensitiveOperation(req, 'export')
    const id = idParam(req.params)
    const body = databaseDictExportSchema.parse(req.body)
    const target = await loadResolvedDatabaseTarget(id, req.user, true)
    const driver = getDriverForEngine(target.engine)

    const metas: DatabaseTableMetaDTO[] = await withDatabaseTransport(target, async (resolved) => {
      const allTables = await driver.listTables(resolved, body.schema)
      const wanted =
        body.tables && body.tables.length > 0
          ? allTables.filter((t) => body.tables!.includes(t.name))
          : allTables.slice(0, 200)
      if (wanted.length === 0) {
        fail(400, '目标库中没有可导出的数据表')
      }
      const list: DatabaseTableMetaDTO[] = []
      for (const tbl of wanted) {
        list.push(await driver.getTableMeta(resolved, body.schema, tbl.name))
      }
      return list
    })

    await recordAssetAudit(
      prisma,
      req.user.id,
      'DATABASE',
      id,
      target.dbRecord.name,
      'DICT_EXPORT',
      `导出数据字典 (${metas.length} 张表 · ${body.format})`
    )

    const baseName = `${target.dbRecord.name}-${body.schema}-数据字典`.replace(/[^\w\u4e00-\u9fa5.-]+/g, '_')
    if (body.format === 'markdown') {
      const buf = exportDataDictToMarkdown(target.dbRecord.name, body.schema, metas)
      return reply
        .type('text/markdown; charset=utf-8')
        .header('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(baseName + '.md')}`)
        .send(buf)
    }
    const buf = await exportDataDictToXlsx(body.schema, metas)
    return reply
      .type('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
      .header('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(baseName + '.xlsx')}`)
      .send(buf)
  })

  // SQL 查询历史（普通成员看本人，具备审计权限或管理员可看全员）
  app.get('/databases/:id/history', perm('asset:database:query'), async (req) => {
    const id = idParam(req.params)
    const q = z
      .object({
        scope: z.enum(['MINE', 'ALL']).default('MINE'),
        page: z.coerce.number().int().positive().default(1),
        pageSize: z.coerce.number().int().min(1).max(100).default(30)
      })
      .parse(req.query)

    await requireDatabaseAccess(prisma, id, req.user)
    const canViewAll = hasPermission(req.user, 'asset:audit:view') || isAdminUser(req.user)
    const onlyMine = q.scope !== 'ALL' || !canViewAll

    const where = {
      databaseId: id,
      operatorId: onlyMine ? req.user.id : undefined
    }
    const [total, rows] = await Promise.all([
      prisma.assetDatabaseQueryLog.count({ where }),
      prisma.assetDatabaseQueryLog.findMany({
        where,
        include: {
          database: { select: { name: true } },
          operator: { select: { realName: true } }
        },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        skip: (q.page - 1) * q.pageSize,
        take: q.pageSize
      })
    ])

    return {
      total,
      canViewAll,
      items: rows.map(queryLogDTO)
    }
  })

  // ============================================================
  // 常用 SQL 收藏片段（个人 + 团队共享）
  // ============================================================

  app.post('/databases/snippets/search', perm('asset:database:query'), async (req) => {
    const q = z
      .object({
        databaseId: idQuery,
        projectId: idQuery,
        scope: z.enum(DATABASE_SNIPPET_SCOPE_LIST).optional(),
        keyword: keywordSchema
      })
      .parse(req.body ?? {})

    if (q.databaseId) await requireDatabaseAccess(prisma, q.databaseId, req.user)
    const where: Prisma.AssetDatabaseSnippetWhereInput = {
      AND: [
        { OR: [
          { database: { is: databaseScope(req.user) }, databaseId: { not: null } },
          { databaseId: null, ownerId: req.user.id }
        ] },
        q.scope === 'PERSONAL'
          ? { scope: 'PERSONAL', ownerId: req.user.id }
          : q.scope === 'TEAM'
            ? { scope: 'TEAM' }
            : { OR: [{ scope: 'TEAM' }, { scope: 'PERSONAL', ownerId: req.user.id }] },
        q.databaseId ? { OR: [{ databaseId: q.databaseId }, { databaseId: null }] } : {},
        q.projectId ? { projectId: q.projectId } : {}
      ]
    }
    return findSnippets(prisma, req.user, where, q.keyword)
  })

  app.post('/databases/snippets', perm('asset:database:query'), async (req) => {
    const p = databaseSnippetCreateSchema.parse(req.body)
    if (!p.databaseId) fail(400, '请选择已授权的数据库')
    const databaseId = p.databaseId
    return prisma.$transaction(async tx => {
      const database = await lockDatabase(tx, databaseId, req.user)
      const row = await tx.assetDatabaseSnippet.create({
        data: {
          title: p.title, databaseId, projectId: database.projectId,
          sqlText: sealSnippet(p.sqlText), scope: p.scope, ownerId: req.user.id, remark: p.remark ?? null
        },
        include: { owner: { select: { realName: true } } }
      })
      return { snippet: snippetDTO(row, req.user) }
    })
  })

  app.patch('/databases/snippets/:snippetId', perm('asset:database:query'), async (req) => {
    const { snippetId } = z.object({ snippetId: z.coerce.number().int().positive() }).parse(req.params)
    const p = databaseSnippetPatchSchema.parse(req.body)
    return prisma.$transaction(tx => changeSnippet(tx, snippetId, req.user, p))
  })

  app.delete('/databases/snippets/:snippetId', perm('asset:database:query'), async (req) => {
    const { snippetId } = z.object({ snippetId: z.coerce.number().int().positive() }).parse(req.params)
    const deleted = await prisma.assetDatabaseSnippet.deleteMany({ where: editableSnippet(snippetId, req.user) })
    if (!deleted.count) fail(404, 'SQL 片段不存在或无权删除')
    return { id: snippetId }
  })
}

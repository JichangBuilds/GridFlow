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
  snippetDTO,
  syncDatabaseServiceBindings,
  testAndPersistDatabaseConnection,
  validateDatabaseReferences
} from './service.js'
import { DatabaseOpError, inspectSql, validateExplainSql, validateSqlForExecution } from './sql-guard.js'

const idParam = (params: unknown) => z.object({ id: z.coerce.number().int().positive() }).parse(params).id
const idQuery = z.coerce.number().int().positive().optional()
const keywordSchema = z.string().trim().max(191).optional()

export function registerDatabaseRoutes(app: FastifyInstance) {
  const perm = (code: PermissionCode) => ({ preHandler: [app.requirePermission(code)] })
  const permAny = (codes: readonly PermissionCode[], hint?: string) => ({
    preHandler: [app.requireAnyPermission(codes, hint)]
  })
  const permAll = (codes: readonly PermissionCode[]) => ({
    preHandler: [app.requireAllPermissions(codes)]
  })

  // 1. 台账列表（也允许服务维护者查看下拉关联）
  app.get('/databases', permAny(['asset:database:view', 'asset:service:manage'], '数据库'), async (req) => {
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
        lastCheckOk: health === 'ONLINE' ? true : health === 'FAILED' ? false : health === 'UNCHECKED' ? null : undefined
      },
      include: databaseInclude,
      orderBy: { id: 'asc' }
    })

    const canViewCloud = hasPermission(req.user, 'asset:cloud_account:view')
    const list = rows
      .map((r) => databaseDTO(r, canViewCloud))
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
    const row = await prisma.assetDatabase.findUnique({ where: { id }, include: databaseInclude })
    if (!row) fail(404, '数据库连接记录不存在')
    return {
      database: databaseDTO(row, hasPermission(req.user, 'asset:cloud_account:view'))
    }
  })

  // 3. 新增数据库
  app.post('/databases', perm('asset:database:manage'), async (req) => {
    const p = databaseCreateSchema.parse(req.body)
    const isReadOnly = p.isReadOnly ?? p.env === 'PROD'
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
        const old = await tx.assetDatabase.findUnique({ where: { id } })
        if (!old) fail(404, '数据库连接记录不存在')

        const nextMode = p.connectionMode ?? old.connectionMode
        const nextSshServerId = p.sshServerId !== undefined ? p.sshServerId : old.sshServerId
        const nextSshHost = p.sshHost !== undefined ? p.sshHost : old.sshHost
        const nextSshAccount = p.sshAccount !== undefined ? p.sshAccount : old.sshAccount
        if (nextMode === 'SSH_SERVER' && !nextSshServerId) {
          fail(400, '选择「台账服务器 SSH 隧道」时必须指定跳板服务器')
        }
        if (nextMode === 'SSH_CUSTOM' && (!nextSshHost || !nextSshAccount)) {
          fail(400, '选择「自定义跳板机」时必须填写跳板机地址与账号')
        }

        await validateDatabaseReferences(tx, p)
        const data = databaseData(p)
        const row = await tx.assetDatabase.update({ where: { id }, data })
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
      const row = await tx.assetDatabase.findUnique({ where: { id }, select: { id: true, name: true } })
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
    return deleteDatabaseRecord(id, req.user.id, force === 'true')
  })

  // 7. 密码明文揭露/复制（复刻 SecretCell 协议）
  app.post(
    '/databases/:id/reveal',
    permAll(['asset:database:view', 'asset:secret:reveal']),
    async (req) => {
      const id = idParam(req.params)
      const { field, action } = z
        .object({
          field: z.enum(['password', 'sshPassword']).default('password'),
          action: z.enum(['VIEW', 'COPY']).default('VIEW')
        })
        .parse(req.body ?? {})

      return prisma.$transaction(async (tx) => {
        const row = await tx.assetDatabase.findUnique({ where: { id } })
        if (!row) fail(404, '数据库连接记录不存在')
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

  // 8. 生成标准连接串（支持脱敏版与鉴权明文版）
  app.post('/databases/:id/connection-strings', perm('asset:database:view'), async (req) => {
    const id = idParam(req.params)
    const { includePassword } = z.object({ includePassword: z.boolean().default(false) }).parse(req.body ?? {})

    const row = await prisma.assetDatabase.findUnique({ where: { id } })
    if (!row) fail(404, '数据库连接记录不存在')

    let plainPassword: string | null = null
    if (includePassword) {
      if (!hasPermission(req.user, 'asset:secret:reveal')) {
        fail(403, '缺少「查看/复制加密凭据明文」权限，仅可生成脱敏连接串')
      }
      if (row.passwordEncrypted) {
        plainPassword = decryptAssetSecret(row.passwordEncrypted)
        await recordAssetAudit(
          prisma,
          req.user.id,
          'DATABASE',
          id,
          row.name,
          'COPY_SECRET',
          'connectionStrings'
        )
      }
    }

    return buildConnectionStrings(row, plainPassword)
  })

  // 9. 单条连通性测试并持久化探活状态
  app.post('/databases/:id/test', permAny(['asset:database:manage', 'asset:database:query'], '数据库'), async (req) => {
    const id = idParam(req.params)
    return testAndPersistDatabaseConnection(id, req.user.id)
  })

  // 10. 表单保存前草稿连通性测试（编辑态未重填密码时可回退复用已存密文）
  app.post('/databases/test-draft', perm('asset:database:manage'), async (req) => {
    const p = databaseTestDraftSchema.parse(req.body)
    const driver = getDriverForEngine(p.engine)
    assertSafeHost(p.host, '数据库主机地址')
    if (p.sshHost) assertSafeHost(p.sshHost, '跳板机主机地址')

    let password = p.password ?? ''
    let sshPassword = p.sshPassword ?? null
    if (p.id && (!password || (p.connectionMode === 'SSH_CUSTOM' && !sshPassword))) {
      const existing = await prisma.assetDatabase.findUnique({ where: { id: p.id } })
      if (existing) {
        if (!password && existing.passwordEncrypted) {
          password = decryptAssetSecret(existing.passwordEncrypted)
        }
        if (!sshPassword && existing.sshPasswordEncrypted) {
          sshPassword = decryptAssetSecret(existing.sshPasswordEncrypted)
        }
      }
    }

    const target = {
      engine: p.engine,
      host: p.host,
      port: p.port,
      databaseName: p.databaseName ?? null,
      username: p.username,
      password,
      useSsl: p.useSsl,
      connectionMode: p.connectionMode,
      sshServerId: p.sshServerId ?? null,
      sshHost: p.sshHost ?? null,
      sshPort: p.sshPort ?? 22,
      sshAccount: p.sshAccount ?? null,
      sshPassword,
      userId: req.user.id
    }

    return withDatabaseTransport(target, (resolved) => driver.testConnection(resolved))
  })

  // 11. 批量探活（所有支持在线连接的库）
  app.post('/databases/test-batch', perm('asset:database:manage'), async (req) => {
    const { ids } = z
      .object({ ids: z.array(z.coerce.number().int().positive()).max(50).optional() })
      .parse(req.body ?? {})

    const rows = await prisma.assetDatabase.findMany({
      where: {
        id: ids && ids.length > 0 ? { in: ids } : undefined,
        engine: { in: ['MYSQL', 'MARIADB'] }
      },
      select: { id: true, name: true }
    })

    const results: Array<{ id: number; name: string; ok: boolean; latencyMs: number; message: string }> = []
    // Limit concurrency to 3 to avoid burst load
    for (let i = 0; i < rows.length; i += 3) {
      const slice = rows.slice(i, i + 3)
      const batch = await Promise.all(
        slice.map(async (r) => {
          const res = await testAndPersistDatabaseConnection(r.id, req.user.id)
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
    const target = await loadResolvedDatabaseTarget(id, req.user.id)
    const driver = getDriverForEngine(target.engine)
    const items = await withDatabaseTransport(target, (resolved) => driver.listSchemas(resolved))
    return { items }
  })

  app.get('/databases/:id/tables', perm('asset:database:query'), async (req) => {
    const id = idParam(req.params)
    const { schema } = z.object({ schema: z.string().trim().min(1).max(128) }).parse(req.query)
    const target = await loadResolvedDatabaseTarget(id, req.user.id)
    const driver = getDriverForEngine(target.engine)
    const items = await withDatabaseTransport(target, (resolved) => driver.listTables(resolved, schema))
    return { items }
  })

  app.get('/databases/:id/tables/:table/meta', perm('asset:database:query'), async (req) => {
    const id = idParam(req.params)
    const { table } = z.object({ table: z.string().trim().min(1).max(128) }).parse(req.params)
    const { schema } = z.object({ schema: z.string().trim().min(1).max(128) }).parse(req.query)
    const target = await loadResolvedDatabaseTarget(id, req.user.id)
    const driver = getDriverForEngine(target.engine)
    const meta = await withDatabaseTransport(target, (resolved) => driver.getTableMeta(resolved, schema, table))
    return { meta }
  })

  app.get('/databases/:id/tables/:table/preview', perm('asset:database:query'), async (req) => {
    const id = idParam(req.params)
    const { table } = z.object({ table: z.string().trim().min(1).max(128) }).parse(req.params)
    const q = databaseTablePreviewSchema.parse(req.query)
    const target = await loadResolvedDatabaseTarget(id, req.user.id)
    const driver = getDriverForEngine(target.engine)
    return withDatabaseTransport(target, (resolved) =>
      driver.previewTable(resolved, q.schema, table, {
        page: q.page,
        pageSize: q.pageSize,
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
    const target = await loadResolvedDatabaseTarget(id, req.user.id)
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
          schemaName: activeSchema,
          sqlText: body.sql,
          statementType: (err.meta?.statementType as 'SELECT' | 'SHOW' | 'EXPLAIN' | 'DML' | 'DDL' | 'OTHER') ?? 'OTHER',
          status: 'BLOCKED',
          durationMs: 0,
          errorMessage: err.message,
          clientIp: ip
        })
      }
      throw err
    }

    const maxRows = Math.min(body.maxRows ?? target.dbRecord.maxQueryRows, 2000)
    const timeoutSec = Math.min(body.timeoutSec ?? target.dbRecord.queryTimeoutSec, 60)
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
        schemaName: activeSchema,
        sqlText: inspected.normalizedSql,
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
          `[${inspected.statementType}] 影响 ${res.affectedRows ?? 0} 行 · ${inspected.normalizedSql.slice(0, 180)}`
        )
      }

      return res
    } catch (err) {
      const durationMs = Math.max(1, Date.now() - start)
      const cancelled = slot.isCancelled()
      const isTimeout = err instanceof DatabaseOpError && err.code === 'DB_QUERY_TIMEOUT'
      const status = cancelled ? 'CANCELLED' : isTimeout ? 'TIMEOUT' : 'ERROR'
      const message = cancelled
        ? '查询已被手动取消'
        : err instanceof Error
          ? err.message
          : String(err)

      await recordQueryLog({
        databaseId: id,
        operatorId: req.user.id,
        schemaName: activeSchema,
        sqlText: inspected.normalizedSql,
        statementType: inspected.statementType,
        status,
        durationMs,
        errorMessage: message,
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
    const target = await loadResolvedDatabaseTarget(id, req.user.id)
    const driver = getDriverForEngine(target.engine)
    return withDatabaseTransport(target, (resolved) =>
      driver.explainQuery(resolved, body.schema ?? target.databaseName, normalizedSql, target.dbRecord.queryTimeoutSec)
    )
  })

  // 导出 SQL 查询结果（仅允许只读查询导出）
  app.post('/databases/:id/export', perm('asset:database:export'), async (req, reply) => {
    const id = idParam(req.params)
    const body = databaseExportQuerySchema.parse(req.body)
    const inspected = inspectSql(body.sql)
    if (inspected.blockReason) {
      throw new DatabaseOpError(400, inspected.blockCode ?? 'SQL_DANGEROUS_BLOCKED', inspected.blockReason)
    }
    if (!inspected.isReadOnly) {
      throw new DatabaseOpError(400, 'SQL_READONLY', '仅允许导出只读查询语句的结果')
    }

    const target = await loadResolvedDatabaseTarget(id, req.user.id)
    const driver = getDriverForEngine(target.engine)
    const activeSchema = body.schema ?? target.databaseName

    const result = await withDatabaseTransport(target, (resolved) =>
      driver.executeQuery(resolved, {
        queryId: `export-${Date.now()}`,
        schema: activeSchema,
        sql: inspected.normalizedSql,
        statementType: inspected.statementType,
        readOnlySession: true,
        maxRows: Math.min(body.maxRows, 5000),
        timeoutSec: Math.min(Math.max(target.dbRecord.queryTimeoutSec, 20), 60)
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
  app.post('/databases/:id/dict/export', perm('asset:database:export'), async (req, reply) => {
    const id = idParam(req.params)
    const body = databaseDictExportSchema.parse(req.body)
    const target = await loadResolvedDatabaseTarget(id, req.user.id)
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
      `导出数据字典 ${body.schema} (${metas.length} 张表 · ${body.format})`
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

  app.get('/databases/snippets', perm('asset:database:query'), async (req) => {
    const q = z
      .object({
        databaseId: idQuery,
        projectId: idQuery,
        scope: z.enum(DATABASE_SNIPPET_SCOPE_LIST).optional(),
        keyword: keywordSchema
      })
      .parse(req.query)

    const where: Prisma.AssetDatabaseSnippetWhereInput = {
      AND: [
        q.scope === 'PERSONAL'
          ? { scope: 'PERSONAL', ownerId: req.user.id }
          : q.scope === 'TEAM'
            ? { scope: 'TEAM' }
            : { OR: [{ scope: 'TEAM' }, { scope: 'PERSONAL', ownerId: req.user.id }] },
        q.databaseId ? { OR: [{ databaseId: q.databaseId }, { databaseId: null }] } : {},
        q.projectId ? { projectId: q.projectId } : {},
        q.keyword
          ? {
              OR: [
                { title: { contains: q.keyword } },
                { sqlText: { contains: q.keyword } },
                { remark: { contains: q.keyword } }
              ]
            }
          : {}
      ]
    }

    const rows = await prisma.assetDatabaseSnippet.findMany({
      where,
      include: { owner: { select: { realName: true } } },
      orderBy: [{ updatedAt: 'desc' }, { id: 'desc' }],
      take: 200
    })

    const canManageAll = hasPermission(req.user, 'asset:database:manage') || isAdminUser(req.user)
    return {
      items: rows.map((r) => snippetDTO(r, req.user.id, canManageAll))
    }
  })

  app.post('/databases/snippets', perm('asset:database:query'), async (req) => {
    const p = databaseSnippetCreateSchema.parse(req.body)
    const row = await prisma.assetDatabaseSnippet.create({
      data: {
        title: p.title,
        databaseId: p.databaseId ?? null,
        projectId: p.projectId ?? null,
        sqlText: p.sqlText,
        scope: p.scope,
        ownerId: req.user.id,
        remark: p.remark ?? null
      },
      include: { owner: { select: { realName: true } } }
    })
    return {
      snippet: snippetDTO(row, req.user.id, true)
    }
  })

  app.patch('/databases/snippets/:snippetId', perm('asset:database:query'), async (req) => {
    const snippetId = z.object({ snippetId: z.coerce.number().int().positive() }).parse(req.params).snippetId
    const p = databaseSnippetPatchSchema.parse(req.body)
    const existing = await prisma.assetDatabaseSnippet.findUnique({ where: { id: snippetId } })
    if (!existing) fail(404, 'SQL 片段不存在')
    const canManageAll = hasPermission(req.user, 'asset:database:manage') || isAdminUser(req.user)
    if (!canManageAll && existing.ownerId !== req.user.id) {
      fail(403, '仅创建人或数据库管理员可修改该 SQL 片段')
    }
    const row = await prisma.assetDatabaseSnippet.update({
      where: { id: snippetId },
      data: {
        title: p.title,
        databaseId: p.databaseId,
        projectId: p.projectId,
        sqlText: p.sqlText,
        scope: p.scope,
        remark: p.remark
      },
      include: { owner: { select: { realName: true } } }
    })
    return { snippet: snippetDTO(row, req.user.id, true) }
  })

  app.delete('/databases/snippets/:snippetId', perm('asset:database:query'), async (req) => {
    const snippetId = z.object({ snippetId: z.coerce.number().int().positive() }).parse(req.params).snippetId
    const existing = await prisma.assetDatabaseSnippet.findUnique({ where: { id: snippetId } })
    if (!existing) fail(404, 'SQL 片段不存在')
    const canManageAll = hasPermission(req.user, 'asset:database:manage') || isAdminUser(req.user)
    if (!canManageAll && existing.ownerId !== req.user.id) {
      fail(403, '仅创建人或数据库管理员可删除该 SQL 片段')
    }
    await prisma.assetDatabaseSnippet.delete({ where: { id: snippetId } })
    return { id: snippetId }
  })
}

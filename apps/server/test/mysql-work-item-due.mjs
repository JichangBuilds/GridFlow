// 显式运行 node --import tsx --test test/mysql-work-item-due.mjs，仅使用本机隔离临时库。
import 'dotenv/config'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import mysql from 'mysql2/promise'
import { PrismaClient } from '@prisma/client'
import { ensureDatabaseSchema } from '../src/lib/db-bootstrap.ts'
import { withIsolatedTempDatabase } from './isolated-temp-db.mjs'

test('启动仅一次按当前状态日志的北京时间补齐迭代任务空截止日', async () => {
  const url = new URL(process.env.DATABASE_URL)
  assert.ok(['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname))
  assert.notEqual(process.env.NODE_ENV, 'production')
  const admin = await mysql.createConnection({
    host: url.hostname, port: Number(url.port || 3306),
    user: decodeURIComponent(url.username), password: decodeURIComponent(url.password)
  })
  try {
    await withIsolatedTempDatabase(admin, async ({ dbName }) => {
      url.pathname = '/' + dbName
      const bootstrap = () => ensureDatabaseSchema({ databaseUrl: url.href, autoMigrate: true })
      const migrationId = '20261221_023_work_item_due_date_from_status_logs'
      await bootstrap()
      const db = new PrismaClient({ datasourceUrl: url.href })
      try {
        // 仅在隔离库撤回本次版本标记，模拟已具备截止日期字段的旧版本。
        assert.equal(await db.$executeRaw`DELETE FROM _app_schema_migrations WHERE id = ${migrationId}`, 1)
        const { id: projectId } = await db.project.create({ data: { name: '测试' } })
        const { id: sprintId } = await db.sprint.create({ data: {
          name: '历史迭代', status: 'CLOSED', startDate: new Date('2026-12-01'), endDate: new Date('2026-12-15')
        } })
        const items = await Promise.all([
          { status: 'COMPLETED' },
          { status: 'PENDING_RELEASE' },
          { status: 'RELEASED' },
          { status: 'COMPLETED', dueDate: new Date('2026-12-01') },
          { status: 'IN_PROGRESS' },
          { status: 'RELEASED', sprintId: null },
          { status: 'RELEASED' },
          { status: 'COMPLETED' }
        ].map((data, i) => db.workItem.create({ data: {
          code: 'TEST-' + i, description: '测试', projectId, sprintId, ...data
        } })))
        const log = (i, action, newValue, time = '2026-12-05T08:00:00Z') => ({
          workItemId: items[i].id, action, newValue, createdAt: new Date(time)
        })
        await db.workItemLog.createMany({ data: [
          log(0, 'UPDATE_STATUS', '已完成', '2026-12-10T16:00:00Z'),
          log(0, 'UPDATE_STATUS', '进行中', '2026-12-09T10:00:00Z'),
          log(0, 'UPDATE_STATUS', '已完成'),
          log(0, 'UPDATE', '已完成', '2026-12-13T10:00:00Z'),
          log(1, 'BATCH_UPDATE', '{"ownerId":1,"status":"PENDING_RELEASE"}', '2026-12-06T15:59:59Z'),
          log(1, 'BATCH_UPDATE', '{"ownerId":2}', '2026-12-12T08:00:00Z'),
          log(2, 'UPDATE_STATUS', '待上线'),
          log(2, 'IMPORT_OVERWRITE', '从 Excel 覆盖更新（状态：RELEASED）', '2026-12-07T08:00:00Z'),
          log(3, 'UPDATE_STATUS', '已完成'),
          log(4, 'BATCH_UPDATE', '{"status":"IN_PROGRESS"}'),
          log(5, 'UPDATE_STATUS', '已上线'),
          log(6, 'UPDATE_STATUS', '已完成'),
          log(6, 'BATCH_UPDATE', '{broken')
        ] })
        assert.ok((await bootstrap()).executedMigrations.includes(migrationId))
        const saved = await db.workItem.findMany({ orderBy: { code: 'asc' } })
        const expected = ['2026-12-11', '2026-12-06', '2026-12-07', '2026-12-01', null, null, null, null]
        assert.deepEqual(saved, items.map((item, i) => ({
          ...item, dueDate: expected[i] && new Date(expected[i])
        })))

        await db.workItem.update({ where: { id: items[0].id }, data: { dueDate: null } })
        assert.ok(!(await bootstrap()).executedMigrations.includes(migrationId))
        assert.equal((await db.workItem.findUniqueOrThrow({ where: { id: items[0].id } })).dueDate, null)
      } finally {
        await db.$disconnect()
      }
    })
  } finally {
    await admin.end()
  }
})

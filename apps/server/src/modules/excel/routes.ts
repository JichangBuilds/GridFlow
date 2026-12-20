import type { FastifyInstance } from 'fastify'
import { randomUUID } from 'node:crypto'
import dayjs from 'dayjs'
import { z } from 'zod'
import { prisma as defaultPrisma } from '../../lib/prisma.js'
import { commitImportSchema, commitScheduleImport } from './commit.js'
import { WORK_ITEM_INCLUDE } from '../../lib/formatters.js'
import { parseExcelBuffer } from './importer.js'
import { buildExcelExportBuffer, buildMarkdownReport } from './exporter.js'
import { buildWorkItemWhere, workItemFilterSchema } from '../work-items/query.js'

const exportReportSchema = workItemFilterSchema.extend({
  groupBy: z.enum(['project', 'owner']).default('project'),
  range: z.enum(['today', 'week', 'all']).default('all'),
  title: z.string().trim().optional()
})

export async function excelRoutes(app: FastifyInstance, prisma = defaultPrisma) {
  app.post(
    '/api/excel/import/preview',
    { preHandler: [app.requirePermission('work_item:import')] },
    async (request, reply) => {
      const file = await request.file()
      if (!file) {
        return reply.code(400).send({ message: '请上传 .xlsx 文件' })
      }
      if (!file.filename.toLowerCase().endsWith('.xlsx')) {
        return reply.code(400).send({ message: '仅支持 .xlsx 格式的 Excel 文件' })
      }

      const buffer = await file.toBuffer()
      const preview = await parseExcelBuffer(buffer, file.filename)
      return { ...preview, importId: randomUUID() }
    }
  )

  app.post(
    '/api/excel/import/commit',
    { preHandler: [app.requirePermission('work_item:import')] },
    async (request, reply) => {
      const parsed = commitImportSchema.safeParse(request.body)
      if (!parsed.success) {
        return reply.code(400).send({ message: parsed.error.issues[0]?.message || '导入参数有误' })
      }

      return commitScheduleImport(prisma, parsed.data, request.user)
    }
  )

  app.get('/api/excel/export', { preHandler: [app.requirePermission('work_item:export')] }, async (request, reply) => {
    const q = workItemFilterSchema.parse(request.query)
    const where = buildWorkItemWhere(q, request.user.id)
    let sheetTitle = '需求排期导出'

    if (q.sprintId === 'unscheduled') {
      sheetTitle = '产品待办池'
    } else if (q.sprintId && Number.isInteger(Number(q.sprintId))) {
      const sid = Number(q.sprintId)
      const sprint = await prisma.sprint.findUnique({ where: { id: sid } })
      if (sprint) sheetTitle = sprint.name
    }

    const items = await prisma.workItem.findMany({
      where,
      include: WORK_ITEM_INCLUDE,
      orderBy: [{ project: { sortOrder: 'asc' } }, { moduleName: 'asc' }, { sortOrder: 'asc' }]
    })

    const reqHost = String(request.headers['x-forwarded-host'] || request.headers.host || '').split(',')[0].trim()
    const reqProto = String(request.headers['x-forwarded-proto'] || request.protocol || 'https').split(',')[0].trim()
    const publicOrigin = reqHost ? `${reqProto}://${reqHost}` : ''

    const buffer = await buildExcelExportBuffer(items, sheetTitle, publicOrigin)
    const fileName = encodeURIComponent(`${sheetTitle}-${dayjs().format('YYYYMMDD')}.xlsx`)

    return reply
      .header('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
      .header('Content-Disposition', `attachment; filename*=UTF-8''${fileName}`)
      .send(buffer)
  })

  app.post(
    '/api/excel/export-report',
    { preHandler: [app.requirePermission('work_item:export')] },
    async (request, reply) => {
      const parsed = exportReportSchema.safeParse(request.body || {})
      if (!parsed.success) {
        return reply.code(400).send({ message: '导出参数有误' })
      }

      const { sprintId, groupBy, range, title } = parsed.data
      const where = buildWorkItemWhere(parsed.data, request.user.id)
      let defaultTitle = `${dayjs().format('MMDD')} 研发进度汇报`

      if (sprintId === 'unscheduled') {
        defaultTitle = '产品待办池进度摘要'
      } else if (sprintId && Number.isInteger(Number(sprintId))) {
        const sprint = await prisma.sprint.findUnique({ where: { id: Number(sprintId) } })
        if (sprint) defaultTitle = `${sprint.name} 迭代进度汇报`
      }

      if (range === 'today') {
        where.updatedAt = { gte: dayjs().startOf('day').toDate() }
      } else if (range === 'week') {
        where.updatedAt = { gte: dayjs().subtract(7, 'day').startOf('day').toDate() }
      }

      const items = await prisma.workItem.findMany({
        where,
        include: WORK_ITEM_INCLUDE,
        orderBy: [{ project: { sortOrder: 'asc' } }, { moduleName: 'asc' }, { sortOrder: 'asc' }]
      })

      const markdown = buildMarkdownReport(items, {
        title: title || defaultTitle,
        groupBy
      })

      return { markdown, count: items.length }
    }
  )
}

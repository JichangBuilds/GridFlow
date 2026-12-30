import { createHmac, timingSafeEqual } from 'node:crypto'
import type { FastifyInstance } from 'fastify'
import type { WeeklyHeader } from '@proj-manager/shared'
import { z } from 'zod'
import { env } from '../../config/env.js'
import { HttpError } from '../../lib/errors.js'
import { prisma as defaultPrisma } from '../../lib/prisma.js'
import { activeConnection } from '../model/settings.js'
import { workItemFilterSchema, buildWorkItemWhere } from '../work-items/query.js'
import { buildWeekly, weekMs } from './summary.js'
import { weeklyPdf } from './pdf.js'

const draftSchema = z.object({
  sprintId: z.number().int().positive(),
  filters: workItemFilterSchema.omit({ sprintId: true, sprintIds: true }).default({}),
  range: z.enum(['week', 'all']).default('week'),
  extra: z.string().trim().max(2000).default('')
})
const count = z.number().int().nonnegative()
const headerSchema = z.object({
  date: z.string().length(10),
  sprint: z.string().max(100),
  filtered: z.boolean(),
  total: count.positive(),
  released: count,
  pending: count,
  active: count
})
const blocks = z
  .array(
    z.object({
      group: z.string().trim().min(1).max(100),
      label: z.string().trim().max(100),
      text: z.string().trim().max(6000)
    })
  )
  .max(150)
  .transform((rows) => rows.filter((b) => b.text))
const pdfSchema = z
  .object({
    header: headerSchema,
    signature: z.string().regex(/^\d{13}\.[a-f0-9]{64}$/),
    progress: blocks,
    plan: blocks
  })
  .refine((data) => {
    const text = [...data.progress, ...data.plan].map((b) => b.text).join('\n')
    return text.length <= 40000 && text.split('\n').length <= 500
  }, '周报过长，请精简后重试')

// 允许修改正文，统计值、范围与出稿日期固定在同一用户的这次快照中。
function sign(userId: number, header: WeeklyHeader, expiry: number) {
  const digest = createHmac('sha256', env.JWT_SECRET)
    .update(JSON.stringify(['weekly-v1', userId, headerSchema.parse(header), expiry]))
    .digest('hex')
  return expiry + '.' + digest
}

function sprintTitle(name: string) {
  const parts = /^\d{4}-(\d{2})\s+Sprint-([12])$/i.exec(name)
  return parts ? Number(parts[1]) + '月第' + (parts[2] === '1' ? '一' : '二') + '次迭代' : name
}

export async function weeklyRoutes(app: FastifyInstance, prisma = defaultPrisma) {
  const options = { preHandler: [app.requirePermission('weekly:export')] }
  app.post('/api/weekly/draft', options, async (request, reply) => {
    const { sprintId, filters, range, extra } = draftSchema.parse(request.body)
    const now = new Date()
    const where = buildWorkItemWhere({ ...filters, sprintId: String(sprintId) }, request.user.id)
    const [sprint, items] = await prisma.$transaction([
      prisma.sprint.findUnique({ where: { id: sprintId }, select: { name: true } }),
      prisma.workItem.findMany({
        where,
        orderBy: [{ project: { sortOrder: 'asc' } }, { priority: 'asc' }, { sortOrder: 'asc' }, { id: 'asc' }],
        select: {
          id: true,
          project: { select: { id: true, name: true } },
          moduleName: true,
          description: true,
          owner: { select: { realName: true } },
          status: true,
          dueDate: true,
          releasedAt: true,
          createdAt: true,
          updatedAt: true,
          logs: {
            where: { createdAt: { gte: new Date(now.getTime() - weekMs) } },
            select: { action: true, fieldName: true }
          }
        }
      })
    ])
    if (!sprint) throw new HttpError(404, 'SPRINT_NOT_FOUND', '迭代不存在')
    if (!items.length) throw new HttpError(400, 'EMPTY_REPORT', '当前范围没有工作项，请调整筛选条件')
    const filtered = Object.values(filters).some((v) => v && v !== 'false')
    const draft = await buildWeekly(items, sprintTitle(sprint.name), now, range === 'all', filtered, extra, () =>
      activeConnection(prisma)
    )
    const signature = sign(request.user.id, draft.header, Date.now() + 4 * 3600000)
    return reply.header('Cache-Control', 'no-store').send({ ...draft, signature })
  })
  app.post('/api/weekly/pdf', options, async (request, reply) => {
    const { signature, ...report } = pdfSchema.parse(request.body)
    const expiry = Number(signature.split('.')[0])
    const expected = sign(request.user.id, report.header, expiry)
    if (
      expiry < Date.now() ||
      signature.length !== expected.length ||
      !timingSafeEqual(Buffer.from(signature), Buffer.from(expected))
    ) {
      throw new HttpError(400, 'STALE_REPORT', '周报统计已失效，请重新生成')
    }
    const buffer = await weeklyPdf(report)
    const name = encodeURIComponent(report.header.date + '-研发团队工作周报.pdf')
    return reply
      .header('Cache-Control', 'no-store')
      .header('Content-Type', 'application/pdf')
      .header('Content-Disposition', "attachment; filename*=UTF-8''" + name)
      .send(buffer)
  })
}

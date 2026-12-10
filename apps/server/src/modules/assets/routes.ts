import type { FastifyInstance } from 'fastify'
import { Prisma } from '@prisma/client'
import dayjs from 'dayjs'
import { z } from 'zod'
import { ASSET_ENV_LIST, ASSET_PANEL_TYPE_LIST, ASSET_SERVER_STATUS_LIST } from '@proj-manager/shared'
import { prisma } from '../../lib/prisma.js'
import { decryptAssetSecret } from '../../lib/crypto.js'
import {
  cloudData,
  cloudSchema,
  dateString,
  fail,
  miniData,
  miniSchema,
  serverData,
  serverSchema,
  serviceSchema
} from './schema.js'
import {
  cloudDTO,
  cloudInclude,
  domainExpiry,
  iso,
  isWarning,
  miniDTO,
  miniExpiry,
  project,
  recordAssetAudit,
  redisMap,
  serverDTO,
  serverExpiry,
  serverInclude,
  serviceInclude
} from './formatters.js'
import { commitLedger, previewLedger } from './importer.js'
import { exportLedger } from './exporter.js'
import { AliyunApiError, registerDomainRoutes } from './domains-routes.js'

const idParam = (params: unknown) => z.object({ id: z.coerce.number().int().positive() }).parse(params).id
const idQuery = z.coerce.number().int().positive().optional()
const keyword = z.string().trim().max(191).optional()
const actionSchema = z.object({ action: z.enum(['VIEW', 'COPY']).default('VIEW') })
type Tx = Prisma.TransactionClient
async function bindHost(tx: Tx, serverId: number | null | undefined, ip: string | undefined) {
  const server = serverId
    ? await tx.assetServer.findUnique({ where: { id: serverId }, select: { id: true, ip: true } })
    : ip
      ? await tx.assetServer.findUnique({ where: { ip }, select: { id: true, ip: true } })
      : null
  if (serverId && !server) fail(400, '所选服务器不存在')
  const hostIp = server?.ip ?? ip
  if (!hostIp) fail(400, '请选择服务器或填写部署服务器 IP')
  return { serverId: server?.id ?? null, hostIp }
}
async function portCheck(tx: Tx, hostIp: string, port: number, id?: number) {
  const exist = await tx.assetService.findUnique({
    where: { hostIp_port: { hostIp, port } },
    select: { id: true, name: true }
  })
  if (exist && exist.id !== id) fail(409, `宿主机 ${hostIp} 的端口 ${port} 已被「${exist.name}」占用`)
}

export async function assetRoutes(root: FastifyInstance) {
  await root.register(
    async (app) => {
      const auth = { preHandler: app.authenticate }
      const admin = { preHandler: app.requireAdmin }
      app.addHook('onSend', async (_req, reply) => {
        reply.header('Cache-Control', 'no-store')
      })
      app.setErrorHandler((error: Error & { statusCode?: number }, _req, reply) => {
        if (error instanceof z.ZodError)
          return reply
            .code(400)
            .send({ message: '字段格式有误：' + error.issues.map((i) => i.path.join('.')).join('、') })
        if (error instanceof Prisma.PrismaClientKnownRequestError) {
          if (error.code === 'P2025') return reply.code(404).send({ message: '记录不存在' })
          if (error.code === 'P2002') return reply.code(409).send({ message: '唯一标识已被占用' })
          if (error.code === 'P2003') return reply.code(400).send({ message: '关联记录不存在' })
          if (error.code === 'P2034') return reply.code(409).send({ message: '数据正在被修改，请刷新重试' })
        }
        if (error instanceof AliyunApiError) {
          return reply.code(error.statusCode).send({ message: error.message, code: error.code })
        }
        const status = error.statusCode ?? 500
        return reply.code(status).send({ message: status < 500 ? error.message : '资源台账操作失败' })
      })
      app.get('/summary', auth, async (req) => {
        const [servers, services, minis, domains, clouds] = await Promise.all([
          prisma.assetServer.findMany({ select: { status: true, expireAt: true } }),
          prisma.assetService.findMany({ select: { hostIp: true } }),
          prisma.assetMiniProgram.findMany({ select: { annualReviewDate: true } }),
          prisma.assetDomain.findMany({ select: { syncStatus: true, expireAt: true, cloudAccountId: true } }),
          req.user.role === 'ADMIN' ? prisma.assetCloudAccount.count() : null
        ])
        const expiry = servers.map((s) => serverExpiry(s).expireUrgency)
        const review = minis.map((s) => miniExpiry(s).reviewUrgency)
        const domainExp = domains.map((d) => domainExpiry(d).expireUrgency)
        const deprecated = servers.filter((s) => s.status === 'DEPRECATED').length
        const activeDomains = domains.filter((d) => d.syncStatus === 'ACTIVE').length
        const domainAccountCount = new Set(domains.map((d) => d.cloudAccountId).filter((v): v is number => v != null))
          .size
        return {
          servers: {
            total: servers.length,
            active: servers.length - deprecated,
            deprecated,
            expiringCount: expiry.filter((s) => s === 'URGENT' || s === 'WARNING').length,
            expiredCount: expiry.filter((s) => s === 'EXPIRED').length
          },
          services: { total: services.length, hostCount: new Set(services.map((s) => s.hostIp)).size },
          miniPrograms: {
            total: minis.length,
            expiringCount: review.filter((s) => s === 'EXPIRING').length,
            expiredCount: review.filter((s) => s === 'EXPIRED').length
          },
          domains: {
            total: domains.length,
            active: activeDomains,
            expiringCount: domainExp.filter((s) => s === 'URGENT' || s === 'WARNING').length,
            expiredCount: domainExp.filter((s) => s === 'EXPIRED').length,
            accountCount: domainAccountCount
          },
          cloudAccounts: clouds === null ? null : { total: clouds }
        }
      })
      app.get('/servers', auth, async (req) => {
        const q = z
          .object({
            keyword,
            env: z.enum(ASSET_ENV_LIST).optional(),
            provider: keyword,
            panelType: z.enum(ASSET_PANEL_TYPE_LIST).optional(),
            status: z.enum(ASSET_SERVER_STATUS_LIST).optional(),
            projectId: idQuery,
            onlyWarning: z.enum(['true', 'false']).optional()
          })
          .parse(req.query)
        const { keyword: k, onlyWarning, ...where } = q
        const rows = await prisma.assetServer.findMany({
          where: {
            ...where,
            OR: k
              ? [{ name: { contains: k } }, { ip: { contains: k } }, { purpose: { contains: k } }]
              : undefined
          },
          include: serverInclude,
          orderBy: { id: 'asc' }
        })
        return {
          items: rows
            .map((r) => serverDTO(r, req.user.role === 'ADMIN'))
            .filter((r) => onlyWarning !== 'true' || isWarning(r.expireUrgency))
        }
      })
      app.get('/servers/:id/detail', auth, async (req) => {
        const id = idParam(req.params)
        const row = await prisma.assetServer.findUniqueOrThrow({ where: { id }, include: serverInclude })
        const services = await prisma.assetService.findMany({
          where: { serverId: id },
          include: serviceInclude,
          orderBy: { port: 'asc' }
        })
        return { server: serverDTO(row, req.user.role === 'ADMIN'), services }
      })
      app.get('/services', auth, async (req) => {
        const { keyword: k, ...where } = z
          .object({
            keyword,
            env: z.enum(ASSET_ENV_LIST).optional(),
            hostIp: keyword,
            serverId: idQuery,
            redisHost: keyword,
            projectId: idQuery
          })
          .parse(req.query)
        const rows = await prisma.assetService.findMany({
          where,
          include: serviceInclude,
          orderBy: { id: 'asc' }
        })
        return {
          items: k
            ? rows.filter((s) =>
                [s.name, s.systemModule, s.hostIp, s.port].some((v) =>
                  String(v).toLowerCase().includes(k.toLowerCase())
                )
              )
            : rows
        }
      })
      app.get('/services/redis-map', auth, async () => ({ hosts: await redisMap() }))
      app.get('/mini-programs', auth, async (req) => {
        const {
          keyword: k,
          projectId,
          urgency
        } = z
          .object({
            keyword,
            projectId: idQuery,
            urgency: z.enum(['ALL', 'EXPIRED', 'EXPIRING', 'NORMAL', 'NONE']).optional()
          })
          .parse(req.query)
        const rows = await prisma.assetMiniProgram.findMany({
          where: {
            projectId,
            OR: k
              ? ['customerName', 'name', 'appId', 'adminName'].map((key) => ({ [key]: { contains: k } }))
              : undefined
          },
          include: { project },
          orderBy: { annualReviewDate: 'asc' }
        })
        return {
          items: rows
            .map(miniDTO)
            .filter((r) => !urgency || urgency === 'ALL' || r.reviewUrgency === urgency)
            .sort((a, b) => Number(!a.annualReviewDate) - Number(!b.annualReviewDate))
        }
      })
      app.get('/cloud-accounts', admin, async (req) => {
        const { keyword: k, provider } = z.object({ keyword, provider: keyword }).parse(req.query)
        const rows = await prisma.assetCloudAccount.findMany({
          where: {
            provider,
            OR: k
              ? ['provider', 'entityName', 'account', 'contact'].map((key) => ({ [key]: { contains: k } }))
              : undefined
          },
          include: cloudInclude,
          orderBy: { id: 'asc' }
        })
        return { items: rows.map(cloudDTO) }
      })
      app.post('/servers', admin, async (req) => {
        const p = serverSchema.parse(req.body)
        return prisma.$transaction(async (tx) => {
          const { id, name } = await tx.assetServer.create({
            data: serverData(p)
          })
          await recordAssetAudit(tx, req.user.id, 'SERVER', id, name, 'CREATE')
          return { id }
        })
      })
      app.patch('/servers/:id', admin, async (req) => {
        const id = idParam(req.params),
          p = serverSchema.partial().parse(req.body)
        return prisma.$transaction(async (tx) => {
          const row = await tx.assetServer.update({ where: { id }, data: serverData(p) })
          if (p.ip) await tx.assetService.updateMany({ where: { serverId: id }, data: { hostIp: p.ip } })
          await recordAssetAudit(tx, req.user.id, 'SERVER', id, row.name, 'UPDATE')
          return { id }
        })
      })
      for (const create of [true, false]) {
        const method = create ? 'POST' : 'PATCH'
        const suffix = create ? '' : '/:id'
        const action = create ? 'CREATE' : 'UPDATE'
        app.route({
          method,
          url: '/services' + suffix,
          ...auth,
          handler: async (req) => {
            const id = create ? undefined : idParam(req.params)
            const input = create ? serviceSchema.parse(req.body) : serviceSchema.partial().parse(req.body)
            let endpoint: { hostIp: string; port: number } | undefined
            try {
              return await prisma.$transaction(
                async (tx) => {
                  const old = id ? await tx.assetService.findUniqueOrThrow({ where: { id } }) : undefined
                  const serverId =
                    input.serverId === undefined && input.hostIp === undefined
                      ? old?.serverId
                      : input.serverId
                  const host = await bindHost(tx, serverId, input.hostIp ?? old?.hostIp)
                  const port = input.port ?? old!.port
                  endpoint = { hostIp: host.hostIp, port }
                  await portCheck(tx, host.hostIp, port, id)
                  const data = { ...input, ...host, port }
                  const row = id
                    ? await tx.assetService.update({ where: { id }, data })
                    : await tx.assetService.create({ data: { ...data, name: input.name! } })
                  await recordAssetAudit(tx, req.user.id, 'SERVICE', row.id, row.name, action)
                  return { id: row.id }
                },
                { isolationLevel: 'Serializable' }
              )
            } catch (error) {
              if (
                endpoint &&
                error instanceof Prisma.PrismaClientKnownRequestError &&
                ['P2002', 'P2034'].includes(error.code)
              )
                await portCheck(prisma, endpoint.hostIp, endpoint.port, id)
              throw error
            }
          }
        })
        app.route({
          method,
          url: '/mini-programs' + suffix,
          ...admin,
          handler: async (req) => {
            const id = create ? undefined : idParam(req.params)
            return prisma.$transaction(async (tx) => {
              const p = create ? miniSchema.parse(req.body) : miniSchema.partial().parse(req.body)
              const data = miniData(p)
              const row = id
                ? await tx.assetMiniProgram.update({ where: { id }, data })
                : await tx.assetMiniProgram.create({
                    data: { ...data, name: p.name!, customerName: p.customerName!, appId: p.appId! }
                  })
              await recordAssetAudit(tx, req.user.id, 'MINI_PROGRAM', row.id, row.name, action)
              return { id: row.id }
            })
          }
        })
        app.route({
          method,
          url: '/cloud-accounts' + suffix,
          ...admin,
          handler: async (req) => {
            const id = create ? undefined : idParam(req.params)
            return prisma.$transaction(async (tx) => {
              const p = create ? cloudSchema.parse(req.body) : cloudSchema.partial().parse(req.body)
              const data = cloudData(p)
              const row = id
                ? await tx.assetCloudAccount.update({ where: { id }, data })
                : await tx.assetCloudAccount.create({
                    data: { ...data, entityName: p.entityName!, provider: p.provider!, account: p.account! }
                  })
              await recordAssetAudit(tx, req.user.id, 'CLOUD_ACCOUNT', row.id, row.entityName, action)
              return { id: row.id }
            })
          }
        })
      }
      const targets = {
        servers: 'SERVER',
        services: 'SERVICE',
        'mini-programs': 'MINI_PROGRAM',
        'cloud-accounts': 'CLOUD_ACCOUNT'
      } as const
      for (const [path, target] of Object.entries(targets)) {
        app.delete('/' + path + '/:id', admin, async (req) => {
          const id = idParam(req.params),
            where = { id }
          await prisma.$transaction(async (tx) => {
            const label =
              target === 'SERVER'
                ? (await tx.assetServer.delete({ where })).name
                : target === 'SERVICE'
                  ? (await tx.assetService.delete({ where })).name
                  : target === 'MINI_PROGRAM'
                    ? (await tx.assetMiniProgram.delete({ where })).name
                    : (await tx.assetCloudAccount.delete({ where })).entityName
            await recordAssetAudit(tx, req.user.id, target, id, label, 'DELETE')
          })
          return { id }
        })
        if (target === 'SERVICE') continue
        app.post('/' + path + '/:id/reveal', admin, async (req) => {
          const id = idParam(req.params),
            where = { id }
          const { action } = actionSchema.parse(req.body ?? {})
          return prisma.$transaction(async (tx) => {
            let cipher: string | null, label: string, field: string
            if (target === 'SERVER') {
              const p = z.object({ field: z.enum(['sshPassword', 'panelPassword']) }).parse(req.body)
              const row = await tx.assetServer.findUniqueOrThrow({ where })
              field = p.field
              cipher = row[`${p.field}Encrypted`]
              label = row.name
            } else if (target === 'MINI_PROGRAM') {
              const row = await tx.assetMiniProgram.findUniqueOrThrow({ where })
              field = 'appSecret'
              cipher = row.appSecretEncrypted
              label = row.name
            } else {
              const row = await tx.assetCloudAccount.findUniqueOrThrow({ where })
              field = 'password'
              cipher = row.passwordEncrypted
              label = row.entityName
            }
            if (!cipher) fail(404, '凭据未录入')
            await recordAssetAudit(
              tx,
              req.user.id,
              target,
              id,
              label,
              action === 'COPY' ? 'COPY_SECRET' : 'REVEAL_SECRET',
              field
            )
            return { value: decryptAssetSecret(cipher) }
          })
        })
      }
      app.post('/mini-programs/:id/complete-review', admin, async (req) => {
        const id = idParam(req.params)
        const { nextReviewDate } = z.object({ nextReviewDate: dateString.optional() }).parse(req.body ?? {})
        return prisma.$transaction(async (tx) => {
          const row = await tx.assetMiniProgram.findUniqueOrThrow({ where: { id } })
          const original = iso(row.annualReviewDate)
          const today = dayjs().format('YYYY-MM-DD')
          const date =
            nextReviewDate ??
            dayjs(original && original > today ? original : today)
              .add(1, 'year')
              .format('YYYY-MM-DD')
          await tx.assetMiniProgram.update({ where: { id }, data: { annualReviewDate: new Date(date) } })
          await recordAssetAudit(
            tx,
            req.user.id,
            'MINI_PROGRAM',
            id,
            row.name,
            'COMPLETE_REVIEW',
            `${original ?? '未设置'} → ${date}`
          )
          return { annualReviewDate: date }
        })
      })
      app.post('/excel/import/preview', admin, async (req) => {
        const file = await req.file()
        if (!file || !file.filename.toLowerCase().endsWith('.xlsx')) fail(400, '请选择 .xlsx 工作簿')
        return previewLedger(await file.toBuffer(), file.filename, req.user.id)
      })
      app.post('/excel/import/commit', admin, async (req) => {
        const { previewToken, conflictStrategy } = z
          .object({ previewToken: z.string().uuid(), conflictStrategy: z.enum(['skip', 'overwrite']) })
          .parse(req.body)
        return commitLedger(previewToken, conflictStrategy, req.user.id)
      })
      app.get('/excel/export', auth, async (req, reply) => {
        const { mode } = z.object({ mode: z.enum(['masked', 'full']).default('masked') }).parse(req.query)
        const admin = req.user.role === 'ADMIN'
        if (mode === 'full') {
          await recordAssetAudit(
            prisma,
            req.user.id,
            'LEDGER',
            null,
            '台账导出',
            'EXPORT_FULL',
            admin ? '完整备份' : '权限不足，已拒绝'
          )
          if (!admin) fail(403, '仅管理员可导出完整备份')
        }
        const buffer = await exportLedger(admin, mode === 'full')
        return reply
          .type('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
          .header('Content-Disposition', `attachment; filename="assets-${mode}.xlsx"`)
          .send(buffer)
      })
      app.get('/audit-logs', admin, async (req) => {
        const { page, pageSize, ...where } = z
          .object({
            targetType: z
              .enum(['LEDGER', 'SERVER', 'SERVICE', 'MINI_PROGRAM', 'CLOUD_ACCOUNT', 'DOMAIN', 'DNS_RECORD'])
              .optional(),
            action: keyword,
            page: z.coerce.number().int().positive().default(1),
            pageSize: z.coerce.number().int().min(1).max(100).default(30)
          })
          .parse(req.query)
        const [total, items] = await prisma.$transaction([
          prisma.assetAuditLog.count({ where }),
          prisma.assetAuditLog.findMany({
            where,
            orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
            include: { operator: { select: { realName: true } } },
            skip: (page - 1) * pageSize,
            take: pageSize
          })
        ])
        return { total, items }
      })
      registerDomainRoutes(app)
    },
    { prefix: '/api/assets' }
  )
}

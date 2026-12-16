import type { FastifyInstance } from 'fastify'
import { z } from 'zod'
import {
  formatRichTextSummary,
  getTypeMeta,
  type AppReleaseAppDTO,
  type AppReleaseHighlightCandidateDTO,
  type AppReleasePackageDTO,
  type AppReleasePackageStatus,
  type AppReleasePackageType,
  type AppReleasePlatform
} from '@proj-manager/shared'
import { prisma as defaultPrisma } from '../../lib/prisma.js'
import { HuaweiObsError } from '../storage/huawei-obs.js'
import { uploadAppPackageToPrimaryObs } from '../storage/routes.js'
import {
  evaluateAppUpdateCheck,
  parseWhitelistDevices,
  serializeWhitelistDevices
} from './checker.js'

const appKeyRegex = /^[a-z0-9][a-z0-9._-]{1,62}$/
const uniAppIdRegex = /^[a-zA-Z0-9_.-]{2,64}$/
const packageNameRegex = /^[a-zA-Z0-9_.-]{2,128}$/
const channelRegex = /^[a-zA-Z0-9._-]{1,32}$/

const platformEnum = z.enum(['ALL', 'ANDROID', 'IOS', 'HARMONY'])
const clientPlatformEnum = z.enum(['ANDROID', 'IOS', 'HARMONY'])
const packageTypeEnum = z.enum(['WGT', 'APK', 'IPA', 'HAP', 'STORE'])
const appStatusEnum = z.enum(['ACTIVE', 'DISABLED'])
const packageStatusEnum = z.enum(['DRAFT', 'PUBLISHED', 'ROLLED_BACK', 'ARCHIVED'])

const createAppSchema = z.object({
  appKey: z
    .string()
    .trim()
    .toLowerCase()
    .regex(appKeyRegex, '应用标识需为 2-63 位小写字母、数字、点、下划线或连字符'),
  uniAppId: z
    .string()
    .trim()
    .max(64)
    .refine((v) => !v || uniAppIdRegex.test(v), 'UniApp AppID 仅支持字母、数字、点、下划线和连字符')
    .nullable()
    .optional(),
  packageName: z
    .string()
    .trim()
    .max(128)
    .refine((v) => !v || packageNameRegex.test(v), '应用包名仅支持字母、数字、点、下划线和连字符')
    .nullable()
    .optional(),
  name: z.string().trim().min(1, '请输入应用名称').max(100),
  description: z.string().trim().max(500).optional().default(''),
  projectId: z.number().int().positive().nullable().optional(),
  status: appStatusEnum.optional().default('ACTIVE'),
  remark: z.string().trim().max(2000).nullable().optional()
})

const updateAppSchema = createAppSchema.partial()

function isValidDownloadUrl(raw: string): boolean {
  const val = raw.trim()
  if (!val) return false
  if (val.startsWith('/api/storage/obs/')) return true
  return /^(https?|market|itms-apps|hap):\/\/[^\s]+/i.test(val)
}

const createPackageSchema = z.object({
  appId: z.number().int().positive('请选择所属应用'),
  platform: platformEnum.default('ALL'),
  packageType: packageTypeEnum.default('WGT'),
  channel: z
    .string()
    .trim()
    .regex(channelRegex, '渠道标识仅支持字母、数字、点、下划线和连字符')
    .default('prod'),
  versionName: z.string().trim().min(1, '请输入展示版本号（如 1.2.0）').max(64),
  versionCode: z.number().int().positive('数字版本码必须为正整数').max(2_147_483_647),
  minNativeVersionCode: z.number().int().positive().max(2_147_483_647).nullable().optional(),
  downloadUrl: z
    .string()
    .trim()
    .min(1, '请上传安装包或填写下载地址 / 应用市场链接')
    .max(1024)
    .refine(isValidDownloadUrl, '下载地址须以 https://、http://、market://、itms-apps:// 或 /api/storage/obs/ 开头'),
  fileKey: z.string().trim().max(512).nullable().optional(),
  fileName: z.string().trim().max(255).nullable().optional(),
  fileSize: z.number().int().min(0).max(2_147_483_647).optional().default(0),
  checksumSha256: z.string().trim().max(64).nullable().optional(),
  checksumMd5: z.string().trim().max(32).nullable().optional(),
  forceUpdate: z.boolean().optional().default(false),
  silentUpdate: z.boolean().optional().default(false),
  rolloutPercent: z.number().int().min(0).max(100).optional().default(100),
  whitelistDevices: z.array(z.string().trim().min(1).max(128)).max(500).optional().default([]),
  releaseNotes: z.string().trim().max(10_000).optional().default(''),
  publishImmediately: z.boolean().optional().default(false)
})

const updatePackageSchema = createPackageSchema
  .omit({ appId: true, publishImmediately: true })
  .partial()

const publicCheckQuerySchema = z.object({
  appKey: z.string().trim().min(1, '缺少 appKey 参数').max(64),
  platform: z
    .string()
    .trim()
    .transform((s) => s.toUpperCase())
    .pipe(clientPlatformEnum),
  versionCode: z.coerce.number().int().min(0).max(2_147_483_647),
  nativeVersionCode: z.coerce.number().int().min(0).max(2_147_483_647).optional(),
  channel: z.string().trim().max(32).optional().default('prod'),
  deviceId: z.string().trim().max(128).optional(),
  packageType: z
    .string()
    .trim()
    .transform((s) => s.toUpperCase())
    .pipe(packageTypeEnum)
    .optional()
})

const reportDownloadSchema = z.object({
  packageId: z.number().int().positive()
})

function formatPackageDTO(row: {
  id: number
  appId: number
  platform: AppReleasePlatform
  packageType: AppReleasePackageType
  channel: string
  versionName: string
  versionCode: number
  minNativeVersionCode: number | null
  downloadUrl: string
  fileKey: string | null
  fileName: string | null
  fileSize: number
  checksumSha256: string | null
  checksumMd5: string | null
  forceUpdate: boolean
  silentUpdate: boolean
  rolloutPercent: number
  whitelistDevicesJson: string
  releaseNotes: string
  status: AppReleasePackageStatus
  downloadCount: number
  publishedAt: Date | null
  createdAt: Date
  updatedAt: Date
  app?: { appKey: string; name: string } | null
  publishedBy?: { realName: string } | null
  createdBy?: { realName: string } | null
}): AppReleasePackageDTO {
  return {
    id: row.id,
    appId: row.appId,
    ...(row.app ? { appKey: row.app.appKey, appName: row.app.name } : {}),
    platform: row.platform,
    packageType: row.packageType,
    channel: row.channel,
    versionName: row.versionName,
    versionCode: row.versionCode,
    minNativeVersionCode: row.minNativeVersionCode,
    downloadUrl: row.downloadUrl,
    fileKey: row.fileKey,
    fileName: row.fileName,
    fileSize: row.fileSize,
    checksumSha256: row.checksumSha256,
    checksumMd5: row.checksumMd5,
    forceUpdate: row.forceUpdate,
    silentUpdate: row.silentUpdate,
    rolloutPercent: row.rolloutPercent,
    whitelistDevices: parseWhitelistDevices(row.whitelistDevicesJson),
    releaseNotes: row.releaseNotes,
    status: row.status,
    downloadCount: row.downloadCount,
    publishedAt: row.publishedAt ? row.publishedAt.toISOString() : null,
    publishedByName: row.publishedBy?.realName ?? null,
    createdByName: row.createdBy?.realName ?? null,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString()
  }
}

export async function appReleaseRoutes(app: FastifyInstance, prisma = defaultPrisma) {
  const canView = { preHandler: [app.requirePermission('release:app:view')] }
  const canManage = { preHandler: [app.requirePermission('release:app:manage')] }

  let defaultAppBootstrapped = false
  async function ensureDefaultAppIfEmpty() {
    if (defaultAppBootstrapped) return
    const count = await prisma.appReleaseApplication.count()
    if (count === 0) {
      await prisma.appReleaseApplication
        .create({
          data: {
            appKey: 'gridflow-app',
            name: '示例移动应用',
            description: '移动端主应用示例（支持 WGT 热更新及 Android/iOS/鸿蒙 整包发布）',
            status: 'ACTIVE'
          }
        })
        .catch(() => {
          // ignore concurrent creation race
        })
    }
    defaultAppBootstrapped = true
  }

  // ==================== Applications ====================

  app.get('/api/app-release/apps', canView, async () => {
    await ensureDefaultAppIfEmpty()

    const apps = await prisma.appReleaseApplication.findMany({
      include: {
        project: { select: { id: true, name: true, color: true } },
        packages: {
          select: {
            id: true,
            status: true,
            versionName: true,
            versionCode: true,
            platform: true,
            packageType: true,
            channel: true,
            rolloutPercent: true,
            downloadCount: true,
            publishedAt: true
          },
          orderBy: [{ versionCode: 'desc' }, { id: 'desc' }]
        }
      },
      orderBy: [{ status: 'asc' }, { id: 'asc' }]
    })

    const items: AppReleaseAppDTO[] = apps.map((a) => {
      const published = a.packages.filter((p) => p.status === 'PUBLISHED')
      const latest = published[0] ?? null
      const totalDownloads = a.packages.reduce((acc, p) => acc + p.downloadCount, 0)
      return {
        id: a.id,
        appKey: a.appKey,
        uniAppId: a.uniAppId,
        packageName: a.packageName,
        name: a.name,
        description: a.description,
        projectId: a.projectId,
        project: a.project,
        status: a.status,
        remark: a.remark,
        packageCount: a.packages.length,
        publishedCount: published.length,
        totalDownloads,
        latestPublished: latest
          ? {
              id: latest.id,
              versionName: latest.versionName,
              versionCode: latest.versionCode,
              platform: latest.platform,
              packageType: latest.packageType,
              channel: latest.channel,
              rolloutPercent: latest.rolloutPercent,
              publishedAt: latest.publishedAt ? latest.publishedAt.toISOString() : null
            }
          : null,
        createdAt: a.createdAt.toISOString(),
        updatedAt: a.updatedAt.toISOString()
      }
    })

    return { items }
  })

  app.post('/api/app-release/apps', canManage, async (request, reply) => {
    const parsed = createAppSchema.safeParse(request.body)
    if (!parsed.success) {
      return reply.code(400).send({ message: parsed.error.issues[0]?.message || '参数有误' })
    }
    const d = parsed.data
    const normalizedUniAppId = d.uniAppId?.trim() || null
    const normalizedPackageName = d.packageName?.trim() || null
    const dup = await prisma.appReleaseApplication.findUnique({ where: { appKey: d.appKey } })
    if (dup) {
      return reply.code(409).send({ message: `应用标识「${d.appKey}」已存在，请更换` })
    }
    if (normalizedUniAppId) {
      const dupUni = await prisma.appReleaseApplication.findUnique({ where: { uniAppId: normalizedUniAppId } })
      if (dupUni) {
        return reply.code(409).send({ message: `UniApp AppID「${normalizedUniAppId}」已被应用「${dupUni.name}」占用` })
      }
    }
    if (d.projectId) {
      const project = await prisma.project.findUnique({ where: { id: d.projectId }, select: { id: true } })
      if (!project) return reply.code(404).send({ message: '关联研发项目不存在' })
    }

    const created = await prisma.appReleaseApplication.create({
      data: {
        appKey: d.appKey,
        uniAppId: normalizedUniAppId,
        packageName: normalizedPackageName,
        name: d.name,
        description: d.description,
        projectId: d.projectId ?? null,
        status: d.status,
        remark: d.remark?.trim() || null,
        createdById: request.user.id
      },
      include: { project: { select: { id: true, name: true, color: true } } }
    })

    const item: AppReleaseAppDTO = {
      id: created.id,
      appKey: created.appKey,
      uniAppId: created.uniAppId,
      packageName: created.packageName,
      name: created.name,
      description: created.description,
      projectId: created.projectId,
      project: created.project,
      status: created.status,
      remark: created.remark,
      packageCount: 0,
      publishedCount: 0,
      totalDownloads: 0,
      latestPublished: null,
      createdAt: created.createdAt.toISOString(),
      updatedAt: created.updatedAt.toISOString()
    }
    return reply.code(201).send({ item })
  })

  app.patch('/api/app-release/apps/:id', canManage, async (request, reply) => {
    const id = Number((request.params as { id: string }).id)
    if (!Number.isInteger(id)) return reply.code(400).send({ message: '无效应用 ID' })

    const parsed = updateAppSchema.safeParse(request.body)
    if (!parsed.success) {
      return reply.code(400).send({ message: parsed.error.issues[0]?.message || '参数有误' })
    }
    const existing = await prisma.appReleaseApplication.findUnique({ where: { id } })
    if (!existing) return reply.code(404).send({ message: '应用不存在' })

    const d = parsed.data
    const nextUniAppId = d.uniAppId !== undefined ? d.uniAppId?.trim() || null : undefined
    const nextPackageName = d.packageName !== undefined ? d.packageName?.trim() || null : undefined
    if (d.appKey && d.appKey !== existing.appKey) {
      const dup = await prisma.appReleaseApplication.findUnique({ where: { appKey: d.appKey } })
      if (dup) return reply.code(409).send({ message: `应用标识「${d.appKey}」已被其他应用占用` })
    }
    if (nextUniAppId && nextUniAppId !== existing.uniAppId) {
      const dupUni = await prisma.appReleaseApplication.findUnique({ where: { uniAppId: nextUniAppId } })
      if (dupUni) {
        return reply.code(409).send({ message: `UniApp AppID「${nextUniAppId}」已被应用「${dupUni.name}」占用` })
      }
    }
    if (d.projectId) {
      const project = await prisma.project.findUnique({ where: { id: d.projectId }, select: { id: true } })
      if (!project) return reply.code(404).send({ message: '关联研发项目不存在' })
    }

    const updated = await prisma.appReleaseApplication.update({
      where: { id },
      data: {
        ...(d.appKey !== undefined ? { appKey: d.appKey } : {}),
        ...(nextUniAppId !== undefined ? { uniAppId: nextUniAppId } : {}),
        ...(nextPackageName !== undefined ? { packageName: nextPackageName } : {}),
        ...(d.name !== undefined ? { name: d.name } : {}),
        ...(d.description !== undefined ? { description: d.description } : {}),
        ...(d.projectId !== undefined ? { projectId: d.projectId } : {}),
        ...(d.status !== undefined ? { status: d.status } : {}),
        ...(d.remark !== undefined ? { remark: d.remark?.trim() || null } : {})
      },
      include: { project: { select: { id: true, name: true, color: true } } }
    })

    return {
      item: {
        id: updated.id,
        appKey: updated.appKey,
        uniAppId: updated.uniAppId,
        packageName: updated.packageName,
        name: updated.name,
        description: updated.description,
        projectId: updated.projectId,
        project: updated.project,
        status: updated.status,
        remark: updated.remark,
        createdAt: updated.createdAt.toISOString(),
        updatedAt: updated.updatedAt.toISOString()
      }
    }
  })

  app.delete('/api/app-release/apps/:id', canManage, async (request, reply) => {
    const id = Number((request.params as { id: string }).id)
    if (!Number.isInteger(id)) return reply.code(400).send({ message: '无效应用 ID' })

    const existing = await prisma.appReleaseApplication.findUnique({
      where: { id },
      include: { _count: { select: { packages: { where: { status: 'PUBLISHED' } } } } }
    })
    if (!existing) return reply.code(404).send({ message: '应用不存在' })
    if (existing._count.packages > 0) {
      return reply
        .code(409)
        .send({ message: `应用「${existing.name}」仍有 ${existing._count.packages} 个已发布版本，请先回滚或归档后再删除` })
    }

    await prisma.appReleaseApplication.delete({ where: { id } })
    return { message: `应用「${existing.name}」已删除` }
  })

  // ==================== Packages ====================

  app.get('/api/app-release/packages', canView, async (request, reply) => {
    const q = request.query as {
      appId?: string
      platform?: string
      packageType?: string
      channel?: string
      status?: string
      keyword?: string
    }

    const appId = q.appId ? Number(q.appId) : undefined
    if (q.appId && (!Number.isInteger(appId) || (appId ?? 0) <= 0)) {
      return reply.code(400).send({ message: '无效应用 ID' })
    }

    const platformParsed = q.platform ? platformEnum.safeParse(q.platform) : null
    const typeParsed = q.packageType ? packageTypeEnum.safeParse(q.packageType) : null
    const statusParsed = q.status ? packageStatusEnum.safeParse(q.status) : null
    const kw = q.keyword?.trim() || ''

    const rows = await prisma.appReleasePackage.findMany({
      where: {
        ...(appId ? { appId } : {}),
        ...(platformParsed?.success ? { platform: platformParsed.data } : {}),
        ...(typeParsed?.success ? { packageType: typeParsed.data } : {}),
        ...(q.channel?.trim() ? { channel: q.channel.trim() } : {}),
        ...(statusParsed?.success ? { status: statusParsed.data } : {}),
        ...(kw
          ? {
              OR: [
                { versionName: { contains: kw } },
                { releaseNotes: { contains: kw } },
                { fileName: { contains: kw } },
                { channel: { contains: kw } }
              ]
            }
          : {})
      },
      include: {
        app: { select: { appKey: true, name: true } },
        publishedBy: { select: { realName: true } },
        createdBy: { select: { realName: true } }
      },
      orderBy: [{ versionCode: 'desc' }, { id: 'desc' }]
    })

    const channels = [...new Set(rows.map((r) => r.channel))].sort()
    return {
      items: rows.map(formatPackageDTO),
      channels
    }
  })

  app.post('/api/app-release/packages', canManage, async (request, reply) => {
    const parsed = createPackageSchema.safeParse(request.body)
    if (!parsed.success) {
      return reply.code(400).send({ message: parsed.error.issues[0]?.message || '版本包参数有误' })
    }
    const d = parsed.data

    const targetApp = await prisma.appReleaseApplication.findUnique({ where: { id: d.appId } })
    if (!targetApp) return reply.code(404).send({ message: '所属应用不存在' })

    const dup = await prisma.appReleasePackage.findFirst({
      where: {
        appId: d.appId,
        platform: d.platform,
        packageType: d.packageType,
        channel: d.channel,
        versionCode: d.versionCode
      },
      select: { id: true, versionName: true }
    })
    if (dup) {
      return reply.code(409).send({
        message: `该应用在 ${d.platform} / ${d.packageType} / ${d.channel} 渠道下已存在 versionCode=${d.versionCode}（${dup.versionName}），请递增版本码`
      })
    }

    const now = new Date()
    const created = await prisma.appReleasePackage.create({
      data: {
        appId: d.appId,
        platform: d.platform,
        packageType: d.packageType,
        channel: d.channel,
        versionName: d.versionName,
        versionCode: d.versionCode,
        minNativeVersionCode: d.packageType === 'WGT' ? (d.minNativeVersionCode ?? null) : null,
        downloadUrl: d.downloadUrl,
        fileKey: d.fileKey || null,
        fileName: d.fileName || null,
        fileSize: d.fileSize,
        checksumSha256: d.checksumSha256?.toLowerCase() || null,
        checksumMd5: d.checksumMd5?.toLowerCase() || null,
        forceUpdate: d.forceUpdate,
        silentUpdate: d.packageType === 'WGT' && !d.forceUpdate ? d.silentUpdate : false,
        rolloutPercent: d.rolloutPercent,
        whitelistDevicesJson: serializeWhitelistDevices(d.whitelistDevices),
        releaseNotes: d.releaseNotes,
        status: d.publishImmediately ? 'PUBLISHED' : 'DRAFT',
        publishedAt: d.publishImmediately ? now : null,
        publishedById: d.publishImmediately ? request.user.id : null,
        createdById: request.user.id
      },
      include: {
        app: { select: { appKey: true, name: true } },
        publishedBy: { select: { realName: true } },
        createdBy: { select: { realName: true } }
      }
    })

    return reply.code(201).send({ item: formatPackageDTO(created) })
  })

  app.patch('/api/app-release/packages/:id', canManage, async (request, reply) => {
    const id = Number((request.params as { id: string }).id)
    if (!Number.isInteger(id)) return reply.code(400).send({ message: '无效版本包 ID' })

    const parsed = updatePackageSchema.safeParse(request.body)
    if (!parsed.success) {
      return reply.code(400).send({ message: parsed.error.issues[0]?.message || '参数有误' })
    }

    const existing = await prisma.appReleasePackage.findUnique({ where: { id } })
    if (!existing) return reply.code(404).send({ message: '版本包不存在' })

    const d = parsed.data
    const nextPlatform = d.platform ?? existing.platform
    const nextPackageType = d.packageType ?? existing.packageType
    const nextChannel = d.channel ?? existing.channel
    const nextVersionCode = d.versionCode ?? existing.versionCode

    if (
      nextPlatform !== existing.platform ||
      nextPackageType !== existing.packageType ||
      nextChannel !== existing.channel ||
      nextVersionCode !== existing.versionCode
    ) {
      const dup = await prisma.appReleasePackage.findFirst({
        where: {
          id: { not: id },
          appId: existing.appId,
          platform: nextPlatform,
          packageType: nextPackageType,
          channel: nextChannel,
          versionCode: nextVersionCode
        },
        select: { id: true }
      })
      if (dup) {
        return reply.code(409).send({
          message: `同渠道与平台下已存在 versionCode=${nextVersionCode} 的版本包`
        })
      }
    }

    const nextForce = d.forceUpdate ?? existing.forceUpdate
    const nextSilent = nextPackageType === 'WGT' && !nextForce ? (d.silentUpdate ?? existing.silentUpdate) : false

    const updated = await prisma.appReleasePackage.update({
      where: { id },
      data: {
        ...(d.platform !== undefined ? { platform: d.platform } : {}),
        ...(d.packageType !== undefined ? { packageType: d.packageType } : {}),
        ...(d.channel !== undefined ? { channel: d.channel } : {}),
        ...(d.versionName !== undefined ? { versionName: d.versionName } : {}),
        ...(d.versionCode !== undefined ? { versionCode: d.versionCode } : {}),
        ...(d.minNativeVersionCode !== undefined || d.packageType !== undefined
          ? {
              minNativeVersionCode:
                nextPackageType === 'WGT'
                  ? (d.minNativeVersionCode !== undefined ? d.minNativeVersionCode : existing.minNativeVersionCode)
                  : null
            }
          : {}),
        ...(d.downloadUrl !== undefined ? { downloadUrl: d.downloadUrl } : {}),
        ...(d.fileKey !== undefined ? { fileKey: d.fileKey || null } : {}),
        ...(d.fileName !== undefined ? { fileName: d.fileName || null } : {}),
        ...(d.fileSize !== undefined ? { fileSize: d.fileSize } : {}),
        ...(d.checksumSha256 !== undefined ? { checksumSha256: d.checksumSha256?.toLowerCase() || null } : {}),
        ...(d.checksumMd5 !== undefined ? { checksumMd5: d.checksumMd5?.toLowerCase() || null } : {}),
        forceUpdate: nextForce,
        silentUpdate: nextSilent,
        ...(d.rolloutPercent !== undefined ? { rolloutPercent: d.rolloutPercent } : {}),
        ...(d.whitelistDevices !== undefined
          ? { whitelistDevicesJson: serializeWhitelistDevices(d.whitelistDevices) }
          : {}),
        ...(d.releaseNotes !== undefined ? { releaseNotes: d.releaseNotes } : {})
      },
      include: {
        app: { select: { appKey: true, name: true } },
        publishedBy: { select: { realName: true } },
        createdBy: { select: { realName: true } }
      }
    })

    return { item: formatPackageDTO(updated) }
  })

  app.post('/api/app-release/packages/:id/publish', canManage, async (request, reply) => {
    const id = Number((request.params as { id: string }).id)
    if (!Number.isInteger(id)) return reply.code(400).send({ message: '无效版本包 ID' })

    const existing = await prisma.appReleasePackage.findUnique({ where: { id } })
    if (!existing) return reply.code(404).send({ message: '版本包不存在' })
    if (!isValidDownloadUrl(existing.downloadUrl)) {
      return reply.code(400).send({ message: '发布前请先上传安装包或填写有效的下载地址' })
    }

    const updated = await prisma.appReleasePackage.update({
      where: { id },
      data: {
        status: 'PUBLISHED',
        publishedAt: existing.publishedAt ?? new Date(),
        publishedById: request.user.id
      },
      include: {
        app: { select: { appKey: true, name: true } },
        publishedBy: { select: { realName: true } },
        createdBy: { select: { realName: true } }
      }
    })

    return { item: formatPackageDTO(updated) }
  })

  app.post('/api/app-release/packages/:id/rollback', canManage, async (request, reply) => {
    const id = Number((request.params as { id: string }).id)
    if (!Number.isInteger(id)) return reply.code(400).send({ message: '无效版本包 ID' })

    const existing = await prisma.appReleasePackage.findUnique({ where: { id } })
    if (!existing) return reply.code(404).send({ message: '版本包不存在' })
    if (existing.status !== 'PUBLISHED') {
      return reply.code(400).send({ message: '仅已发布状态的版本包支持回滚操作' })
    }

    const [updated, fallback] = await prisma.$transaction(async (tx) => {
      const rolled = await tx.appReleasePackage.update({
        where: { id },
        data: { status: 'ROLLED_BACK' },
        include: {
          app: { select: { appKey: true, name: true } },
          publishedBy: { select: { realName: true } },
          createdBy: { select: { realName: true } }
        }
      })

      const prevActive = await tx.appReleasePackage.findFirst({
        where: {
          appId: existing.appId,
          channel: existing.channel,
          status: 'PUBLISHED',
          id: { not: id }
        },
        orderBy: [{ versionCode: 'desc' }, { id: 'desc' }],
        select: { id: true, versionName: true, versionCode: true }
      })

      return [rolled, prevActive] as const
    })

    return {
      item: formatPackageDTO(updated),
      fallbackVersion: fallback
    }
  })

  app.post('/api/app-release/packages/:id/archive', canManage, async (request, reply) => {
    const id = Number((request.params as { id: string }).id)
    if (!Number.isInteger(id)) return reply.code(400).send({ message: '无效版本包 ID' })

    const existing = await prisma.appReleasePackage.findUnique({ where: { id } })
    if (!existing) return reply.code(404).send({ message: '版本包不存在' })

    const updated = await prisma.appReleasePackage.update({
      where: { id },
      data: { status: 'ARCHIVED' },
      include: {
        app: { select: { appKey: true, name: true } },
        publishedBy: { select: { realName: true } },
        createdBy: { select: { realName: true } }
      }
    })

    return { item: formatPackageDTO(updated) }
  })

  app.delete('/api/app-release/packages/:id', canManage, async (request, reply) => {
    const id = Number((request.params as { id: string }).id)
    if (!Number.isInteger(id)) return reply.code(400).send({ message: '无效版本包 ID' })

    const existing = await prisma.appReleasePackage.findUnique({ where: { id } })
    if (!existing) return reply.code(404).send({ message: '版本包不存在' })
    if (existing.status === 'PUBLISHED') {
      return reply.code(409).send({ message: '当前版本正在线上生效，请先执行「回滚」或「归档」后再删除' })
    }

    await prisma.appReleasePackage.delete({ where: { id } })
    return { message: `版本 ${existing.versionName} (${existing.versionCode}) 已删除` }
  })

  // ==================== Upload Package to Huawei OBS ====================

  app.post('/api/app-release/upload-package', canManage, async (request, reply) => {
    const appKeyRaw = String((request.query as { appKey?: string }).appKey || 'gridflow-app')
    const file = await request.file({
      limits: { fileSize: 150 * 1024 * 1024 }
    })
    if (!file) {
      return reply.code(400).send({ message: '请选择要上传的安装包文件（.wgt / .apk / .ipa / .hap）' })
    }

    let buffer: Buffer
    try {
      buffer = await file.toBuffer()
    } catch (err) {
      if ((err as { code?: string })?.code === 'FST_REQ_FILE_TOO_LARGE') {
        return reply.code(413).send({ code: 'FILE_TOO_LARGE', message: '单个版本包大小不能超过 150MB' })
      }
      throw err
    }

    try {
      const result = await uploadAppPackageToPrimaryObs(buffer, file.filename || '', appKeyRaw)
      return reply.code(201).send(result)
    } catch (err) {
      if (err instanceof HuaweiObsError) {
        return reply.code(err.statusCode).send({ code: err.code, message: err.message })
      }
      throw err
    }
  })

  // ==================== Release Notes Highlight Candidates ====================

  app.get('/api/app-release/apps/:id/highlight-candidates', canView, async (request, reply) => {
    const id = Number((request.params as { id: string }).id)
    if (!Number.isInteger(id)) return reply.code(400).send({ message: '无效应用 ID' })

    const targetApp = await prisma.appReleaseApplication.findUnique({
      where: { id },
      select: { id: true, projectId: true }
    })
    if (!targetApp) return reply.code(404).send({ message: '应用不存在' })

    const workItems = await prisma.workItem.findMany({
      where: {
        ...(targetApp.projectId ? { projectId: targetApp.projectId } : {}),
        status: { in: ['COMPLETED', 'PENDING_RELEASE', 'RELEASED'] }
      },
      include: {
        project: { select: { name: true } },
        sprint: { select: { name: true } }
      },
      orderBy: [{ updatedAt: 'desc' }, { id: 'desc' }],
      take: 40
    })

    const items: AppReleaseHighlightCandidateDTO[] = workItems.map((w) => ({
      source: 'WORK_ITEM',
      id: w.id,
      code: w.code,
      title: formatRichTextSummary(w.description, 120),
      subLabel: [
        getTypeMeta(w.type).label,
        w.project.name,
        w.moduleName || null,
        w.sprint?.name || null
      ]
        .filter(Boolean)
        .join(' · '),
      updatedAt: w.updatedAt.toISOString()
    }))

    return { items }
  })

  // ==================== Public Client Update Check API ====================

  const handlePublicCheck = async (request: { query: unknown }, reply: { code: (n: number) => { send: (body: unknown) => unknown }; header: (k: string, v: string) => void }) => {
    reply.header('Cache-Control', 'no-store')

    const parsed = publicCheckQuerySchema.safeParse(request.query)
    if (!parsed.success) {
      return reply.code(400).send({
        code: 'INVALID_PARAMS',
        message: parsed.error.issues[0]?.message || '检查更新参数有误'
      })
    }

    const q = parsed.data
    const rawKey = q.appKey.trim()
    const targetApp = await prisma.appReleaseApplication.findFirst({
      where: {
        OR: [{ appKey: rawKey.toLowerCase() }, { uniAppId: rawKey }]
      },
      include: {
        packages: {
          where: {
            status: 'PUBLISHED',
            channel: q.channel || 'prod'
          },
          orderBy: [{ versionCode: 'desc' }, { id: 'desc' }]
        }
      }
    })

    if (!targetApp || targetApp.status !== 'ACTIVE') {
      return reply.code(404).send({
        code: 'APP_NOT_FOUND',
        message: '应用不存在或已停用'
      })
    }

    return evaluateAppUpdateCheck({
      appKey: targetApp.appKey,
      uniAppId: targetApp.uniAppId,
      packageName: targetApp.packageName,
      appName: targetApp.name,
      platform: q.platform,
      channel: q.channel || 'prod',
      currentVersionCode: q.versionCode,
      nativeVersionCode: q.nativeVersionCode ?? null,
      deviceId: q.deviceId ?? null,
      packageTypeFilter: q.packageType ?? null,
      packages: targetApp.packages
    })
  }

  app.get('/api/public/app-release/check', handlePublicCheck)
  app.get('/api/public/app-update/check', handlePublicCheck)

  app.post('/api/public/app-release/report-download', async (request, reply) => {
    const parsed = reportDownloadSchema.safeParse(request.body)
    if (!parsed.success) {
      return reply.code(400).send({ message: '无效的版本包 ID' })
    }
    const updated = await prisma.appReleasePackage.updateMany({
      where: { id: parsed.data.packageId, status: 'PUBLISHED' },
      data: { downloadCount: { increment: 1 } }
    })
    return { ok: updated.count > 0 }
  })
}

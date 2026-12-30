import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify'
import type { DemoPortalProductDoc, Prisma } from '@prisma/client'
import { z } from 'zod'
import {
  ALLOWED_DEMO_DOC_EXT_SET,
  DEMO_PRODUCT_DOCS_MAX_COUNT,
  isAllowedDemoDocExt,
  isDemoDocImageExt,
  isDemoDocPreviewableExt,
  type AllowedAttachmentExt,
  type DemoPortalProductDocDTO,
  type DemoPortalProductDocInput,
  type DemoUploadedProductDocDTO,
  type PublicDemoProductDocDTO
} from '@proj-manager/shared'
import { prisma as defaultPrisma } from '../../lib/prisma.js'
import { clientIp, clientUserAgent } from '../../lib/request-meta.js'
import {
  buildContentDisposition,
  normalizeAttachmentFilename,
  resolveSafeProxyMime
} from '../storage/attachment-validator.js'
import { HuaweiObsError } from '../storage/huawei-obs.js'
import {
  readDemoProductDocFromObs,
  uploadDemoProductDocToPrimaryObs
} from '../storage/obs-demo-docs.js'
import { DEMO_SETTING_KEYS, parseDemoDocUploadMaxMb } from './bootstrap.js'
import {
  DEMO_UNLOCK_COOKIE,
  parseCookieHeader,
  serializeDemoCookie,
  verifyDemoUnlockToken
} from './crypto.js'

const DOC_DOWNLOAD_RATE_LIMIT_MAX = 60
const DOC_DOWNLOAD_RATE_WINDOW_MS = 60_000
const docDownloadIpHits = new Map<string, number[]>()

const DEMO_DOC_OBS_KEY_RE =
  /^(?:[a-zA-Z0-9._-]+\/)*demo-portal\/docs\/\d{6}\/doc-[a-zA-Z0-9._-]+\.[a-z0-9]{1,10}$/

const IMAGE_MIME_MAP: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  webp: 'image/webp',
  gif: 'image/gif',
  bmp: 'image/bmp'
}

export function isValidDemoDocObsKey(obsKey: string | null | undefined): boolean {
  const trimmed = (obsKey || '').trim()
  if (!trimmed || trimmed.includes('..') || trimmed.includes('\\')) return false
  if (/(?:^|\/)internal-notes(?:\/|$)/i.test(trimmed)) return false
  return DEMO_DOC_OBS_KEY_RE.test(trimmed)
}

export function checkDemoDocDownloadRateLimit(ip: string): { allowed: boolean; retryAfterSec: number } {
  const now = Date.now()
  const key = ip || 'unknown'
  const cutoff = now - DOC_DOWNLOAD_RATE_WINDOW_MS
  const active = (docDownloadIpHits.get(key) || []).filter((ts) => ts > cutoff)
  if (active.length >= DOC_DOWNLOAD_RATE_LIMIT_MAX) {
    docDownloadIpHits.set(key, active)
    const retryAfterSec = Math.max(
      1,
      Math.ceil((active[0] + DOC_DOWNLOAD_RATE_WINDOW_MS - now) / 1000)
    )
    return { allowed: false, retryAfterSec }
  }
  if (docDownloadIpHits.size >= 5000 && !docDownloadIpHits.has(key)) {
    const oldestKey = docDownloadIpHits.keys().next().value
    if (oldestKey !== undefined) docDownloadIpHits.delete(oldestKey)
  }
  active.push(now)
  docDownloadIpHits.set(key, active)
  return { allowed: true, retryAfterSec: 0 }
}

/** 仅供单测重置下载限流状态 */
export function resetDemoDocDownloadRateLimit(): void {
  docDownloadIpHits.clear()
}

export function buildDemoDocDownloadFilename(title: string, fileExt: string): string {
  const cleanExt = (fileExt || '').trim().toLowerCase().replace(/[^a-z0-9]/g, '')
  const safeTitle = (title || '')
    .replace(/[\x00-\x1f\x7f]/g, '')
    .replace(/[\\/:"*?<>|]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  const base = normalizeAttachmentFilename(safeTitle) || '产品资料'
  if (!cleanExt) return base.slice(0, 180)
  const suffix = `.${cleanExt}`
  if (base.toLowerCase().endsWith(suffix)) {
    return base.slice(0, 180)
  }
  const maxBaseLen = Math.max(1, 180 - suffix.length)
  return `${base.slice(0, maxBaseLen)}${suffix}`
}

export function resolveSafeDemoDocMime(fileExt: string): string {
  const ext = (fileExt || '').trim().toLowerCase()
  if (isDemoDocImageExt(ext)) {
    return IMAGE_MIME_MAP[ext] || 'application/octet-stream'
  }
  if (isAllowedDemoDocExt(ext)) {
    return resolveSafeProxyMime(ext as AllowedAttachmentExt)
  }
  return 'application/octet-stream'
}

export const demoProductDocInputSchema = z.object({
  id: z.number().int().positive().optional(),
  title: z.string().trim().min(1, '文档名称不能为空').max(120, '文档名称不能超过 120 个字符'),
  fileName: z.string().trim().min(1, '请上传对应的文档附件').max(255),
  fileExt: z
    .string()
    .trim()
    .toLowerCase()
    .refine((ext) => ALLOWED_DEMO_DOC_EXT_SET.has(ext), '不支持的文档附件格式'),
  fileSize: z.number().int().min(0).max(1024 * 1024 * 1024),
  contentType: z.string().trim().min(1).max(128).default('application/octet-stream'),
  obsConfigId: z.number().int().positive().nullable().optional(),
  obsKey: z
    .string()
    .trim()
    .min(1, '缺少附件存储路径')
    .max(512)
    .refine((val) => isValidDemoDocObsKey(val), '非法的文档附件存储路径'),
  sortOrder: z.number().int().min(0).max(99999).optional()
})

export const demoProductDocsListSchema = z
  .array(demoProductDocInputSchema)
  .max(DEMO_PRODUCT_DOCS_MAX_COUNT, `单条产品线最多上传 ${DEMO_PRODUCT_DOCS_MAX_COUNT} 份产品文档`)

const updateProductDocsBodySchema = z.object({
  documents: demoProductDocsListSchema
})

export function toAdminProductDocDTO(row: DemoPortalProductDoc): DemoPortalProductDocDTO {
  const downloadUrl = `/api/demo-portal/docs/${row.id}/download`
  return {
    id: row.id,
    productId: row.productId,
    title: row.title,
    fileName: row.fileName,
    fileExt: row.fileExt,
    fileSize: row.fileSize,
    contentType: row.contentType,
    obsConfigId: row.obsConfigId ?? null,
    obsKey: row.obsKey,
    sortOrder: row.sortOrder,
    downloadUrl,
    previewUrl: isDemoDocPreviewableExt(row.fileExt) ? `${downloadUrl}?preview=1` : null,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString()
  }
}

export function toPublicProductDocDTO(row: DemoPortalProductDoc): PublicDemoProductDocDTO {
  const downloadUrl = `/api/public/demo/docs/${row.id}/download`
  return {
    id: row.id,
    title: row.title,
    fileExt: row.fileExt,
    fileSize: row.fileSize,
    downloadUrl,
    previewUrl: isDemoDocPreviewableExt(row.fileExt) ? `${downloadUrl}?preview=1` : null,
    updatedAt: row.updatedAt.toISOString()
  }
}

type PrismaDocTx = Pick<Prisma.TransactionClient, 'demoPortalProductDoc'>

export async function syncProductDocumentsTx(
  tx: PrismaDocTx,
  productId: number,
  inputs: DemoPortalProductDocInput[]
): Promise<DemoPortalProductDoc[]> {
  const existing = await tx.demoPortalProductDoc.findMany({
    where: { productId },
    select: { id: true }
  })
  const existingIds = new Set(existing.map((item) => item.id))
  const keepIds = new Set<number>()

  for (let idx = 0; idx < inputs.length; idx++) {
    const item = inputs[idx]
    const sortOrder = idx * 10
    const normalizedExt = item.fileExt.trim().toLowerCase()
    const safeMime = resolveSafeDemoDocMime(normalizedExt)
    const data = {
      title: item.title.trim(),
      fileName: normalizeAttachmentFilename(item.fileName) || item.fileName.trim(),
      fileExt: normalizedExt,
      fileSize: item.fileSize,
      contentType: safeMime,
      obsConfigId: item.obsConfigId ?? null,
      obsKey: item.obsKey.trim(),
      sortOrder
    }

    if (item.id && existingIds.has(item.id) && !keepIds.has(item.id)) {
      keepIds.add(item.id)
      await tx.demoPortalProductDoc.update({
        where: { id: item.id },
        data
      })
    } else {
      const created = await tx.demoPortalProductDoc.create({
        data: {
          productId,
          ...data
        }
      })
      keepIds.add(created.id)
    }
  }

  const removeIds = [...existingIds].filter((id) => !keepIds.has(id))
  if (removeIds.length > 0) {
    await tx.demoPortalProductDoc.deleteMany({
      where: {
        productId,
        id: { in: removeIds }
      }
    })
  }

  return tx.demoPortalProductDoc.findMany({
    where: { productId },
    orderBy: [{ sortOrder: 'asc' }, { id: 'asc' }]
  })
}

function isHttpsRequest(req: FastifyRequest): boolean {
  const proto = req.headers['x-forwarded-proto']
  if (typeof proto === 'string' && proto.split(',')[0].trim() === 'https') {
    return true
  }
  return req.protocol === 'https'
}

function sendDocBinary(
  reply: FastifyReply,
  input: {
    buffer: Buffer
    etag: string | null
    title: string
    fileExt: string
    preview: boolean
    isPublic: boolean
  }
) {
  const inline = input.preview && isDemoDocPreviewableExt(input.fileExt)
  const downloadFilename = buildDemoDocDownloadFilename(input.title, input.fileExt)
  const contentType = resolveSafeDemoDocMime(input.fileExt)
  const disposition = buildContentDisposition(downloadFilename, inline)

  reply.header('Content-Type', contentType)
  reply.header('Content-Disposition', disposition)
  reply.header('X-Content-Type-Options', 'nosniff')
  reply.header('X-Robots-Tag', 'noindex, nofollow')
  reply.header('Cache-Control', input.isPublic ? 'private, no-store' : 'private, max-age=60')
  if (input.etag) reply.header('ETag', input.etag)
  return reply.send(input.buffer)
}

export interface DemoPortalDocumentDeps {
  uploadDemoDoc?: (
    buffer: Buffer,
    filename: string,
    maxBytes: number
  ) => Promise<DemoUploadedProductDocDTO>
  readDemoDoc?: (
    obsConfigId: number | null | undefined,
    obsKey: string
  ) => Promise<{ buffer: Buffer; contentType: string; etag: string | null }>
}

export async function demoPortalDocumentRoutes(
  app: FastifyInstance,
  prisma = defaultPrisma,
  deps?: DemoPortalDocumentDeps
): Promise<void> {
  const uploadDemoDoc =
    deps?.uploadDemoDoc ??
    ((buffer, filename, maxBytes) =>
      uploadDemoProductDocToPrimaryObs(buffer, filename, { maxBytes, prisma }))
  const readDemoDoc =
    deps?.readDemoDoc ??
    ((obsConfigId, obsKey) => readDemoProductDocFromObs(obsConfigId, obsKey, { prisma }))

  // =========================================================================
  // 后台管理接口：上传产品文档、保存产品文档列表、后台预览/下载
  // =========================================================================

  app.post(
    '/api/demo-portal/upload-doc',
    { preHandler: [app.requirePermission('demo:portal:manage')] },
    async (request, reply) => {
      const limitSetting = await prisma.systemSetting.findUnique({
        where: { key: DEMO_SETTING_KEYS.DOC_UPLOAD_MAX_MB }
      })
      const maxMb = parseDemoDocUploadMaxMb(limitSetting?.value)
      const maxBytes = maxMb * 1024 * 1024

      let file
      try {
        file = await request.file({ limits: { fileSize: maxBytes } })
      } catch (err) {
        if ((err as { code?: string })?.code === 'FST_REQ_FILE_TOO_LARGE') {
          return reply.code(413).send({
            code: 'FILE_TOO_LARGE',
            message: `单个产品文档大小不能超过 ${maxMb}MB（可在「口令与上传设置」中调整）`
          })
        }
        throw err
      }

      if (!file) {
        return reply.code(400).send({ message: '请选择要上传的产品文档附件' })
      }

      let buffer: Buffer
      try {
        buffer = await file.toBuffer()
      } catch (err) {
        if ((err as { code?: string })?.code === 'FST_REQ_FILE_TOO_LARGE') {
          return reply.code(413).send({
            code: 'FILE_TOO_LARGE',
            message: `单个产品文档大小不能超过 ${maxMb}MB（可在「口令与上传设置」中调整）`
          })
        }
        throw err
      }

      try {
        const uploaded = await uploadDemoDoc(buffer, file.filename || 'document', maxBytes)
        return reply.code(201).send(uploaded)
      } catch (err) {
        if (err instanceof HuaweiObsError) {
          return reply.code(err.statusCode).send({ code: err.code, message: err.message })
        }
        throw err
      }
    }
  )

  app.put(
    '/api/demo-portal/products/:code/documents',
    { preHandler: [app.requirePermission('demo:portal:manage')] },
    async (request, reply) => {
      const code = String((request.params as { code?: string }).code || '').trim()
      if (!code) return reply.code(400).send({ message: '缺少产品编码' })

      const parsed = updateProductDocsBodySchema.safeParse(request.body)
      if (!parsed.success) {
        return reply.code(400).send({
          message: parsed.error.issues[0]?.message || '产品文档参数有误'
        })
      }

      const existing = await prisma.demoPortalProduct.findUnique({
        where: { code },
        select: { id: true }
      })
      if (!existing) {
        return reply.code(404).send({ message: '未找到指定演示产品线' })
      }

      const updatedDocs = await prisma.$transaction((tx) =>
        syncProductDocumentsTx(tx, existing.id, parsed.data.documents)
      )

      return {
        ok: true,
        documents: updatedDocs.map(toAdminProductDocDTO)
      }
    }
  )

  // 后台管理端预览/下载已保存的产品文档（JWT + RBAC 鉴权，不受停用或门户口令影响）
  app.get(
    '/api/demo-portal/docs/:id/download',
    { preHandler: [app.requirePermission('demo:portal:view')] },
    async (request, reply) => {
      const id = Number((request.params as { id?: string }).id)
      if (!Number.isInteger(id) || id <= 0) {
        return reply.code(400).send({ message: '无效的产品文档 ID' })
      }
      const query = (request.query || {}) as { preview?: string }
      const preview = query.preview === '1' || query.preview === 'true'

      const doc = await prisma.demoPortalProductDoc.findUnique({ where: { id } })
      if (!doc || !isValidDemoDocObsKey(doc.obsKey)) {
        return reply.code(404).send({ message: '未找到指定产品文档' })
      }

      try {
        const obj = await readDemoDoc(doc.obsConfigId, doc.obsKey)
        return sendDocBinary(reply, {
          buffer: obj.buffer,
          etag: obj.etag,
          title: doc.title,
          fileExt: doc.fileExt,
          preview,
          isPublic: false
        })
      } catch (err) {
        if (err instanceof HuaweiObsError) {
          return reply.code(err.statusCode).send({ code: err.code, message: err.message })
        }
        throw err
      }
    }
  )

  // 后台管理端预览/下载刚上传尚未保存的文档临时对象（严格限制 obsKey 必须位于 demo-portal/docs/）
  app.get(
    '/api/demo-portal/docs/preview-temp',
    { preHandler: [app.requirePermission('demo:portal:view')] },
    async (request, reply) => {
      const parsed = z
        .object({
          obsConfigId: z.coerce.number().int().positive().optional(),
          obsKey: z.string().trim().min(1).max(512),
          title: z.string().trim().max(120).optional().default('产品资料'),
          fileExt: z.string().trim().toLowerCase().min(1).max(16),
          preview: z.enum(['0', '1']).optional()
        })
        .safeParse(request.query)

      if (!parsed.success || !isValidDemoDocObsKey(parsed.data.obsKey) || !isAllowedDemoDocExt(parsed.data.fileExt)) {
        return reply.code(400).send({ message: '非法的临时文档预览参数' })
      }

      try {
        const obj = await readDemoDoc(parsed.data.obsConfigId ?? null, parsed.data.obsKey)
        return sendDocBinary(reply, {
          buffer: obj.buffer,
          etag: obj.etag,
          title: parsed.data.title,
          fileExt: parsed.data.fileExt,
          preview: parsed.data.preview === '1',
          isPublic: false
        })
      } catch (err) {
        if (err instanceof HuaweiObsError) {
          return reply.code(err.statusCode).send({ code: err.code, message: err.message })
        }
        throw err
      }
    }
  )

  // =========================================================================
  // 公开门户下载接口（强制校验内部口令解锁 Cookie + IP 限流 + 停用产品隔离）
  // =========================================================================

  app.get('/api/public/demo/docs/:id/download', async (request, reply) => {
    reply.header('X-Robots-Tag', 'noindex, nofollow')
    reply.header('Cache-Control', 'private, no-store')

    const ip = clientIp(request) || 'unknown'
    const rate = checkDemoDocDownloadRateLimit(ip)
    if (!rate.allowed) {
      return reply
        .code(429)
        .header('Retry-After', String(rate.retryAfterSec))
        .send({ message: `下载请求过于频繁，请 ${rate.retryAfterSec} 秒后再试` })
    }

    const id = Number((request.params as { id?: string }).id)
    if (!Number.isInteger(id) || id <= 0) {
      return reply.code(400).send({ message: '无效的产品文档 ID' })
    }

    const cookies = parseCookieHeader(request.headers.cookie)
    const rawUnlockCookie = cookies[DEMO_UNLOCK_COOKIE]
    const accessCodeRow = await prisma.systemSetting.findUnique({
      where: { key: DEMO_SETTING_KEYS.ACCESS_CODE_HASH }
    })
    const currentAccessCodeHash = (accessCodeRow?.value || '').trim()
    const unlocked = Boolean(verifyDemoUnlockToken(rawUnlockCookie, currentAccessCodeHash))
    if (!unlocked) {
      if (rawUnlockCookie) {
        reply.header(
          'Set-Cookie',
          serializeDemoCookie(DEMO_UNLOCK_COOKIE, '', {
            maxAge: 0,
            secure: isHttpsRequest(request)
          })
        )
      }
      return reply.code(401).send({
        code: 'DEMO_UNLOCK_REQUIRED',
        message: '产品文档受内部访问口令保护，请先在演示门户输入口令解锁后再下载'
      })
    }

    const doc = await prisma.demoPortalProductDoc.findUnique({
      where: { id },
      include: {
        product: {
          select: { id: true, code: true, isEnabled: true }
        }
      }
    })
    if (!doc || !doc.product?.isEnabled || !isValidDemoDocObsKey(doc.obsKey)) {
      return reply.code(404).send({ message: '未找到指定产品文档或对应产品线已停用' })
    }

    const query = (request.query || {}) as { preview?: string }
    const preview = query.preview === '1' || query.preview === 'true'

    try {
      const obj = await readDemoDoc(doc.obsConfigId, doc.obsKey)
      // 异步写入下载审计留痕，失败不影响正常下载
      prisma.demoPortalAuditLog
        .create({
          data: {
            action: 'DOC_DOWNLOAD',
            clientIp: (clientIp(request) || '').slice(0, 64),
            userAgent: (clientUserAgent(request) || '').slice(0, 255),
            detail: `[${doc.product.code}] ${preview ? '预览' : '下载'}产品文档：${doc.title}`.slice(
              0,
              255
            )
          }
        })
        .catch((err) => {
          request.log.warn({ err, docId: doc.id }, '写入产品文档下载审计日志失败')
        })

      return sendDocBinary(reply, {
        buffer: obj.buffer,
        etag: obj.etag,
        title: doc.title,
        fileExt: doc.fileExt,
        preview,
        isPublic: true
      })
    } catch (err) {
      if (err instanceof HuaweiObsError) {
        return reply.code(err.statusCode).send({ code: err.code, message: err.message })
      }
      throw err
    }
  })
}

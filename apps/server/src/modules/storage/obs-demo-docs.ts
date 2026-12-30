import crypto from 'node:crypto'
import type { StorageObsConfig } from '@prisma/client'
import dayjs from 'dayjs'
import {
  DEMO_DOC_UPLOAD_DEFAULT_MAX_MB,
  extractFileExt,
  isAllowedDemoDocExt,
  isDemoDocImageExt,
  type AllowedDemoDocExt,
  type DemoUploadedProductDocDTO,
  type HuaweiObsAcl
} from '@proj-manager/shared'
import { prisma as defaultPrisma } from '../../lib/prisma.js'
import {
  normalizeAttachmentFilename,
  validateAndDetectAttachment
} from './attachment-validator.js'
import {
  getObsObject as defaultGetObsObject,
  HuaweiObsError,
  normalizeObsPrefix,
  putObsObject as defaultPutObsObject,
  type HuaweiObsRuntimeConfig
} from './huawei-obs.js'
import { decryptObsSecret } from './routes.js'

const DEFAULT_PATH_PREFIX = 'feedback'

interface DetectedImageInfo {
  ext: 'png' | 'jpg' | 'gif' | 'webp' | 'bmp'
  mime: string
}

export interface ValidatedDemoDoc {
  ext: AllowedDemoDocExt
  mime: string
  safeName: string
  suggestedTitle: string
}

function detectDemoDocImageMagic(buffer: Buffer): DetectedImageInfo | null {
  if (buffer.length < 12) return null
  if (
    buffer[0] === 0x89 &&
    buffer[1] === 0x50 &&
    buffer[2] === 0x4e &&
    buffer[3] === 0x47 &&
    buffer[4] === 0x0d &&
    buffer[5] === 0x0a &&
    buffer[6] === 0x1a &&
    buffer[7] === 0x0a
  ) {
    return { ext: 'png', mime: 'image/png' }
  }
  if (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
    return { ext: 'jpg', mime: 'image/jpeg' }
  }
  if (buffer[0] === 0x47 && buffer[1] === 0x49 && buffer[2] === 0x46 && buffer[3] === 0x38) {
    return { ext: 'gif', mime: 'image/gif' }
  }
  if (
    buffer[0] === 0x52 &&
    buffer[1] === 0x49 &&
    buffer[2] === 0x46 &&
    buffer[3] === 0x46 &&
    buffer[8] === 0x57 &&
    buffer[9] === 0x45 &&
    buffer[10] === 0x42 &&
    buffer[11] === 0x50
  ) {
    return { ext: 'webp', mime: 'image/webp' }
  }
  if (buffer[0] === 0x42 && buffer[1] === 0x4d) {
    return { ext: 'bmp', mime: 'image/bmp' }
  }
  return null
}

function deriveSuggestedTitle(safeName: string): string {
  const dotIdx = safeName.lastIndexOf('.')
  const stem = (dotIdx > 0 ? safeName.slice(0, dotIdx) : safeName).trim()
  return (stem || '产品资料').slice(0, 120)
}

export function validateAndDetectDemoDoc(
  buffer: Buffer,
  rawFilename: string,
  maxBytes: number = DEMO_DOC_UPLOAD_DEFAULT_MAX_MB * 1024 * 1024
): ValidatedDemoDoc {
  const safeName = normalizeAttachmentFilename(rawFilename)
  const ext = extractFileExt(safeName)

  if (!isAllowedDemoDocExt(ext)) {
    throw new HuaweiObsError(
      400,
      '仅支持上传 PPT(.ppt/.pptx)、PDF(.pdf)、Word(.doc/.docx)、Excel(.xls/.xlsx/.csv)、ZIP、MD/TXT 或图片(.png/.jpg/.jpeg/.webp/.gif/.bmp) 文件',
      'UNSUPPORTED_FILE_TYPE'
    )
  }

  if (buffer.length === 0) {
    throw new HuaweiObsError(400, '上传文件内容为空，请重新选择', 'EMPTY_FILE')
  }

  if (buffer.length > maxBytes) {
    const maxMb = Math.max(1, Math.floor(maxBytes / 1024 / 1024))
    throw new HuaweiObsError(
      413,
      `单个产品文档大小不能超过 ${maxMb}MB（可在演示门户「口令与上传设置」中调整）`,
      'FILE_TOO_LARGE'
    )
  }

  if (isDemoDocImageExt(ext)) {
    const detected = detectDemoDocImageMagic(buffer)
    if (!detected) {
      throw new HuaweiObsError(
        400,
        '图片文件内容校验失败，请确认文件未损坏且为有效的 PNG/JPG/WEBP/GIF/BMP 图片',
        'INVALID_FILE_CONTENT'
      )
    }
    return {
      ext: detected.ext,
      mime: detected.mime,
      safeName,
      suggestedTitle: deriveSuggestedTitle(safeName)
    }
  }

  const validated = validateAndDetectAttachment(buffer, safeName, maxBytes)
  return {
    ext: validated.ext,
    mime: validated.mime,
    safeName: validated.safeName,
    suggestedTitle: deriveSuggestedTitle(validated.safeName)
  }
}

function isObsRecordComplete(row: {
  endpoint: string
  bucket: string
  accessKeyIdEnc: string | null
  secretKeyEnc: string | null
}): boolean {
  return Boolean(row.endpoint.trim() && row.bucket.trim() && row.accessKeyIdEnc && row.secretKeyEnc)
}

function resolveObsRuntimeConfig(row: StorageObsConfig): HuaweiObsRuntimeConfig {
  if (!row.accessKeyIdEnc || !row.secretKeyEnc) {
    throw new HuaweiObsError(
      422,
      '华为云 OBS 尚未配置 Access Key，请联系管理员前往「系统管理 → 对象存储」配置',
      'OBS_NOT_CONFIGURED'
    )
  }
  return {
    endpoint: row.endpoint,
    bucket: row.bucket,
    accessKeyId: decryptObsSecret(row.accessKeyIdEnc),
    secretAccessKey: decryptObsSecret(row.secretKeyEnc),
    pathPrefix: row.pathPrefix || DEFAULT_PATH_PREFIX,
    customDomain: row.customDomain || '',
    acl: (row.acl === 'public-read' ? 'public-read' : 'none') as HuaweiObsAcl
  }
}

export async function uploadDemoProductDocToPrimaryObs(
  buffer: Buffer,
  filename: string,
  options?: {
    maxBytes?: number
    prisma?: typeof defaultPrisma
    putObsObject?: typeof defaultPutObsObject
  }
): Promise<DemoUploadedProductDocDTO> {
  const prismaClient = options?.prisma ?? defaultPrisma
  const putObs = options?.putObsObject ?? defaultPutObsObject
  const maxBytes = options?.maxBytes ?? DEMO_DOC_UPLOAD_DEFAULT_MAX_MB * 1024 * 1024

  const primary = await prismaClient.storageObsConfig.findFirst({
    where: { isPrimary: true },
    orderBy: { id: 'asc' }
  })
  if (!primary || !primary.enabled || !isObsRecordComplete(primary)) {
    throw new HuaweiObsError(
      422,
      '尚未设置并启用对象存储主配置，请联系管理员前往「系统管理 → 对象存储」配置后再上传产品文档',
      'OBS_NOT_CONFIGURED'
    )
  }

  const validated = validateAndDetectDemoDoc(buffer, filename, maxBytes)
  const runtimeCfg = resolveObsRuntimeConfig(primary)
  const basePrefix = normalizeObsPrefix(runtimeCfg.pathPrefix) || DEFAULT_PATH_PREFIX
  const now = dayjs()
  const storedName = `doc-${now.format('YYYYMMDD-HHmmss')}-${crypto.randomBytes(6).toString('hex')}.${validated.ext}`
  const key = `${basePrefix}/demo-portal/docs/${now.format('YYYYMM')}/${storedName}`

  await putObs(runtimeCfg, {
    key,
    body: buffer,
    contentType: validated.mime,
    timeoutMs: 180_000,
    acl: 'private'
  })

  return {
    ok: true,
    fileName: validated.safeName,
    fileExt: validated.ext,
    fileSize: buffer.length,
    contentType: validated.mime,
    obsConfigId: primary.id,
    obsKey: key,
    suggestedTitle: validated.suggestedTitle
  }
}

export async function readDemoProductDocFromObs(
  obsConfigId: number | null | undefined,
  obsKey: string,
  options?: {
    prisma?: typeof defaultPrisma
    getObsObject?: typeof defaultGetObsObject
  }
): Promise<{ buffer: Buffer; contentType: string; etag: string | null }> {
  const prismaClient = options?.prisma ?? defaultPrisma
  const getObs = options?.getObsObject ?? defaultGetObsObject

  const targetRecord =
    obsConfigId != null
      ? await prismaClient.storageObsConfig.findUnique({ where: { id: obsConfigId } })
      : await prismaClient.storageObsConfig.findFirst({
          where: { isPrimary: true },
          orderBy: { id: 'asc' }
        })

  if (!targetRecord || !isObsRecordComplete(targetRecord)) {
    throw new HuaweiObsError(404, '对应的 OBS 存储配置不存在或未配置密钥', 'OBS_NOT_CONFIGURED')
  }

  try {
    return await getObs(resolveObsRuntimeConfig(targetRecord), obsKey, { timeoutMs: 120_000 })
  } catch (err) {
    if (obsConfigId == null && err instanceof HuaweiObsError && err.statusCode === 404) {
      const others = await prismaClient.storageObsConfig.findMany({
        where: { id: { not: targetRecord.id } },
        orderBy: { id: 'asc' }
      })
      for (const candidate of others) {
        if (!isObsRecordComplete(candidate)) continue
        try {
          return await getObs(resolveObsRuntimeConfig(candidate), obsKey, { timeoutMs: 120_000 })
        } catch {
          // try next candidate
        }
      }
    }
    throw err
  }
}

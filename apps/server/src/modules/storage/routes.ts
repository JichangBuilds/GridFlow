import crypto from 'node:crypto'
import type { FastifyInstance } from 'fastify'
import dayjs from 'dayjs'
import { z } from 'zod'
import type {
  HuaweiObsAccessMode,
  HuaweiObsAcl,
  HuaweiObsConfigDTO,
  UploadedImageDTO
} from '@proj-manager/shared'
import { env } from '../../config/env.js'
import { decryptAssetSecret, encryptAssetSecret, maskAssetSecret } from '../../lib/crypto.js'
import { prisma } from '../../lib/prisma.js'
import {
  buildObsPublicUrl,
  getObsObject,
  HuaweiObsError,
  normalizeObsEndpoint,
  normalizeObsPrefix,
  putObsObject,
  testHuaweiObsConnection,
  type HuaweiObsRuntimeConfig
} from './huawei-obs.js'

const OBS_KEYS = {
  ENABLED: 'storage_obs_enabled',
  ENDPOINT: 'storage_obs_endpoint',
  BUCKET: 'storage_obs_bucket',
  PATH_PREFIX: 'storage_obs_path_prefix',
  CUSTOM_DOMAIN: 'storage_obs_custom_domain',
  ACL: 'storage_obs_acl',
  ACCESS_MODE: 'storage_obs_access_mode',
  AK_ENC: 'storage_obs_ak_enc',
  AK_MASK: 'storage_obs_ak_mask',
  SK_ENC: 'storage_obs_sk_enc',
  SK_MASK: 'storage_obs_sk_mask'
} as const

const ALL_OBS_KEYS = Object.values(OBS_KEYS)
const DEFAULT_PATH_PREFIX = 'gridflow/work-items'
const MAX_IMAGE_BYTES = 10 * 1024 * 1024

const updateConfigSchema = z.object({
  enabled: z.boolean(),
  endpoint: z.string().trim().max(255).default(''),
  bucket: z.string().trim().max(128).default(''),
  pathPrefix: z.string().trim().max(180).optional().default(DEFAULT_PATH_PREFIX),
  customDomain: z.string().trim().max(255).optional().default(''),
  acl: z.enum(['none', 'public-read']).optional().default('none'),
  accessMode: z.enum(['public', 'proxy']).optional().default('public'),
  accessKeyId: z.string().trim().max(128).nullish(),
  secretAccessKey: z.string().trim().max(256).nullish(),
  clearKeys: z.boolean().optional()
})

const testConfigSchema = z.object({
  endpoint: z.string().trim().max(255).optional(),
  bucket: z.string().trim().max(128).optional(),
  pathPrefix: z.string().trim().max(180).optional(),
  customDomain: z.string().trim().max(255).optional(),
  acl: z.enum(['none', 'public-read']).optional(),
  accessKeyId: z.string().trim().max(128).optional(),
  secretAccessKey: z.string().trim().max(256).optional()
})

function maskAk(ak: string): string {
  const s = ak.trim()
  if (s.length <= 8) return `${s.slice(0, 2)}****${s.slice(-2)}`
  return `${s.slice(0, 5)}****${s.slice(-4)}`
}

function getProxySigningKey(): Buffer {
  const raw = env.ASSET_SECRET_KEY || env.YUNXIAO_TOKEN_SECRET || `${env.JWT_SECRET}:obs-proxy-v1`
  return crypto.createHash('sha256').update(raw, 'utf8').digest()
}

function signProxyKey(objectKey: string): string {
  return crypto.createHmac('sha256', getProxySigningKey()).update(objectKey, 'utf8').digest('hex').slice(0, 24)
}

function verifyProxySignature(objectKey: string, sig: string): boolean {
  const expected = signProxyKey(objectKey)
  if (sig.length !== expected.length) return false
  return crypto.timingSafeEqual(Buffer.from(sig, 'utf8'), Buffer.from(expected, 'utf8'))
}

interface StoredObsState {
  dto: HuaweiObsConfigDTO
  akEnc: string | null
  skEnc: string | null
}

async function readObsSettings(): Promise<StoredObsState> {
  const rows = await prisma.systemSetting.findMany({
    where: { key: { in: ALL_OBS_KEYS } }
  })
  const map = new Map(rows.map((r) => [r.key, r.value]))
  const akEnc = map.get(OBS_KEYS.AK_ENC) || null
  const skEnc = map.get(OBS_KEYS.SK_ENC) || null
  const aclRaw = map.get(OBS_KEYS.ACL)
  const accessModeRaw = map.get(OBS_KEYS.ACCESS_MODE)

  const dto: HuaweiObsConfigDTO = {
    enabled: map.get(OBS_KEYS.ENABLED) === 'true',
    endpoint: map.get(OBS_KEYS.ENDPOINT) || '',
    bucket: map.get(OBS_KEYS.BUCKET) || '',
    pathPrefix: map.get(OBS_KEYS.PATH_PREFIX) || DEFAULT_PATH_PREFIX,
    customDomain: map.get(OBS_KEYS.CUSTOM_DOMAIN) || '',
    acl: (aclRaw === 'public-read' ? 'public-read' : 'none') as HuaweiObsAcl,
    accessMode: (accessModeRaw === 'proxy' ? 'proxy' : 'public') as HuaweiObsAccessMode,
    hasAccessKey: Boolean(akEnc && skEnc),
    accessKeyIdMask: map.get(OBS_KEYS.AK_MASK) || null,
    secretKeyMask: map.get(OBS_KEYS.SK_MASK) || null
  }
  return { dto, akEnc, skEnc }
}

function resolveRuntimeConfig(state: StoredObsState): HuaweiObsRuntimeConfig {
  if (!state.akEnc || !state.skEnc) {
    throw new HuaweiObsError(422, '华为云 OBS 尚未配置 Access Key，请联系管理员前往「系统管理 → 对象存储」配置', 'OBS_NOT_CONFIGURED')
  }
  return {
    endpoint: state.dto.endpoint,
    bucket: state.dto.bucket,
    accessKeyId: decryptAssetSecret(state.akEnc),
    secretAccessKey: decryptAssetSecret(state.skEnc),
    pathPrefix: state.dto.pathPrefix || DEFAULT_PATH_PREFIX,
    customDomain: state.dto.customDomain,
    acl: state.dto.acl
  }
}

function detectImageType(buffer: Buffer): { ext: string; mime: string } | null {
  if (buffer.length < 12) return null
  // PNG: 89 50 4E 47 0D 0A 1A 0A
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
  // JPEG: FF D8 FF
  if (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
    return { ext: 'jpg', mime: 'image/jpeg' }
  }
  // GIF: GIF87a / GIF89a
  if (buffer[0] === 0x47 && buffer[1] === 0x49 && buffer[2] === 0x46 && buffer[3] === 0x38) {
    return { ext: 'gif', mime: 'image/gif' }
  }
  // WEBP: RIFF....WEBP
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
  // BMP: 42 4D
  if (buffer[0] === 0x42 && buffer[1] === 0x4d) {
    return { ext: 'bmp', mime: 'image/bmp' }
  }
  return null
}

async function upsertSetting(key: string, value: string | null) {
  if (value === null) {
    await prisma.systemSetting.deleteMany({ where: { key } })
    return
  }
  await prisma.systemSetting.upsert({
    where: { key },
    create: { key, value },
    update: { value }
  })
}

export async function storageRoutes(app: FastifyInstance) {
  // 1) 获取华为云 OBS 配置（仅管理员）
  app.get('/api/storage/obs/config', { preHandler: [app.requireAdmin] }, async () => {
    const state = await readObsSettings()
    return { config: state.dto }
  })

  // 2) 查询 OBS 是否已启用（全员可用，仅返回布尔与访问模式，绝不露凭据）
  app.get('/api/storage/obs/status', { preHandler: [app.authenticate] }, async () => {
    const state = await readObsSettings()
    const ready = Boolean(state.dto.enabled && state.dto.endpoint && state.dto.bucket && state.dto.hasAccessKey)
    return {
      enabled: ready,
      accessMode: state.dto.accessMode
    }
  })

  // 3) 保存华为云 OBS 配置（仅管理员）
  app.put('/api/storage/obs/config', { preHandler: [app.requireAdmin] }, async (request, reply) => {
    const parsed = updateConfigSchema.safeParse(request.body)
    if (!parsed.success) {
      return reply.code(400).send({ message: parsed.error.issues[0]?.message || 'OBS 配置参数有误' })
    }
    const d = parsed.data
    const current = await readObsSettings()

    const bucket = d.bucket.trim()
    const endpoint = normalizeObsEndpoint(d.endpoint, bucket)
    const pathPrefix = normalizeObsPrefix(d.pathPrefix) || DEFAULT_PATH_PREFIX
    const customDomain = d.customDomain.trim().replace(/\/+$/, '')

    if (customDomain && !/^https?:\/\/[^/\s]+/i.test(customDomain)) {
      return reply.code(400).send({ message: '自定义访问域名需以 https:// 或 http:// 开头' })
    }

    let nextAkEnc = current.akEnc
    let nextAkMask = current.dto.accessKeyIdMask
    let nextSkEnc = current.skEnc
    let nextSkMask = current.dto.secretKeyMask

    if (d.clearKeys) {
      nextAkEnc = null
      nextAkMask = null
      nextSkEnc = null
      nextSkMask = null
    } else {
      if (d.accessKeyId) {
        nextAkEnc = encryptAssetSecret(d.accessKeyId)
        nextAkMask = maskAk(d.accessKeyId)
      }
      if (d.secretAccessKey) {
        nextSkEnc = encryptAssetSecret(d.secretAccessKey)
        nextSkMask = maskAssetSecret(d.secretAccessKey)
      }
    }

    const enabled = d.clearKeys ? false : d.enabled
    if (enabled) {
      if (!endpoint) return reply.code(400).send({ message: '启用 OBS 前请填写区域 Endpoint' })
      if (!bucket) return reply.code(400).send({ message: '启用 OBS 前请填写 Bucket 桶名称' })
      if (!nextAkEnc || !nextSkEnc) {
        return reply.code(400).send({ message: '启用 OBS 前请填写华为云 Access Key ID 与 Secret Access Key' })
      }
    }

    await Promise.all([
      upsertSetting(OBS_KEYS.ENABLED, enabled ? 'true' : 'false'),
      upsertSetting(OBS_KEYS.ENDPOINT, endpoint),
      upsertSetting(OBS_KEYS.BUCKET, bucket),
      upsertSetting(OBS_KEYS.PATH_PREFIX, pathPrefix),
      upsertSetting(OBS_KEYS.CUSTOM_DOMAIN, customDomain),
      upsertSetting(OBS_KEYS.ACL, d.acl),
      upsertSetting(OBS_KEYS.ACCESS_MODE, d.accessMode),
      upsertSetting(OBS_KEYS.AK_ENC, nextAkEnc),
      upsertSetting(OBS_KEYS.AK_MASK, nextAkMask),
      upsertSetting(OBS_KEYS.SK_ENC, nextSkEnc),
      upsertSetting(OBS_KEYS.SK_MASK, nextSkMask)
    ])

    const updated = await readObsSettings()
    return { config: updated.dto }
  })

  // 4) 测试华为云 OBS 连通性与上传写入权限（仅管理员）
  app.post('/api/storage/obs/test', { preHandler: [app.requireAdmin] }, async (request, reply) => {
    const parsed = testConfigSchema.safeParse(request.body ?? {})
    if (!parsed.success) {
      return reply.code(400).send({ message: '测试参数有误' })
    }
    const body = parsed.data
    const current = await readObsSettings()

    const bucket = (body.bucket ?? current.dto.bucket).trim()
    const endpoint = normalizeObsEndpoint(body.endpoint ?? current.dto.endpoint, bucket)
    const accessKeyId =
      body.accessKeyId?.trim() || (current.akEnc ? decryptAssetSecret(current.akEnc) : '')
    const secretAccessKey =
      body.secretAccessKey?.trim() || (current.skEnc ? decryptAssetSecret(current.skEnc) : '')

    if (!endpoint || !bucket || !accessKeyId || !secretAccessKey) {
      return reply
        .code(400)
        .send({ message: '请填写完整的 Endpoint、Bucket、Access Key ID 与 Secret Access Key 后再测试' })
    }

    const result = await testHuaweiObsConnection({
      endpoint,
      bucket,
      accessKeyId,
      secretAccessKey,
      pathPrefix: normalizeObsPrefix(body.pathPrefix ?? current.dto.pathPrefix) || DEFAULT_PATH_PREFIX,
      customDomain: (body.customDomain ?? current.dto.customDomain).trim(),
      acl: body.acl ?? current.dto.acl
    })
    return result
  })

  // 5) 上传截图/图片到华为云 OBS（全员登录可用）
  app.post('/api/storage/upload-image', { preHandler: [app.authenticate] }, async (request, reply) => {
    const state = await readObsSettings()
    if (!state.dto.enabled || !state.dto.endpoint || !state.dto.bucket || !state.dto.hasAccessKey) {
      return reply.code(422).send({
        code: 'OBS_NOT_CONFIGURED',
        message: '尚未配置华为云 OBS，请管理员前往「系统管理 → 对象存储」完成配置后再上传截图'
      })
    }

    const file = await request.file()
    if (!file) {
      return reply.code(400).send({ message: '请选择要上传的图片文件' })
    }

    const buffer = await file.toBuffer()
    if (buffer.length === 0) {
      return reply.code(400).send({ message: '图片内容为空，请重新选择' })
    }
    if (buffer.length > MAX_IMAGE_BYTES) {
      return reply.code(400).send({ message: '单张图片大小不能超过 10MB' })
    }

    const detected = detectImageType(buffer)
    if (!detected) {
      return reply.code(400).send({ message: '仅支持上传 PNG、JPG、GIF、WEBP、BMP 格式的截图或图片' })
    }

    const runtimeCfg = resolveRuntimeConfig(state)
    const prefix = normalizeObsPrefix(runtimeCfg.pathPrefix) || DEFAULT_PATH_PREFIX
    const now = dayjs()
    const key = `${prefix}/${now.format('YYYYMM')}/${now.format('YYYYMMDD-HHmmss')}-${crypto.randomBytes(4).toString('hex')}.${detected.ext}`

    try {
      await putObsObject(runtimeCfg, {
        key,
        body: buffer,
        contentType: detected.mime
      })
    } catch (err) {
      if (err instanceof HuaweiObsError) {
        return reply.code(err.statusCode).send({ code: err.code, message: err.message })
      }
      throw err
    }

    const url =
      state.dto.accessMode === 'proxy'
        ? `/api/storage/obs/image?key=${encodeURIComponent(key)}&sig=${signProxyKey(key)}`
        : buildObsPublicUrl(runtimeCfg, key)

    const result: UploadedImageDTO = {
      url,
      key,
      name: file.filename || `screenshot.${detected.ext}`,
      size: buffer.length,
      contentType: detected.mime
    }
    return reply.code(201).send(result)
  })

  // 6) 私有桶签名代理读取图片（供 <img> 直接渲染，无需暴露 OBS SK）
  app.get('/api/storage/obs/image', async (request, reply) => {
    const parsed = z
      .object({
        key: z.string().min(1).max(512),
        sig: z.string().min(16).max(64)
      })
      .safeParse(request.query)

    if (!parsed.success) {
      return reply.code(400).send({ message: '图片参数无效' })
    }

    const { key, sig } = parsed.data
    if (key.includes('..') || !/\.(png|jpe?g|gif|webp|bmp)$/i.test(key)) {
      return reply.code(400).send({ message: '非法的图片路径' })
    }
    if (!verifyProxySignature(key, sig)) {
      return reply.code(403).send({ message: '图片访问签名无效' })
    }

    const state = await readObsSettings()
    if (!state.dto.hasAccessKey || !state.dto.bucket || !state.dto.endpoint) {
      return reply.code(404).send({ message: 'OBS 存储未配置' })
    }

    try {
      const obj = await getObsObject(resolveRuntimeConfig(state), key)
      reply.header('Content-Type', obj.contentType)
      reply.header('Cache-Control', 'public, max-age=86400, immutable')
      if (obj.etag) reply.header('ETag', obj.etag)
      return reply.send(obj.buffer)
    } catch (err) {
      if (err instanceof HuaweiObsError) {
        return reply.code(err.statusCode).send({ message: err.message })
      }
      throw err
    }
  })
}

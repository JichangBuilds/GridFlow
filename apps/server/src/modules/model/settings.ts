import type { ModelConfig, Prisma } from '@prisma/client'
import {
  BAILIAN_REGIONS,
  bailianBaseUrl,
  isBailianWorkspace,
  type BailianCatalogInput,
  type BailianRegion,
  type ModelConfigCreateInput,
  type ModelConfigItemDTO,
  type ModelConfigListDTO,
  type ModelConfigTestInput,
  type ModelConfigTestResultDTO,
  type ModelConfigUpdateInput,
  type ModelProvider
} from '@proj-manager/shared'
import { z } from 'zod'
import { decryptAssetSecret, encryptAssetSecret } from '../../lib/crypto.js'
import { HttpError } from '../../lib/errors.js'
import { chatJson, environmentConnection, type ModelConnection } from './client.js'

const LEGACY_KEY = 'model.weekly.v1'

type TxClient = Pick<Prisma.TransactionClient, 'modelConfig' | 'systemSetting'> & {
  $queryRaw?: Prisma.TransactionClient['$queryRaw']
}

export type ModelDatabase = TxClient & {
  $transaction?: <T>(fn: (tx: TxClient) => Promise<T>) => Promise<T>
}

export const modelNameSchema = z
  .string()
  .trim()
  .min(1, '请填写模型名称')
  .max(128, '模型名称不能超过 128 字符')
  .regex(/^(?!sk-)[\w./:-]+$/i, '请填写正确的模型名称')

const apiKeySchema = z
  .string()
  .trim()
  .max(512, 'API Key 长度不能超过 512 字符')
  .regex(/^[!-~]*$/, 'API Key 不能含有空格或换行')

const regionSchema = z.enum(BAILIAN_REGIONS)
const providerSchema = z.enum(['bailian', 'environment'])
const workspaceSchema = z.string().trim().refine(isBailianWorkspace, '请输入有效的百炼业务空间 ID')

export const createModelConfigSchema = z
  .object({
    name: z.string().trim().min(1, '请填写配置名称').max(100, '配置名称不能超过 100 字符'),
    provider: providerSchema.default('bailian'),
    enabled: z.boolean().default(true),
    isPrimary: z.boolean().optional(),
    region: regionSchema.default('cn-beijing'),
    workspace: workspaceSchema.default(''),
    model: z.string().trim().max(128, '模型名称不能超过 128 字符').default('qwen-plus'),
    apiKey: apiKeySchema.optional(),
    remark: z.string().trim().max(500, '备注不能超过 500 字符').nullish()
  })
  .strict()

export const updateModelConfigSchema = z
  .object({
    name: z.string().trim().min(1, '请填写配置名称').max(100, '配置名称不能超过 100 字符').optional(),
    provider: providerSchema.optional(),
    enabled: z.boolean().optional(),
    isPrimary: z.boolean().optional(),
    region: regionSchema.optional(),
    workspace: workspaceSchema.optional(),
    model: z.string().trim().max(128, '模型名称不能超过 128 字符').optional(),
    apiKey: apiKeySchema.optional(),
    clearKey: z.boolean().optional(),
    remark: z.string().trim().max(500, '备注不能超过 500 字符').nullish()
  })
  .strict()

export const testDraftSchema = z
  .object({
    configId: z.number().int().positive().optional(),
    provider: providerSchema,
    region: regionSchema.default('cn-beijing'),
    workspace: workspaceSchema.default(''),
    model: z.string().trim().max(128, '模型名称不能超过 128 字符').default(''),
    apiKey: apiKeySchema.optional(),
    clearKey: z.boolean().optional()
  })
  .strict()

export const catalogSchema = z
  .object({
    configId: z.number().int().positive().optional(),
    region: regionSchema,
    workspace: workspaceSchema,
    apiKey: apiKeySchema.optional()
  })
  .strict()

const legacyStoredSchema = z.object({
  provider: providerSchema,
  enabled: z.boolean(),
  region: regionSchema,
  workspace: workspaceSchema,
  model: z.string().trim().max(128),
  encryptedKey: z.string()
})

function normalizeRegion(raw: string): BailianRegion {
  return (BAILIAN_REGIONS as readonly string[]).includes(raw) ? (raw as BailianRegion) : 'cn-beijing'
}

function normalizeProvider(raw: string): ModelProvider {
  return raw === 'environment' ? 'environment' : 'bailian'
}

function validateBailianKey(apiKey: string) {
  if (apiKey.includes('*')) {
    throw new HttpError(400, 'MASKED_BAILIAN_KEY', '这是脱敏后的 API Key，请填写创建时保存的完整密钥')
  }
  if (apiKey.startsWith('sk-sp-')) {
    throw new HttpError(400, 'BAILIAN_PLAN_KEY', '套餐专属密钥不适用于该接入地址，请使用百炼按量付费 API Key')
  }
  // 按量付费的业务空间密钥可带有英文句点。只校验 Bearer 字符，鉴权交给百炼。
  if (!/^sk-[A-Za-z0-9._~+/-]+=*$/.test(apiKey)) {
    throw new HttpError(400, 'INVALID_BAILIAN_KEY', 'API Key 格式有误，请填写以 sk- 开头的完整百炼密钥')
  }
}

function validateModelName(provider: ModelProvider, model: string): string {
  const trimmed = model.trim()
  if (provider === 'environment') {
    return trimmed || environmentConnection()?.model || 'environment'
  }
  const parsed = modelNameSchema.safeParse(trimmed)
  if (!parsed.success) {
    throw new HttpError(400, 'INVALID_MODEL_NAME', parsed.error.issues[0]?.message || '请填写正确的模型名称')
  }
  return parsed.data
}

function buildConnection(params: {
  provider: ModelProvider
  region: BailianRegion
  workspace: string
  model: string
  apiKeyEnc: string | null
}): ModelConnection {
  if (params.provider === 'environment') {
    const env = environmentConnection()
    if (!env) throw new HttpError(400, 'NO_ENV_MODEL', '服务端未配置模型，请使用阿里云百炼')
    return env
  }
  const model = validateModelName('bailian', params.model)
  const base = bailianBaseUrl(params.region, params.workspace)
  if (!base) throw new HttpError(400, 'NO_WORKSPACE', '当前地域需要填写业务空间 ID')
  if (!params.apiKeyEnc) throw new HttpError(400, 'NO_MODEL_KEY', '请填写阿里云百炼 API Key')
  try {
    return {
      url: base + '/chat/completions',
      model,
      key: decryptAssetSecret(params.apiKeyEnc),
      bailian: true
    }
  } catch {
    throw new HttpError(400, 'MODEL_KEY_INVALID', '已保存的凭据无法读取，请重新填写 API Key')
  }
}

function isCompleteConfig(params: {
  provider: ModelProvider
  region: BailianRegion
  workspace: string
  model: string
  apiKeyEnc: string | null
}): boolean {
  if (params.provider === 'environment') return Boolean(environmentConnection())
  return Boolean(
    modelNameSchema.safeParse(params.model.trim()).success &&
      bailianBaseUrl(params.region, params.workspace) &&
      params.apiKeyEnc
  )
}

function toDTO(row: ModelConfig): ModelConfigItemDTO {
  const provider = normalizeProvider(row.provider)
  const region = normalizeRegion(row.region)
  const workspace = row.workspace || ''
  return {
    id: row.id,
    name: row.name,
    provider,
    enabled: row.enabled,
    isPrimary: row.isPrimary,
    region,
    workspace,
    model: row.model,
    baseUrl: provider === 'bailian' ? bailianBaseUrl(region, workspace) : '',
    hasKey: Boolean(row.apiKeyEnc),
    lastTestAt: row.lastTestAt ? row.lastTestAt.toISOString() : null,
    lastTestOk: row.lastTestOk ?? null,
    lastTestMessage: row.lastTestMessage || null,
    remark: row.remark || null,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString()
  }
}

function isUniqueConstraintError(err: unknown): boolean {
  return Boolean(err && typeof err === 'object' && 'code' in err && (err as { code?: unknown }).code === 'P2002')
}

async function lockModelConfigs(tx: TxClient) {
  if (typeof tx.$queryRaw === 'function') {
    await tx.$queryRaw`SELECT id FROM model_configs ORDER BY id ASC FOR UPDATE`
  }
}

async function runInTx<T>(db: ModelDatabase, fn: (tx: TxClient) => Promise<T>): Promise<T> {
  if (typeof db.$transaction === 'function') {
    return db.$transaction(fn)
  }
  return fn(db)
}

export async function ensureMigratedModelConfigs(db: ModelDatabase): Promise<void> {
  const existingCount = await db.modelConfig.count()
  if (existingCount > 0) return

  const legacyRow = await db.systemSetting.findUnique({ where: { key: LEGACY_KEY } })
  if (!legacyRow) return

  let parsedRaw: unknown
  try {
    parsedRaw = JSON.parse(legacyRow.value)
  } catch {
    return
  }
  const parsed = legacyStoredSchema.safeParse(parsedRaw)
  if (!parsed.success) return

  try {
    await runInTx(db, async (tx) => {
      await lockModelConfigs(tx)
      const count = await tx.modelConfig.count()
      if (count > 0) return

      const freshLegacy = await tx.systemSetting.findUnique({ where: { key: LEGACY_KEY } })
      if (!freshLegacy) return

      const d = parsed.data
      const name =
        d.provider === 'environment'
          ? '服务端环境变量配置'
          : d.workspace
            ? `阿里云百炼 · ${d.workspace}`
            : `阿里云百炼 · ${d.model || '默认模型'}`

      await tx.modelConfig.create({
        data: {
          name: name.slice(0, 100),
          provider: d.provider,
          enabled: d.enabled,
          isPrimary: true,
          primarySlot: 1,
          region: d.region,
          workspace: d.workspace,
          model: d.model || 'qwen-plus',
          apiKeyEnc: d.encryptedKey || null,
          remark: '由历史单配置自动迁移'
        }
      })

      await tx.systemSetting.deleteMany({ where: { key: LEGACY_KEY } })
    })
  } catch (err) {
    if (!isUniqueConstraintError(err)) throw err
  }
}

export async function listModelConfigs(db: ModelDatabase): Promise<ModelConfigListDTO> {
  await ensureMigratedModelConfigs(db)
  const rows = await db.modelConfig.findMany({
    orderBy: [{ isPrimary: 'desc' }, { updatedAt: 'desc' }, { id: 'asc' }]
  })
  return {
    items: rows.map(toDTO),
    environmentModel: environmentConnection()?.model || ''
  }
}

export async function createModelConfig(
  db: ModelDatabase,
  rawInput: ModelConfigCreateInput
): Promise<ModelConfigItemDTO> {
  await ensureMigratedModelConfigs(db)
  const input = createModelConfigSchema.parse(rawInput)
  const provider = input.provider
  const region = input.region
  const workspace = provider === 'bailian' ? input.workspace : ''
  const model = validateModelName(provider, input.model)
  const apiKey = input.apiKey?.trim() || ''

  if (provider === 'bailian' && apiKey) {
    validateBailianKey(apiKey)
  }

  const apiKeyEnc = provider === 'bailian' && apiKey ? encryptAssetSecret(apiKey) : null
  const complete = isCompleteConfig({ provider, region, workspace, model, apiKeyEnc })

  if (input.enabled || input.isPrimary) {
    buildConnection({ provider, region, workspace, model, apiKeyEnc })
  }

  try {
    const created = await runInTx(db, async (tx) => {
      await lockModelConfigs(tx)
      const existingCount = await tx.modelConfig.count()
      const shouldBePrimary =
        input.isPrimary === true || (input.isPrimary === undefined && existingCount === 0 && input.enabled && complete)

      if (shouldBePrimary) {
        buildConnection({ provider, region, workspace, model, apiKeyEnc })
        await tx.modelConfig.updateMany({
          where: { isPrimary: true },
          data: { isPrimary: false, primarySlot: null }
        })
      }

      return tx.modelConfig.create({
        data: {
          name: input.name,
          provider,
          enabled: shouldBePrimary ? true : input.enabled,
          isPrimary: shouldBePrimary,
          primarySlot: shouldBePrimary ? 1 : null,
          region,
          workspace,
          model,
          apiKeyEnc,
          remark: input.remark?.trim() || null
        }
      })
    })
    return toDTO(created)
  } catch (err) {
    if (isUniqueConstraintError(err)) {
      throw new HttpError(409, 'MODEL_CONFLICT', '主配置已被其他操作更新，请刷新后重试')
    }
    throw err
  }
}

export async function updateModelConfig(
  db: ModelDatabase,
  id: number,
  rawInput: ModelConfigUpdateInput
): Promise<ModelConfigItemDTO> {
  await ensureMigratedModelConfigs(db)
  const input = updateModelConfigSchema.parse(rawInput)

  if (input.apiKey?.trim() && input.clearKey) {
    throw new HttpError(400, 'INVALID_KEY_ACTION', '请勿同时清除和填写密钥')
  }

  try {
    const updated = await runInTx(db, async (tx) => {
      await lockModelConfigs(tx)
      const existing = await tx.modelConfig.findUnique({ where: { id } })
      if (!existing) throw new HttpError(404, 'MODEL_NOT_FOUND', '大模型配置不存在')

      if (existing.isPrimary && input.isPrimary === false) {
        throw new HttpError(
          400,
          'CANNOT_UNSET_PRIMARY',
          '请直接在列表中将其他配置设为「主配置」，不可直接取消当前主配置'
        )
      }

      const prevProvider = normalizeProvider(existing.provider)
      const prevRegion = normalizeRegion(existing.region)
      const prevWorkspace = existing.workspace || ''

      const nextProvider = input.provider ?? prevProvider
      const nextRegion = input.region ?? prevRegion
      const nextWorkspace = nextProvider === 'bailian' ? (input.workspace ?? prevWorkspace) : ''
      const nextModel = validateModelName(nextProvider, input.model ?? existing.model)

      const newApiKey = input.apiKey?.trim() || ''
      if (nextProvider === 'bailian' && newApiKey) {
        validateBailianKey(newApiKey)
      }

      const scopeChanged =
        nextProvider === 'bailian' &&
        (prevProvider !== 'bailian' || prevRegion !== nextRegion || prevWorkspace !== nextWorkspace)

      if (
        nextProvider === 'bailian' &&
        !newApiKey &&
        !input.clearKey &&
        existing.apiKeyEnc &&
        scopeChanged
      ) {
        throw new HttpError(400, 'MODEL_KEY_SCOPE', '切换地域或业务空间时，请重新填写对应的 API Key')
      }

      let nextApiKeyEnc = existing.apiKeyEnc
      if (nextProvider === 'environment' || input.clearKey) {
        nextApiKeyEnc = null
      } else if (newApiKey) {
        nextApiKeyEnc = encryptAssetSecret(newApiKey)
      }

      const promotingToPrimary = input.isPrimary === true && !existing.isPrimary
      if (promotingToPrimary && input.clearKey) {
        throw new HttpError(400, 'NO_MODEL_KEY', '清空密钥时无法设为主配置')
      }

      const nextIsPrimary = promotingToPrimary ? true : existing.isPrimary
      const nextEnabled = input.clearKey
        ? false
        : promotingToPrimary
          ? true
          : (input.enabled ?? existing.enabled)

      if (nextEnabled || promotingToPrimary) {
        buildConnection({
          provider: nextProvider,
          region: nextRegion,
          workspace: nextWorkspace,
          model: nextModel,
          apiKeyEnc: nextApiKeyEnc
        })
      }

      const connectionChanged =
        nextProvider !== prevProvider ||
        nextRegion !== prevRegion ||
        nextWorkspace !== prevWorkspace ||
        nextModel !== existing.model ||
        Boolean(newApiKey) ||
        Boolean(input.clearKey)

      if (promotingToPrimary) {
        await tx.modelConfig.updateMany({
          where: { isPrimary: true },
          data: { isPrimary: false, primarySlot: null }
        })
      }

      return tx.modelConfig.update({
        where: { id },
        data: {
          ...(input.name !== undefined ? { name: input.name } : {}),
          provider: nextProvider,
          enabled: nextEnabled,
          isPrimary: nextIsPrimary,
          primarySlot: nextIsPrimary ? 1 : null,
          region: nextRegion,
          workspace: nextWorkspace,
          model: nextModel,
          apiKeyEnc: nextApiKeyEnc,
          ...(connectionChanged
            ? { lastTestAt: null, lastTestOk: null, lastTestMessage: null }
            : {}),
          ...(input.remark !== undefined ? { remark: input.remark?.trim() || null } : {})
        }
      })
    })
    return toDTO(updated)
  } catch (err) {
    if (isUniqueConstraintError(err)) {
      throw new HttpError(409, 'MODEL_CONFLICT', '主配置已被其他操作更新，请刷新后重试')
    }
    throw err
  }
}

export async function setPrimaryModelConfig(db: ModelDatabase, id: number): Promise<ModelConfigItemDTO> {
  await ensureMigratedModelConfigs(db)
  try {
    const updated = await runInTx(db, async (tx) => {
      await lockModelConfigs(tx)
      const existing = await tx.modelConfig.findUnique({ where: { id } })
      if (!existing) throw new HttpError(404, 'MODEL_NOT_FOUND', '大模型配置不存在')

      buildConnection({
        provider: normalizeProvider(existing.provider),
        region: normalizeRegion(existing.region),
        workspace: existing.workspace || '',
        model: existing.model,
        apiKeyEnc: existing.apiKeyEnc
      })

      await tx.modelConfig.updateMany({
        where: { isPrimary: true },
        data: { isPrimary: false, primarySlot: null }
      })

      return tx.modelConfig.update({
        where: { id },
        data: { isPrimary: true, primarySlot: 1, enabled: true }
      })
    })
    return toDTO(updated)
  } catch (err) {
    if (isUniqueConstraintError(err)) {
      throw new HttpError(409, 'MODEL_CONFLICT', '主配置已被其他操作更新，请刷新后重试')
    }
    throw err
  }
}

export async function deleteModelConfig(db: ModelDatabase, id: number): Promise<void> {
  await ensureMigratedModelConfigs(db)
  await runInTx(db, async (tx) => {
    await lockModelConfigs(tx)
    const existing = await tx.modelConfig.findUnique({ where: { id } })
    if (!existing) throw new HttpError(404, 'MODEL_NOT_FOUND', '大模型配置不存在')

    const totalCount = await tx.modelConfig.count()
    if (existing.isPrimary && totalCount > 1) {
      throw new HttpError(
        400,
        'PRIMARY_DELETE_FORBIDDEN',
        '该配置当前为主配置，请先将其他配置设为主配置后再删除'
      )
    }

    await tx.modelConfig.delete({ where: { id } })
  })
}

async function resolveDraftConnection(
  db: ModelDatabase,
  rawInput: ModelConfigTestInput
): Promise<ModelConnection> {
  await ensureMigratedModelConfigs(db)
  const input = testDraftSchema.parse(rawInput)
  if (input.apiKey?.trim() && input.clearKey) {
    throw new HttpError(400, 'INVALID_KEY_ACTION', '请勿同时清除和填写密钥')
  }
  if (input.provider === 'environment') {
    return buildConnection({
      provider: 'environment',
      region: input.region,
      workspace: '',
      model: input.model,
      apiKeyEnc: null
    })
  }

  const newApiKey = input.apiKey?.trim() || ''
  if (newApiKey) {
    validateBailianKey(newApiKey)
    return buildConnection({
      provider: 'bailian',
      region: input.region,
      workspace: input.workspace,
      model: input.model,
      apiKeyEnc: encryptAssetSecret(newApiKey)
    })
  }

  if (input.clearKey || !input.configId) {
    throw new HttpError(400, 'NO_MODEL_KEY', '请填写阿里云百炼 API Key')
  }

  const existing = await db.modelConfig.findUnique({ where: { id: input.configId } })
  if (!existing) throw new HttpError(404, 'MODEL_NOT_FOUND', '大模型配置不存在')

  if (
    existing.apiKeyEnc &&
    (normalizeProvider(existing.provider) !== 'bailian' ||
      normalizeRegion(existing.region) !== input.region ||
      (existing.workspace || '') !== input.workspace)
  ) {
    throw new HttpError(400, 'MODEL_KEY_SCOPE', '切换地域或业务空间时，请重新填写对应的 API Key')
  }

  return buildConnection({
    provider: 'bailian',
    region: input.region,
    workspace: input.workspace,
    model: input.model,
    apiKeyEnc: existing.apiKeyEnc
  })
}

export async function probeModelConnection(connection: ModelConnection): Promise<ModelConfigTestResultDTO> {
  const start = Date.now()
  const result = await chatJson(connection, '仅返回 JSON 对象 {"ok":true}。', '检查 JSON 输出。', 20000)
  if (!result || typeof result !== 'object' || !('ok' in result) || result.ok !== true) {
    throw new HttpError(400, 'MODEL_TEST_FAILED', '模型响应未通过 JSON 测试，请核对模型能力')
  }
  const elapsedMs = Date.now() - start
  return {
    ok: true,
    elapsedMs,
    message: `连接成功，模型已返回有效 JSON（耗时 ${elapsedMs} ms）`
  }
}

export async function testDraftModelConfig(
  db: ModelDatabase,
  input: ModelConfigTestInput
): Promise<ModelConfigTestResultDTO> {
  const connection = await resolveDraftConnection(db, input)
  return probeModelConnection(connection)
}

export async function testSavedModelConfig(
  db: ModelDatabase,
  id: number
): Promise<{ result: ModelConfigTestResultDTO; item: ModelConfigItemDTO }> {
  await ensureMigratedModelConfigs(db)
  const existing = await db.modelConfig.findUnique({ where: { id } })
  if (!existing) throw new HttpError(404, 'MODEL_NOT_FOUND', '大模型配置不存在')

  const connection = buildConnection({
    provider: normalizeProvider(existing.provider),
    region: normalizeRegion(existing.region),
    workspace: existing.workspace || '',
    model: existing.model,
    apiKeyEnc: existing.apiKeyEnc
  })

  let result: ModelConfigTestResultDTO
  try {
    result = await probeModelConnection(connection)
  } catch (err) {
    if (err instanceof HttpError) {
      result = { ok: false, message: err.message }
    } else {
      throw err
    }
  }

  const updated = await db.modelConfig.update({
    where: { id },
    data: {
      lastTestAt: new Date(),
      lastTestOk: result.ok,
      lastTestMessage: result.message
    }
  })

  return { result, item: toDTO(updated) }
}

export async function catalogConnection(db: ModelDatabase, rawInput: BailianCatalogInput) {
  await ensureMigratedModelConfigs(db)
  const input = catalogSchema.parse(rawInput)
  // 模型发现只使用百炼配置，不允许将环境变量里的凭据转发给其他服务。
  const connection = await resolveDraftConnection(db, {
    configId: input.configId,
    provider: 'bailian',
    region: input.region,
    workspace: input.workspace,
    model: 'qwen-plus',
    apiKey: input.apiKey
  })
  if (!connection.key) throw new HttpError(400, 'NO_MODEL_KEY', '请填写阿里云百炼 API Key')
  return {
    origin:
      input.region === 'us-east-1' ? 'https://dashscope-us.aliyuncs.com' : new URL(connection.url).origin,
    key: connection.key
  }
}

export async function activeConnection(db: ModelDatabase): Promise<ModelConnection | null> {
  await ensureMigratedModelConfigs(db)
  const primary = await db.modelConfig.findFirst({
    where: { isPrimary: true },
    orderBy: { id: 'asc' }
  })
  if (primary) {
    if (!primary.enabled) return null
    return buildConnection({
      provider: normalizeProvider(primary.provider),
      region: normalizeRegion(primary.region),
      workspace: primary.workspace || '',
      model: primary.model,
      apiKeyEnc: primary.apiKeyEnc
    })
  }
  const total = await db.modelConfig.count()
  return total === 0 ? environmentConnection() : null
}

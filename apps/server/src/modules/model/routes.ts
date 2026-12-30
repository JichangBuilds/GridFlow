import type { FastifyInstance } from 'fastify'
import { HttpError } from '../../lib/errors.js'
import { prisma as defaultPrisma } from '../../lib/prisma.js'
import { listBailianModels } from './catalog.js'
import {
  catalogConnection,
  catalogSchema,
  createModelConfig,
  createModelConfigSchema,
  deleteModelConfig,
  listModelConfigs,
  setPrimaryModelConfig,
  testDraftModelConfig,
  testDraftSchema,
  testSavedModelConfig,
  updateModelConfig,
  updateModelConfigSchema,
  type ModelDatabase
} from './settings.js'

function parseConfigId(raw: string): number {
  const id = Number(raw)
  if (!Number.isInteger(id) || id <= 0) {
    throw new HttpError(400, 'INVALID_MODEL_CONFIG_ID', '无效的配置 ID')
  }
  return id
}

export async function modelRoutes(app: FastifyInstance, prisma: ModelDatabase = defaultPrisma) {
  const options = { preHandler: [app.requirePermission('system:model:manage')] }

  // 1) 获取大模型配置列表
  app.get('/api/system/model/configs', options, async (_request, reply) => {
    const data = await listModelConfigs(prisma)
    return reply.header('Cache-Control', 'no-store').send(data)
  })

  // 2) 新增大模型配置
  app.post('/api/system/model/configs', options, async (request, reply) => {
    const item = await createModelConfig(prisma, createModelConfigSchema.parse(request.body))
    return reply.code(201).header('Cache-Control', 'no-store').send({ item })
  })

  // 3) 更新大模型配置
  app.patch('/api/system/model/configs/:id', options, async (request, reply) => {
    const id = parseConfigId((request.params as { id: string }).id)
    const item = await updateModelConfig(prisma, id, updateModelConfigSchema.parse(request.body))
    return reply.header('Cache-Control', 'no-store').send({ item })
  })

  // 4) 设为主配置（全局唯一，原子切换）
  app.post('/api/system/model/configs/:id/set-primary', options, async (request, reply) => {
    const id = parseConfigId((request.params as { id: string }).id)
    const item = await setPrimaryModelConfig(prisma, id)
    return reply.header('Cache-Control', 'no-store').send({ item })
  })

  // 5) 测试指定已保存配置的连通性并记录结果
  app.post('/api/system/model/configs/:id/test', options, async (request, reply) => {
    const id = parseConfigId((request.params as { id: string }).id)
    const data = await testSavedModelConfig(prisma, id)
    return reply.header('Cache-Control', 'no-store').send(data)
  })

  // 6) 删除大模型配置
  app.delete('/api/system/model/configs/:id', options, async (request, reply) => {
    const id = parseConfigId((request.params as { id: string }).id)
    await deleteModelConfig(prisma, id)
    return reply.header('Cache-Control', 'no-store').send({ message: '大模型配置已删除' })
  })

  // 7) 拉取百炼模型列表（支持填写新密钥或复用指定配置的已存密钥）
  app.post('/api/system/model/models', options, async (request, reply) => {
    const connection = await catalogConnection(prisma, catalogSchema.parse(request.body))
    const models = await listBailianModels(connection)
    return reply.header('Cache-Control', 'no-store').send({ models })
  })

  // 8) 草稿测试连接（抽屉内测试，不落库）
  app.post('/api/system/model/test', options, async (request, reply) => {
    const result = await testDraftModelConfig(prisma, testDraftSchema.parse(request.body))
    return reply.header('Cache-Control', 'no-store').send(result)
  })
}

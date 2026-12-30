import { assetRoutes } from './modules/assets/routes.js'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import Fastify from 'fastify'
import compress from '@fastify/compress'
import cors from '@fastify/cors'
import multipart from '@fastify/multipart'
import fastifyStatic from '@fastify/static'
import { registerErrorHandler } from './lib/errors.js'
import { env, resolveCorsOriginOption } from './config/env.js'
import { getLastBootstrapSummary } from './lib/db-bootstrap.js'
import { getRedisStatus } from './lib/redis.js'
import { registerAuthPlugin } from './plugins/auth.js'
import { authRoutes } from './modules/auth/routes.js'
import { userRoutes } from './modules/users/routes.js'
import { roleRoutes } from './modules/roles/routes.js'
import { projectRoutes } from './modules/projects/routes.js'
import { sprintRoutes } from './modules/sprints/routes.js'
import { workItemRoutes } from './modules/work-items/routes.js'
import { feedbackRoutes } from './modules/feedback/routes.js'
import { modelRoutes } from './modules/model/routes.js'
import { weeklyRoutes } from './modules/weekly/routes.js'
import { excelRoutes } from './modules/excel/routes.js'
import { analyticsRoutes } from './modules/analytics/routes.js'
import { workbenchRoutes } from './modules/workbench/routes.js'
import { yunxiaoRoutes } from './modules/yunxiao/routes.js'
import { registerYunxiaoSyncScheduler } from './modules/yunxiao/sync-scheduler.js'
import { storageRoutes } from './modules/storage/routes.js'
import { systemRoutes } from './modules/system/routes.js'
import { helpRoutes } from './modules/help/routes.js'
import { demoPortalRoutes } from './modules/demo-portal/routes.js'
import { registerDemoHealthScheduler } from './modules/demo-portal/health.js'
import { appReleaseRoutes } from './modules/app-release/routes.js'
import { performanceRoutes } from './modules/performance/routes.js'
import { registerOperationLogHook } from './plugins/operation-log.js'
import { registerLogRetention } from './lib/log-retention.js'

const __dirname = path.dirname(fileURLToPath(import.meta.url))

export async function buildApp() {
  const app = Fastify({
    trustProxy: env.TRUST_PROXY,
    logger: {
      level: env.NODE_ENV === 'production' ? 'info' : 'warn',
      // 路由解析前只记录方法及路径，避免任何查询参数或身份验证头进入访问日志。
      serializers: {
        req: (req) => ({ method: req.method, url: req.url?.split('?')[0], remoteAddress: req.ip })
      }
    }
  })

  registerErrorHandler(app)
  await app.register(compress, {
    threshold: 1024
  })

  await app.register(cors, {
    origin: resolveCorsOriginOption(env.NODE_ENV, env.CORS_ORIGIN),
    credentials: true
  })

  await app.register(multipart, {
    limits: {
      fileSize: 20 * 1024 * 1024
    }
  })

  await registerAuthPlugin(app)
  // 需在注册业务路由之前挂载，钩子才会作用到全部路由
  registerOperationLogHook(app)
  registerLogRetention(app)

  app.get('/api/health', async () => {
    const schema = getLastBootstrapSummary()
    return {
      status: 'ok',
      time: new Date().toISOString(),
      redis: getRedisStatus(),
      dbSchema: schema
        ? {
            ready: true,
            skipped: schema.skipped,
            totalTables: schema.totalTables,
            createdTables: schema.createdTables.length,
            addedColumns: schema.addedColumns.length,
            updatedTableComments: schema.updatedTableComments.length,
            updatedColumnComments: schema.updatedColumnComments.length,
            executedMigrations: schema.executedMigrations
          }
        : null
    }
  })

  await authRoutes(app)
  await userRoutes(app)
  await roleRoutes(app)
  await projectRoutes(app)
  await sprintRoutes(app)
  await workItemRoutes(app)
  await feedbackRoutes(app)
  await assetRoutes(app)
  await excelRoutes(app)
  await modelRoutes(app)
  await weeklyRoutes(app)
  await analyticsRoutes(app)
  await workbenchRoutes(app)
  await yunxiaoRoutes(app)
  registerYunxiaoSyncScheduler(app)
  await storageRoutes(app)
  await systemRoutes(app)
  await helpRoutes(app)
  await demoPortalRoutes(app)
  registerDemoHealthScheduler(app)
  await appReleaseRoutes(app)
  await performanceRoutes(app)

  // Serve built Vue frontend in production if present
  const webDistDir = path.resolve(__dirname, '../../web/dist')
  const webAssetsDir = path.join(webDistDir, 'assets')
  if (fs.existsSync(webDistDir)) {
    await app.register(fastifyStatic, {
      root: webDistDir,
      prefix: '/',
      setHeaders(res, filePath) {
        if (filePath.startsWith(webAssetsDir + path.sep)) {
          res.setHeader('Cache-Control', 'public, max-age=31536000, immutable')
        } else if (path.basename(filePath) === 'index.html') {
          res.setHeader('Cache-Control', 'no-cache')
        }
      }
    })

    app.setNotFoundHandler((request, reply) => {
      if (request.url.startsWith('/api')) {
        return reply.code(404).send({ message: '接口不存在' })
      }
      if (request.url === '/demo' || request.url.startsWith('/demo/') || request.url.startsWith('/demo?')) {
        reply.header('X-Robots-Tag', 'noindex, nofollow')
      }
      reply.header('Cache-Control', 'no-cache')
      return reply.sendFile('index.html')
    })
  }

  return app
}

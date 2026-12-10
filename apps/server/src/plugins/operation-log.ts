import type { FastifyInstance } from 'fastify'
import { prisma } from '../lib/prisma.js'
import { buildRequestSummary, clientIp, clientUserAgent, pickTargetId } from '../lib/request-meta.js'
import { resolveOperationMeta } from '../modules/system/operation-catalog.js'

/**
 * 全局操作日志：已登录用户的写操作及登记过的敏感读操作，在响应发出后异步落库。
 * 写日志失败只打错误日志，不影响业务请求。
 */
export function registerOperationLogHook(app: FastifyInstance) {
  app.addHook('onResponse', async (request, reply) => {
    const userId = request.user?.id
    if (!userId || reply.statusCode === 401) return
    const meta = resolveOperationMeta(request.method, request.routeOptions?.url)
    if (!meta) return

    try {
      await prisma.operationLog.create({
        data: {
          userId,
          module: meta.module,
          action: meta.action.slice(0, 64),
          method: request.method,
          route: (request.routeOptions.url || '').slice(0, 191),
          targetId: pickTargetId(request),
          summary: buildRequestSummary(request),
          statusCode: reply.statusCode,
          durationMs: Math.round(reply.elapsedTime),
          ip: clientIp(request),
          userAgent: clientUserAgent(request)
        }
      })
    } catch (err) {
      request.log.error({ err, route: request.routeOptions?.url }, '写入操作日志失败')
    }
  })
}

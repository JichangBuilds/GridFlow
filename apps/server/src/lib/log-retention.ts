import type { FastifyInstance } from 'fastify'
import dayjs from 'dayjs'
import { env } from '../config/env.js'
import { prisma } from './prisma.js'

const DAY_MS = 24 * 60 * 60 * 1000

/** 清理超过保留期限的登录日志与操作日志 */
export async function purgeExpiredLogs(retentionDays = env.LOG_RETENTION_DAYS) {
  const cutoff = dayjs().subtract(retentionDays, 'day').startOf('day').toDate()
  const [login, operation] = await Promise.all([
    prisma.loginLog.deleteMany({ where: { createdAt: { lt: cutoff } } }),
    prisma.operationLog.deleteMany({ where: { createdAt: { lt: cutoff } } })
  ])
  return { login: login.count, operation: operation.count, cutoff }
}

/** 服务就绪后清理一次，此后每 24 小时清理一次 */
export function registerLogRetention(app: FastifyInstance) {
  let timer: NodeJS.Timeout | null = null

  const run = async () => {
    try {
      const res = await purgeExpiredLogs()
      if (res.login || res.operation) {
        app.log.info(res, `已清理超过 ${env.LOG_RETENTION_DAYS} 天的登录/操作日志`)
      }
    } catch (err) {
      app.log.error({ err }, '清理过期登录/操作日志失败')
    }
  }

  app.addHook('onReady', async () => {
    void run()
    timer = setInterval(() => void run(), DAY_MS)
    timer.unref()
  })
  app.addHook('onClose', async () => {
    if (timer) clearInterval(timer)
  })
}

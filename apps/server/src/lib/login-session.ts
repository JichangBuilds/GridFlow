import type { FastifyRequest } from 'fastify'
import dayjs from 'dayjs'
import { prisma } from './prisma.js'
import { clientIp, clientUserAgent } from './request-meta.js'

const recordedDayByUser = new Map<number, string>()
const inflightByKey = new Map<string, Promise<void>>()

/** 标记用户今日已有成功登录记录，避免同日后续携带 Token 访问重复查询数据库 */
export function markUserLoggedInToday(userId: number): void {
  recordedDayByUser.set(userId, dayjs().format('YYYY-MM-DD'))
}

/**
 * Token 有效期内免密访问时，按「每人每日至少一条成功登录记录」在后台异步补记会话续登日志，
 * 不阻塞当前业务请求；同一天内并发请求通过 inflightByKey 折叠，避免重复写入。
 */
export function recordSessionResumeIfNeeded(
  request: FastifyRequest,
  user: { id: number; username: string }
): void {
  const today = dayjs().format('YYYY-MM-DD')
  if (recordedDayByUser.get(user.id) === today) return

  const key = `${user.id}:${today}`
  if (inflightByKey.has(key)) return

  const ip = clientIp(request)
  const userAgent = clientUserAgent(request)

  const task = (async () => {
    try {
      const existing = await prisma.loginLog.findFirst({
        where: {
          userId: user.id,
          success: true,
          createdAt: { gte: dayjs(today).startOf('day').toDate() }
        },
        select: { id: true }
      })

      if (existing) {
        recordedDayByUser.set(user.id, today)
        return
      }

      await prisma.loginLog.create({
        data: {
          userId: user.id,
          username: user.username.slice(0, 64),
          loginType: 'SESSION_RESUME',
          success: true,
          failReason: null,
          ip,
          userAgent
        }
      })
      recordedDayByUser.set(user.id, today)
    } catch (err) {
      request.log.error({ err, userId: user.id }, '写入会话续登日志失败')
    } finally {
      inflightByKey.delete(key)
    }
  })()

  inflightByKey.set(key, task)
}

import bcrypt from 'bcryptjs'
import type { FastifyRequest } from 'fastify'
import { LoginRateLimiter } from '../../../lib/login-rate-limit.js'
import { prisma } from '../../../lib/prisma.js'
import { fail } from '../schema.js'

const verification = new LoginRateLimiter({ maxAttempts: 5, ipLimits: { login: 12 } })
const operations = new LoginRateLimiter({ ipLimits: { login: 12 } })

export function limitSensitiveOperation(req: FastifyRequest, action: 'test' | 'export' | 'reveal') {
  if (!operations.consumeIpQuota('login', `${action}/${req.user.id}`).allowed) {
    req.log.warn({ userId: req.user.id, action }, '数据库敏感操作频率异常')
    fail(429, '敏感操作过于频繁，请稍后重试')
  }
}

export async function verifyDatabaseReveal(req: FastifyRequest, password: string) {
  limitSensitiveOperation(req, 'reveal')
  const id = req.user.id
  const key = String(id)
  if (!verification.consumeIpQuota('login', req.ip).allowed || verification.checkAccountLockout(key).locked) {
    req.log.warn({ userId: id }, '数据库凭据二次验证已限流')
    fail(429, '验证次数已达上限，请稍后再试')
  }
  const user = await prisma.user.findUnique({
    where: { id }, select: { isActive: true, tokenVersion: true, passwordHash: true }
  })
  if (!user?.isActive || user.tokenVersion !== (req.user.tv ?? 0) || !(await bcrypt.compare(password, user.passwordHash))) {
    const failure = verification.recordAccountFailure(key)
    req.log.warn({ userId: id, locked: failure.locked }, '数据库凭据二次验证失败')
    fail(403, '身份验证失败，请检查当前登录密码')
  }
  verification.clearAccountFailures(key)
}

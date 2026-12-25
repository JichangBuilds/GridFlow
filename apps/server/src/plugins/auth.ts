import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify'
import {
  getPermissionLabel,
  hasAllPermissions,
  hasAnyPermission,
  hasPermission,
  type PermissionCode,
  type RoleSummaryDTO
} from '@proj-manager/shared'
import { env } from '../config/env.js'
import { recordSessionResumeIfNeeded } from '../lib/login-session.js'
import { resolveUserAuth } from '../lib/rbac.js'

export interface JwtPayload {
  id: number
  username: string
  realName: string
  role: 'ADMIN' | 'MEMBER'
  tv?: number
  isSuperAdmin?: boolean
  roles?: RoleSummaryDTO[]
  permissions?: PermissionCode[]
}

export type PreHandlerFn = (request: FastifyRequest, reply: FastifyReply) => Promise<void>

declare module '@fastify/jwt' {
  interface FastifyJWT {
    payload: {
      id: number
      username: string
      realName: string
      role: 'ADMIN' | 'MEMBER'
      tv?: number
    }
    user: JwtPayload
  }
}

declare module 'fastify' {
  interface FastifyInstance {
    authenticate: PreHandlerFn
    requireAdmin: PreHandlerFn
    requirePermission: (code: PermissionCode) => PreHandlerFn
    requireAnyPermission: (codes: readonly PermissionCode[], hint?: string) => PreHandlerFn
    requireAllPermissions: (codes: readonly PermissionCode[]) => PreHandlerFn
  }
}

export async function registerAuthPlugin(app: FastifyInstance, resolveAuth = resolveUserAuth) {
  const jwtPlugin = (await import('@fastify/jwt')).default
  await app.register(jwtPlugin, {
    secret: env.JWT_SECRET,
    sign: { expiresIn: env.JWT_EXPIRES_IN }
  })

  app.decorate('authenticate', async (request: FastifyRequest, reply: FastifyReply) => {
    try {
      await request.jwtVerify()
    } catch {
      return reply.code(401).send({ message: '登录状态已失效，请重新登录' })
    }
    const authUser = await resolveAuth(request.user.id)
    if (!authUser || !authUser.isActive) {
      return reply.code(401).send({ message: '账号已停用或不存在，请重新登录' })
    }
    const expectedTokenVersion = authUser.tokenVersion ?? 0
    const providedTokenVersion = typeof request.user.tv === 'number' ? request.user.tv : 0
    if (providedTokenVersion !== expectedTokenVersion) {
      return reply.code(401).send({ message: '登录状态已失效，请重新登录' })
    }
    request.user = {
      id: authUser.id,
      username: authUser.username,
      realName: authUser.realName,
      role: authUser.role,
      tv: expectedTokenVersion,
      isSuperAdmin: authUser.isSuperAdmin,
      roles: authUser.roles,
      permissions: authUser.permissions
    }
    recordSessionResumeIfNeeded(request, { id: authUser.id, username: authUser.username })
  })

  app.decorate('requireAdmin', async (request: FastifyRequest, reply: FastifyReply) => {
    await app.authenticate(request, reply)
    if (reply.sent) return
    if (!request.user.isSuperAdmin) {
      return reply.code(403).send({ message: '仅超级管理员可执行此操作' })
    }
  })

  app.decorate('requirePermission', (code: PermissionCode): PreHandlerFn => {
    return async (request: FastifyRequest, reply: FastifyReply) => {
      await app.authenticate(request, reply)
      if (reply.sent) return
      if (!hasPermission(request.user, code)) {
        return reply
          .code(403)
          .send({ message: `当前账号缺少「${getPermissionLabel(code)}」权限，请联系管理员配置` })
      }
    }
  })

  app.decorate(
    'requireAnyPermission',
    (codes: readonly PermissionCode[], hint?: string): PreHandlerFn => {
      return async (request: FastifyRequest, reply: FastifyReply) => {
        await app.authenticate(request, reply)
        if (reply.sent) return
        if (!hasAnyPermission(request.user, codes)) {
          const label = hint || codes.map(getPermissionLabel).slice(0, 2).join(' / ')
          return reply
            .code(403)
            .send({ message: `当前账号缺少「${label}」访问权限，请联系管理员配置` })
        }
      }
    }
  )

  app.decorate('requireAllPermissions', (codes: readonly PermissionCode[]): PreHandlerFn => {
    return async (request: FastifyRequest, reply: FastifyReply) => {
      await app.authenticate(request, reply)
      if (reply.sent) return
      if (!hasAllPermissions(request.user, codes)) {
        const missing = codes.filter((c) => !hasPermission(request.user, c)).map(getPermissionLabel)
        return reply
          .code(403)
          .send({ message: `当前账号缺少「${missing.join('、')}」权限，请联系管理员配置` })
      }
    }
  })
}

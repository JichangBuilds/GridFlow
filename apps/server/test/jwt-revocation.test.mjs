import assert from 'node:assert/strict'
import { test } from 'node:test'
import Fastify from 'fastify'
import bcrypt from 'bcryptjs'
import { ALL_PERMISSION_CODES } from '@proj-manager/shared'
import { registerErrorHandler } from '../src/lib/errors.ts'
import { registerAuthPlugin } from '../src/plugins/auth.ts'
import { authRoutes } from '../src/modules/auth/routes.ts'
import { userRoutes } from '../src/modules/users/routes.ts'

test('JWT tokenVersion：登出、修改密码与管理员重置密码立即吊销历史旧令牌，且兼容升级前无 tv 旧令牌', async () => {
  const initialHash = await bcrypt.hash('OldPass123', 10)
  const users = new Map([
    [
      1,
      {
        id: 1,
        username: 'admin',
        realName: '超级管理员',
        role: 'ADMIN',
        isActive: true,
        passwordHash: initialHash,
        tokenVersion: 0,
        createdAt: new Date('2026-12-01T00:00:00Z'),
        yunxiaoBinding: null,
        userRoles: [
          {
            role: {
              id: 1,
              code: 'SUPER_ADMIN',
              name: '超级管理员',
              color: '#dc2626',
              isSystem: true,
              isSuperAdmin: true,
              sortOrder: 1
            }
          }
        ]
      }
    ],
    [
      2,
      {
        id: 2,
        username: 'zhangsan',
        realName: '张三',
        role: 'MEMBER',
        isActive: true,
        passwordHash: initialHash,
        tokenVersion: 0,
        createdAt: new Date('2026-12-01T00:00:00Z'),
        yunxiaoBinding: null,
        userRoles: [
          {
            role: {
              id: 2,
              code: 'MEMBER',
              name: '普通成员',
              color: '#2563eb',
              isSystem: true,
              isSuperAdmin: false,
              sortOrder: 20
            }
          }
        ]
      }
    ]
  ])

  const resolveAuth = async (userId) => {
    const u = users.get(userId)
    if (!u) return null
    const isSuperAdmin = u.userRoles.some((ur) => ur.role.isSuperAdmin)
    return {
      id: u.id,
      username: u.username,
      realName: u.realName,
      role: isSuperAdmin ? 'ADMIN' : 'MEMBER',
      isActive: u.isActive,
      tokenVersion: u.tokenVersion,
      isSuperAdmin,
      roles: u.userRoles.map((ur) => ur.role),
      permissions: isSuperAdmin ? [...ALL_PERMISSION_CODES] : ['workbench:view']
    }
  }

  const fakePrisma = {
    user: {
      findUnique: async ({ where }) => {
        if (where.id !== undefined) return users.get(where.id) ?? null
        if (where.username) {
          return [...users.values()].find((u) => u.username === where.username) ?? null
        }
        return null
      },
      findUniqueOrThrow: async ({ where }) => {
        const u = users.get(where.id)
        if (!u) throw new Error('User not found')
        return u
      },
      update: async ({ where, data }) => {
        const u = users.get(where.id)
        if (!u) throw new Error('User not found')
        if (data.passwordHash !== undefined) u.passwordHash = data.passwordHash
        if (data.tokenVersion?.increment) {
          u.tokenVersion += data.tokenVersion.increment
        } else if (typeof data.tokenVersion === 'number') {
          u.tokenVersion = data.tokenVersion
        }
        return u
      }
    }
  }

  const app = Fastify()
  registerErrorHandler(app)
  await registerAuthPlugin(app, resolveAuth)
  await authRoutes(app, {
    captchaEnabled: false,
    prismaClient: fakePrisma,
    resolveAuth,
    writeLoginLog: async () => {}
  })
  await userRoutes(app, fakePrisma)

  // 1. 兼容升级前未携带 tv 字段的旧令牌（DB tokenVersion === 0 时可正常通过）
  const legacyToken = app.jwt.sign({
    id: 2,
    username: 'zhangsan',
    realName: '张三',
    role: 'MEMBER'
  })
  const meLegacy = await app.inject({
    method: 'GET',
    url: '/api/auth/me',
    headers: { authorization: `Bearer ${legacyToken}` }
  })
  assert.equal(meLegacy.statusCode, 200)

  // 2. 登出后 tokenVersion 自增，旧令牌立刻失效返回 401
  const logoutRes = await app.inject({
    method: 'POST',
    url: '/api/auth/logout',
    headers: { authorization: `Bearer ${legacyToken}` }
  })
  assert.equal(logoutRes.statusCode, 200)
  assert.equal(users.get(2).tokenVersion, 1)

  const meAfterLogout = await app.inject({
    method: 'GET',
    url: '/api/auth/me',
    headers: { authorization: `Bearer ${legacyToken}` }
  })
  assert.equal(meAfterLogout.statusCode, 401)

  // 3. 重新登录拿到 tv=1 令牌；修改密码后 tv 变为 2，旧 tv=1 令牌失效，返回的新令牌可用
  const loginRes = await app.inject({
    method: 'POST',
    url: '/api/auth/login',
    payload: { username: 'zhangsan', password: 'OldPass123' }
  })
  assert.equal(loginRes.statusCode, 200)
  const tokenV1 = loginRes.json().token

  const pwdRes = await app.inject({
    method: 'PUT',
    url: '/api/auth/password',
    headers: { authorization: `Bearer ${tokenV1}` },
    payload: { oldPassword: 'OldPass123', newPassword: 'NewPass456' }
  })
  assert.equal(pwdRes.statusCode, 200)
  const tokenV2 = pwdRes.json().token
  assert.ok(tokenV2)
  assert.equal(users.get(2).tokenVersion, 2)

  const oldV1Check = await app.inject({
    method: 'GET',
    url: '/api/auth/me',
    headers: { authorization: `Bearer ${tokenV1}` }
  })
  assert.equal(oldV1Check.statusCode, 401)

  const newV2Check = await app.inject({
    method: 'GET',
    url: '/api/auth/me',
    headers: { authorization: `Bearer ${tokenV2}` }
  })
  assert.equal(newV2Check.statusCode, 200)

  // 4. 管理员重置目标用户密码后，目标用户的当前有效令牌立刻失效返回 401
  const adminToken = app.jwt.sign({
    id: 1,
    username: 'admin',
    realName: '超级管理员',
    role: 'ADMIN',
    tv: 0
  })
  const resetRes = await app.inject({
    method: 'POST',
    url: '/api/users/2/reset-password',
    headers: { authorization: `Bearer ${adminToken}` },
    payload: {}
  })
  assert.equal(resetRes.statusCode, 200)
  assert.equal(users.get(2).tokenVersion, 3)

  const afterResetCheck = await app.inject({
    method: 'GET',
    url: '/api/auth/me',
    headers: { authorization: `Bearer ${tokenV2}` }
  })
  assert.equal(afterResetCheck.statusCode, 401)

  await app.close()
})

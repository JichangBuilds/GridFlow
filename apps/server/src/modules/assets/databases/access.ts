import type { Prisma } from '@prisma/client'
import { hasPermission, type AssetEnv, type DatabaseConnectionMode, type PermissionSubject } from '@proj-manager/shared'
import { fail } from '../schema.js'

export type DatabaseActor = PermissionSubject & { id: number }

export function databaseScope(user: DatabaseActor, forExport = false): Prisma.AssetDatabaseWhereInput {
  if (user.isSuperAdmin) return {}
  if (!user.id || !hasPermission(user, 'asset:database:view')) return { id: { in: [] } }
  return {
    access: { some: { userId: user.id, ...(forExport ? { allowExport: true } : {}) } },
    ...(!hasPermission(user, 'asset:database:production') ? { env: { not: 'PROD' as const } } : {})
  }
}

export function databaseKey(id: number, user: DatabaseActor, forExport = false): Prisma.AssetDatabaseWhereUniqueInput {
  return { id, AND: databaseScope(user, forExport) }
}

export async function requireDatabaseAccess(db: Prisma.TransactionClient, id: number, user: DatabaseActor) {
  const row = await db.assetDatabase.findUnique({
    where: databaseKey(id, user), select: { id: true, projectId: true, name: true }
  })
  if (!row) fail(404, '连接不存在或尚未获得此库授权')
  return row
}

export async function lockDatabase(db: Prisma.TransactionClient, id: number, user: DatabaseActor) {
  await db.$queryRaw`SELECT id FROM asset_databases WHERE id = ${id} FOR UPDATE`
  const row = await db.assetDatabase.findUnique({ where: databaseKey(id, user) })
  if (!row) fail(404, '连接不存在或尚未获得此库授权')
  return row
}

export function assertDatabasePermissions(
  user: DatabaseActor, target: { env: AssetEnv; connectionMode: DatabaseConnectionMode }
) {
  if (target.env === 'PROD' && !hasPermission(user, 'asset:database:production')) {
    fail(403, '缺少生产数据库访问权限')
  }
  if (target.connectionMode !== 'DIRECT' && !hasPermission(user, 'asset:database:tunnel')) {
    fail(403, '缺少数据库 SSH 隧道使用权限')
  }
  if (target.connectionMode === 'SSH_SERVER' && !hasPermission(user, 'asset:server:view')) {
    fail(403, '使用台账跳板机需要服务器查看权限')
  }
}

interface AccessInput {
  accessUserIds?: number[]
  exportUserIds?: number[]
}

export async function updateAccess(
  db: Prisma.TransactionClient, databaseId: number, user: DatabaseActor, input: AccessInput,
  mode: 'create' | 'update' | 'rebind'
) {
  const explicit = input.accessUserIds !== undefined || input.exportUserIds !== undefined
  if (explicit && !user.isSuperAdmin) fail(403, '仅超级管理员可以修改数据库授权')
  if (!explicit && mode === 'update') return
  if (explicit && !input.accessUserIds) fail(400, '请同时提交访问名单和导出名单')
  const ids = new Set(input.accessUserIds ?? (user.isSuperAdmin ? [] : [user.id]))
  const approved = new Set(input.exportUserIds)
  for (const id of approved) if (!ids.has(id)) fail(400, '导出人员应在访问名单内')
  if (ids.size && await db.user.count({ where: { id: { in: [...ids] }, isActive: true } }) !== ids.size) {
    fail(400, '授权对象不存在或已停用，请刷新后重试')
  }
  if (mode !== 'create') await db.assetDatabaseAccess.deleteMany({ where: { databaseId } })
  if (ids.size) {
    await db.assetDatabaseAccess.createMany({
      data: [...ids].map(userId => ({ databaseId, userId, allowExport: approved.has(userId) }))
    })
  }
}

import type { Prisma, PrismaClient } from '@prisma/client'
import { hasPermission, type DatabaseSnippetDTO } from '@proj-manager/shared'
import { decryptAssetSecret, encryptAssetSecret } from '../../../lib/crypto.js'
import { fail } from '../schema.js'
import { databaseScope, type DatabaseActor } from './access.js'

const prefix = 'dbsql:v1:'
const owner = { select: { realName: true } } as const
type Snippet = Prisma.AssetDatabaseSnippetGetPayload<{ include: { owner: typeof owner } }>

export function sealSnippet(sql: string) {
  return prefix + encryptAssetSecret(sql)
}

export function snippetDTO(row: Snippet, user: DatabaseActor): DatabaseSnippetDTO {
  const { owner: author, createdAt, updatedAt, sqlText, ...rest } = row
  return {
    ...rest,
    sqlText: sqlText.startsWith(prefix) ? decryptAssetSecret(sqlText.slice(prefix.length)) : sqlText,
    ownerName: author?.realName || '系统',
    canEdit: row.ownerId === user.id || (row.scope === 'TEAM' && hasPermission(user, 'asset:database:manage')),
    createdAt: createdAt.toISOString(),
    updatedAt: updatedAt.toISOString()
  }
}

// 先在数据库过滤访问范围，再在内存中检索解密后的正文。禁止将搜索内容写回查询或请求 URL。
export async function findSnippets(
  db: Prisma.TransactionClient, user: DatabaseActor, where: Prisma.AssetDatabaseSnippetWhereInput, keyword?: string
) {
  const items: DatabaseSnippetDTO[] = []
  const needle = keyword?.toLowerCase()
  let cursor: { id: number } | undefined
  const take = needle ? 50 : 200
  while (items.length < 200) {
    const rows: Snippet[] = await db.assetDatabaseSnippet.findMany({
      where, include: { owner }, orderBy: [{ updatedAt: 'desc' }, { id: 'desc' }],
      cursor, skip: cursor ? 1 : 0, take
    })
    for (const row of rows) {
      const item = snippetDTO(row, user)
      if (!needle || [item.title, item.remark, item.sqlText].some(v => v?.toLowerCase().includes(needle))) {
        items.push(item)
        if (items.length === 200) break
      }
    }
    if (rows.length < take) break
    cursor = { id: rows[rows.length - 1].id }
  }
  return { items }
}

// 权限和可见性条件与修改/删除同一条语句生效。管理员只能维护自己或获授权库的团队片段。
export function editableSnippet(id: number, user: DatabaseActor): Prisma.AssetDatabaseSnippetWhereUniqueInput {
  return {
    id,
    AND: [
      { OR: [
        { database: { is: databaseScope(user) }, databaseId: { not: null } },
        { databaseId: null, ownerId: user.id }
      ] },
      hasPermission(user, 'asset:database:manage')
        ? { OR: [{ ownerId: user.id }, { scope: 'TEAM' }] }
        : { ownerId: user.id }
    ]
  }
}

export async function changeSnippet(
  db: Prisma.TransactionClient, id: number, user: DatabaseActor,
  patch: { title?: string; databaseId?: number | null; scope?: 'TEAM' | 'PERSONAL'; sqlText?: string; remark?: string | null }
) {
  await db.$queryRaw`SELECT id FROM asset_database_snippets WHERE id = ${id} FOR UPDATE`
  const where = editableSnippet(id, user)
  const existing = await db.assetDatabaseSnippet.findUnique({ where, select: { databaseId: true } })
  if (!existing) fail(404, 'SQL 片段不存在或无权修改')
  if (patch.databaseId !== undefined && patch.databaseId !== existing.databaseId) fail(400, '禁止跨库移动 SQL 片段')
  if (!existing.databaseId && patch.scope === 'TEAM') fail(400, '未关联数据库的片段不能共享')
  const row = await db.assetDatabaseSnippet.update({
    where: { ...where, databaseId: existing.databaseId },
    data: { title: patch.title, sqlText: patch.sqlText ? sealSnippet(patch.sqlText) : undefined,
      scope: patch.scope, remark: patch.remark },
    include: { owner }
  })
  return { snippet: snippetDTO(row, user) }
}

export async function migrateSnippetText(db: PrismaClient) {
  let cursor = 0
  for (;;) {
    const batch = await db.assetDatabaseSnippet.findMany({
      where: { id: { gt: cursor }, NOT: { sqlText: { startsWith: prefix } } },
      select: { id: true, sqlText: true, updatedAt: true }, orderBy: { id: 'asc' }, take: 50
    })
    if (!batch.length) return
    for (const row of batch) {
      cursor = row.id
      await db.assetDatabaseSnippet.updateMany({
        where: { id: row.id, updatedAt: row.updatedAt },
        data: { sqlText: sealSnippet(row.sqlText), updatedAt: row.updatedAt }
      })
    }
  }
}

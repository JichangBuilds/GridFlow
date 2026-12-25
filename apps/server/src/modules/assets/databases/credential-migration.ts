import type { PrismaClient } from '@prisma/client'
import { reencryptLegacyAssetSecret } from '../../../lib/crypto.js'

/** 启动时分批检查历史凭据，避免把正在编辑的密码覆盖掉。无密钥或解密失败时不写回。 */
export async function migrateDatabaseCredentials(db: PrismaClient) {
  let cursor = 0
  let migrated = 0
  let unreadable = 0
  for (;;) {
    const batch = await db.assetDatabase.findMany({
      where: {
        id: { gt: cursor },
        OR: [{ passwordEncrypted: { not: null } }, { sshPasswordEncrypted: { not: null } }]
      },
      select: { id: true, passwordEncrypted: true, sshPasswordEncrypted: true, updatedAt: true },
      orderBy: { id: 'asc' },
      take: 100
    })
    if (!batch.length) break
    for (const current of batch) {
      cursor = current.id
      let passwordEncrypted: string | null
      let sshPasswordEncrypted: string | null
      try {
        passwordEncrypted = reencryptLegacyAssetSecret(current.passwordEncrypted)
        sshPasswordEncrypted = reencryptLegacyAssetSecret(current.sshPasswordEncrypted)
      } catch {
        unreadable++
        continue
      }
      if (!passwordEncrypted && !sshPasswordEncrypted) continue
      const result = await db.assetDatabase.updateMany({
        where: current,
        data: {
          passwordEncrypted: passwordEncrypted ?? undefined,
          sshPasswordEncrypted: sshPasswordEncrypted ?? undefined
        }
      })
      migrated += result.count
    }
  }
  if (migrated) console.info('[数据库安全] 已将旧凭据迁移至独立密钥', { migrated })
  if (unreadable) console.warn('[数据库安全] 部分凭据无法解密，已保留原密文，请核对旧密钥', { unreadable })
  return { migrated, unreadable }
}

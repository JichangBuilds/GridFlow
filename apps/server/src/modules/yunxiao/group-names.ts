import { env } from '../../config/env.js'
import { decryptSecret } from '../../lib/crypto.js'
import { prisma } from '../../lib/prisma.js'
import { readYunxiaoGroupDirectory } from './client.js'

// 管理员凭据只用于中心版指定组织的只读分组目录，不能发送到用户配置的其他接入点。
const FLOW_API = 'https://openapi-rdc.aliyuncs.com'
const CACHE_MS = 5 * 60_000
const RETRY_MS = 30_000

export async function loadGroupNames(orgId: string, db = prisma) {
  const bindings = await db.userYunxiaoBinding.findMany({
    where: {
      orgId,
      user: { isActive: true, userRoles: { some: { role: { isSuperAdmin: true } } } }
    },
    select: { orgId: true, tokenEncrypted: true },
    orderBy: { lastVerifiedAt: 'desc' }
  })
  const names = new Map<number, string>()
  for (const binding of bindings) {
    if (binding.orgId !== orgId) continue
    try {
      const directory = await readYunxiaoGroupDirectory(FLOW_API, decryptSecret(binding.tokenEncrypted), orgId)
      for (const [id, group] of directory) {
        if (group.name && !names.has(id)) names.set(id, group.name)
      }
    } catch {
      // 绑定失效或没有分组只读权限时，仍可使用个人可见流水线生成的标签。
    }
  }
  return names
}

export function createGroupNameLookup(
  orgId: string,
  load: (orgId: string) => Promise<Map<number, string>> = loadGroupNames
) {
  let pending: Promise<Map<number, string>> | undefined
  let expiresAt = 0
  let names = new Map<number, string>()

  return async (apiBaseUrl: string, currentOrg: string, ids: number[]) => {
    const result = new Map<number, string>()
    if (!ids.length || !orgId || currentOrg !== orgId || apiBaseUrl.replace(/\/+$/, '') !== FLOW_API) {
      return result
    }
    if (Date.now() >= expiresAt) {
      pending ??= load(orgId)
        .catch(() => new Map<number, string>())
        .then(directory => {
          names = directory
          expiresAt = Date.now() + (names.size ? CACHE_MS : RETRY_MS)
          return names
        })
        .finally(() => { pending = undefined })
      await pending
    }
    for (const id of ids) {
      const name = names.get(id)
      if (name) result.set(id, name)
    }
    return result
  }
}

export const lookupVisibleGroupNames = createGroupNameLookup(env.YUNXIAO_DEFAULT_ORG_ID)

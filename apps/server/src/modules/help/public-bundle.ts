import type { Prisma } from '@prisma/client'
import { buildPublicDocTree, getGeneralSiteMap, getSharedSiteIds, type ScopeSiteLike } from './scope.js'

export async function publicSiteIds(db: Prisma.TransactionClient, site: ScopeSiteLike) {
  const sites = await db.helpSite.findMany({
    where: { status: 'ACTIVE' },
    select: { id: true, name: true, productLine: true, customerName: true, status: true, isGeneral: true }
  })
  return getSharedSiteIds(site, getGeneralSiteMap(sites))
}

/** 先按可见范围和继承规则生成目录；只有搜索与整本导出才需要所有可见正文。 */
export async function publicBundle(db: Prisma.TransactionClient, site: ScopeSiteLike, mode: 'nav' | 'full') {
  const sharedSiteIds = await publicSiteIds(db, site)
  const scope = { OR: [{ siteId: null }, { siteId: { in: sharedSiteIds } }] }
  const [categories, docs] = await Promise.all([
    db.helpDocCategory.findMany({ where: { ...scope, status: 'ACTIVE' } }),
    db.helpDoc.findMany({
      where: { ...scope, status: 'PUBLISHED' },
      select: {
        id: true, siteId: true, categoryId: true, title: true, slug: true, summary: true, status: true,
        sortOrder: true, isPinned: true, updatedAt: true, content: mode === 'full'
      }
    })
  ])
  const result = buildPublicDocTree(site.id, sharedSiteIds, categories, docs.map(d => ({ ...d, content: d.content ?? '' })))
  return { sharedSiteIds, ...result }
}

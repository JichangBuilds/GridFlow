import type { YunxiaoCodeGroupDTO } from '@proj-manager/shared'

export interface CodeGroupBadgePalette {
  bg: string
  color: string
  border: string
}

/**
 * 与服务部署页（DeploymentsView）保持一致的低饱和柔和色板，
 * 同顶级代码组及其全部子组共享同一视觉色系，便于一秒锚定业务域。
 */
export const CODE_GROUP_PALETTES: readonly CodeGroupBadgePalette[] = [
  { bg: 'var(--status-info-bg)', color: 'var(--status-info-fg)', border: 'var(--status-info-border)' },
  { bg: 'var(--status-teal-bg)', color: 'var(--status-teal-fg)', border: 'var(--status-teal-border)' },
  { bg: 'var(--status-purple-bg)', color: 'var(--status-purple-fg)', border: 'var(--status-purple-border)' },
  { bg: 'var(--status-warning-bg)', color: 'var(--status-warning-fg)', border: 'var(--status-warning-border)' },
  { bg: 'var(--status-success-bg)', color: 'var(--status-success-fg)', border: 'var(--status-success-border)' },
  { bg: 'var(--status-pink-bg)', color: 'var(--status-pink-fg)', border: 'var(--status-pink-border)' },
  { bg: 'var(--status-danger-bg)', color: 'var(--status-danger-fg)', border: 'var(--status-danger-border)' },
  { bg: 'var(--brand-soft)', color: 'var(--brand-primary)', border: 'var(--surface-sidebar-active-border)' }
] as const

export interface CodeGroupTreeNode {
  group: YunxiaoCodeGroupDTO
  children: CodeGroupTreeNode[]
  /** 仅当前代码组直属仓库数 */
  directRepoCount: number
  /** 当前代码组及全部子组聚合仓库数 */
  totalRepoCount: number
  /** 是否有任何已知仓库计数（来自接口或聚合） */
  hasCount: boolean
  /** 顶层祖先代码组名称（用于子组继承同一业务域柔和色标） */
  rootGroupName: string
  /** 去除企业 orgId 前缀后的相对 URL 路径 */
  relativePath: string
  /** 搜索场景下该节点自身是否命中关键词 */
  matched: boolean
}

export interface CodeGroupIndex {
  roots: CodeGroupTreeNode[]
  byId: Map<string, CodeGroupTreeNode>
  parentMap: Map<string, string | null>
  branchIds: string[]
}

export function isRealCodeGroup(group: YunxiaoCodeGroupDTO): boolean {
  return !group.derived && /^\d+$/.test(group.id)
}

export function getCodeGroupRelativePath(group: YunxiaoCodeGroupDTO, orgId = ''): string {
  const segs = group.pathWithNamespace
    .split('/')
    .map((s) => s.trim())
    .filter(Boolean)
  if (segs.length > 1 && (segs[0] === orgId || /^[a-f0-9]{24}$/i.test(segs[0]))) {
    return segs.slice(1).join('/')
  }
  return segs.join('/') || group.path
}

export function getCodeGroupBadgeStyle(seedName: string): CodeGroupBadgePalette {
  const key = (seedName || '').trim()
  let hash = 0
  for (let i = 0; i < key.length; i++) {
    hash = (hash * 31 + key.charCodeAt(i)) >>> 0
  }
  return CODE_GROUP_PALETTES[hash % CODE_GROUP_PALETTES.length]
}

export function getCodeGroupInitial(name: string): string {
  const cleaned = (name || '').trim()
  return cleaned ? cleaned.slice(0, 1).toUpperCase() : 'G'
}

export function buildCodeGroupIndex(
  groups: YunxiaoCodeGroupDTO[],
  orgId = ''
): CodeGroupIndex {
  const byId = new Map<string, CodeGroupTreeNode>()
  const byPath = new Map<string, CodeGroupTreeNode>()
  const parentMap = new Map<string, string | null>()

  for (const g of groups) {
    const direct = g.repoCount ?? 0
    const node: CodeGroupTreeNode = {
      group: g,
      children: [],
      directRepoCount: direct,
      totalRepoCount: direct,
      hasCount: g.repoCount !== undefined,
      rootGroupName: g.name,
      relativePath: getCodeGroupRelativePath(g, orgId),
      matched: true
    }
    byId.set(g.id, node)
    byPath.set(g.pathWithNamespace, node)
  }

  const roots: CodeGroupTreeNode[] = []
  for (const g of groups) {
    const node = byId.get(g.id)!
    let parent: CodeGroupTreeNode | undefined
    if (g.parentId && byId.has(g.parentId) && g.parentId !== g.id) {
      parent = byId.get(g.parentId)
    } else if (g.pathWithNamespace.includes('/')) {
      const parentPath = g.pathWithNamespace.slice(0, g.pathWithNamespace.lastIndexOf('/'))
      parent = byPath.get(parentPath)
    }
    if (parent && parent !== node) {
      parent.children.push(node)
      parentMap.set(g.id, parent.group.id)
    } else {
      roots.push(node)
      parentMap.set(g.id, null)
    }
  }

  const branchIds: string[] = []
  const finalize = (
    nodes: CodeGroupTreeNode[],
    inheritedRootName: string | null
  ): { total: number; hasCount: boolean } => {
    nodes.sort((a, b) => a.group.name.localeCompare(b.group.name, 'zh-CN'))
    let sum = 0
    let anyCount = false
    for (const n of nodes) {
      const domainName = inheritedRootName ?? n.group.name
      n.rootGroupName = domainName
      if (n.children.length > 0) {
        branchIds.push(n.group.id)
        const childStats = finalize(n.children, domainName)
        n.totalRepoCount = n.directRepoCount + childStats.total
        n.hasCount = n.hasCount || childStats.hasCount
      }
      sum += n.totalRepoCount
      if (n.hasCount) anyCount = true
    }
    return { total: sum, hasCount: anyCount }
  }
  finalize(roots, null)

  return { roots, byId, parentMap, branchIds }
}

/**
 * 获取从顶层代码组到指定节点（含自身）的有序面包屑路径。
 */
export function getCodeGroupBreadcrumb(
  index: CodeGroupIndex,
  groupId: string | null
): CodeGroupTreeNode[] {
  if (!groupId) return []
  const trail: CodeGroupTreeNode[] = []
  const guard = new Set<string>()
  let cursor: string | null = groupId
  while (cursor && !guard.has(cursor)) {
    guard.add(cursor)
    const node = index.byId.get(cursor)
    if (!node) break
    trail.unshift(node)
    cursor = index.parentMap.get(cursor) ?? null
  }
  return trail
}

/**
 * 计算聚焦下钻视图下当前应展示的列表项：
 * - 无搜索词：返回 drillParentId 对应的直接子组（null 时返回顶层代码组）
 * - 有搜索词：按树序全局平坦检索所有层级，名称前缀命中优先
 */
export function resolveVisibleDrillItems(
  index: CodeGroupIndex,
  drillParentId: string | null,
  searchQuery: string
): CodeGroupTreeNode[] {
  const kw = searchQuery.trim().toLowerCase()
  if (!kw) {
    if (!drillParentId) return index.roots
    const parent = index.byId.get(drillParentId)
    return parent ? parent.children : index.roots
  }

  const hits: Array<{ node: CodeGroupTreeNode; score: number }> = []
  const walk = (nodes: CodeGroupTreeNode[]) => {
    for (const n of nodes) {
      const g = n.group
      const nameLower = g.name.toLowerCase()
      const pathLower = n.relativePath.toLowerCase()
      const displayLower = g.displayPath.toLowerCase()
      let score = 0
      if (nameLower === kw) score = 4
      else if (nameLower.startsWith(kw)) score = 3
      else if (nameLower.includes(kw)) score = 2
      else if (pathLower.includes(kw) || displayLower.includes(kw)) score = 1

      if (score > 0) {
        hits.push({ node: n, score })
      }
      if (n.children.length > 0) {
        walk(n.children)
      }
    }
  }
  walk(index.roots)

  hits.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score
    return a.node.group.displayPath.localeCompare(b.node.group.displayPath, 'zh-CN')
  })
  return hits.map((h) => h.node)
}

export function readPinnedCodeGroupIds(orgId: string, storage?: Pick<Storage, 'getItem'> | null): string[] {
  const store = storage ?? (typeof window !== 'undefined' ? window.localStorage : null)
  if (!store) return []
  const key = `pm_code_group_pinned_ids:${orgId || 'default'}`
  try {
    const raw = store.getItem(key)
    if (!raw) return []
    const parsed = JSON.parse(raw)
    if (!Array.isArray(parsed)) return []
    return Array.from(new Set(parsed.filter((v): v is string => typeof v === 'string' && v.trim().length > 0)))
  } catch {
    return []
  }
}

export function writePinnedCodeGroupIds(
  orgId: string,
  ids: string[],
  storage?: Pick<Storage, 'setItem'> | null
): void {
  const store = storage ?? (typeof window !== 'undefined' ? window.localStorage : null)
  if (!store) return
  const key = `pm_code_group_pinned_ids:${orgId || 'default'}`
  try {
    store.setItem(key, JSON.stringify(Array.from(new Set(ids))))
  } catch {
    // ignore storage quota errors
  }
}

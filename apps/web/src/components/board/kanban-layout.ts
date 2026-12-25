import {
  getStatusMeta,
  isWorkItemOverdue,
  KANBAN_STATUS_ORDER,
  normalizeDateOnlyInput,
  type EnumMeta,
  type ProjectDTO,
  type WorkItemDTO,
  type WorkItemPriority,
  type WorkItemStatus
} from '@proj-manager/shared'

export type KanbanGroupMode = 'project' | 'swimlane' | 'none'
export type KanbanSortMode = 'urgency' | 'module' | 'default'

export interface KanbanProjectGroup {
  key: string
  status: WorkItemStatus
  projectId: number
  projectName: string
  projectColor: string
  overdueCount: number
  items: WorkItemDTO[]
}

export interface KanbanColumnModel {
  status: WorkItemStatus
  meta: EnumMeta<WorkItemStatus>
  totalCount: number
  flatItems: WorkItemDTO[]
  projectGroups: KanbanProjectGroup[]
}

export interface KanbanSwimlane {
  key: string
  projectId: number
  projectName: string
  projectColor: string
  total: number
  released: number
  pendingRelease: number
  inProgress: number
  notStarted: number
  overdueCount: number
  rate: number
  columns: Record<WorkItemStatus, WorkItemDTO[]>
}

const PRIORITY_RANK: Record<WorkItemPriority, number> = {
  P0: 0,
  P1: 1,
  P2: 2
}

/**
 * 看板仅展示 5 个核心执行状态列；迭代内若存在异常状态 UNSCHEDULED，统一兜底归入 NOT_STARTED 列，
 * 确保看板总卡片数与顶部状态脉冲条一致。
 */
export function resolveKanbanColumnStatus(status: WorkItemStatus): WorkItemStatus {
  return status === 'UNSCHEDULED' ? 'NOT_STARTED' : status
}

export function buildProjectOrderMap(projects: ReadonlyArray<Pick<ProjectDTO, 'id'>>): Map<number, number> {
  const map = new Map<number, number>()
  projects.forEach((project, idx) => {
    map.set(project.id, idx)
  })
  return map
}

function getProjectRank(projectId: number, orderMap: Map<number, number>): number {
  return orderMap.get(projectId) ?? Number.MAX_SAFE_INTEGER
}

export function compareProjectsByOrder(
  aProjectId: number,
  bProjectId: number,
  orderMap: Map<number, number>
): number {
  const rankDiff = getProjectRank(aProjectId, orderMap) - getProjectRank(bProjectId, orderMap)
  if (rankDiff !== 0) return rankDiff
  return aProjectId - bProjectId
}

function compareModuleName(aModule?: string | null, bModule?: string | null): number {
  const ma = (aModule || '').trim()
  const mb = (bModule || '').trim()
  if (ma && !mb) return -1
  if (!ma && mb) return 1
  if (ma !== mb) return ma.localeCompare(mb, 'zh-CN')
  return 0
}

function comparePriority(a: WorkItemPriority, b: WorkItemPriority): number {
  return (PRIORITY_RANK[a] ?? 9) - (PRIORITY_RANK[b] ?? 9)
}

function compareDueDateAsc(aDue?: string | null, bDue?: string | null): number {
  const da = normalizeDateOnlyInput(aDue)
  const db = normalizeDateOnlyInput(bDue)
  if (da && !db) return -1
  if (!da && db) return 1
  if (da && db && da !== db) return da < db ? -1 : 1
  return 0
}

function compareDefaultOrder(a: WorkItemDTO, b: WorkItemDTO): number {
  if (a.sortOrder !== b.sortOrder) return a.sortOrder - b.sortOrder
  return a.id - b.id
}

export function compareKanbanItems(
  a: WorkItemDTO,
  b: WorkItemDTO,
  sortMode: KanbanSortMode,
  columnStatus: WorkItemStatus,
  todayStr?: string
): number {
  if (sortMode === 'default') {
    return compareDefaultOrder(a, b)
  }

  if (sortMode === 'module') {
    const modDiff = compareModuleName(a.moduleName, b.moduleName)
    if (modDiff !== 0) return modDiff
    const prioDiff = comparePriority(a.priority, b.priority)
    if (prioDiff !== 0) return prioDiff
    return compareDefaultOrder(a, b)
  }

  // sortMode === 'urgency'
  if (columnStatus === 'RELEASED') {
    // 已上线列不再按逾期排序，改为按模块与原顺序保持稳定整洁
    const modDiff = compareModuleName(a.moduleName, b.moduleName)
    if (modDiff !== 0) return modDiff
    return compareDefaultOrder(a, b)
  }

  const aOverdue = isWorkItemOverdue({ dueDate: a.dueDate, status: columnStatus }, todayStr) ? 0 : 1
  const bOverdue = isWorkItemOverdue({ dueDate: b.dueDate, status: columnStatus }, todayStr) ? 0 : 1
  if (aOverdue !== bOverdue) return aOverdue - bOverdue

  const prioDiff = comparePriority(a.priority, b.priority)
  if (prioDiff !== 0) return prioDiff

  const dueDiff = compareDueDateAsc(a.dueDate, b.dueDate)
  if (dueDiff !== 0) return dueDiff

  const aCarry = a.carryOverCount > 0 ? 0 : 1
  const bCarry = b.carryOverCount > 0 ? 0 : 1
  if (aCarry !== bCarry) return aCarry - bCarry

  return compareDefaultOrder(a, b)
}

export interface BuildKanbanOptions {
  projects?: ReadonlyArray<Pick<ProjectDTO, 'id' | 'name' | 'color'>>
  sortMode: KanbanSortMode
  getEffectiveStatus?: (item: WorkItemDTO) => WorkItemStatus
  todayStr?: string
}

function getEffectiveColumnStatus(
  item: WorkItemDTO,
  getEffectiveStatus?: (item: WorkItemDTO) => WorkItemStatus
): WorkItemStatus {
  const raw = getEffectiveStatus ? getEffectiveStatus(item) : item.status
  return resolveKanbanColumnStatus(raw)
}

export function buildKanbanColumns(
  items: ReadonlyArray<WorkItemDTO>,
  options: BuildKanbanOptions
): KanbanColumnModel[] {
  const orderMap = buildProjectOrderMap(options.projects ?? [])
  const buckets = new Map<WorkItemStatus, WorkItemDTO[]>()
  for (const status of KANBAN_STATUS_ORDER) {
    buckets.set(status, [])
  }

  for (const item of items) {
    const colStatus = getEffectiveColumnStatus(item, options.getEffectiveStatus)
    const bucket = buckets.get(colStatus)
    if (bucket) bucket.push(item)
  }

  return KANBAN_STATUS_ORDER.map((status) => {
    const colItems = buckets.get(status) ?? []

    // 平铺视图排序：default 模式保留全局项目顺序 + sortOrder；其他模式按选中规则排序
    const flatItems = [...colItems].sort((a, b) => {
      if (options.sortMode === 'default') {
        const projDiff = compareProjectsByOrder(a.projectId, b.projectId, orderMap)
        if (projDiff !== 0) return projDiff
        return compareDefaultOrder(a, b)
      }
      const primary = compareKanbanItems(a, b, options.sortMode, status, options.todayStr)
      if (primary !== 0) return primary
      return compareProjectsByOrder(a.projectId, b.projectId, orderMap)
    })

    // 列内按项目分组
    const groupMap = new Map<number, KanbanProjectGroup>()
    for (const item of colItems) {
      let group = groupMap.get(item.projectId)
      if (!group) {
        group = {
          key: `${status}-p-${item.projectId}`,
          status,
          projectId: item.projectId,
          projectName: item.project?.name || '未分类项目',
          projectColor: item.project?.color || '#2563eb',
          overdueCount: 0,
          items: []
        }
        groupMap.set(item.projectId, group)
      }
      group.items.push(item)
      if (isWorkItemOverdue({ dueDate: item.dueDate, status }, options.todayStr)) {
        group.overdueCount++
      }
    }

    const projectGroups = Array.from(groupMap.values())
      .sort((a, b) => compareProjectsByOrder(a.projectId, b.projectId, orderMap))
      .map((group) => ({
        ...group,
        items: [...group.items].sort((a, b) =>
          compareKanbanItems(a, b, options.sortMode, status, options.todayStr)
        )
      }))

    return {
      status,
      meta: getStatusMeta(status),
      totalCount: colItems.length,
      flatItems,
      projectGroups
    }
  })
}

export function buildKanbanSwimlanes(
  items: ReadonlyArray<WorkItemDTO>,
  options: BuildKanbanOptions
): KanbanSwimlane[] {
  const orderMap = buildProjectOrderMap(options.projects ?? [])
  const laneMap = new Map<number, KanbanSwimlane>()

  for (const item of items) {
    const colStatus = getEffectiveColumnStatus(item, options.getEffectiveStatus)
    let lane = laneMap.get(item.projectId)
    if (!lane) {
      lane = {
        key: `lane-p-${item.projectId}`,
        projectId: item.projectId,
        projectName: item.project?.name || '未分类项目',
        projectColor: item.project?.color || '#2563eb',
        total: 0,
        released: 0,
        pendingRelease: 0,
        inProgress: 0,
        notStarted: 0,
        overdueCount: 0,
        rate: 0,
        columns: {
          UNSCHEDULED: [],
          NOT_STARTED: [],
          IN_PROGRESS: [],
          INTEGRATING: [],
          PENDING_RELEASE: [],
          RELEASED: []
        }
      }
      laneMap.set(item.projectId, lane)
    }

    lane.columns[colStatus].push(item)
    lane.total++
    if (colStatus === 'RELEASED') {
      lane.released++
    } else if (colStatus === 'PENDING_RELEASE') {
      lane.pendingRelease++
    } else if (colStatus === 'IN_PROGRESS' || colStatus === 'INTEGRATING') {
      lane.inProgress++
    } else {
      lane.notStarted++
    }

    if (isWorkItemOverdue({ dueDate: item.dueDate, status: colStatus }, options.todayStr)) {
      lane.overdueCount++
    }
  }

  return Array.from(laneMap.values())
    .sort((a, b) => compareProjectsByOrder(a.projectId, b.projectId, orderMap))
    .map((lane) => {
      const sortedColumns = { ...lane.columns }
      for (const status of KANBAN_STATUS_ORDER) {
        sortedColumns[status] = [...lane.columns[status]].sort((a, b) =>
          compareKanbanItems(a, b, options.sortMode, status, options.todayStr)
        )
      }
      return {
        ...lane,
        rate: lane.total > 0 ? Math.round((lane.released / lane.total) * 100) : 0,
        columns: sortedColumns
      }
    })
}

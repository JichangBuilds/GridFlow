<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue'
import dayjs from 'dayjs'
import { ElMessage } from 'element-plus'
import {
  ArrowDown,
  ArrowLeft,
  Check,
  Collection,
  CopyDocument,
  Expand,
  Fold,
  Folder,
  FolderAdd,
  FolderOpened,
  Key,
  Link,
  Plus,
  Refresh,
  Search,
  StarFilled,
  View
} from '@element-plus/icons-vue'
import type {
  YunxiaoBranchDTO,
  YunxiaoChangeRequestDTO,
  YunxiaoCodeGroupDTO,
  YunxiaoCommitDTO,
  YunxiaoEnterpriseConfigDTO,
  YunxiaoRepoDTO
} from '@proj-manager/shared'
import { yunxiaoApi } from '@/api'
import { copyText as writeClipboardText } from '@/utils/clipboard'
import {
  CODEUP_PATH_REGEX,
  extractRepoNameFromGitUrl,
  suggestCodeupPath
} from '@/utils/codeup-slug'
import {
  buildCodeGroupIndex,
  getCodeGroupBreadcrumb,
  getCodeGroupRelativePath,
  isRealCodeGroup,
  readPinnedCodeGroupIds,
  resolveVisibleDrillItems,
  writePinnedCodeGroupIds,
  type CodeGroupTreeNode
} from '@/utils/code-group-nav'
import { useAuthStore } from '@/stores/auth'
import { useCodeReposSync } from '@/composables/useCodeReposSync'
import YunxiaoBindDialog from '@/components/yunxiao/YunxiaoBindDialog.vue'
import YunxiaoUnboundState from '@/components/yunxiao/YunxiaoUnboundState.vue'
import CodeGroupTree from '@/components/yunxiao/CodeGroupTree.vue'
import YunxiaoSyncStatusBar from '@/components/yunxiao/YunxiaoSyncStatusBar.vue'
import AppDrawer from '@/components/common/AppDrawer.vue'

const RAIL_WIDTH_KEY = 'pm_code_group_rail_width'
const DEFAULT_RAIL_WIDTH = 296
const MIN_RAIL_WIDTH = 244
const MAX_RAIL_WIDTH = 440

const GITIGNORE_PRESETS = [
  'Java',
  'Node',
  'Python',
  'Go',
  'Android',
  'Swift',
  'Objective-C',
  'C++',
  'Rust',
  'PHP',
  'Ruby'
] as const

const auth = useAuthStore()

const enterpriseConfig = ref<YunxiaoEnterpriseConfigDTO | null>(null)
const bindDialogVisible = ref(false)
const bound = computed(() => Boolean(auth.user?.yunxiaoBinding))
const currentUserId = computed(() => auth.user?.id ?? null)
const canManageRepo = computed(() => auth.can('devops:repo:manage'))

// Code Groups Sidebar (resizable)
const groupPanelOpen = ref(true)
const railWidth = ref<number>(readInitialRailWidth())
const isResizingRail = ref(false)
const railScrollRef = ref<HTMLElement | null>(null)

function readInitialRailWidth(): number {
  if (typeof window === 'undefined') return DEFAULT_RAIL_WIDTH
  const raw = Number(window.localStorage.getItem(RAIL_WIDTH_KEY))
  if (Number.isFinite(raw) && raw >= MIN_RAIL_WIDTH && raw <= MAX_RAIL_WIDTH) {
    return raw
  }
  return DEFAULT_RAIL_WIDTH
}

let resizeStartX = 0
let resizeStartWidth = DEFAULT_RAIL_WIDTH

function handleResizeMouseMove(e: MouseEvent) {
  if (!isResizingRail.value) return
  const next = Math.min(
    MAX_RAIL_WIDTH,
    Math.max(MIN_RAIL_WIDTH, resizeStartWidth + (e.clientX - resizeStartX))
  )
  railWidth.value = Math.round(next)
}

function stopRailResize() {
  if (!isResizingRail.value) return
  isResizingRail.value = false
  window.removeEventListener('mousemove', handleResizeMouseMove)
  window.removeEventListener('mouseup', stopRailResize)
  document.body.style.cursor = ''
  document.body.style.userSelect = ''
  try {
    window.localStorage.setItem(RAIL_WIDTH_KEY, String(railWidth.value))
  } catch {
    // ignore storage errors
  }
}

function startRailResize(e: MouseEvent) {
  e.preventDefault()
  isResizingRail.value = true
  resizeStartX = e.clientX
  resizeStartWidth = railWidth.value
  document.body.style.cursor = 'col-resize'
  document.body.style.userSelect = 'none'
  window.addEventListener('mousemove', handleResizeMouseMove)
  window.addEventListener('mouseup', stopRailResize)
}

function resetRailWidth() {
  railWidth.value = DEFAULT_RAIL_WIDTH
  try {
    window.localStorage.setItem(RAIL_WIDTH_KEY, String(DEFAULT_RAIL_WIDTH))
  } catch {
    // ignore
  }
}

const codeGroups = ref<YunxiaoCodeGroupDTO[]>([])
const groupSearch = ref('')
const selectedGroupKey = ref<'all' | '__root__' | string>('all')
const includeSubgroups = ref(true)
const drillParentId = ref<string | null>(null)
const drillDirection = ref<'forward' | 'back' | 'none'>('none')
const currentOrgId = computed(() => auth.user?.yunxiaoBinding?.orgId || '')
const pinnedGroupIds = ref<string[]>(readPinnedCodeGroupIds(currentOrgId.value))
const allReposCount = ref<number | null>(null)
const hasRootRepos = ref(false)

watch(currentOrgId, (orgId) => {
  pinnedGroupIds.value = readPinnedCodeGroupIds(orgId)
  drillParentId.value = null
  drillDirection.value = 'none'
})

const selectedGroupObj = computed<YunxiaoCodeGroupDTO | null>(() => {
  if (selectedGroupKey.value === 'all' || selectedGroupKey.value === '__root__') return null
  return codeGroups.value.find((g) => g.id === selectedGroupKey.value) || null
})

function getGroupRelativePath(g: YunxiaoCodeGroupDTO): string {
  return getCodeGroupRelativePath(g, currentOrgId.value)
}

const fullGroupTree = computed(() => buildCodeGroupIndex(codeGroups.value, currentOrgId.value))

const hasAnyNestedGroup = computed(() => fullGroupTree.value.branchIds.length > 0)

const drillParentNode = computed<CodeGroupTreeNode | null>(() => {
  if (!drillParentId.value) return null
  return fullGroupTree.value.byId.get(drillParentId.value) ?? null
})

const drillBreadcrumb = computed<CodeGroupTreeNode[]>(() =>
  getCodeGroupBreadcrumb(fullGroupTree.value, drillParentId.value)
)

const visibleDrillItems = computed<CodeGroupTreeNode[]>(() =>
  resolveVisibleDrillItems(fullGroupTree.value, drillParentId.value, groupSearch.value)
)

const isSearchingGroups = computed(() => Boolean(groupSearch.value.trim()))

const hasDrillableInCurrentView = computed(() =>
  visibleDrillItems.value.some((n) => n.children.length > 0)
)

const pinnedGroupNodes = computed<CodeGroupTreeNode[]>(() =>
  pinnedGroupIds.value
    .map((id) => fullGroupTree.value.byId.get(id))
    .filter((n): n is CodeGroupTreeNode => Boolean(n))
)

function computeDrillDepth(id: string | null): number {
  if (!id) return 0
  return getCodeGroupBreadcrumb(fullGroupTree.value, id).length
}

function setDrillParent(nextParentId: string | null) {
  const normalized =
    nextParentId && fullGroupTree.value.byId.has(nextParentId) ? nextParentId : null
  const prevDepth = computeDrillDepth(drillParentId.value)
  const nextDepth = computeDrillDepth(normalized)
  if (nextDepth > prevDepth) drillDirection.value = 'forward'
  else if (nextDepth < prevDepth) drillDirection.value = 'back'
  else drillDirection.value = 'none'
  drillParentId.value = normalized
}

function drillIntoGroup(groupId: string) {
  const node = fullGroupTree.value.byId.get(groupId)
  if (!node) return
  if (groupSearch.value) groupSearch.value = ''
  setDrillParent(node.group.id)
  selectedGroupKey.value = node.group.id
  filters.page = 1
  loadRepos()
  nextTick(() => {
    railScrollRef.value?.scrollTo({ top: 0, behavior: 'smooth' })
  })
}

function drillUpOneLevel() {
  if (!drillParentId.value) return
  const leavingId = drillParentId.value
  const parentId = fullGroupTree.value.parentMap.get(leavingId) ?? null
  setDrillParent(parentId)
  scrollGroupIntoView(leavingId)
}

function jumpToBreadcrumb(targetParentId: string | null) {
  if (groupSearch.value) groupSearch.value = ''
  if (targetParentId === null) {
    setDrillParent(null)
    return
  }
  setDrillParent(targetParentId)
  selectedGroupKey.value = targetParentId
  filters.page = 1
  loadRepos()
  nextTick(() => {
    railScrollRef.value?.scrollTo({ top: 0, behavior: 'smooth' })
  })
}

function togglePinGroup(groupId: string) {
  const idx = pinnedGroupIds.value.indexOf(groupId)
  if (idx >= 0) {
    pinnedGroupIds.value = pinnedGroupIds.value.filter((id) => id !== groupId)
  } else {
    pinnedGroupIds.value = [...pinnedGroupIds.value, groupId]
  }
  writePinnedCodeGroupIds(currentOrgId.value, pinnedGroupIds.value)
}

function selectPinnedGroup(groupId: string) {
  const parentId = fullGroupTree.value.parentMap.get(groupId) ?? null
  if (groupSearch.value) groupSearch.value = ''
  setDrillParent(parentId)
  selectedGroupKey.value = groupId
  filters.page = 1
  loadRepos()
  scrollGroupIntoView(groupId)
}

function handleRailCreateGroup() {
  if (drillParentNode.value && isRealCodeGroup(drillParentNode.value.group)) {
    openCreateGroupDrawer(drillParentNode.value.group)
  } else {
    openCreateGroupDrawer(null)
  }
}

// Selectable real groups for creation drawers (ordered by tree hierarchy)
const selectableGroupOptions = computed<
  Array<{ id: string; label: string; displayPath: string; relPath: string; depth: number; disabled: boolean }>
>(() => {
  const out: Array<{
    id: string
    label: string
    displayPath: string
    relPath: string
    depth: number
    disabled: boolean
  }> = []
  const walk = (nodes: CodeGroupTreeNode[], depth: number) => {
    for (const n of nodes) {
      out.push({
        id: n.group.id,
        label: n.group.name,
        displayPath: n.group.displayPath,
        relPath: getGroupRelativePath(n.group),
        depth,
        disabled: !isRealCodeGroup(n.group)
      })
      walk(n.children, depth + 1)
    }
  }
  walk(fullGroupTree.value.roots, 0)
  return out
})

const filters = reactive({
  search: '',
  orderBy: 'last_activity_at',
  archivedMode: 'active' as 'active' | 'all' | 'archived',
  viewMode: 'grouped' as 'grouped' | 'flat',
  page: 1,
  perPage: 50
})

const repos = ref<YunxiaoRepoDTO[]>([])
const total = ref(0)
const collapsedRepoGroups = reactive<Record<string, boolean>>({})

const {
  loadingGroups,
  loadingRepos: loading,
  loadError,
  backgroundSyncing,
  syncedAt,
  fromCache,
  updatedNotice,
  invalidateCodeupFrontendCache,
  loadCodeGroups,
  loadRepos,
  refreshAll
} = useCodeReposSync({
  bound,
  userId: currentUserId,
  orgId: currentOrgId,
  onGroupsLoaded: (items) => {
    codeGroups.value = items
    if (drillParentId.value && !fullGroupTree.value.byId.has(drillParentId.value)) {
      drillParentId.value = null
      drillDirection.value = 'none'
    }
  },
  onReposLoaded: (payload) => {
    repos.value = payload.items
    total.value = payload.total
    if (selectedGroupKey.value === 'all' && !filters.search.trim() && filters.archivedMode === 'active') {
      allReposCount.value = payload.total
      if (payload.items.some((r) => !r.groupPath)) {
        hasRootRepos.value = true
      }
    }
  },
  getReposParams: () => {
    const archived =
      filters.archivedMode === 'active'
        ? false
        : filters.archivedMode === 'archived'
          ? true
          : undefined

    let groupId: string | undefined
    let groupPath: string | undefined
    if (selectedGroupKey.value === '__root__') {
      groupId = '__root__'
    } else if (selectedGroupObj.value) {
      if (isRealCodeGroup(selectedGroupObj.value)) {
        groupId = selectedGroupObj.value.id
      }
      groupPath = getGroupRelativePath(selectedGroupObj.value)
    }

    return {
      groupId,
      groupPath,
      includeSubgroups: includeSubgroups.value,
      search: filters.search.trim() || undefined,
      archived,
      orderBy: filters.orderBy,
      sort: filters.orderBy === 'name' || filters.orderBy === 'path' ? 'asc' : 'desc',
      page: filters.page,
      perPage: filters.perPage
    }
  }
})

const groupedRepos = computed(() => {
  const map = new Map<
    string,
    {
      groupKey: string
      groupName: string
      groupPath: string
      namespaceId: string | null
      items: YunxiaoRepoDTO[]
    }
  >()

  for (const repo of repos.value) {
    const key = repo.groupPath || '__root__'
    const existing = map.get(key)
    if (existing) {
      existing.items.push(repo)
    } else {
      map.set(key, {
        groupKey: key,
        groupName: repo.groupName || '未分组',
        groupPath: repo.groupPath,
        namespaceId: repo.namespaceId,
        items: [repo]
      })
    }
  }

  return Array.from(map.values()).sort((a, b) => {
    if (a.groupKey === '__root__') return 1
    if (b.groupKey === '__root__') return -1
    return a.groupName.localeCompare(b.groupName, 'zh-CN')
  })
})

// ==================== Create Code Group Drawer ====================
const createGroupVisible = ref(false)
const creatingGroup = ref(false)
const groupPathManuallyEdited = ref(false)
const createGroupForm = reactive({
  parentId: '',
  name: '',
  path: '',
  visibility: 'private' as 'private' | 'internal',
  description: ''
})

const createGroupPreviewPath = computed(() => {
  const orgId = auth.user?.yunxiaoBinding?.orgId || '<orgId>'
  const parent = selectableGroupOptions.value.find((g) => g.id === createGroupForm.parentId)
  const slug = createGroupForm.path.trim() || '<path>'
  return parent ? `${orgId}/${parent.relPath}/${slug}` : `${orgId}/${slug}`
})

const createGroupPathError = computed(() => {
  const p = createGroupForm.path.trim()
  if (!p) return ''
  return CODEUP_PATH_REGEX.test(p)
    ? ''
    : '路径须以字母或数字开头，仅含字母、数字、点号、中划线或下划线'
})

function openCreateGroupDrawer(parentGroup?: YunxiaoCodeGroupDTO | null) {
  groupPathManuallyEdited.value = false
  if (parentGroup === null) {
    createGroupForm.parentId = ''
  } else if (parentGroup && isRealCodeGroup(parentGroup)) {
    createGroupForm.parentId = parentGroup.id
  } else if (selectedGroupObj.value && isRealCodeGroup(selectedGroupObj.value)) {
    createGroupForm.parentId = selectedGroupObj.value.id
  } else if (drillParentNode.value && isRealCodeGroup(drillParentNode.value.group)) {
    createGroupForm.parentId = drillParentNode.value.group.id
  } else {
    createGroupForm.parentId = ''
  }
  createGroupForm.name = ''
  createGroupForm.path = ''
  createGroupForm.visibility = 'private'
  createGroupForm.description = ''
  createGroupVisible.value = true
}

function handleGroupNameInput(val: string) {
  if (!groupPathManuallyEdited.value) {
    createGroupForm.path = suggestCodeupPath(val)
  }
}

function handleGroupPathInput() {
  groupPathManuallyEdited.value = true
}

function resetGroupPathSuggestion() {
  groupPathManuallyEdited.value = false
  createGroupForm.path = suggestCodeupPath(createGroupForm.name)
}

async function handleSubmitCreateGroup() {
  const name = createGroupForm.name.trim()
  const path = createGroupForm.path.trim()
  if (!name) {
    ElMessage.warning('请输入代码组名称')
    return
  }
  if (!path || !CODEUP_PATH_REGEX.test(path)) {
    ElMessage.warning('请填写合法的代码组路径（字母或数字开头，仅含字母/数字/._-）')
    return
  }

  creatingGroup.value = true
  try {
    const created = await yunxiaoApi.createCodeGroup({
      name,
      path,
      parentId: createGroupForm.parentId || null,
      visibility: createGroupForm.visibility,
      description: createGroupForm.description.trim() || null
    })
    createGroupVisible.value = false
    ElMessage.success(`代码组「${created.name}」创建成功`)
    invalidateCodeupFrontendCache()
    await loadCodeGroups({ forceRefresh: true })
    const matched =
      codeGroups.value.find((g) => g.id === created.id) ||
      codeGroups.value.find((g) => g.pathWithNamespace === created.pathWithNamespace)
    if (matched) {
      const parentId = fullGroupTree.value.parentMap.get(matched.id) ?? null
      setDrillParent(parentId)
      selectedGroupKey.value = matched.id
      filters.page = 1
      await loadRepos({ forceRefresh: true })
      scrollGroupIntoView(matched.id)
    } else if (createGroupForm.parentId) {
      setDrillParent(createGroupForm.parentId)
    }
  } finally {
    creatingGroup.value = false
  }
}

// ==================== Create Repository Drawer ====================
const createRepoVisible = ref(false)
const creatingRepo = ref(false)
const repoPathManuallyEdited = ref(false)
const createRepoForm = reactive({
  mode: 'new' as 'new' | 'import',
  namespaceId: '',
  name: '',
  path: '',
  visibility: 'private' as 'private' | 'internal',
  description: '',
  readmeType: 'EMPTY' as '' | 'EMPTY' | 'USER_GUIDE',
  gitignoreType: '',
  importUrl: '',
  importAccount: '',
  importToken: ''
})

const createRepoPreviewUrl = computed(() => {
  const orgId = auth.user?.yunxiaoBinding?.orgId || '<orgId>'
  const grp = selectableGroupOptions.value.find((g) => g.id === createRepoForm.namespaceId)
  const slug = createRepoForm.path.trim() || '<repo-path>'
  const pathPart = grp ? `${orgId}/${grp.relPath}/${slug}` : `${orgId}/${slug}`
  return `https://codeup.aliyun.com/${pathPart}.git`
})

const createRepoPathError = computed(() => {
  const p = createRepoForm.path.trim()
  if (!p) return ''
  return CODEUP_PATH_REGEX.test(p)
    ? ''
    : '路径须以字母或数字开头，仅含字母、数字、点号、中划线或下划线'
})

function openCreateRepoDrawer(targetGroup?: YunxiaoCodeGroupDTO | null) {
  repoPathManuallyEdited.value = false
  createRepoForm.mode = 'new'
  createRepoForm.namespaceId =
    targetGroup && isRealCodeGroup(targetGroup)
      ? targetGroup.id
      : selectedGroupObj.value && isRealCodeGroup(selectedGroupObj.value)
        ? selectedGroupObj.value.id
        : ''
  createRepoForm.name = ''
  createRepoForm.path = ''
  createRepoForm.visibility = 'private'
  createRepoForm.description = ''
  createRepoForm.readmeType = 'EMPTY'
  createRepoForm.gitignoreType = ''
  createRepoForm.importUrl = ''
  createRepoForm.importAccount = ''
  createRepoForm.importToken = ''
  createRepoVisible.value = true
}

function openCreateRepoInGroupKey(namespaceId: string | null) {
  const grp = namespaceId ? codeGroups.value.find((g) => g.id === namespaceId) || null : null
  openCreateRepoDrawer(grp)
}

function handleRepoNameInput(val: string) {
  if (!repoPathManuallyEdited.value) {
    createRepoForm.path = suggestCodeupPath(val)
  }
}

function handleRepoPathInput() {
  repoPathManuallyEdited.value = true
}

function resetRepoPathSuggestion() {
  repoPathManuallyEdited.value = false
  createRepoForm.path = suggestCodeupPath(createRepoForm.name)
}

function handleImportUrlInput(val: string) {
  if (!createRepoForm.name.trim()) {
    const extracted = extractRepoNameFromGitUrl(val)
    if (extracted) {
      createRepoForm.name = extracted
      if (!repoPathManuallyEdited.value) {
        createRepoForm.path = suggestCodeupPath(extracted)
      }
    }
  }
}

async function handleSubmitCreateRepo() {
  const name = createRepoForm.name.trim()
  const path = createRepoForm.path.trim()
  if (!name) {
    ElMessage.warning('请输入代码库名称')
    return
  }
  if (!path || !CODEUP_PATH_REGEX.test(path)) {
    ElMessage.warning('请填写合法的代码库路径（字母或数字开头，仅含字母/数字/._-）')
    return
  }
  if (createRepoForm.mode === 'import') {
    const url = createRepoForm.importUrl.trim()
    if (!url || (!url.startsWith('https://') && !url.startsWith('http://'))) {
      ElMessage.warning('请输入以 http:// 或 https:// 开头的源 Git 仓库地址')
      return
    }
  }

  creatingRepo.value = true
  try {
    const isImport = createRepoForm.mode === 'import'
    const created = await yunxiaoApi.createRepo({
      name,
      path,
      namespaceId: createRepoForm.namespaceId || null,
      visibility: createRepoForm.visibility,
      description: createRepoForm.description.trim() || null,
      readmeType: !isImport && createRepoForm.readmeType ? createRepoForm.readmeType : null,
      gitignoreType: !isImport && createRepoForm.gitignoreType.trim() ? createRepoForm.gitignoreType.trim() : null,
      importUrl: isImport ? createRepoForm.importUrl.trim() : null,
      importAccount: isImport && createRepoForm.importAccount.trim() ? createRepoForm.importAccount.trim() : null,
      importToken: isImport && createRepoForm.importToken.trim() ? createRepoForm.importToken.trim() : null
    })
    createRepoVisible.value = false
    ElMessage.success(
      isImport ? `代码库「${created.name}」已创建并开始导入` : `代码库「${created.name}」创建成功`
    )

    if (createRepoForm.namespaceId) {
      selectedGroupKey.value = createRepoForm.namespaceId
    }
    filters.page = 1
    invalidateCodeupFrontendCache()
    await Promise.all([loadCodeGroups({ forceRefresh: true }), loadRepos({ forceRefresh: true })])
    if (createRepoForm.namespaceId) {
      const parentId = fullGroupTree.value.parentMap.get(createRepoForm.namespaceId) ?? null
      setDrillParent(parentId)
      scrollGroupIntoView(createRepoForm.namespaceId)
    }
  } finally {
    creatingRepo.value = false
  }
}

// ==================== Detail Drawer ====================
const drawerVisible = ref(false)
const activeRepo = ref<YunxiaoRepoDTO | null>(null)
const detailTab = ref<'branches' | 'commits' | 'mrs'>('branches')

const branches = ref<YunxiaoBranchDTO[]>([])
const loadingBranches = ref(false)
const branchSearch = ref('')

const commits = ref<YunxiaoCommitDTO[]>([])
const loadingCommits = ref(false)
const selectedBranch = ref('')

const mrs = ref<YunxiaoChangeRequestDTO[]>([])
const loadingMrs = ref(false)
const mrState = ref<'all' | 'opened' | 'merged' | 'closed'>('all')

let searchTimer: number | null = null

async function loadConfig() {
  try {
    const res = await yunxiaoApi.getConfig()
    enterpriseConfig.value = res.config
  } catch {
    // ignore
  }
}

function scrollGroupIntoView(groupId: string) {
  const tryScroll = (): boolean => {
    const container = railScrollRef.value
    if (!container) return false
    const target = container.querySelector(`[data-group-id="${CSS.escape(groupId)}"]`) as HTMLElement | null
    if (!target) return false
    target.scrollIntoView({ block: 'nearest', behavior: 'smooth' })
    return true
  }
  nextTick(() => {
    if (!tryScroll()) {
      window.setTimeout(() => {
        tryScroll()
      }, 200)
    }
  })
}

function selectGroup(key: 'all' | '__root__' | string) {
  selectedGroupKey.value = key
  if (key === 'all' || key === '__root__') {
    setDrillParent(null)
  } else if (isSearchingGroups.value) {
    // 同步当前所在父层，清除搜索词后自然落位到选中组所在层级
    const parentId = fullGroupTree.value.parentMap.get(key) ?? null
    setDrillParent(parentId)
  }
  filters.page = 1
  loadRepos()
}

function selectGroupFromRepo(repo: YunxiaoRepoDTO) {
  if (!repo.groupPath) {
    hasRootRepos.value = true
    selectGroup('__root__')
    return
  }
  const matched =
    codeGroups.value.find((g) => repo.namespaceId && g.id === repo.namespaceId) ||
    codeGroups.value.find((g) => getGroupRelativePath(g) === repo.groupPath)
  if (matched) {
    groupSearch.value = ''
    const parentId = fullGroupTree.value.parentMap.get(matched.id) ?? null
    setDrillParent(parentId)
    selectGroup(matched.id)
    scrollGroupIntoView(matched.id)
  }
}

function handleCopyGroupPath(group: YunxiaoCodeGroupDTO) {
  void copyText(getGroupRelativePath(group) || group.pathWithNamespace, '代码组路径')
}

function toggleRepoGroupCollapse(groupKey: string) {
  collapsedRepoGroups[groupKey] = !collapsedRepoGroups[groupKey]
}

function handleSearchInput() {
  if (searchTimer) window.clearTimeout(searchTimer)
  searchTimer = window.setTimeout(() => {
    filters.page = 1
    loadRepos()
  }, 300)
}

function handleFilterChange() {
  filters.page = 1
  loadRepos()
}

function handlePageChange(page: number) {
  filters.page = page
  loadRepos()
}

function visibilityLabel(visibility: string | null | undefined) {
  const v = (visibility || '').toLowerCase()
  if (v === 'private') return '私有'
  if (v === 'internal') return '内部'
  if (v === 'public') return '公开'
  return visibility || '私有'
}

const showGroupedHeaders = computed(
  () => selectedGroupKey.value === 'all' || groupedRepos.value.length > 1
)

const CLONE_PROTO_KEY = 'pm_code_clone_protocol'
const cloneProtocol = ref<'https' | 'ssh'>(
  typeof window !== 'undefined' && window.localStorage.getItem(CLONE_PROTO_KEY) === 'ssh'
    ? 'ssh'
    : 'https'
)
const copiedFeedbackKey = ref('')
let copiedFeedbackTimer: number | null = null

function setCloneProtocol(proto: 'https' | 'ssh') {
  cloneProtocol.value = proto
  try {
    window.localStorage.setItem(CLONE_PROTO_KEY, proto)
  } catch {
    // ignore storage errors
  }
}

function resolveCloneProtocol(repo: YunxiaoRepoDTO): 'https' | 'ssh' {
  if (cloneProtocol.value === 'ssh' && repo.sshUrlToRepo) return 'ssh'
  if (repo.httpUrlToRepo) return 'https'
  if (repo.sshUrlToRepo) return 'ssh'
  return 'https'
}

function activeCloneUrl(repo: YunxiaoRepoDTO): string {
  return resolveCloneProtocol(repo) === 'ssh' ? repo.sshUrlToRepo || '' : repo.httpUrlToRepo || ''
}

async function copyText(text: string | null | undefined, label: string, feedbackKey?: string) {
  if (!text) return
  try {
    await writeClipboardText(text)
    if (feedbackKey) {
      copiedFeedbackKey.value = feedbackKey
      if (copiedFeedbackTimer) window.clearTimeout(copiedFeedbackTimer)
      copiedFeedbackTimer = window.setTimeout(() => {
        if (copiedFeedbackKey.value === feedbackKey) copiedFeedbackKey.value = ''
      }, 1500)
    }
    ElMessage.success(`已复制${label}`)
  } catch {
    ElMessage.warning('复制失败，请手动复制')
  }
}

async function openRepoDetail(repo: YunxiaoRepoDTO) {
  activeRepo.value = repo
  detailTab.value = 'branches'
  branchSearch.value = ''
  selectedBranch.value = repo.defaultBranch || ''
  mrState.value = 'all'
  branches.value = []
  commits.value = []
  mrs.value = []
  drawerVisible.value = true
  await loadBranches()
}

async function loadBranches() {
  if (!activeRepo.value) return
  loadingBranches.value = true
  try {
    branches.value = await yunxiaoApi.listBranches(activeRepo.value.id, {
      search: branchSearch.value.trim() || undefined,
      perPage: 100
    })
    if (!selectedBranch.value && branches.value.length > 0) {
      const def = branches.value.find((b) => b.defaultBranch) || branches.value[0]
      selectedBranch.value = def.name
    }
  } finally {
    loadingBranches.value = false
  }
}

async function loadCommits() {
  if (!activeRepo.value) return
  loadingCommits.value = true
  try {
    commits.value = await yunxiaoApi.listCommits(activeRepo.value.id, {
      refName: selectedBranch.value || undefined,
      perPage: 30
    })
  } finally {
    loadingCommits.value = false
  }
}

async function loadMrs() {
  if (!activeRepo.value) return
  loadingMrs.value = true
  try {
    mrs.value = await yunxiaoApi.listChangeRequests(activeRepo.value.id, {
      state: mrState.value,
      perPage: 20
    })
  } finally {
    loadingMrs.value = false
  }
}

function jumpToBranchCommits(branchName: string) {
  selectedBranch.value = branchName
  if (detailTab.value === 'commits') {
    loadCommits()
  } else {
    detailTab.value = 'commits'
  }
}

watch(detailTab, (tab) => {
  if (!activeRepo.value) return
  if (tab === 'branches' && branches.value.length === 0) {
    loadBranches()
  } else if (tab === 'commits') {
    loadCommits()
  } else if (tab === 'mrs') {
    loadMrs()
  }
})

async function handleBoundSaved() {
  invalidateCodeupFrontendCache()
  await auth.fetchMe()
  selectedGroupKey.value = 'all'
  drillParentId.value = null
  drillDirection.value = 'none'
  filters.page = 1
  await refreshAll(true)
}

function formatTime(val: string | null | undefined) {
  if (!val) return '-'
  return dayjs(val).format('YYYY-MM-DD HH:mm')
}

function mrStateMeta(state: string) {
  const s = state.toLowerCase()
  if (s === 'opened' || s === 'open' || s === 'reopened') return { label: '开启中', type: 'primary' as const }
  if (s === 'merged') return { label: '已合并', type: 'success' as const }
  if (s === 'closed') return { label: '已关闭', type: 'info' as const }
  return { label: state, type: 'info' as const }
}

onMounted(async () => {
  await loadConfig()
  if (bound.value) {
    await refreshAll(false)
  }
})

onBeforeUnmount(() => {
  stopRailResize()
  if (searchTimer) {
    window.clearTimeout(searchTimer)
    searchTimer = null
  }
  if (copiedFeedbackTimer) {
    window.clearTimeout(copiedFeedbackTimer)
    copiedFeedbackTimer = null
  }
})
</script>

<template>
  <div class="yunxiao-page">
    <header class="page-header">
      <div>
        <div class="flex items-center gap-2.5">
          <h1 class="page-title">代码管理</h1>
          <el-tag v-if="bound" size="small" type="success" effect="light">
            云效 Codeup ·
            {{ auth.user?.yunxiaoBinding?.yunxiaoName || auth.user?.yunxiaoBinding?.yunxiaoUsername || '已绑定' }}
          </el-tag>
          <el-tag v-else size="small" type="info" effect="plain">未绑定云效</el-tag>
        </div>
        <p class="page-sub">
          <template v-if="bound">
            组织：{{ auth.user?.yunxiaoBinding?.orgName || '企业组织' }}
            （<span class="font-mono-code">{{ auth.user?.yunxiaoBinding?.orgId }}</span>）· 按代码组管理代码库、分支、提交与 MR
          </template>
          <template v-else>
            直连阿里云效 Codeup OpenAPI，管理团队代码组、代码库、分支、提交记录与合并请求
          </template>
        </p>
      </div>
      <div class="flex items-center gap-2 flex-wrap">
        <el-button
          v-if="bound && canManageRepo"
          :icon="FolderAdd"
          plain
          @click="openCreateGroupDrawer()"
        >
          新建代码组
        </el-button>
        <el-button
          v-if="bound && canManageRepo"
          type="primary"
          :icon="Plus"
          @click="openCreateRepoDrawer()"
        >
          新建代码库
        </el-button>
        <el-button
          v-if="bound"
          :icon="Refresh"
          :loading="loading || loadingGroups || backgroundSyncing"
          @click="refreshAll(true)"
        >
          刷新
        </el-button>
        <el-button :icon="Key" @click="bindDialogVisible = true">
          {{ bound ? '云效绑定' : '绑定云效' }}
        </el-button>
        <a
          href="https://codeup.aliyun.com/"
          target="_blank"
          rel="noopener noreferrer"
          class="el-button is-plain"
          style="text-decoration: none"
        >
          <el-icon class="mr-1"><Link /></el-icon>
          云效 Codeup
        </a>
      </div>
    </header>

    <YunxiaoUnboundState
      v-if="!bound"
      module-title="代码管理"
      description="绑定您的阿里云 RAM 子账号个人访问令牌（PAT）后，即可在本系统以您本人的云效权限按代码组管理代码库、创建代码组/代码库并查看分支、提交与合并请求。"
      :default-org-id="enterpriseConfig?.defaultOrgId"
      @open-bind="bindDialogVisible = true"
    />

    <div v-else class="workspace-split">
      <!-- Left Resizable Finder / Vercel Focus Drill-Down Rail -->
      <aside
        v-show="groupPanelOpen"
        class="group-rail"
        :style="{ width: `${railWidth}px` }"
      >
        <!-- Top Header & Actions -->
        <div class="rail-header">
          <div class="rail-header-title-wrap">
            <span class="rail-header-title">代码组</span>
            <span class="rail-header-count font-mono-code">{{ codeGroups.length }}</span>
          </div>
          <div class="rail-header-actions">
            <el-tooltip content="强制刷新代码组" placement="top" :show-after="260">
              <button
                type="button"
                class="rail-icon-btn"
                aria-label="刷新代码组"
                @click="loadCodeGroups({ forceRefresh: true })"
              >
                <el-icon :size="13" :class="{ 'is-spin': loadingGroups }"><Refresh /></el-icon>
              </button>
            </el-tooltip>

            <el-tooltip
              v-if="canManageRepo"
              :content="
                drillParentNode && isRealCodeGroup(drillParentNode.group)
                  ? `在「${drillParentNode.group.name}」下新建子组`
                  : '新建顶级代码组'
              "
              placement="top"
              :show-after="260"
            >
              <button
                type="button"
                class="rail-icon-btn is-brand"
                aria-label="新建代码组"
                @click="handleRailCreateGroup"
              >
                <el-icon :size="14"><FolderAdd /></el-icon>
              </button>
            </el-tooltip>

            <el-tooltip content="收起代码组栏" placement="right" :show-after="220">
              <button
                type="button"
                class="rail-icon-btn"
                aria-label="收起代码组栏"
                @click="groupPanelOpen = false"
              >
                <el-icon :size="15"><Fold /></el-icon>
              </button>
            </el-tooltip>
          </div>
        </div>

        <!-- Global Search Bar + Quick Scope & Pinned Chips + Drill Breadcrumb -->
        <div class="rail-top-dock">
          <div class="rail-search-box">
            <el-icon :size="13" class="rail-search-icon"><Search /></el-icon>
            <input
              v-model="groupSearch"
              type="text"
              class="rail-search-input"
              placeholder="全局搜索任意层级代码组或路径..."
              @keydown.esc="groupSearch = ''"
            />
            <span
              v-if="isSearchingGroups"
              class="rail-search-hits font-mono-code"
              title="全局命中代码组数量"
            >
              {{ visibleDrillItems.length }}
            </span>
            <button
              v-if="groupSearch"
              type="button"
              class="rail-search-clear"
              title="清除搜索"
              @click="groupSearch = ''"
            >
              ×
            </button>
          </div>

          <!-- Quick scope & user-pinned group chips -->
          <div v-if="!isSearchingGroups" class="rail-quick-chips">
            <button
              type="button"
              class="rail-chip"
              :class="{ 'is-active': selectedGroupKey === 'all' }"
              @click="selectGroup('all')"
            >
              <el-icon :size="11" class="rail-chip-ico"><Collection /></el-icon>
              <span>全部</span>
              <span v-if="allReposCount !== null" class="rail-chip-num font-mono-code">
                {{ allReposCount }}
              </span>
            </button>

            <button
              v-if="hasRootRepos || selectedGroupKey === '__root__'"
              type="button"
              class="rail-chip"
              :class="{ 'is-active': selectedGroupKey === '__root__' }"
              @click="selectGroup('__root__')"
            >
              <el-icon :size="11" class="rail-chip-ico"><Folder /></el-icon>
              <span>未分组</span>
            </button>

            <span
              v-for="pinNode in pinnedGroupNodes"
              :key="pinNode.group.id"
              class="rail-chip is-pinned-chip"
              :class="{ 'is-active': selectedGroupKey === pinNode.group.id }"
              :title="`常用置顶：${pinNode.group.displayPath}`"
              @click="selectPinnedGroup(pinNode.group.id)"
            >
              <el-icon :size="10" class="rail-chip-star"><StarFilled /></el-icon>
              <span class="rail-chip-text">{{ pinNode.group.name }}</span>
              <button
                type="button"
                class="rail-chip-unpin"
                title="取消置顶"
                aria-label="取消置顶"
                @click.stop="togglePinGroup(pinNode.group.id)"
              >
                ×
              </button>
            </span>
          </div>

          <!-- Finder Breadcrumb Bar (or Global Search Hit Caption) -->
          <div v-if="isSearchingGroups" class="rail-search-meta">
            <span>全局跨层级命中 {{ visibleDrillItems.length }} 个代码组</span>
          </div>

          <div
            v-else-if="hasAnyNestedGroup || drillParentId !== null"
            class="rail-breadcrumb-bar"
          >
            <button
              v-if="drillParentId !== null"
              type="button"
              class="rail-back-btn"
              title="返回上一级代码组"
              aria-label="返回上一级代码组"
              @click="drillUpOneLevel"
            >
              <el-icon :size="12"><ArrowLeft /></el-icon>
            </button>
            <div class="rail-breadcrumb-trail">
              <button
                type="button"
                class="rail-crumb-btn"
                :class="{ 'is-current': drillBreadcrumb.length === 0 }"
                @click="jumpToBreadcrumb(null)"
              >
                顶级目录
              </button>
              <template v-for="(crumb, idx) in drillBreadcrumb" :key="crumb.group.id">
                <span class="rail-crumb-sep">/</span>
                <button
                  type="button"
                  class="rail-crumb-btn"
                  :class="{ 'is-current': idx === drillBreadcrumb.length - 1 }"
                  :title="crumb.group.displayPath"
                  @click="jumpToBreadcrumb(crumb.group.id)"
                >
                  {{ crumb.group.name }}
                </button>
              </template>
            </div>
          </div>
        </div>

        <!-- Single-level Focus Scroll Body -->
        <div ref="railScrollRef" v-loading="loadingGroups && codeGroups.length === 0" class="rail-tree-scroll">
          <div
            v-if="!loadingGroups && visibleDrillItems.length === 0 && !drillParentNode"
            class="rail-empty"
          >
            <div>{{ isSearchingGroups ? '没有匹配的代码组' : '当前组织暂无代码组' }}</div>
            <el-button
              v-if="!isSearchingGroups && canManageRepo"
              link
              type="primary"
              size="small"
              class="mt-1.5"
              :icon="FolderAdd"
              @click="openCreateGroupDrawer(null)"
            >
              新建第一个代码组
            </el-button>
          </div>

          <template v-else>
            <CodeGroupTree
              :items="visibleDrillItems"
              :selected-group-key="selectedGroupKey"
              :include-subgroups="includeSubgroups"
              :can-manage="canManageRepo"
              :pinned-ids="pinnedGroupIds"
              :search-query="groupSearch"
              :current-parent-node="isSearchingGroups ? null : drillParentNode"
              :level-key="drillParentId ?? '__top__'"
              :drill-direction="drillDirection"
              @select="selectGroup"
              @drill="drillIntoGroup"
              @toggle-pin="togglePinGroup"
              @create-repo="openCreateRepoDrawer"
              @create-subgroup="openCreateGroupDrawer"
              @copy-path="handleCopyGroupPath"
            />

            <div
              v-if="!loadingGroups && visibleDrillItems.length === 0 && drillParentNode && !isSearchingGroups"
              class="rail-empty is-compact"
            >
              <div>当前分组下暂无子代码组</div>
              <div class="flex items-center justify-center gap-2 mt-1.5">
                <el-button
                  v-if="canManageRepo && isRealCodeGroup(drillParentNode.group)"
                  link
                  type="primary"
                  size="small"
                  :icon="FolderAdd"
                  @click="openCreateGroupDrawer(drillParentNode.group)"
                >
                  新建子组
                </el-button>
                <el-button link size="small" @click="drillUpOneLevel">返回上级</el-button>
              </div>
            </div>
          </template>
        </div>

        <!-- Subtle Contextual Footer Bar -->
        <div class="rail-footer">
          <button
            v-if="!isSearchingGroups && drillParentId !== null"
            type="button"
            class="rail-footer-back"
            @click="drillUpOneLevel"
          >
            <el-icon :size="11"><ArrowLeft /></el-icon>
            <span>返回上级</span>
          </button>
          <span v-else class="rail-footer-hint">
            {{
              isSearchingGroups
                ? '按匹配度排序 · 点选即筛选'
                : hasDrillableInCurrentView
                  ? '单击筛选 · 双击或点子组进入'
                  : '悬停可置顶常用或新建代码库'
            }}
          </span>
          <span class="rail-footer-count font-mono-code">{{ visibleDrillItems.length }} 项</span>
        </div>

        <!-- Drag-to-resize right edge handle -->
        <div
          class="rail-resizer"
          :class="{ 'is-dragging': isResizingRail }"
          title="拖动调整代码组栏宽度（双击恢复默认）"
          @mousedown="startRailResize"
          @dblclick="resetRailWidth"
        />
      </aside>

      <!-- Right Repository Pane -->
      <section class="content-pane">
        <div class="toolbar-row">
          <div class="flex items-center gap-2 flex-wrap">
            <el-tooltip v-if="!groupPanelOpen" content="展开代码组栏" placement="bottom" :show-after="180">
              <button
                type="button"
                class="rail-expand-btn"
                aria-label="展开代码组栏"
                @click="groupPanelOpen = true"
              >
                <el-icon :size="15"><Expand /></el-icon>
              </button>
            </el-tooltip>

            <el-tag
              v-if="selectedGroupObj || selectedGroupKey === '__root__'"
              type="primary"
              effect="light"
              closable
              @close="selectGroup('all')"
            >
              代码组：{{ selectedGroupObj ? selectedGroupObj.displayPath : '组织根目录（未分组）' }}
            </el-tag>

            <el-checkbox
              v-if="selectedGroupObj"
              v-model="includeSubgroups"
              size="small"
              @change="handleFilterChange"
            >
              包含子组
            </el-checkbox>

            <el-input
              v-model="filters.search"
              size="small"
              placeholder="搜索代码库名称或路径..."
              clearable
              style="width: 224px"
              :prefix-icon="Search"
              @input="handleSearchInput"
              @clear="handleFilterChange"
            />
            <el-select
              v-if="selectedGroupKey === 'all'"
              v-model="filters.orderBy"
              size="small"
              style="width: 132px"
              @change="handleFilterChange"
            >
              <el-option label="按最近活跃" value="last_activity_at" />
              <el-option label="按创建时间" value="created_at" />
              <el-option label="按仓库名称" value="name" />
              <el-option label="按路径排序" value="path" />
            </el-select>
            <el-radio-group v-model="filters.archivedMode" size="small" @change="handleFilterChange">
              <el-radio-button value="active">活跃库</el-radio-button>
              <el-radio-button value="all">全部</el-radio-button>
              <el-radio-button value="archived">已归档</el-radio-button>
            </el-radio-group>
          </div>

          <div class="flex items-center gap-2.5 flex-wrap">
            <YunxiaoSyncStatusBar
              :syncing="backgroundSyncing"
              :synced-at="syncedAt"
              :from-cache="fromCache"
              :updated-notice="updatedNotice"
            />
            <el-radio-group v-model="filters.viewMode" size="small">
              <el-radio-button value="grouped">按组分类</el-radio-button>
              <el-radio-button value="flat">平铺列表</el-radio-button>
            </el-radio-group>
            <span class="text-xs text-slate-500 whitespace-nowrap font-mono-code">共 {{ total }} 个</span>
          </div>
        </div>

        <el-alert
          v-if="loadError"
          :title="loadError"
          type="warning"
          show-icon
          :closable="false"
          class="mb-3"
        >
          <template #default>
            <div class="flex items-center gap-2 mt-1">
              <el-button size="small" type="primary" @click="bindDialogVisible = true">更新云效 PAT 令牌</el-button>
              <el-button size="small" @click="loadRepos({ forceRefresh: true })">重试加载</el-button>
            </div>
          </template>
        </el-alert>

        <!-- Unified Single-Header Grouped Table -->
        <div v-if="filters.viewMode === 'grouped'" class="pm-card repo-ledger-card">
          <div v-if="loading && repos.length === 0" class="p-6">
            <el-skeleton :rows="8" animated />
          </div>

          <div v-else class="repo-ledger-scroll" :class="{ 'is-dimmed': loading }">
            <table class="pm-grid-table pm-table-sticky-right" style="min-width: 820px">
              <colgroup>
                <col style="width: 380px" />
                <col style="width: 112px" />
                <col style="width: 142px" />
                <col style="width: 186px" />
              </colgroup>
              <thead>
                <tr>
                  <th>代码库</th>
                  <th>克隆地址</th>
                  <th>最近活跃</th>
                  <th>操作</th>
                </tr>
              </thead>
              <tbody>
                <tr v-if="!loading && groupedRepos.length === 0">
                  <td colspan="4" class="asset-empty-td">
                    <el-empty description="暂无匹配的代码库" :image-size="68">
                      <el-button
                        v-if="canManageRepo"
                        type="primary"
                        size="small"
                        :icon="Plus"
                        @click="openCreateRepoDrawer()"
                      >
                        {{ selectedGroupObj ? `在「${selectedGroupObj.name}」新建代码库` : '新建代码库' }}
                      </el-button>
                    </el-empty>
                  </td>
                </tr>

                <template v-for="grp in groupedRepos" :key="grp.groupKey">
                  <tr v-if="showGroupedHeaders" class="pm-group-header repo-group-row">
                    <td colspan="4">
                      <div class="repo-group-head-inline" @click="toggleRepoGroupCollapse(grp.groupKey)">
                        <div class="flex items-center gap-2 min-w-0">
                          <el-icon
                            :size="13"
                            class="collapse-chevron"
                            :class="{ 'is-closed': collapsedRepoGroups[grp.groupKey] }"
                          >
                            <ArrowDown />
                          </el-icon>
                          <span class="repo-group-folder-badge">
                            <el-icon :size="13">
                              <Folder v-if="collapsedRepoGroups[grp.groupKey]" />
                              <FolderOpened v-else />
                            </el-icon>
                          </span>
                          <span class="font-semibold text-[13px] text-slate-800 truncate">{{ grp.groupName }}</span>
                          <span class="count-pill font-mono-code">{{ grp.items.length }}</span>
                          <span v-if="grp.groupPath" class="font-mono-code text-[11.5px] text-slate-400 truncate hidden md:inline">
                            {{ grp.groupPath }}
                          </span>
                        </div>
                        <div class="flex items-center gap-2 shrink-0" @click.stop>
                          <el-button
                            v-if="canManageRepo && grp.namespaceId && /^\d+$/.test(grp.namespaceId)"
                            link
                            type="primary"
                            size="small"
                            :icon="Plus"
                            @click="openCreateRepoInGroupKey(grp.namespaceId)"
                          >
                            新建库
                          </el-button>
                          <el-button
                            v-if="selectedGroupKey === 'all' && grp.items[0]"
                            link
                            type="primary"
                            size="small"
                            @click="selectGroupFromRepo(grp.items[0])"
                          >
                            仅看此组
                          </el-button>
                        </div>
                      </div>
                    </td>
                  </tr>

                  <template v-if="!showGroupedHeaders || !collapsedRepoGroups[grp.groupKey]">
                    <tr
                      v-for="row in grp.items"
                      :key="row.id"
                      class="pm-grid-row"
                      @dblclick="openRepoDetail(row)"
                    >
                      <td class="pm-grid-cell">
                        <div class="py-0.5 min-w-0">
                          <div class="flex items-center gap-2 flex-wrap">
                            <button type="button" class="repo-name-btn" @click="openRepoDetail(row)">
                              {{ row.name }}
                            </button>
                            <el-tag
                              size="small"
                              :type="row.visibility === 'private' ? 'info' : 'success'"
                              effect="plain"
                            >
                              {{ visibilityLabel(row.visibility) }}
                            </el-tag>
                            <span
                              v-if="row.defaultBranch"
                              class="default-branch-pill font-mono-code"
                              title="默认分支"
                            >
                              {{ row.defaultBranch }}
                            </span>
                            <el-tag v-if="row.archived" size="small" type="warning">已归档</el-tag>
                          </div>
                          <div class="font-mono-code text-xs text-slate-400 mt-0.5 truncate" :title="row.pathWithNamespace">
                            {{ row.pathWithNamespace }}
                          </div>
                          <div v-if="row.description" class="text-xs text-slate-500 mt-0.5 truncate" :title="row.description">
                            {{ row.description }}
                          </div>
                        </div>
                      </td>

                      <td class="pm-grid-cell">
                        <el-popover
                          v-if="row.httpUrlToRepo || row.sshUrlToRepo"
                          trigger="click"
                          placement="bottom-end"
                          :width="368"
                        >
                          <template #reference>
                            <el-button size="small" plain :icon="CopyDocument" @click.stop>
                              克隆
                            </el-button>
                          </template>
                          <div class="clone-pop-body">
                            <div class="clone-pop-head">
                              <span class="clone-pop-title">克隆代码库</span>
                              <div class="clone-proto-switch">
                                <button
                                  type="button"
                                  class="clone-proto-btn"
                                  :class="{ 'is-active': resolveCloneProtocol(row) === 'https' }"
                                  :disabled="!row.httpUrlToRepo"
                                  @click="setCloneProtocol('https')"
                                >
                                  HTTPS
                                </button>
                                <button
                                  type="button"
                                  class="clone-proto-btn"
                                  :class="{ 'is-active': resolveCloneProtocol(row) === 'ssh' }"
                                  :disabled="!row.sshUrlToRepo"
                                  @click="setCloneProtocol('ssh')"
                                >
                                  SSH
                                </button>
                              </div>
                            </div>
                            <div class="clone-url-box font-mono-code" :title="activeCloneUrl(row)">
                              {{ activeCloneUrl(row) }}
                            </div>
                            <div class="clone-pop-actions">
                              <el-button
                                size="small"
                                :type="copiedFeedbackKey === `url-${row.id}` ? 'success' : 'default'"
                                :icon="copiedFeedbackKey === `url-${row.id}` ? Check : CopyDocument"
                                @click="
                                  copyText(
                                    activeCloneUrl(row),
                                    `${resolveCloneProtocol(row).toUpperCase()} 地址`,
                                    `url-${row.id}`
                                  )
                                "
                              >
                                {{ copiedFeedbackKey === `url-${row.id}` ? '已复制地址' : '复制地址' }}
                              </el-button>
                              <el-button
                                size="small"
                                :type="copiedFeedbackKey === `cmd-${row.id}` ? 'success' : 'primary'"
                                plain
                                :icon="copiedFeedbackKey === `cmd-${row.id}` ? Check : CopyDocument"
                                @click="
                                  copyText(
                                    `git clone ${activeCloneUrl(row)}`,
                                    'git clone 命令',
                                    `cmd-${row.id}`
                                  )
                                "
                              >
                                {{ copiedFeedbackKey === `cmd-${row.id}` ? '已复制命令' : '复制 git clone' }}
                              </el-button>
                            </div>
                          </div>
                        </el-popover>
                        <span v-else class="text-xs text-slate-400">—</span>
                      </td>

                      <td class="pm-grid-cell">
                        <span class="font-mono-code text-xs text-slate-600">{{ formatTime(row.lastActivityAt) }}</span>
                      </td>

                      <td class="pm-grid-cell">
                        <div class="asset-action-group">
                          <el-button link size="small" type="primary" :icon="View" @click="openRepoDetail(row)">
                            分支 / 提交 / MR
                          </el-button>
                          <a
                            :href="row.webUrl"
                            target="_blank"
                            rel="noopener noreferrer"
                            class="el-button el-button--primary el-button--small is-link"
                            style="text-decoration: none"
                          >
                            云效
                          </a>
                        </div>
                      </td>
                    </tr>
                  </template>
                </template>
              </tbody>
            </table>
          </div>
        </div>

        <!-- Flat Table View -->
        <div v-else class="pm-card overflow-hidden flex-1 flex flex-col min-h-0">
          <div v-if="loading && repos.length === 0" class="p-6">
            <el-skeleton :rows="8" animated />
          </div>
          <el-table
            v-else
            :data="repos"
            size="small"
            height="100%"
            :class="{ 'is-dimmed': loading }"
            empty-text="暂无匹配的代码库"
            @row-dblclick="openRepoDetail"
          >
            <el-table-column label="代码库" min-width="250">
              <template #default="{ row }">
                <div class="py-1">
                  <div class="flex items-center gap-2 flex-wrap">
                    <button type="button" class="repo-name-btn" @click="openRepoDetail(row)">
                      {{ row.name }}
                    </button>
                    <el-tag size="small" :type="row.visibility === 'private' ? 'info' : 'success'" effect="plain">
                      {{ visibilityLabel(row.visibility) }}
                    </el-tag>
                    <span
                      v-if="row.defaultBranch"
                      class="default-branch-pill font-mono-code"
                      title="默认分支"
                    >
                      {{ row.defaultBranch }}
                    </span>
                    <el-tag v-if="row.archived" size="small" type="warning">已归档</el-tag>
                  </div>
                  <div class="font-mono-code text-xs text-slate-400 mt-0.5 truncate">
                    {{ row.pathWithNamespace }}
                  </div>
                  <div v-if="row.description" class="text-xs text-slate-500 mt-1 line-clamp-1">
                    {{ row.description }}
                  </div>
                </div>
              </template>
            </el-table-column>

            <el-table-column label="所属代码组" width="180">
              <template #default="{ row }">
                <button
                  type="button"
                  class="group-badge-btn"
                  :title="`点击筛选代码组：${row.groupName}`"
                  @click="selectGroupFromRepo(row)"
                >
                  <el-icon :size="12" class="text-slate-400 shrink-0"><Folder /></el-icon>
                  <span class="truncate">{{ row.groupName }}</span>
                </button>
              </template>
            </el-table-column>

            <el-table-column label="克隆地址" width="112">
              <template #default="{ row }">
                <el-popover
                  v-if="row.httpUrlToRepo || row.sshUrlToRepo"
                  trigger="click"
                  placement="bottom-end"
                  :width="368"
                >
                  <template #reference>
                    <el-button size="small" plain :icon="CopyDocument" @click.stop>克隆</el-button>
                  </template>
                  <div class="clone-pop-body">
                    <div class="clone-pop-head">
                      <span class="clone-pop-title">克隆代码库</span>
                      <div class="clone-proto-switch">
                        <button
                          type="button"
                          class="clone-proto-btn"
                          :class="{ 'is-active': resolveCloneProtocol(row) === 'https' }"
                          :disabled="!row.httpUrlToRepo"
                          @click="setCloneProtocol('https')"
                        >
                          HTTPS
                        </button>
                        <button
                          type="button"
                          class="clone-proto-btn"
                          :class="{ 'is-active': resolveCloneProtocol(row) === 'ssh' }"
                          :disabled="!row.sshUrlToRepo"
                          @click="setCloneProtocol('ssh')"
                        >
                          SSH
                        </button>
                      </div>
                    </div>
                    <div class="clone-url-box font-mono-code" :title="activeCloneUrl(row)">
                      {{ activeCloneUrl(row) }}
                    </div>
                    <div class="clone-pop-actions">
                      <el-button
                        size="small"
                        :type="copiedFeedbackKey === `flat-url-${row.id}` ? 'success' : 'default'"
                        :icon="copiedFeedbackKey === `flat-url-${row.id}` ? Check : CopyDocument"
                        @click="
                          copyText(
                            activeCloneUrl(row),
                            `${resolveCloneProtocol(row).toUpperCase()} 地址`,
                            `flat-url-${row.id}`
                          )
                        "
                      >
                        {{ copiedFeedbackKey === `flat-url-${row.id}` ? '已复制地址' : '复制地址' }}
                      </el-button>
                      <el-button
                        size="small"
                        :type="copiedFeedbackKey === `flat-cmd-${row.id}` ? 'success' : 'primary'"
                        plain
                        :icon="copiedFeedbackKey === `flat-cmd-${row.id}` ? Check : CopyDocument"
                        @click="
                          copyText(
                            `git clone ${activeCloneUrl(row)}`,
                            'git clone 命令',
                            `flat-cmd-${row.id}`
                          )
                        "
                      >
                        {{ copiedFeedbackKey === `flat-cmd-${row.id}` ? '已复制命令' : '复制 git clone' }}
                      </el-button>
                    </div>
                  </div>
                </el-popover>
                <span v-else class="text-xs text-slate-400">—</span>
              </template>
            </el-table-column>

            <el-table-column label="最近活跃" width="142">
              <template #default="{ row }">
                <span class="font-mono-code text-xs text-slate-600">{{ formatTime(row.lastActivityAt) }}</span>
              </template>
            </el-table-column>

            <el-table-column label="操作" width="200">
              <template #default="{ row }">
                <div class="asset-action-group">
                  <el-button link size="small" type="primary" :icon="View" @click="openRepoDetail(row)">
                    分支 / 提交 / MR
                  </el-button>
                  <a
                    :href="row.webUrl"
                    target="_blank"
                    rel="noopener noreferrer"
                    class="el-button el-button--primary el-button--small is-link"
                    style="text-decoration: none"
                  >
                    云效
                  </a>
                </div>
              </template>
            </el-table-column>
          </el-table>
        </div>

        <div v-if="total > filters.perPage" class="pagination-row">
          <el-pagination
            background
            layout="total, prev, pager, next"
            :current-page="filters.page"
            :page-size="filters.perPage"
            :total="total"
            @current-change="handlePageChange"
          />
        </div>
      </section>
    </div>

    <!-- Create Code Group Drawer -->
    <AppDrawer
      v-model="createGroupVisible"
      title="新建代码组"
      subtitle="在云效 Codeup 中创建顶级代码组或子代码组（需 PAT 具备代码管理读写权限）"
      size="sm"
      mode="form"
    >
      <el-form label-position="top">
        <el-form-item label="上级代码组（留空则创建在企业根目录下）">
          <el-select
            v-model="createGroupForm.parentId"
            filterable
            clearable
            class="w-full"
            placeholder="组织根目录（顶级代码组）"
          >
            <el-option
              v-for="opt in selectableGroupOptions"
              :key="opt.id"
              :label="opt.displayPath"
              :value="opt.id"
              :disabled="opt.disabled"
            >
              <div class="flex items-center justify-between gap-2">
                <span :style="{ paddingLeft: `${opt.depth * 12}px` }">
                  {{ opt.depth > 0 ? '└ ' : '' }}{{ opt.label }}
                </span>
                <span class="font-mono-code text-[11px] text-slate-400 truncate max-w-[160px]">
                  {{ opt.relPath }}
                </span>
              </div>
            </el-option>
          </el-select>
        </el-form-item>

        <el-form-item label="代码组名称" required>
          <el-input
            v-model="createGroupForm.name"
            placeholder="例如：核心产品线 / acme-core"
            maxlength="100"
            @input="handleGroupNameInput"
          />
        </el-form-item>

        <el-form-item label="代码组路径（URL Path）" required :error="createGroupPathError || undefined">
          <div class="flex items-center gap-2 w-full">
            <el-input
              v-model="createGroupForm.path"
              class="font-mono-code flex-1"
              placeholder="例如：acme-core"
              maxlength="100"
              @input="handleGroupPathInput"
            />
            <el-button
              v-if="groupPathManuallyEdited && createGroupForm.name.trim()"
              size="small"
              plain
              @click="resetGroupPathSuggestion"
            >
              按名称生成
            </el-button>
          </div>
          <div class="path-preview-box font-mono-code">
            https://codeup.aliyun.com/{{ createGroupPreviewPath }}
          </div>
        </el-form-item>

        <el-form-item label="可见性">
          <el-radio-group v-model="createGroupForm.visibility">
            <el-radio-button value="private">私有（仅组成员）</el-radio-button>
            <el-radio-button value="internal">企业内公开</el-radio-button>
          </el-radio-group>
        </el-form-item>

        <el-form-item label="代码组描述（可选）" class="mb-0">
          <el-input
            v-model="createGroupForm.description"
            type="textarea"
            :rows="3"
            maxlength="500"
            show-word-limit
            placeholder="简述该代码组归属的业务线或客户交付范围"
          />
        </el-form-item>
      </el-form>

      <template #footer>
        <el-button @click="createGroupVisible = false">取消</el-button>
        <el-button
          type="primary"
          :icon="FolderAdd"
          :loading="creatingGroup"
          :disabled="!createGroupForm.name.trim() || !createGroupForm.path.trim() || !!createGroupPathError"
          @click="handleSubmitCreateGroup"
        >
          确认创建代码组
        </el-button>
      </template>
    </AppDrawer>

    <!-- Create Repository Drawer -->
    <AppDrawer
      v-model="createRepoVisible"
      title="新建代码库"
      subtitle="在云效 Codeup 创建空白/初始化仓库，或从外部 Git 地址导入（需 PAT 具备代码管理读写权限）"
      size="sm"
      mode="form"
    >
      <el-form label-position="top">
        <el-form-item label="创建方式">
          <el-radio-group v-model="createRepoForm.mode">
            <el-radio-button value="new">新建代码库</el-radio-button>
            <el-radio-button value="import">从外部 Git 导入</el-radio-button>
          </el-radio-group>
        </el-form-item>

        <el-form-item label="所属代码组（留空则创建在企业根目录）">
          <el-select
            v-model="createRepoForm.namespaceId"
            filterable
            clearable
            class="w-full"
            placeholder="组织根目录（未分组）"
          >
            <el-option
              v-for="opt in selectableGroupOptions"
              :key="opt.id"
              :label="opt.displayPath"
              :value="opt.id"
              :disabled="opt.disabled"
            >
              <div class="flex items-center justify-between gap-2">
                <span :style="{ paddingLeft: `${opt.depth * 12}px` }">
                  {{ opt.depth > 0 ? '└ ' : '' }}{{ opt.label }}
                </span>
                <span class="font-mono-code text-[11px] text-slate-400 truncate max-w-[160px]">
                  {{ opt.relPath }}
                </span>
              </div>
            </el-option>
          </el-select>
        </el-form-item>

        <template v-if="createRepoForm.mode === 'import'">
          <div class="import-section-box">
            <div class="text-xs font-semibold text-slate-700 mb-2">外部 Git 源仓库信息</div>
            <el-form-item label="源仓库 HTTPS/HTTP 地址" required class="mb-2.5">
              <el-input
                v-model="createRepoForm.importUrl"
                class="font-mono-code"
                placeholder="https://github.com/org/repo.git"
                @input="handleImportUrlInput"
              />
            </el-form-item>
            <div class="grid grid-cols-2 gap-2.5">
              <el-form-item label="鉴权账号（私有库必填）" class="mb-0">
                <el-input v-model="createRepoForm.importAccount" placeholder="用户名（公开库可留空）" />
              </el-form-item>
              <el-form-item label="访问令牌 / 密码（可选）" class="mb-0">
                <el-input
                  v-model="createRepoForm.importToken"
                  type="password"
                  show-password
                  autocomplete="new-password"
                  placeholder="Token 或密码"
                />
              </el-form-item>
            </div>
          </div>
        </template>

        <el-form-item label="代码库名称" required>
          <el-input
            v-model="createRepoForm.name"
            placeholder="例如：acme-core-web"
            maxlength="100"
            @input="handleRepoNameInput"
          />
        </el-form-item>

        <el-form-item label="代码库路径（URL Path）" required :error="createRepoPathError || undefined">
          <div class="flex items-center gap-2 w-full">
            <el-input
              v-model="createRepoForm.path"
              class="font-mono-code flex-1"
              placeholder="例如：acme-core-web"
              maxlength="100"
              @input="handleRepoPathInput"
            />
            <el-button
              v-if="repoPathManuallyEdited && createRepoForm.name.trim()"
              size="small"
              plain
              @click="resetRepoPathSuggestion"
            >
              按名称生成
            </el-button>
          </div>
          <div class="path-preview-box font-mono-code">
            {{ createRepoPreviewUrl }}
          </div>
        </el-form-item>

        <el-form-item label="可见性">
          <el-radio-group v-model="createRepoForm.visibility">
            <el-radio-button value="private">私有（仅库成员）</el-radio-button>
            <el-radio-button value="internal">企业内公开</el-radio-button>
          </el-radio-group>
        </el-form-item>

        <template v-if="createRepoForm.mode === 'new'">
          <div class="grid grid-cols-2 gap-3">
            <el-form-item label="初始化 README">
              <el-select v-model="createRepoForm.readmeType" class="w-full">
                <el-option label="空白 README.md" value="EMPTY" />
                <el-option label="含新手引导 README" value="USER_GUIDE" />
                <el-option label="不初始化（空仓库）" value="" />
              </el-select>
            </el-form-item>

            <el-form-item label=".gitignore 模板（可选）">
              <el-select
                v-model="createRepoForm.gitignoreType"
                filterable
                allow-create
                clearable
                class="w-full"
                placeholder="不添加"
              >
                <el-option v-for="tpl in GITIGNORE_PRESETS" :key="tpl" :label="tpl" :value="tpl" />
              </el-select>
            </el-form-item>
          </div>
        </template>

        <el-form-item label="代码库描述（可选）" class="mb-0">
          <el-input
            v-model="createRepoForm.description"
            type="textarea"
            :rows="3"
            maxlength="500"
            show-word-limit
            placeholder="说明该仓库的用途、技术栈或部署服务名"
          />
        </el-form-item>
      </el-form>

      <template #footer>
        <el-button @click="createRepoVisible = false">取消</el-button>
        <el-button
          type="primary"
          :icon="Plus"
          :loading="creatingRepo"
          :disabled="
            !createRepoForm.name.trim() ||
            !createRepoForm.path.trim() ||
            !!createRepoPathError ||
            (createRepoForm.mode === 'import' && !createRepoForm.importUrl.trim())
          "
          @click="handleSubmitCreateRepo"
        >
          {{ createRepoForm.mode === 'import' ? '创建并导入' : '确认创建代码库' }}
        </el-button>
      </template>
    </AppDrawer>

    <!-- Repo Detail Drawer -->
    <AppDrawer
      v-model="drawerVisible"
      size="lg"
      :title="activeRepo?.name || '代码库详情'"
    >
      <template v-if="activeRepo">
        <div class="drawer-repo-meta">
          <div class="min-w-0">
            <div class="flex items-center gap-2 mb-1 flex-wrap">
              <el-tag size="small" type="primary" effect="plain">{{ activeRepo.groupName }}</el-tag>
              <span
                v-if="activeRepo.defaultBranch"
                class="default-branch-pill font-mono-code"
                title="默认分支"
              >
                {{ activeRepo.defaultBranch }}
              </span>
              <span class="font-mono-code text-xs text-slate-500 truncate">
                {{ activeRepo.pathWithNamespace }}
              </span>
            </div>
            <div v-if="activeRepo.description" class="text-xs text-slate-600">
              {{ activeRepo.description }}
            </div>
          </div>
          <div class="flex items-center gap-2 shrink-0">
            <el-popover
              v-if="activeRepo.httpUrlToRepo || activeRepo.sshUrlToRepo"
              trigger="click"
              placement="bottom-end"
              :width="368"
            >
              <template #reference>
                <el-button size="small" :icon="CopyDocument">克隆</el-button>
              </template>
              <div class="clone-pop-body">
                <div class="clone-pop-head">
                  <span class="clone-pop-title">克隆代码库</span>
                  <div class="clone-proto-switch">
                    <button
                      type="button"
                      class="clone-proto-btn"
                      :class="{ 'is-active': resolveCloneProtocol(activeRepo) === 'https' }"
                      :disabled="!activeRepo.httpUrlToRepo"
                      @click="setCloneProtocol('https')"
                    >
                      HTTPS
                    </button>
                    <button
                      type="button"
                      class="clone-proto-btn"
                      :class="{ 'is-active': resolveCloneProtocol(activeRepo) === 'ssh' }"
                      :disabled="!activeRepo.sshUrlToRepo"
                      @click="setCloneProtocol('ssh')"
                    >
                      SSH
                    </button>
                  </div>
                </div>
                <div class="clone-url-box font-mono-code" :title="activeCloneUrl(activeRepo)">
                  {{ activeCloneUrl(activeRepo) }}
                </div>
                <div class="clone-pop-actions">
                  <el-button
                    size="small"
                    :type="copiedFeedbackKey === `drawer-url-${activeRepo.id}` ? 'success' : 'default'"
                    :icon="copiedFeedbackKey === `drawer-url-${activeRepo.id}` ? Check : CopyDocument"
                    @click="
                      copyText(
                        activeCloneUrl(activeRepo),
                        `${resolveCloneProtocol(activeRepo).toUpperCase()} 地址`,
                        `drawer-url-${activeRepo.id}`
                      )
                    "
                  >
                    {{ copiedFeedbackKey === `drawer-url-${activeRepo.id}` ? '已复制地址' : '复制地址' }}
                  </el-button>
                  <el-button
                    size="small"
                    :type="copiedFeedbackKey === `drawer-cmd-${activeRepo.id}` ? 'success' : 'primary'"
                    plain
                    :icon="copiedFeedbackKey === `drawer-cmd-${activeRepo.id}` ? Check : CopyDocument"
                    @click="
                      copyText(
                        `git clone ${activeCloneUrl(activeRepo)}`,
                        'git clone 命令',
                        `drawer-cmd-${activeRepo.id}`
                      )
                    "
                  >
                    {{ copiedFeedbackKey === `drawer-cmd-${activeRepo.id}` ? '已复制命令' : '复制 git clone' }}
                  </el-button>
                </div>
              </div>
            </el-popover>
            <a
              :href="activeRepo.webUrl"
              target="_blank"
              rel="noopener noreferrer"
              class="el-button el-button--small el-button--primary is-plain"
              style="text-decoration: none"
            >
              <el-icon class="mr-1"><Link /></el-icon>
              在云效打开
            </a>
          </div>
        </div>

        <el-tabs v-model="detailTab" class="mt-3">
          <el-tab-pane label="分支" name="branches">
            <div class="flex items-center justify-between gap-2 mb-3">
              <el-input
                v-model="branchSearch"
                placeholder="搜索分支名..."
                clearable
                size="small"
                style="width: 240px"
                @keyup.enter="loadBranches"
                @clear="loadBranches"
              />
              <el-button size="small" :icon="Refresh" :loading="loadingBranches" @click="loadBranches">
                刷新分支
              </el-button>
            </div>

            <el-table v-loading="loadingBranches" :data="branches" size="small" empty-text="暂无分支">
              <el-table-column label="分支名称" min-width="200">
                <template #default="{ row }">
                  <div class="flex items-center gap-1.5 flex-wrap">
                    <span class="font-mono-code font-medium text-slate-800">{{ row.name }}</span>
                    <button
                      type="button"
                      class="branch-copy-btn"
                      :class="{ 'is-copied': copiedFeedbackKey === `br-${row.name}` }"
                      title="复制分支名"
                      @click.stop="copyText(row.name, '分支名', `br-${row.name}`)"
                    >
                      <el-icon :size="11">
                        <Check v-if="copiedFeedbackKey === `br-${row.name}`" />
                        <CopyDocument v-else />
                      </el-icon>
                    </button>
                    <el-tag v-if="row.defaultBranch" size="small" type="primary" effect="light">默认</el-tag>
                    <el-tag v-if="row.protected" size="small" type="warning" effect="plain">保护</el-tag>
                  </div>
                </template>
              </el-table-column>
              <el-table-column label="最新提交" min-width="230">
                <template #default="{ row }">
                  <div v-if="row.commit" class="text-xs">
                    <div class="text-slate-700 truncate" :title="row.commit.title">{{ row.commit.title }}</div>
                    <div class="text-slate-400 mt-0.5">
                      <span class="font-mono-code">{{ row.commit.shortId }}</span>
                      · {{ row.commit.authorName }} · {{ formatTime(row.commit.committedDate || row.commit.authoredDate) }}
                    </div>
                  </div>
                  <span v-else class="text-xs text-slate-400">-</span>
                </template>
              </el-table-column>
              <el-table-column label="操作" width="146">
                <template #default="{ row }">
                  <div class="asset-action-group">
                    <el-button link type="primary" size="small" @click="jumpToBranchCommits(row.name)">
                      查看提交
                    </el-button>
                    <a
                      v-if="row.webUrl"
                      :href="row.webUrl"
                      target="_blank"
                      rel="noopener noreferrer"
                      class="el-button el-button--small el-button--primary is-link"
                      style="text-decoration: none"
                    >
                      云效
                    </a>
                  </div>
                </template>
              </el-table-column>
            </el-table>
          </el-tab-pane>

          <el-tab-pane label="提交记录" name="commits">
            <div class="flex items-center justify-between gap-2 mb-3">
              <div class="flex items-center gap-2">
                <span class="text-xs text-slate-500">切换分支：</span>
                <el-select
                  v-model="selectedBranch"
                  size="small"
                  filterable
                  allow-create
                  placeholder="选择分支"
                  style="width: 220px"
                  @change="loadCommits"
                >
                  <el-option v-for="b in branches" :key="b.name" :label="b.name" :value="b.name" />
                </el-select>
              </div>
              <el-button size="small" :icon="Refresh" :loading="loadingCommits" @click="loadCommits">
                刷新提交
              </el-button>
            </div>

            <div v-loading="loadingCommits" class="commit-list">
              <el-empty v-if="!loadingCommits && commits.length === 0" description="暂无提交记录" :image-size="64" />
              <div v-for="c in commits" :key="c.id" class="commit-item">
                <div class="min-w-0 flex-1">
                  <div class="text-sm font-medium text-slate-800 break-words">{{ c.title }}</div>
                  <div class="text-xs text-slate-500 mt-1 flex items-center gap-2 flex-wrap">
                    <span>{{ c.authorName }}</span>
                    <span>·</span>
                    <span class="font-mono-code">{{ formatTime(c.committedDate || c.authoredDate) }}</span>
                    <template v-if="c.stats">
                      <span class="text-emerald-600 font-mono-code">+{{ c.stats.additions }}</span>
                      <span class="text-rose-600 font-mono-code">-{{ c.stats.deletions }}</span>
                    </template>
                  </div>
                </div>
                <div class="flex items-center gap-1.5 shrink-0">
                  <el-button
                    size="small"
                    plain
                    class="font-mono-code"
                    @click="copyText(c.id, 'Commit SHA')"
                  >
                    {{ c.shortId }}
                  </el-button>
                  <a
                    v-if="c.webUrl"
                    :href="c.webUrl"
                    target="_blank"
                    rel="noopener noreferrer"
                    class="el-button el-button--small el-button--primary is-link"
                    style="text-decoration: none"
                  >
                    查看
                  </a>
                </div>
              </div>
            </div>
          </el-tab-pane>

          <el-tab-pane label="合并请求 (MR)" name="mrs">
            <div class="flex items-center justify-between gap-2 mb-3">
              <el-radio-group v-model="mrState" size="small" @change="loadMrs">
                <el-radio-button value="all">全部</el-radio-button>
                <el-radio-button value="opened">开启中</el-radio-button>
                <el-radio-button value="merged">已合并</el-radio-button>
                <el-radio-button value="closed">已关闭</el-radio-button>
              </el-radio-group>
              <el-button size="small" :icon="Refresh" :loading="loadingMrs" @click="loadMrs">
                刷新 MR
              </el-button>
            </div>

            <el-table v-loading="loadingMrs" :data="mrs" size="small" empty-text="暂无合并请求">
              <el-table-column label="标题与分支" min-width="280">
                <template #default="{ row }">
                  <div>
                    <div class="font-medium text-slate-800">
                      <span v-if="row.localId" class="font-mono-code text-slate-400 mr-1">!{{ row.localId }}</span>
                      {{ row.title }}
                    </div>
                    <div class="mr-branch-row">
                      <span class="mr-branch-pill font-mono-code">{{ row.sourceBranch }}</span>
                      <span class="mr-branch-arrow">→</span>
                      <span class="mr-branch-pill font-mono-code">{{ row.targetBranch }}</span>
                      <span
                        v-if="row.ahead != null || row.behind != null"
                        class="mr-delta-badge font-mono-code"
                        title="源分支相对目标分支领先 / 落后提交数"
                      >
                        <span v-if="row.ahead != null" class="text-emerald-600">+{{ row.ahead }}</span>
                        <span v-if="row.ahead != null && row.behind != null" class="text-slate-300 mx-0.5">/</span>
                        <span v-if="row.behind != null" class="text-amber-600">-{{ row.behind }}</span>
                      </span>
                    </div>
                  </div>
                </template>
              </el-table-column>
              <el-table-column label="状态" width="90">
                <template #default="{ row }">
                  <el-tag size="small" :type="mrStateMeta(row.state).type" effect="light">
                    {{ mrStateMeta(row.state).label }}
                  </el-tag>
                </template>
              </el-table-column>
              <el-table-column label="发起人" width="110">
                <template #default="{ row }">
                  <span class="text-xs text-slate-600">{{ row.authorName || '-' }}</span>
                </template>
              </el-table-column>
              <el-table-column label="更新时间" width="135">
                <template #default="{ row }">
                  <span class="font-mono-code text-xs text-slate-500">{{ formatTime(row.updatedAt || row.createdAt) }}</span>
                </template>
              </el-table-column>
              <el-table-column label="操作" width="76">
                <template #default="{ row }">
                  <div class="asset-action-group">
                    <a
                      v-if="row.webUrl"
                      :href="row.webUrl"
                      target="_blank"
                      rel="noopener noreferrer"
                      class="el-button el-button--small el-button--primary is-link"
                      style="text-decoration: none"
                    >
                      评审
                    </a>
                  </div>
                </template>
              </el-table-column>
            </el-table>
          </el-tab-pane>
        </el-tabs>
      </template>
    </AppDrawer>

    <YunxiaoBindDialog
      v-model="bindDialogVisible"
      :existing-binding="auth.user?.yunxiaoBinding"
      :enterprise-config="enterpriseConfig"
      @saved="handleBoundSaved"
    />
  </div>
</template>

<style scoped>
.yunxiao-page {
  height: 100%;
  display: flex;
  flex-direction: column;
  overflow: hidden;
}

.page-header {
  padding: 15px 24px 13px;
  border-bottom: 1px solid var(--border-subtle);
  background: var(--surface-card);
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  flex-wrap: wrap;
}

.page-title {
  margin: 0;
  font-size: 18px;
  font-weight: 700;
}

.page-sub {
  margin: 4px 0 0;
  font-size: 12.5px;
  color: var(--text-secondary);
}

/* Full-bleed split workspace: subtle tinted directory rail + bright canvas */
.workspace-split {
  flex: 1;
  min-height: 0;
  display: flex;
  overflow: hidden;
}

.group-rail {
  position: relative;
  flex-shrink: 0;
  background: var(--surface-card);
  border-right: 1px solid var(--border-subtle);
  display: flex;
  flex-direction: column;
  min-height: 0;
  overflow: hidden;
}

.rail-header {
  padding: 12px 10px 6px 14px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.rail-header-title-wrap {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}

.rail-header-title {
  font-size: 13px;
  font-weight: 700;
  color: var(--text-primary);
  letter-spacing: -0.01em;
}

.rail-header-count {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 19px;
  height: 18px;
  padding: 0 5px;
  border-radius: 999px;
  background: var(--surface-track);
  color: var(--text-secondary);
  font-size: 11px;
  font-weight: 600;
}

.rail-header-actions {
  display: inline-flex;
  align-items: center;
  gap: 2px;
}

.rail-icon-btn {
  width: 26px;
  height: 26px;
  border: none;
  border-radius: 7px;
  background: transparent;
  color: var(--text-muted);
  display: inline-grid;
  place-items: center;
  cursor: pointer;
  transition: background-color 120ms, color 120ms;
}

.rail-icon-btn:hover {
  background: var(--surface-track);
  color: var(--text-primary);
}

.rail-icon-btn.is-brand {
  color: var(--brand-primary);
}

.rail-icon-btn.is-brand:hover {
  background: var(--brand-soft);
}

.rail-expand-btn {
  width: 28px;
  height: 28px;
  border-radius: 7px;
  border: 1px solid var(--border-subtle);
  background: var(--surface-card);
  color: var(--text-secondary);
  display: inline-grid;
  place-items: center;
  cursor: pointer;
  flex-shrink: 0;
  transition: background-color 120ms ease, border-color 120ms ease, color 120ms ease;
}

.rail-expand-btn:hover {
  background: var(--surface-hover);
  border-color: var(--border-default);
  color: var(--text-primary);
}

.rail-top-dock {
  padding: 4px 12px 10px;
  border-bottom: 1px solid var(--border-subtle);
  display: flex;
  flex-direction: column;
  gap: 8px;
  flex-shrink: 0;
}

.rail-search-box {
  position: relative;
  display: flex;
  align-items: center;
  height: 32px;
  padding: 0 10px;
  border-radius: 8px;
  background: var(--surface-hover);
  border: 1px solid transparent;
  transition:
    background-color 140ms var(--ease-out-expo),
    border-color 140ms var(--ease-out-expo),
    box-shadow 140ms var(--ease-out-expo);
}

.rail-search-box:focus-within {
  background: var(--surface-card);
  border-color: oklch(0.7 0.14 258);
  box-shadow: 0 0 0 3px oklch(0.6 0.2 258 / 0.1);
}

.rail-search-icon {
  color: var(--text-muted);
  flex-shrink: 0;
  margin-right: 6px;
}

.rail-search-input {
  flex: 1;
  min-width: 0;
  border: none;
  outline: none;
  background: transparent;
  font-size: 12px;
  color: var(--text-primary);
  font-family: inherit;
}

.rail-search-input::placeholder {
  color: var(--text-muted);
}

.rail-search-hits {
  font-size: 11px;
  color: var(--text-muted);
  margin-right: 4px;
}

.rail-search-clear {
  border: none;
  background: transparent;
  color: var(--text-muted);
  font-size: 14px;
  line-height: 1;
  padding: 0 2px;
  cursor: pointer;
}

.rail-search-clear:hover {
  color: var(--text-primary);
}

.rail-quick-chips {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 5px;
}

.rail-chip {
  height: 24px;
  max-width: 100%;
  padding: 0 8px;
  border-radius: 999px;
  border: 1px solid var(--border-subtle);
  background: var(--surface-card);
  color: var(--text-secondary);
  font-size: 11.5px;
  font-weight: 500;
  font-family: inherit;
  display: inline-flex;
  align-items: center;
  gap: 4px;
  cursor: pointer;
  user-select: none;
  transition:
    background-color 120ms var(--ease-out-expo),
    border-color 120ms var(--ease-out-expo),
    color 120ms var(--ease-out-expo);
}

.rail-chip:hover {
  background: var(--surface-hover);
  border-color: var(--border-default);
  color: var(--text-primary);
}

.rail-chip.is-active {
  background: var(--brand-soft);
  border-color: var(--surface-sidebar-active-border);
  color: var(--brand-primary);
  font-weight: 600;
}

.rail-chip-ico {
  flex-shrink: 0;
  opacity: 0.8;
}

.rail-chip-star {
  flex-shrink: 0;
  color: #f59e0b;
}

.rail-chip-text {
  max-width: 110px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.rail-chip-num {
  font-size: 10.5px;
  opacity: 0.78;
}

.rail-chip-unpin {
  border: none;
  background: transparent;
  color: var(--text-muted);
  font-size: 12px;
  line-height: 1;
  padding: 0 1px;
  margin-left: 1px;
  border-radius: 999px;
  cursor: pointer;
  opacity: 0.55;
  transition: opacity 110ms, color 110ms;
}

.rail-chip-unpin:hover {
  opacity: 1;
  color: var(--text-primary);
}

.rail-search-meta {
  font-size: 11.5px;
  color: var(--text-muted);
  padding: 1px 2px 0;
}

.rail-breadcrumb-bar {
  display: flex;
  align-items: center;
  gap: 4px;
  min-height: 22px;
}

.rail-back-btn {
  width: 22px;
  height: 22px;
  padding: 0;
  border: 1px solid var(--border-subtle);
  border-radius: 6px;
  background: var(--surface-card);
  color: var(--text-secondary);
  display: inline-grid;
  place-items: center;
  flex-shrink: 0;
  cursor: pointer;
  transition: background-color 120ms, border-color 120ms, color 120ms;
}

.rail-back-btn:hover {
  background: var(--brand-soft);
  border-color: var(--surface-sidebar-active-border);
  color: var(--brand-primary);
}

.rail-breadcrumb-trail {
  flex: 1;
  min-width: 0;
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 2px;
}

.rail-crumb-btn {
  max-width: 118px;
  padding: 2px 5px;
  border: none;
  border-radius: 5px;
  background: transparent;
  color: var(--brand-primary);
  font-size: 11.5px;
  font-weight: 500;
  font-family: inherit;
  cursor: pointer;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  transition: background-color 110ms, color 110ms;
}

.rail-crumb-btn:hover {
  background: var(--surface-track);
}

.rail-crumb-btn.is-current {
  color: var(--text-primary);
  font-weight: 600;
}

.rail-crumb-sep {
  font-size: 11px;
  color: var(--text-muted);
  user-select: none;
}

.is-spin {
  animation: spin 0.9s linear infinite;
}

@keyframes spin {
  to {
    transform: rotate(360deg);
  }
}

.rail-tree-scroll {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  overflow-x: hidden;
  padding: 8px 8px 12px;
}

.rail-empty {
  padding: 28px 12px;
  text-align: center;
  font-size: 12.5px;
  color: var(--text-muted);
}

.rail-empty.is-compact {
  padding: 18px 10px;
}

.rail-footer {
  height: 32px;
  padding: 0 12px;
  border-top: 1px solid var(--border-subtle);
  background: var(--surface-subtle);
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex-shrink: 0;
}

.rail-footer-hint {
  font-size: 11px;
  color: var(--text-muted);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.rail-footer-back {
  border: none;
  background: transparent;
  padding: 2px 4px;
  margin-left: -4px;
  border-radius: 5px;
  color: var(--brand-primary);
  font-size: 11.5px;
  font-weight: 500;
  font-family: inherit;
  display: inline-flex;
  align-items: center;
  gap: 4px;
  cursor: pointer;
  transition: background-color 110ms;
}

.rail-footer-back:hover {
  background: var(--brand-soft);
}

.rail-footer-count {
  font-size: 11px;
  color: var(--text-muted);
  flex-shrink: 0;
}

.rail-resizer {
  position: absolute;
  top: 0;
  right: 0;
  bottom: 0;
  width: 5px;
  cursor: col-resize;
  z-index: 6;
  background: transparent;
  transition: background-color 140ms;
}

.rail-resizer:hover,
.rail-resizer.is-dragging {
  background: oklch(0.6 0.18 258 / 0.28);
}

.content-pane {
  flex: 1;
  min-width: 0;
  min-height: 0;
  padding: 16px 22px 18px;
  display: flex;
  flex-direction: column;
}

.count-pill {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 20px;
  height: 18px;
  padding: 0 6px;
  border-radius: 999px;
  background: var(--surface-track);
  color: var(--text-secondary);
  font-size: 11px;
  font-weight: 600;
}

.toolbar-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  margin-bottom: 12px;
  flex-wrap: wrap;
}

.repo-ledger-card {
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
  overflow: hidden;
}

.repo-ledger-scroll {
  flex: 1;
  min-height: 0;
  overflow: auto;
  transition: opacity 150ms var(--ease-out-expo);
}

.repo-ledger-scroll.is-dimmed,
.is-dimmed {
  opacity: 0.58;
}

.repo-group-row td {
  padding: 6px 12px !important;
}

.repo-group-head-inline {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  cursor: pointer;
  user-select: none;
}

.repo-group-folder-badge {
  width: 22px;
  height: 22px;
  border-radius: 6px;
  background: var(--surface-track);
  color: oklch(0.46 0.08 256);
  display: inline-grid;
  place-items: center;
  flex-shrink: 0;
}

.collapse-chevron {
  color: var(--text-muted);
  transition: transform 150ms var(--ease-out-expo);
  flex-shrink: 0;
}

.collapse-chevron.is-closed {
  transform: rotate(-90deg);
}

.group-badge-btn {
  max-width: 100%;
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 2px 8px;
  border-radius: 6px;
  border: 1px solid var(--border-subtle);
  background: var(--surface-subtle);
  color: var(--text-secondary);
  font-size: 12px;
  cursor: pointer;
  transition: border-color 120ms, color 120ms, background-color 120ms;
}

.group-badge-btn:hover {
  border-color: var(--brand-primary);
  color: var(--brand-primary);
  background: var(--brand-soft);
}

.repo-name-btn {
  border: none;
  background: transparent;
  padding: 0;
  font-size: 13.5px;
  font-weight: 600;
  color: var(--brand-primary);
  cursor: pointer;
  text-align: left;
}

.repo-name-btn:hover {
  text-decoration: underline;
}

.pagination-row {
  display: flex;
  justify-content: flex-end;
  padding-top: 12px;
}

.path-preview-box {
  width: 100%;
  margin-top: 6px;
  padding: 6px 10px;
  border-radius: 7px;
  background: var(--surface-hover);
  border: 1px solid var(--border-subtle);
  font-size: 11.5px;
  color: var(--text-secondary);
  word-break: break-all;
  line-height: 1.45;
}

.import-section-box {
  padding: 12px;
  border-radius: 9px;
  background: var(--surface-subtle);
  border: 1px solid var(--border-subtle);
  margin-bottom: 16px;
}

.drawer-repo-meta {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 12px 14px;
  border-radius: 10px;
  background: var(--surface-subtle);
  border: 1px solid var(--border-subtle);
}

.commit-list {
  display: flex;
  flex-direction: column;
  gap: 8px;
  min-height: 120px;
}

.commit-item {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
  padding: 10px 12px;
  border-radius: 8px;
  border: 1px solid var(--border-subtle);
  background: var(--surface-card);
}

.default-branch-pill {
  display: inline-flex;
  align-items: center;
  height: 20px;
  padding: 0 6px;
  border-radius: 5px;
  background: var(--surface-hover);
  border: 1px solid var(--border-subtle);
  color: var(--text-secondary);
  font-size: 11px;
  line-height: 1;
}

.clone-pop-body {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.clone-pop-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.clone-pop-title {
  font-size: 12.5px;
  font-weight: 600;
  color: var(--text-primary);
}

.clone-proto-switch {
  display: inline-flex;
  padding: 2px;
  border-radius: 6px;
  background: var(--surface-track);
  border: 1px solid var(--border-subtle);
}

.clone-proto-btn {
  border: none;
  background: transparent;
  padding: 2px 9px;
  border-radius: 4px;
  font-size: 11px;
  font-weight: 600;
  color: var(--text-secondary);
  cursor: pointer;
  transition: background-color 120ms, color 120ms;
}

.clone-proto-btn.is-active {
  background: var(--surface-card);
  color: var(--brand-primary);
  box-shadow: 0 1px 2px rgba(15, 23, 42, 0.08);
}

.clone-proto-btn:disabled {
  opacity: 0.4;
  cursor: not-allowed;
}

.clone-url-box {
  padding: 7px 10px;
  border-radius: 7px;
  background: var(--surface-hover);
  border: 1px solid var(--border-subtle);
  font-size: 11.5px;
  color: var(--text-primary);
  word-break: break-all;
  line-height: 1.45;
  user-select: all;
}

.clone-pop-actions {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 6px;
}

.branch-copy-btn {
  width: 20px;
  height: 20px;
  padding: 0;
  border: none;
  border-radius: 4px;
  background: transparent;
  color: var(--text-muted);
  display: inline-grid;
  place-items: center;
  cursor: pointer;
  transition: background-color 120ms, color 120ms;
}

.branch-copy-btn:hover {
  background: var(--brand-soft);
  color: var(--brand-primary);
}

.branch-copy-btn.is-copied {
  background: var(--status-success-bg);
  color: #16a34a;
}

.mr-branch-row {
  display: flex;
  align-items: center;
  gap: 5px;
  flex-wrap: wrap;
  margin-top: 4px;
}

.mr-branch-pill {
  display: inline-flex;
  align-items: center;
  padding: 1px 6px;
  border-radius: 4px;
  background: var(--surface-hover);
  border: 1px solid var(--border-subtle);
  color: var(--text-secondary);
  font-size: 11px;
  line-height: 1.35;
}

.mr-branch-arrow {
  color: var(--text-muted);
  font-size: 11px;
}

.mr-delta-badge {
  display: inline-flex;
  align-items: center;
  padding: 1px 6px;
  border-radius: 999px;
  background: var(--surface-hover);
  border: 1px solid var(--border-subtle);
  font-size: 10.5px;
}
</style>

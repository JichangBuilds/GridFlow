<script setup lang="ts">
import { computed, ref } from 'vue'
import {
  ArrowRight,
  CopyDocument,
  FolderAdd,
  FolderOpened,
  Link,
  MoreFilled,
  Plus,
  Star,
  StarFilled
} from '@element-plus/icons-vue'
import type { YunxiaoCodeGroupDTO } from '@proj-manager/shared'
import {
  getCodeGroupBadgeStyle,
  getCodeGroupInitial,
  isRealCodeGroup,
  type CodeGroupTreeNode
} from '@/utils/code-group-nav'

export type { CodeGroupTreeNode }

defineOptions({ name: 'CodeGroupTree' })

const props = defineProps<{
  items: CodeGroupTreeNode[]
  selectedGroupKey: 'all' | '__root__' | string
  includeSubgroups: boolean
  canManage: boolean
  pinnedIds: string[]
  searchQuery?: string
  currentParentNode?: CodeGroupTreeNode | null
  levelKey?: string
  drillDirection?: 'forward' | 'back' | 'none'
}>()

const emit = defineEmits<{
  (e: 'select', groupId: string): void
  (e: 'drill', groupId: string): void
  (e: 'toggle-pin', groupId: string): void
  (e: 'create-repo', group: YunxiaoCodeGroupDTO): void
  (e: 'create-subgroup', group: YunxiaoCodeGroupDTO): void
  (e: 'copy-path', group: YunxiaoCodeGroupDTO): void
}>()

const openDropdownGroupId = ref<string | null>(null)
const isSearching = computed(() => Boolean(props.searchQuery?.trim()))
const pinnedSet = computed(() => new Set(props.pinnedIds))

const transitionName = computed(() => {
  if (isSearching.value || props.drillDirection === 'none' || !props.drillDirection) return ''
  return props.drillDirection === 'forward' ? 'cg-drill-forward' : 'cg-drill-back'
})

function isPinned(groupId: string): boolean {
  return pinnedSet.value.has(groupId)
}

function displayCount(node: CodeGroupTreeNode): number {
  return props.includeSubgroups ? node.totalRepoCount : node.directRepoCount
}

function countTooltip(node: CodeGroupTreeNode): string {
  if (node.children.length === 0) return `${node.directRepoCount} 个活跃代码库`
  return `直属 ${node.directRepoCount} 个 · 含子组共 ${node.totalRepoCount} 个`
}

function buildRowTooltip(node: CodeGroupTreeNode): string {
  const g = node.group
  const vis = g.visibility === 'internal' ? '企业内公开' : g.visibility === 'public' ? '公开' : '私有'
  const parts = [`${g.displayPath}（${vis}）`]
  if (node.relativePath && node.relativePath !== g.displayPath) {
    parts.push(`路径：${node.relativePath}`)
  }
  if (g.description) parts.push(g.description)
  if (node.children.length > 0) {
    parts.push(`包含 ${node.children.length} 个子代码组，双击或点击右侧「子组」进入`)
  }
  return parts.join('\n')
}

function resolveSublineText(node: CodeGroupTreeNode): string {
  const kw = props.searchQuery?.trim().toLowerCase()
  if (kw) {
    const dp = node.group.displayPath
    const rp = node.relativePath
    if (dp && dp !== node.group.name && dp.toLowerCase().includes(kw)) {
      return dp
    }
    if (rp) return rp
    return dp || node.group.path
  }
  return node.relativePath || node.group.path
}

function splitHighlight(text: string): Array<{ text: string; hit: boolean }> {
  const kw = props.searchQuery?.trim()
  if (!kw || !text) return [{ text, hit: false }]
  const lower = text.toLowerCase()
  const target = kw.toLowerCase()
  const idx = lower.indexOf(target)
  if (idx < 0) return [{ text, hit: false }]
  const out: Array<{ text: string; hit: boolean }> = []
  if (idx > 0) out.push({ text: text.slice(0, idx), hit: false })
  out.push({ text: text.slice(idx, idx + kw.length), hit: true })
  if (idx + kw.length < text.length) out.push({ text: text.slice(idx + kw.length), hit: false })
  return out
}

function handleCardDblClick(node: CodeGroupTreeNode) {
  if (node.children.length > 0) {
    emit('drill', node.group.id)
  }
}

function handleDropdownVisibleChange(groupId: string, visible: boolean) {
  if (visible) {
    openDropdownGroupId.value = groupId
  } else if (openDropdownGroupId.value === groupId) {
    openDropdownGroupId.value = null
  }
}
</script>

<template>
  <Transition :name="transitionName" mode="out-in">
    <div :key="isSearching ? '__search__' : (levelKey || '__top__')" class="cg-level-stage">
      <!-- Current drilled-in parent overview banner -->
      <div
        v-if="currentParentNode && !isSearching"
        class="cg-parent-banner"
        :data-group-id="currentParentNode.group.id"
        :class="{ 'is-active': selectedGroupKey === currentParentNode.group.id }"
        :title="buildRowTooltip(currentParentNode)"
        @click="emit('select', currentParentNode.group.id)"
      >
        <span class="cg-parent-banner-icon">
          <el-icon :size="14"><FolderOpened /></el-icon>
        </span>
        <div class="cg-parent-banner-main">
          <span class="cg-parent-banner-label">
            查看「{{ currentParentNode.group.name }}」{{ includeSubgroups ? '全部库' : '直属库' }}
          </span>
        </div>
        <span
          v-if="currentParentNode.hasCount"
          class="cg-count-pill font-mono-code"
          :class="{ 'is-zero': displayCount(currentParentNode) === 0 }"
          :title="countTooltip(currentParentNode)"
        >
          {{ displayCount(currentParentNode) }}
        </span>
        <el-tooltip
          v-if="canManage && isRealCodeGroup(currentParentNode.group)"
          content="在此组新建代码库"
          placement="top"
          :show-after="260"
        >
          <button
            type="button"
            class="cg-banner-add-btn"
            aria-label="在此组新建代码库"
            @click.stop="emit('create-repo', currentParentNode.group)"
          >
            <el-icon :size="12"><Plus /></el-icon>
          </button>
        </el-tooltip>
      </div>

      <!-- Focused single-level 2-line group cards -->
      <ul class="cg-card-list">
        <li v-for="node in items" :key="node.group.id" class="cg-card-item">
          <div
            class="cg-card"
            :data-group-id="node.group.id"
            :class="{
              'is-active': selectedGroupKey === node.group.id,
              'is-menu-open': openDropdownGroupId === node.group.id,
              'has-children': node.children.length > 0
            }"
            :title="buildRowTooltip(node)"
            @click="emit('select', node.group.id)"
            @dblclick="handleCardDblClick(node)"
          >
            <!-- Domain-colored monogram avatar -->
            <div class="cg-avatar-wrap">
              <span
                class="cg-avatar"
                :style="{
                  background: getCodeGroupBadgeStyle(node.rootGroupName).bg,
                  color: getCodeGroupBadgeStyle(node.rootGroupName).color,
                  borderColor: getCodeGroupBadgeStyle(node.rootGroupName).border
                }"
              >
                {{ getCodeGroupInitial(node.group.name) }}
              </span>
              <span
                v-if="isPinned(node.group.id)"
                class="cg-avatar-pin-dot"
                title="已置顶到常用"
              />
            </div>

            <!-- Two-line typography stack -->
            <div class="cg-card-body">
              <!-- Line 1: Group name + non-shifting hover actions + persistent count pill -->
              <div class="cg-card-top">
                <div class="cg-title-slot">
                  <span class="cg-card-name">
                    <template v-for="(seg, idx) in splitHighlight(node.group.name)" :key="idx">
                      <mark v-if="seg.hit" class="cg-hit-mark">{{ seg.text }}</mark>
                      <template v-else>{{ seg.text }}</template>
                    </template>
                  </span>

                  <!-- Smooth gradient-masked inline actions (count pill never shifts or hides) -->
                  <div class="cg-inline-actions" @click.stop>
                    <el-tooltip
                      :content="isPinned(node.group.id) ? '取消置顶' : '置顶到常用'"
                      placement="top"
                      :show-after="280"
                    >
                      <button
                        type="button"
                        class="cg-micro-btn"
                        :class="{ 'is-pinned': isPinned(node.group.id) }"
                        :aria-label="isPinned(node.group.id) ? '取消置顶' : '置顶到常用'"
                        @click="emit('toggle-pin', node.group.id)"
                      >
                        <el-icon :size="12">
                          <StarFilled v-if="isPinned(node.group.id)" />
                          <Star v-else />
                        </el-icon>
                      </button>
                    </el-tooltip>

                    <el-dropdown
                      trigger="click"
                      placement="bottom-end"
                      @visible-change="(v: boolean) => handleDropdownVisibleChange(node.group.id, v)"
                    >
                      <button
                        type="button"
                        class="cg-micro-btn"
                        title="更多代码组操作"
                        aria-label="更多代码组操作"
                      >
                        <el-icon :size="12"><MoreFilled /></el-icon>
                      </button>
                      <template #dropdown>
                        <el-dropdown-menu>
                          <el-dropdown-item @click="emit('toggle-pin', node.group.id)">
                            <el-icon>
                              <StarFilled v-if="isPinned(node.group.id)" />
                              <Star v-else />
                            </el-icon>
                            <span>{{ isPinned(node.group.id) ? '取消置顶' : '置顶到常用' }}</span>
                          </el-dropdown-item>
                          <el-dropdown-item
                            v-if="node.children.length > 0"
                            @click="emit('drill', node.group.id)"
                          >
                            <el-icon><ArrowRight /></el-icon>
                            <span>进入子代码组（{{ node.children.length }}）</span>
                          </el-dropdown-item>
                          <el-dropdown-item
                            v-if="canManage"
                            :divided="true"
                            :disabled="!isRealCodeGroup(node.group)"
                            @click="emit('create-repo', node.group)"
                          >
                            <el-icon><Plus /></el-icon>
                            <span>在此组新建代码库</span>
                          </el-dropdown-item>
                          <el-dropdown-item
                            v-if="canManage"
                            :disabled="!isRealCodeGroup(node.group)"
                            @click="emit('create-subgroup', node.group)"
                          >
                            <el-icon><FolderAdd /></el-icon>
                            <span>新建子代码组</span>
                          </el-dropdown-item>
                          <el-dropdown-item divided @click="emit('copy-path', node.group)">
                            <el-icon><CopyDocument /></el-icon>
                            <span>复制代码组路径</span>
                          </el-dropdown-item>
                          <el-dropdown-item v-if="node.group.webUrl">
                            <a
                              :href="node.group.webUrl"
                              target="_blank"
                              rel="noopener noreferrer"
                              class="cg-dropdown-ext-link"
                            >
                              <el-icon><Link /></el-icon>
                              <span>在云效 Codeup 打开</span>
                            </a>
                          </el-dropdown-item>
                        </el-dropdown-menu>
                      </template>
                    </el-dropdown>
                  </div>
                </div>

                <span
                  v-if="node.hasCount"
                  class="cg-count-pill font-mono-code"
                  :class="{ 'is-zero': displayCount(node) === 0 }"
                  :title="countTooltip(node)"
                >
                  {{ displayCount(node) }}
                </span>
              </div>

              <!-- Line 2: Monospace relative path / full hierarchy + drill-down chip -->
              <div class="cg-card-bottom">
                <span class="cg-card-slug font-mono-code">
                  <template v-for="(seg, idx) in splitHighlight(resolveSublineText(node))" :key="idx">
                    <mark v-if="seg.hit" class="cg-hit-mark">{{ seg.text }}</mark>
                    <template v-else>{{ seg.text }}</template>
                  </template>
                </span>

                <button
                  v-if="node.children.length > 0"
                  type="button"
                  class="cg-drill-chip"
                  :title="`进入 ${node.children.length} 个子代码组`"
                  :aria-label="`进入 ${node.group.name} 的 ${node.children.length} 个子代码组`"
                  @click.stop="emit('drill', node.group.id)"
                >
                  <span>{{ node.children.length }} 子组</span>
                  <el-icon :size="10" class="cg-drill-arrow"><ArrowRight /></el-icon>
                </button>
              </div>
            </div>
          </div>
        </li>
      </ul>
    </div>
  </Transition>
</template>

<style scoped>
.cg-level-stage {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

/* Subtle Finder directional drill transition */
.cg-drill-forward-enter-active,
.cg-drill-forward-leave-active,
.cg-drill-back-enter-active,
.cg-drill-back-leave-active {
  transition:
    opacity 140ms var(--ease-out-expo),
    transform 160ms var(--ease-out-expo);
}

.cg-drill-forward-enter-from {
  opacity: 0;
  transform: translateX(10px);
}

.cg-drill-forward-leave-to {
  opacity: 0;
  transform: translateX(-8px);
}

.cg-drill-back-enter-from {
  opacity: 0;
  transform: translateX(-10px);
}

.cg-drill-back-leave-to {
  opacity: 0;
  transform: translateX(8px);
}

/* Current drilled-in parent overview banner */
.cg-parent-banner {
  display: flex;
  align-items: center;
  gap: 7px;
  padding: 7px 9px;
  border-radius: 9px;
  border: 1px dashed var(--border-default);
  background: var(--surface-subtle);
  color: var(--text-secondary);
  cursor: pointer;
  user-select: none;
  transition:
    background-color 130ms var(--ease-out-expo),
    border-color 130ms var(--ease-out-expo),
    color 130ms var(--ease-out-expo);
}

.cg-parent-banner:hover {
  background: var(--surface-hover);
  border-color: var(--brand-primary);
  color: var(--text-primary);
}

.cg-parent-banner.is-active {
  border-style: solid;
  border-color: var(--surface-sidebar-active-border);
  background: var(--brand-soft);
  color: var(--brand-primary);
}

.cg-parent-banner-icon {
  width: 22px;
  height: 22px;
  border-radius: 6px;
  background: var(--surface-track);
  color: var(--text-secondary);
  display: inline-grid;
  place-items: center;
  flex-shrink: 0;
}

.cg-parent-banner.is-active .cg-parent-banner-icon {
  background: var(--brand-soft);
  color: var(--brand-primary);
}

.cg-parent-banner-main {
  flex: 1;
  min-width: 0;
}

.cg-parent-banner-label {
  display: block;
  font-size: 12px;
  font-weight: 600;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.cg-banner-add-btn {
  width: 20px;
  height: 20px;
  padding: 0;
  border: none;
  border-radius: 5px;
  background: transparent;
  color: var(--text-secondary);
  display: inline-grid;
  place-items: center;
  flex-shrink: 0;
  cursor: pointer;
  transition: background-color 120ms, color 120ms;
}

.cg-banner-add-btn:hover {
  background: var(--brand-soft);
  color: var(--brand-primary);
}

/* Single-level crisp card list */
.cg-card-list {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 3px;
}

.cg-card-item {
  display: block;
}

.cg-card {
  --cg-row-bg: var(--surface-card);
  position: relative;
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 8px 9px;
  border-radius: 10px;
  border: 1px solid transparent;
  background: var(--cg-row-bg);
  cursor: pointer;
  user-select: none;
  transition:
    background-color 130ms var(--ease-out-expo),
    border-color 130ms var(--ease-out-expo),
    box-shadow 130ms var(--ease-out-expo);
}

.cg-card:hover,
.cg-card.is-menu-open {
  --cg-row-bg: var(--surface-hover);
  border-color: var(--border-subtle);
}

.cg-card.is-active {
  --cg-row-bg: var(--brand-soft);
  border-color: var(--surface-sidebar-active-border);
  box-shadow: var(--shadow-card);
}

.cg-avatar-wrap {
  position: relative;
  flex-shrink: 0;
}

.cg-avatar {
  width: 30px;
  height: 30px;
  border-radius: 8px;
  border: 1px solid transparent;
  display: inline-grid;
  place-items: center;
  font-size: 12.5px;
  font-weight: 700;
  line-height: 1;
}

.cg-avatar-pin-dot {
  position: absolute;
  top: -2px;
  right: -2px;
  width: 8px;
  height: 8px;
  border-radius: 999px;
  background: #f59e0b;
  border: 1.5px solid var(--cg-row-bg);
}

.cg-card-body {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 3px;
}

.cg-card-top {
  display: flex;
  align-items: center;
  gap: 6px;
  min-height: 20px;
}

.cg-title-slot {
  position: relative;
  flex: 1;
  min-width: 0;
  display: flex;
  align-items: center;
}

.cg-card-name {
  flex: 1;
  min-width: 0;
  font-size: 13px;
  font-weight: 600;
  color: var(--text-primary);
  line-height: 1.3;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.cg-card.is-active .cg-card-name {
  color: var(--brand-primary);
}

/* Gradient-masked inline actions: smooth reveal with zero layout shift & zero count flicker */
.cg-inline-actions {
  position: absolute;
  right: 0;
  top: 50%;
  transform: translateY(-50%);
  display: inline-flex;
  align-items: center;
  gap: 2px;
  padding-left: 16px;
  background: linear-gradient(90deg, transparent 0%, var(--cg-row-bg) 32%);
  opacity: 0;
  pointer-events: none;
  transition: opacity 120ms var(--ease-out-expo);
}

.cg-card:hover .cg-inline-actions,
.cg-card:focus-within .cg-inline-actions,
.cg-card.is-menu-open .cg-inline-actions {
  opacity: 1;
  pointer-events: auto;
}

.cg-micro-btn {
  width: 21px;
  height: 21px;
  padding: 0;
  border: none;
  border-radius: 5px;
  background: transparent;
  color: var(--text-muted);
  display: inline-grid;
  place-items: center;
  cursor: pointer;
  transition: background-color 110ms, color 110ms;
}

.cg-micro-btn:hover {
  background: var(--surface-track);
  color: var(--text-primary);
}

.cg-micro-btn.is-pinned {
  color: #d97706;
}

.cg-card.is-active .cg-micro-btn:hover {
  background: var(--brand-soft);
  color: var(--brand-primary);
}

.cg-card.is-active .cg-micro-btn.is-pinned:hover {
  color: var(--status-warning-fg);
}

.cg-count-pill {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 22px;
  height: 19px;
  padding: 0 6px;
  border-radius: 6px;
  background: var(--surface-track);
  color: var(--text-secondary);
  font-size: 11px;
  font-weight: 600;
  flex-shrink: 0;
  transition: background-color 120ms, color 120ms;
}

.cg-count-pill.is-zero {
  opacity: 0.45;
}

.cg-card.is-active .cg-count-pill,
.cg-parent-banner.is-active .cg-count-pill {
  background: var(--brand-soft);
  color: var(--brand-primary);
}

.cg-card-bottom {
  display: flex;
  align-items: center;
  gap: 6px;
  min-height: 18px;
}

.cg-card-slug {
  flex: 1;
  min-width: 0;
  font-size: 11px;
  color: var(--text-muted);
  line-height: 1.35;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.cg-drill-chip {
  height: 19px;
  padding: 0 5px 0 6px;
  border-radius: 5px;
  border: 1px solid var(--border-subtle);
  background: var(--surface-hover);
  color: var(--text-secondary);
  font-size: 10.5px;
  font-weight: 500;
  font-family: inherit;
  display: inline-flex;
  align-items: center;
  gap: 2px;
  flex-shrink: 0;
  cursor: pointer;
  transition:
    background-color 120ms var(--ease-out-expo),
    border-color 120ms var(--ease-out-expo),
    color 120ms var(--ease-out-expo);
}

.cg-drill-chip:hover {
  background: var(--surface-card);
  border-color: var(--brand-primary);
  color: var(--brand-primary);
}

.cg-card.is-active .cg-drill-chip {
  background: var(--surface-card);
  border-color: var(--surface-sidebar-active-border);
  color: var(--brand-primary);
}

.cg-drill-arrow {
  transition: transform 120ms var(--ease-out-expo);
}

.cg-drill-chip:hover .cg-drill-arrow {
  transform: translateX(1.5px);
}

.cg-hit-mark {
  background: var(--status-warning-bg);
  color: var(--status-warning-fg);
  border-radius: 2px;
  padding: 0 1px;
}

.cg-dropdown-ext-link {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  color: inherit;
  text-decoration: none;
  width: 100%;
}
</style>

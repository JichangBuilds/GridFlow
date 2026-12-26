<script setup lang="ts">
import { computed } from 'vue'
import { Paperclip, Picture } from '@element-plus/icons-vue'
import {
  getPriorityMeta,
  getStatusMeta,
  getTypeMeta,
  parseRichContent,
  type WorkItemDTO,
  type WorkItemStatus
} from '@proj-manager/shared'
import CarryOverBadge from '@/components/common/CarryOverBadge.vue'
import DueDateBadge from '@/components/common/DueDateBadge.vue'

const props = withDefaults(
  defineProps<{
    item: WorkItemDTO
    effectiveStatus: WorkItemStatus
    groupedByProject?: boolean
    draggable?: boolean
    isDragging?: boolean
    isPending?: boolean
    isHighlighted?: boolean
  }>(),
  {
    groupedByProject: false,
    draggable: false,
    isDragging: false,
    isPending: false,
    isHighlighted: false
  }
)

const emit = defineEmits<{
  (e: 'dragstart', event: DragEvent): void
  (e: 'dragend'): void
  (e: 'open-detail'): void
}>()

const mediaSummary = computed(() => {
  const desc = parseRichContent(props.item.description)
  const remark = parseRichContent(props.item.remark)
  return {
    title:
      desc.text ||
      (desc.attachments.length > 0
        ? `[附件：${desc.attachments[0].name}]`
        : desc.images.length > 0
          ? '[图片需求]'
          : ''),
    imageCount: desc.images.length + remark.images.length,
    attachmentCount: desc.attachments.length + remark.attachments.length
  }
})

const priorityMeta = computed(() => getPriorityMeta(props.item.priority))
const typeMeta = computed(() => getTypeMeta(props.item.type))
const unscheduledMeta = getStatusMeta('UNSCHEDULED')

const projectAccentColor = computed(() => props.item.project?.color || '#2563eb')

const effectiveItemForDue = computed<WorkItemDTO>(() =>
  props.effectiveStatus === props.item.status
    ? props.item
    : { ...props.item, status: props.effectiveStatus }
)
</script>

<template>
  <article
    class="kanban-card"
    :class="{
      'is-grouped': groupedByProject,
      'is-readonly': !draggable,
      'is-dragging': isDragging,
      'is-pending': isPending,
      'is-highlighted': isHighlighted
    }"
    :style="groupedByProject ? { '--card-project-color': projectAccentColor } : undefined"
    :data-kanban-card-id="item.id"
    :draggable="draggable"
    :title="!draggable ? '仅可拖拽修改自己负责的需求' : undefined"
    @dragstart="emit('dragstart', $event)"
    @dragend="emit('dragend')"
    @click="emit('open-detail')"
  >
    <div class="kanban-card-top">
      <div v-if="!groupedByProject" class="flex items-center gap-1.5 min-w-0">
        <span
          class="w-2 h-2 rounded-full flex-shrink-0"
          :style="{ background: projectAccentColor }"
        />
        <span class="text-xs font-medium text-slate-600 truncate">{{ item.project?.name }}</span>
        <span v-if="item.moduleName" class="text-xs text-slate-400 truncate">
          / {{ item.moduleName }}
        </span>
      </div>

      <div v-else class="flex items-center gap-1.5 min-w-0">
        <span v-if="item.moduleName" class="kanban-module-tag truncate" :title="item.moduleName">
          {{ item.moduleName }}
        </span>
        <span v-else class="kanban-code-muted font-mono-code truncate" :title="item.code">
          {{ item.code }}
        </span>
      </div>

      <span
        class="pm-pill font-mono-code flex-shrink-0"
        style="padding: 0 5px; font-size: 11px"
        :style="{
          color: priorityMeta.color,
          backgroundColor: priorityMeta.bgColor
        }"
      >
        {{ item.priority }}
      </span>
    </div>

    <p class="kanban-desc">
      {{ mediaSummary.title }}
    </p>

    <div
      v-if="mediaSummary.imageCount > 0 || mediaSummary.attachmentCount > 0"
      class="mt-1.5 flex items-center flex-wrap gap-1.5"
    >
      <span
        v-if="mediaSummary.imageCount > 0"
        class="inline-flex items-center gap-1 text-[11px] px-1.5 py-0.5 rounded bg-slate-100 text-slate-600"
      >
        <el-icon :size="11"><Picture /></el-icon>
        <span>{{ mediaSummary.imageCount }} 张截图</span>
      </span>
      <span
        v-if="mediaSummary.attachmentCount > 0"
        class="inline-flex items-center gap-1 text-[11px] px-1.5 py-0.5 rounded bg-indigo-50 text-indigo-700"
      >
        <el-icon :size="11"><Paperclip /></el-icon>
        <span>{{ mediaSummary.attachmentCount }} 个附件</span>
      </span>
    </div>

    <div class="kanban-card-foot">
      <div class="flex items-center flex-wrap gap-1.5 min-w-0">
        <span
          class="text-[11px] px-1.5 py-0.5 rounded font-medium"
          :style="{
            color: typeMeta.color,
            backgroundColor: typeMeta.bgColor
          }"
        >
          {{ typeMeta.label }}
        </span>
        <span
          v-if="effectiveStatus === 'UNSCHEDULED'"
          class="text-[10.5px] px-1.5 py-0.5 rounded font-medium"
          :style="{
            color: unscheduledMeta.color,
            backgroundColor: unscheduledMeta.bgColor
          }"
          title="该需求状态为未排期，兜底归入未开始列展示"
        >
          {{ unscheduledMeta.label }}
        </span>
        <CarryOverBadge v-if="item.carryOverCount > 0" :count="item.carryOverCount" />
        <DueDateBadge
          v-if="item.dueDate && effectiveStatus !== 'RELEASED'"
          :item="effectiveItemForDue"
          compact
        />
      </div>

      <span class="text-xs text-slate-500 flex-shrink-0">
        {{ item.owner?.realName || '未分配' }}
      </span>
    </div>
  </article>
</template>

<style scoped>
.kanban-card {
  position: relative;
  min-width: 0;
  max-width: 100%;
  background: var(--surface-card);
  border: 1px solid var(--border-subtle);
  border-radius: 10px;
  padding: 9px 11px;
  cursor: grab;
  transition:
    transform 120ms var(--ease-out-expo),
    box-shadow 140ms var(--ease-out-expo),
    border-color 140ms var(--ease-out-expo),
    background-color 140ms var(--ease-out-expo);
}

.kanban-card.is-grouped {
  border-left: 3px solid var(--card-project-color, #2563eb);
  padding-left: 10px;
}

.kanban-card:hover {
  border-color: oklch(0.75 0.08 255);
  box-shadow: 0 4px 12px oklch(0.2 0.02 255 / 0.07);
}

.kanban-card.is-grouped:hover {
  border-left-color: var(--card-project-color, #2563eb);
}

.kanban-card:active {
  cursor: grabbing;
}

.kanban-card.is-readonly,
.kanban-card.is-readonly:active {
  cursor: pointer;
}

.kanban-card.is-dragging {
  opacity: 0.42;
  border-style: dashed;
  border-color: var(--brand-primary);
}

.kanban-card.is-pending {
  opacity: 0.78;
}

.kanban-card.is-highlighted {
  animation: kanban-card-flash 1.6s var(--ease-out-expo);
}

@keyframes kanban-card-flash {
  0% {
    box-shadow: 0 0 0 3px oklch(0.6 0.2 255 / 0.35);
    background-color: var(--brand-soft);
  }
  45% {
    box-shadow: 0 0 0 2px oklch(0.6 0.2 255 / 0.22);
    background-color: var(--surface-hover);
  }
  100% {
    box-shadow: none;
    background-color: var(--surface-card);
  }
}

.kanban-card-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  margin-bottom: 5px;
}

.kanban-module-tag {
  display: inline-flex;
  align-items: center;
  max-width: 100%;
  padding: 1px 6px;
  border-radius: 5px;
  background: var(--surface-hover);
  color: var(--text-secondary);
  font-size: 11px;
  font-weight: 500;
  line-height: 1.45;
}

.kanban-code-muted {
  font-size: 10.5px;
  color: var(--text-muted);
}

.kanban-desc {
  margin: 0;
  font-size: 13px;
  line-height: 1.45;
  color: var(--text-primary);
  display: -webkit-box;
  -webkit-line-clamp: 3;
  -webkit-box-orient: vertical;
  overflow: hidden;
  overflow-wrap: anywhere;
  word-break: break-word;
}

.kanban-card-foot {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  margin-top: 8px;
  padding-top: 7px;
  border-top: 1px solid oklch(0.955 0.005 250);
}
</style>

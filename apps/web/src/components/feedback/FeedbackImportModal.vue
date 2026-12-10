<script setup lang="ts">
import { ref, watch } from 'vue'
import { ElMessage } from 'element-plus'
import { UploadFilled } from '@element-plus/icons-vue'
import {
  getFeedbackPriorityMeta,
  getFeedbackStatusMeta,
  getFeedbackTypeMeta,
  type FeedbackImportPreviewResponse
} from '@proj-manager/shared'
import { feedbackApi } from '@/api/feedback'

const props = defineProps<{
  modelValue: boolean
  boardId: number | null
  boardName: string
}>()

const emit = defineEmits<{
  (e: 'update:modelValue', v: boolean): void
  (e: 'imported'): void
}>()

const step = ref<1 | 2>(1)
const uploading = ref(false)
const committing = ref(false)
const preview = ref<FeedbackImportPreviewResponse | null>(null)
const conflictStrategy = ref<'skip' | 'overwrite'>('skip')

watch(
  () => props.modelValue,
  (open) => {
    if (open) {
      step.value = 1
      preview.value = null
      conflictStrategy.value = 'skip'
    }
  }
)

async function handleFileSelect(uploadFile: { raw?: File }) {
  if (!props.boardId || !uploadFile.raw) return
  uploading.value = true
  try {
    preview.value = await feedbackApi.previewImport(props.boardId, uploadFile.raw)
    step.value = 2
  } finally {
    uploading.value = false
  }
}

async function handleCommit() {
  if (!props.boardId || !preview.value) return
  committing.value = true
  try {
    const summary = await feedbackApi.commitImport(props.boardId, {
      conflictStrategy: conflictStrategy.value,
      items: preview.value.items.map((i) => ({
        sectionName: i.sectionName,
        moduleName: i.moduleName,
        reporterName: i.reporterName,
        content: i.content,
        reportedAt: i.reportedAt,
        type: i.type,
        priority: i.priority,
        status: i.status,
        customerReply: i.customerReply,
        internalNote: i.internalNote
      })),
      releases: preview.value.releases.map((r) => ({
        version: r.version,
        releasedAt: r.releasedAt,
        summary: r.summary
      }))
    })
    ElMessage.success(
      `导入完成：新增 ${summary.createdItems} 条反馈、更新 ${summary.updatedItems} 条、跳过 ${summary.skippedItems} 条，发布记录新增 ${summary.createdReleases} 条`
    )
    emit('imported')
    emit('update:modelValue', false)
  } finally {
    committing.value = false
  }
}
</script>

<template>
  <el-dialog
    :model-value="modelValue"
    :title="`导入客户反馈表格 (.xlsx) · ${boardName}`"
    width="min(840px, 95vw)"
    :close-on-click-modal="false"
    @update:model-value="emit('update:modelValue', $event)"
  >
    <div v-if="step === 1" v-loading="uploading" class="py-4">
      <el-upload
        drag
        :auto-upload="false"
        :show-file-list="false"
        accept=".xlsx,.xls"
        @change="handleFileSelect"
      >
        <el-icon class="el-icon--upload"><UploadFilled /></el-icon>
        <div class="el-upload__text">
          将从腾讯文档或 Excel 导出的 <strong>.xlsx</strong> 拖到此处，或 <em>点击上传</em>
        </div>
        <template #tip>
          <div class="el-upload__tip text-slate-500 mt-2 leading-relaxed">
            自动识别多 Sheet（业务专题自动建页签、「版本发布记录/发布上线记录」自动归入发版记录）、自动展开合并单元格、智能清洗各类日期格式（如 <code>2026.11/27</code>、<code>10 月 12 日</code>）及状态同义词。
          </div>
        </template>
      </el-upload>
    </div>

    <div v-else-if="preview" class="space-y-3">
      <div class="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
        <div class="stat-box">
          <div class="stat-lbl">识别反馈条数</div>
          <div class="stat-num font-mono-code text-slate-900">{{ preview.stats.totalItems }}</div>
        </div>
        <div class="stat-box">
          <div class="stat-lbl">疑似重复条目</div>
          <div class="stat-num font-mono-code text-amber-600">{{ preview.stats.duplicateItems }}</div>
        </div>
        <div class="stat-box">
          <div class="stat-lbl">识别专题页签</div>
          <div class="stat-num font-mono-code text-blue-600">
            {{ preview.sections.length }}
            <span v-if="preview.stats.newSectionCount > 0" class="text-[11px] font-normal">
              (含 {{ preview.stats.newSectionCount }} 新建)
            </span>
          </div>
        </div>
        <div class="stat-box">
          <div class="stat-lbl">版本发布记录</div>
          <div class="stat-num font-mono-code text-emerald-700">{{ preview.stats.totalReleases }}</div>
        </div>
      </div>

      <div v-if="preview.warnings.length > 0" class="bg-amber-50 border border-amber-200 rounded-lg px-3 py-2 text-xs text-amber-900 space-y-0.5">
        <div v-for="(w, i) in preview.warnings" :key="i">• {{ w }}</div>
      </div>

      <div class="flex items-center justify-between flex-wrap gap-2 bg-slate-50 px-3 py-2 rounded-lg border border-slate-200 text-xs">
        <div class="flex items-center gap-2 flex-wrap">
          <span class="text-slate-600 font-medium">专题分布：</span>
          <span
            v-for="s in preview.sections"
            :key="s.name"
            class="px-2 py-0.5 rounded bg-white border border-slate-200 text-slate-700"
          >
            {{ s.name }} ({{ s.itemCount }}){{ s.exists ? '' : ' · 新' }}
          </span>
        </div>

        <div class="flex items-center gap-2">
          <span class="text-slate-600">重复记录策略：</span>
          <el-radio-group v-model="conflictStrategy" size="small">
            <el-radio-button value="skip">跳过已存在</el-radio-button>
            <el-radio-button value="overwrite">覆盖更新</el-radio-button>
          </el-radio-group>
        </div>
      </div>

      <el-table :data="preview.items.slice(0, 60)" size="small" max-height="320" border>
        <el-table-column label="专题" prop="sectionName" width="118" show-overflow-tooltip />
        <el-table-column label="模块" prop="moduleName" width="94" show-overflow-tooltip />
        <el-table-column label="提出人" prop="reporterName" width="84" show-overflow-tooltip />
        <el-table-column label="需求/问题描述" prop="content" min-width="240" show-overflow-tooltip />
        <el-table-column label="日期" prop="reportedAt" width="96" />
        <el-table-column label="类型" width="66" align="center">
          <template #default="{ row }">{{ getFeedbackTypeMeta(row.type).label }}</template>
        </el-table-column>
        <el-table-column label="优先级" width="66" align="center">
          <template #default="{ row }">{{ getFeedbackPriorityMeta(row.priority).shortLabel }}</template>
        </el-table-column>
        <el-table-column label="状态" width="82" align="center">
          <template #default="{ row }">
            <span
              class="px-1.5 py-0.5 rounded text-[11px]"
              :style="{
                color: getFeedbackStatusMeta(row.status).color,
                backgroundColor: getFeedbackStatusMeta(row.status).bgColor
              }"
            >
              {{ getFeedbackStatusMeta(row.status).label }}
            </span>
          </template>
        </el-table-column>
        <el-table-column label="校验" width="68" align="center">
          <template #default="{ row }">
            <span v-if="row.isDuplicate" class="text-amber-600 text-[11px]">重复</span>
            <span v-else class="text-emerald-600 text-[11px]">新增</span>
          </template>
        </el-table-column>
      </el-table>
      <div v-if="preview.items.length > 60" class="text-[11px] text-slate-400 text-right">
        仅预览前 60 条，确认导入将写入全部 {{ preview.items.length }} 条记录
      </div>
    </div>

    <template #footer>
      <el-button v-if="step === 2" @click="step = 1">重新选择文件</el-button>
      <el-button @click="emit('update:modelValue', false)">取消</el-button>
      <el-button
        v-if="step === 2"
        type="primary"
        :loading="committing"
        :disabled="!preview || (preview.items.length === 0 && preview.releases.length === 0)"
        @click="handleCommit"
      >
        确认导入入库
      </el-button>
    </template>
  </el-dialog>
</template>

<style scoped>
.stat-box {
  padding: 10px 12px;
  border-radius: 8px;
  background: #f8fafc;
  border: 1px solid var(--border-subtle);
}
.stat-lbl {
  font-size: 11px;
  color: var(--text-muted);
}
.stat-num {
  font-size: 19px;
  font-weight: 700;
  margin-top: 2px;
}
</style>

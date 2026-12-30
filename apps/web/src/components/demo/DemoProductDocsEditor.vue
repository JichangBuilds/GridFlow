<script setup lang="ts">
import { computed, reactive, ref } from 'vue'
import { ElMessage } from 'element-plus'
import {
  ArrowDown,
  ArrowUp,
  Delete,
  Download,
  Plus,
  Setting,
  Upload,
  View
} from '@element-plus/icons-vue'
import {
  DEMO_DOC_ACCEPT_ATTR,
  DEMO_PRODUCT_DOCS_MAX_COUNT,
  extractFileExt,
  formatFileSize,
  getDemoDocKindMeta,
  isAllowedDemoDocExt,
  isDemoDocPreviewableExt,
  type DemoPortalProductDocInput
} from '@proj-manager/shared'
import { demoPortalApi } from '@/api/demo-portal'

export interface DemoProductDocDraft extends DemoPortalProductDocInput {
  _uid: string
}

const props = withDefaults(
  defineProps<{
    modelValue: DemoProductDocDraft[]
    disabled?: boolean
    maxUploadMb: number
    canManageSettings?: boolean
  }>(),
  {
    disabled: false,
    canManageSettings: false
  }
)

const emit = defineEmits<{
  (e: 'update:modelValue', value: DemoProductDocDraft[]): void
  (e: 'open-upload-settings'): void
}>()

let uidCounter = 0
function nextUid() {
  uidCounter += 1
  return `doc-${Date.now()}-${uidCounter}`
}

const batchInputRef = ref<HTMLInputElement | null>(null)
const rowInputRef = ref<HTMLInputElement | null>(null)
const activeRowUid = ref<string | null>(null)

const batchUploading = ref(false)
const batchProgress = ref(0)
const batchStatusText = ref('')
const rowUploadProgress = reactive<Record<string, number>>({})
const downloadingUid = ref<string | null>(null)

const hasUploading = computed(
  () => batchUploading.value || Object.keys(rowUploadProgress).length > 0
)

defineExpose({
  hasUploading
})

function updateList(next: DemoProductDocDraft[]) {
  emit('update:modelValue', next)
}

function validateClientFile(file: File): boolean {
  const ext = extractFileExt(file.name)
  if (!isAllowedDemoDocExt(ext)) {
    ElMessage.warning(
      `「${file.name}」格式不支持，仅支持 PPT/PDF/Word/Excel/ZIP/MD/TXT 及常见图片`
    )
    return false
  }
  const maxBytes = props.maxUploadMb * 1024 * 1024
  if (file.size <= 0) {
    ElMessage.warning(`「${file.name}」文件内容为空`)
    return false
  }
  if (file.size > maxBytes) {
    ElMessage.warning(
      `「${file.name}」大小 ${formatFileSize(file.size)} 超出当前上限 ${props.maxUploadMb}MB`
    )
    return false
  }
  return true
}

function addEmptyRow() {
  if (props.disabled) return
  if (props.modelValue.length >= DEMO_PRODUCT_DOCS_MAX_COUNT) {
    ElMessage.warning(`单条产品线最多添加 ${DEMO_PRODUCT_DOCS_MAX_COUNT} 份文档`)
    return
  }
  updateList([
    ...props.modelValue,
    {
      _uid: nextUid(),
      title: '',
      fileName: '',
      fileExt: '',
      fileSize: 0,
      contentType: 'application/octet-stream',
      obsConfigId: null,
      obsKey: ''
    }
  ])
}

function triggerBatchUpload() {
  if (props.disabled || batchUploading.value) return
  batchInputRef.value?.click()
}

async function onBatchFilesSelected(e: Event) {
  const input = e.target as HTMLInputElement
  const files = Array.from(input.files || [])
  input.value = ''
  if (!files.length) return

  const remain = DEMO_PRODUCT_DOCS_MAX_COUNT - props.modelValue.length
  if (remain <= 0) {
    ElMessage.warning(`单条产品线最多添加 ${DEMO_PRODUCT_DOCS_MAX_COUNT} 份文档`)
    return
  }

  const queue = files.slice(0, remain).filter(validateClientFile)
  if (files.length > remain) {
    ElMessage.warning(`超出上限，本次仅处理前 ${remain} 个文件`)
  }
  if (!queue.length) return

  batchUploading.value = true
  let list = [...props.modelValue]
  let okCount = 0

  try {
    for (let i = 0; i < queue.length; i++) {
      const file = queue[i]
      batchProgress.value = 0
      batchStatusText.value = `正在上传 (${i + 1}/${queue.length})：${file.name}`
      try {
        const res = await demoPortalApi.uploadProductDoc(file, (pct) => {
          batchProgress.value = pct
        })
        list = [
          ...list,
          {
            _uid: nextUid(),
            title: res.suggestedTitle,
            fileName: res.fileName,
            fileExt: res.fileExt,
            fileSize: res.fileSize,
            contentType: res.contentType,
            obsConfigId: res.obsConfigId,
            obsKey: res.obsKey
          }
        ]
        updateList(list)
        okCount += 1
      } catch {
        // apiClient interceptor already displays server error toast
      }
    }
    if (okCount > 0) {
      ElMessage.success(`已上传 ${okCount} 份产品文档，可修改自定义名称后点击「保存」生效`)
    }
  } finally {
    batchUploading.value = false
    batchProgress.value = 0
    batchStatusText.value = ''
  }
}

function triggerRowUpload(uid: string) {
  if (props.disabled) return
  activeRowUid.value = uid
  rowInputRef.value?.click()
}

async function onRowFileSelected(e: Event) {
  const input = e.target as HTMLInputElement
  const file = input.files?.[0]
  input.value = ''
  const targetUid = activeRowUid.value
  activeRowUid.value = null
  if (!file || !targetUid) return
  if (!validateClientFile(file)) return

  rowUploadProgress[targetUid] = 1
  try {
    const res = await demoPortalApi.uploadProductDoc(file, (pct) => {
      rowUploadProgress[targetUid] = pct
    })
    const next = props.modelValue.map((item) => {
      if (item._uid !== targetUid) return item
      return {
        ...item,
        title: item.title.trim() ? item.title : res.suggestedTitle,
        fileName: res.fileName,
        fileExt: res.fileExt,
        fileSize: res.fileSize,
        contentType: res.contentType,
        obsConfigId: res.obsConfigId,
        obsKey: res.obsKey
      }
    })
    updateList(next)
    ElMessage.success('附件上传成功，点击保存后同步至门户')
  } finally {
    delete rowUploadProgress[targetUid]
  }
}

function updateTitle(uid: string, title: string) {
  updateList(props.modelValue.map((item) => (item._uid === uid ? { ...item, title } : item)))
}

function moveItem(index: number, delta: -1 | 1) {
  const target = index + delta
  if (target < 0 || target >= props.modelValue.length) return
  const next = [...props.modelValue]
  const [moved] = next.splice(index, 1)
  next.splice(target, 0, moved)
  updateList(next)
}

function removeItem(uid: string) {
  updateList(props.modelValue.filter((item) => item._uid !== uid))
}

async function handleOpenDoc(item: DemoProductDocDraft, preview: boolean) {
  if (!item.obsKey || downloadingUid.value) return
  downloadingUid.value = item._uid
  try {
    const { blob, filename } = await demoPortalApi.fetchAdminDocBlob(item, preview)
    const blobUrl = URL.createObjectURL(blob)
    if (preview) {
      window.open(blobUrl, '_blank', 'noopener')
      window.setTimeout(() => URL.revokeObjectURL(blobUrl), 60_000)
    } else {
      const a = document.createElement('a')
      a.href = blobUrl
      a.download = filename
      document.body.appendChild(a)
      a.click()
      document.body.removeChild(a)
      window.setTimeout(() => URL.revokeObjectURL(blobUrl), 10_000)
    }
  } finally {
    downloadingUid.value = null
  }
}
</script>

<template>
  <div class="docs-editor">
    <div class="docs-toolbar">
      <div class="docs-meta">
        <span class="docs-hint">
          支持 PPT / PDF / Word / Excel / ZIP / 图片 · 单文件上限
          <strong class="font-mono-code text-slate-700">{{ maxUploadMb }} MB</strong>
        </span>
        <button
          v-if="canManageSettings"
          type="button"
          class="limit-setting-link"
          @click="emit('open-upload-settings')"
        >
          <el-icon :size="11"><Setting /></el-icon>
          <span>调整上限</span>
        </button>
      </div>

      <div v-if="!disabled" class="docs-actions">
        <el-button size="small" :icon="Plus" @click="addEmptyRow">添加文档项</el-button>
        <el-button
          size="small"
          type="primary"
          plain
          :icon="Upload"
          :loading="batchUploading"
          @click="triggerBatchUpload"
        >
          批量上传附件
        </el-button>
      </div>
    </div>

    <div v-if="batchUploading" class="batch-progress-bar">
      <div class="batch-progress-text">
        <span class="truncate">{{ batchStatusText }}</span>
        <span class="font-mono-code">{{ batchProgress }}%</span>
      </div>
      <el-progress :percentage="batchProgress" :show-text="false" :stroke-width="4" />
    </div>

    <input
      ref="batchInputRef"
      type="file"
      multiple
      :accept="DEMO_DOC_ACCEPT_ATTR"
      style="display: none"
      @change="onBatchFilesSelected"
    />
    <input
      ref="rowInputRef"
      type="file"
      :accept="DEMO_DOC_ACCEPT_ATTR"
      style="display: none"
      @change="onRowFileSelected"
    />

    <div v-if="modelValue.length === 0" class="docs-empty">
      <div class="docs-empty-title">暂未配置该产线的产品相关文档</div>
      <div class="docs-empty-sub">
        可上传产品 PPT、产品方案书、宣传手册、功能彩页或架构图，在公开门户解锁口令后提供直接下载
      </div>
      <el-button
        v-if="!disabled"
        size="small"
        type="primary"
        plain
        :icon="Upload"
        class="mt-2.5"
        @click="triggerBatchUpload"
      >
        立即上传产品文档
      </el-button>
    </div>

    <div v-else class="docs-list">
      <div v-for="(item, idx) in modelValue" :key="item._uid" class="doc-row">
        <!-- 排序 -->
        <div class="doc-order-col">
          <span class="doc-idx font-mono-code">{{ idx + 1 }}</span>
          <div v-if="!disabled" class="order-btns">
            <button
              type="button"
              class="ord-btn"
              title="上移"
              :disabled="idx === 0"
              @click="moveItem(idx, -1)"
            >
              <el-icon :size="11"><ArrowUp /></el-icon>
            </button>
            <button
              type="button"
              class="ord-btn"
              title="下移"
              :disabled="idx === modelValue.length - 1"
              @click="moveItem(idx, 1)"
            >
              <el-icon :size="11"><ArrowDown /></el-icon>
            </button>
          </div>
        </div>

        <!-- 自定义名称 + 附件 -->
        <div class="doc-main">
          <div class="doc-title-row">
            <span
              class="ext-badge font-mono-code"
              :style="
                item.fileExt
                  ? {
                      color: getDemoDocKindMeta(item.fileExt).color,
                      backgroundColor: getDemoDocKindMeta(item.fileExt).bgColor,
                      borderColor: getDemoDocKindMeta(item.fileExt).borderColor
                    }
                  : undefined
              "
            >
              {{ item.fileExt ? getDemoDocKindMeta(item.fileExt).badge : '待传' }}
            </span>

            <el-input
              :model-value="item.title"
              :disabled="disabled"
              size="small"
              maxlength="120"
              placeholder="自定义文档名称（如：产品方案介绍 PPT）"
              @update:model-value="(val: string) => updateTitle(item._uid, val)"
            />
          </div>

          <div class="doc-file-row">
            <template v-if="rowUploadProgress[item._uid] !== undefined">
              <div class="row-uploading">
                <span class="text-xs text-blue-600">
                  正在上传附件... {{ rowUploadProgress[item._uid] }}%
                </span>
                <el-progress
                  :percentage="rowUploadProgress[item._uid]"
                  :show-text="false"
                  :stroke-width="3"
                  style="width: 140px"
                />
              </div>
            </template>

            <template v-else-if="item.obsKey">
              <div class="file-capsule">
                <span class="file-name truncate" :title="item.fileName">{{ item.fileName }}</span>
                <span class="file-size font-mono-code">{{ formatFileSize(item.fileSize) }}</span>
                <span v-if="!item.id" class="unsaved-tag">待保存</span>
              </div>
              <div class="file-ops">
                <el-button
                  v-if="isDemoDocPreviewableExt(item.fileExt)"
                  link
                  size="small"
                  type="primary"
                  :icon="View"
                  :loading="downloadingUid === item._uid"
                  @click="handleOpenDoc(item, true)"
                >
                  预览
                </el-button>
                <el-button
                  link
                  size="small"
                  type="primary"
                  :icon="Download"
                  :loading="downloadingUid === item._uid"
                  @click="handleOpenDoc(item, false)"
                >
                  下载
                </el-button>
                <el-button
                  v-if="!disabled"
                  link
                  size="small"
                  @click="triggerRowUpload(item._uid)"
                >
                  替换附件
                </el-button>
              </div>
            </template>

            <template v-else>
              <span class="text-xs text-amber-600">尚未上传对应附件</span>
              <el-button
                v-if="!disabled"
                size="small"
                type="primary"
                plain
                :icon="Upload"
                @click="triggerRowUpload(item._uid)"
              >
                选择附件上传
              </el-button>
            </template>
          </div>
        </div>

        <!-- 删除 -->
        <el-button
          v-if="!disabled"
          :icon="Delete"
          text
          type="danger"
          size="small"
          class="doc-del-btn"
          title="移除此文档"
          @click="removeItem(item._uid)"
        />
      </div>
    </div>
  </div>
</template>

<style scoped>
.docs-editor {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.docs-toolbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  flex-wrap: wrap;
}

.docs-meta {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.docs-hint {
  font-size: 11.5px;
  color: var(--text-muted);
}

.limit-setting-link {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  padding: 1px 6px;
  border: 1px solid var(--border-subtle);
  border-radius: 5px;
  background: var(--surface-card);
  color: var(--brand-primary);
  font-size: 11px;
  font-family: inherit;
  cursor: pointer;
  transition: all 120ms ease;
}

.limit-setting-link:hover {
  border-color: var(--brand-primary);
  background: var(--brand-soft);
}

.docs-actions {
  display: flex;
  align-items: center;
  gap: 6px;
}

.batch-progress-bar {
  padding: 8px 10px;
  border-radius: 7px;
  border: 1px solid var(--border-subtle);
  background: var(--surface-subtle);
  display: flex;
  flex-direction: column;
  gap: 5px;
}

.batch-progress-text {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  font-size: 11.5px;
  color: var(--text-secondary);
}

.docs-empty {
  padding: 20px 16px;
  border: 1px dashed var(--border-strong);
  border-radius: 8px;
  background: var(--surface-subtle);
  text-align: center;
}

.docs-empty-title {
  font-size: 12.5px;
  font-weight: 600;
  color: var(--text-primary);
}

.docs-empty-sub {
  margin-top: 4px;
  font-size: 11.5px;
  color: var(--text-muted);
  line-height: 1.5;
}

.docs-list {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.doc-row {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  padding: 9px 10px;
  border: 1px solid var(--border-subtle);
  border-radius: 8px;
  background: var(--surface-card);
  transition: border-color 120ms ease;
}

.doc-row:hover {
  border-color: var(--border-strong);
}

.doc-order-col {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 3px;
  padding-top: 3px;
  flex-shrink: 0;
}

.doc-idx {
  font-size: 11px;
  font-weight: 600;
  color: var(--text-muted);
  line-height: 1;
}

.order-btns {
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.ord-btn {
  width: 18px;
  height: 16px;
  border: 1px solid var(--border-subtle);
  border-radius: 4px;
  background: var(--surface-subtle);
  color: var(--text-secondary);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  cursor: pointer;
  padding: 0;
}

.ord-btn:hover:not(:disabled) {
  border-color: var(--brand-primary);
  color: var(--brand-primary);
}

.ord-btn:disabled {
  opacity: 0.35;
  cursor: not-allowed;
}

.doc-main {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.doc-title-row {
  display: flex;
  align-items: center;
  gap: 8px;
}

.ext-badge {
  flex-shrink: 0;
  min-width: 38px;
  height: 22px;
  padding: 0 6px;
  border-radius: 5px;
  border: 1px solid var(--border-default);
  background: var(--surface-subtle);
  color: var(--text-secondary);
  font-size: 10.5px;
  font-weight: 700;
  display: inline-flex;
  align-items: center;
  justify-content: center;
}

.doc-file-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex-wrap: wrap;
}

.row-uploading {
  display: flex;
  align-items: center;
  gap: 10px;
}

.file-capsule {
  min-width: 0;
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 11.5px;
  color: var(--text-secondary);
}

.file-name {
  max-width: 260px;
}

.file-size {
  flex-shrink: 0;
  font-size: 11px;
  color: var(--text-muted);
}

.unsaved-tag {
  flex-shrink: 0;
  font-size: 10px;
  padding: 0 5px;
  line-height: 16px;
  border-radius: 4px;
  background: var(--status-warning-bg, #fffbeb);
  color: var(--status-warning-fg, #b45309);
  border: 1px solid var(--status-warning-border, #fde68a);
}

.file-ops {
  display: flex;
  align-items: center;
  gap: 4px;
  flex-shrink: 0;
}

.doc-del-btn {
  flex-shrink: 0;
  margin-top: 1px;
}
</style>

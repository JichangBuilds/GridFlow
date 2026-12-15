<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue'
import { ElMessage } from 'element-plus'
import {
  CopyDocument,
  Download,
  FullScreen,
  Loading,
  Refresh,
  TopRight,
  WarningFilled,
  ZoomIn,
  ZoomOut
} from '@element-plus/icons-vue'
import {
  formatFileSize,
  getAttachmentKindMeta,
  type AttachmentPreviewMode
} from '@proj-manager/shared'
import HelpMarkdownRenderer from '@/components/help/HelpMarkdownRenderer.vue'
import { copyText } from '@/utils/clipboard'
import { useAttachmentPreviewState } from '@/composables/useAttachmentPreview'

const { previewVisible, activeAttachment, triggerAttachmentDownload } = useAttachmentPreviewState()

const fullscreen = ref(false)
const loading = ref(false)
const errorMsg = ref('')
const textContent = ref('')
const mdViewMode = ref<'rendered' | 'source'>('rendered')
const csvViewMode = ref<'table' | 'source'>('table')
const docxZoom = ref(100)
const docxHostRef = ref<HTMLDivElement | null>(null)

let abortController: AbortController | null = null

const kindMeta = computed(() => getAttachmentKindMeta(activeAttachment.value?.ext))
const previewMode = computed<AttachmentPreviewMode>(() => kindMeta.value.previewMode)
const isCsv = computed(() => (activeAttachment.value?.ext || '').toLowerCase() === 'csv')
const formattedSize = computed(() => formatFileSize(activeAttachment.value?.size))

const parsedCsvRows = computed<string[][]>(() => {
  if (!isCsv.value || !textContent.value) return []
  const rows: string[][] = []
  let row: string[] = []
  let field = ''
  let inQuotes = false
  const src = textContent.value.replace(/^\uFEFF/, '')
  for (let i = 0; i < src.length; i++) {
    const ch = src[i]
    if (inQuotes) {
      if (ch === '"' && src[i + 1] === '"') {
        field += '"'
        i++
      } else if (ch === '"') {
        inQuotes = false
      } else {
        field += ch
      }
    } else if (ch === '"') {
      inQuotes = true
    } else if (ch === ',') {
      row.push(field)
      field = ''
    } else if (ch === '\r') {
      if (src[i + 1] === '\n') i++
      row.push(field)
      rows.push(row)
      row = []
      field = ''
    } else if (ch === '\n') {
      row.push(field)
      rows.push(row)
      row = []
      field = ''
    } else {
      field += ch
    }
  }
  if (field.length > 0 || row.length > 0) {
    row.push(field)
    rows.push(row)
  }
  return rows.slice(0, 500)
})

function decodeTextBuffer(buf: ArrayBuffer): string {
  const bytes = new Uint8Array(buf)
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes)
  } catch {
    try {
      return new TextDecoder('gb18030').decode(bytes)
    } catch {
      return new TextDecoder('utf-8').decode(bytes)
    }
  }
}

function abortPending() {
  if (abortController) {
    abortController.abort()
    abortController = null
  }
}

async function loadPreviewContent() {
  abortPending()
  errorMsg.value = ''
  textContent.value = ''
  if (docxHostRef.value) {
    docxHostRef.value.innerHTML = ''
  }

  const att = activeAttachment.value
  if (!att || !previewVisible.value) return

  const mode = kindMeta.value.previewMode
  if (mode === 'none' || mode === 'pdf') {
    loading.value = false
    return
  }

  loading.value = true
  const controller = new AbortController()
  abortController = controller

  try {
    const res = await fetch(att.url, { signal: controller.signal, credentials: 'same-origin' })
    if (!res.ok) {
      let detail = `加载失败（HTTP ${res.status}）`
      try {
        const json = (await res.json()) as { message?: string }
        if (json?.message) detail = json.message
      } catch {
        // ignore non-JSON error body
      }
      throw new Error(detail)
    }

    const buf = await res.arrayBuffer()
    if (controller.signal.aborted) return

    if (mode === 'markdown' || mode === 'text') {
      textContent.value = decodeTextBuffer(buf)
    } else if (mode === 'docx') {
      const { renderAsync } = await import('docx-preview')
      if (controller.signal.aborted) return
      loading.value = false
      await nextTick()
      const host = docxHostRef.value
      if (!host) return
      host.innerHTML = ''
      await renderAsync(buf, host, undefined, {
        className: 'pm-docx',
        inWrapper: true,
        ignoreWidth: false,
        ignoreHeight: false,
        ignoreFonts: false,
        breakPages: true,
        renderHeaders: true,
        renderFooters: true,
        renderFootnotes: true,
        renderEndnotes: true,
        useBase64URL: true
      })
    }
  } catch (err) {
    if ((err as { name?: string })?.name === 'AbortError') return
    errorMsg.value = err instanceof Error ? err.message : '附件预览加载失败，请下载原文件查看'
  } finally {
    if (abortController === controller) {
      loading.value = false
    }
  }
}

watch(
  () => [previewVisible.value, activeAttachment.value?.url] as const,
  ([open]) => {
    if (!open) {
      abortPending()
      fullscreen.value = false
      return
    }
    mdViewMode.value = 'rendered'
    csvViewMode.value = 'table'
    docxZoom.value = 100
    void loadPreviewContent()
  }
)

onBeforeUnmount(() => {
  abortPending()
})

function handleDownload() {
  if (!activeAttachment.value) return
  triggerAttachmentDownload(activeAttachment.value)
}

function openInNewTab() {
  if (!activeAttachment.value?.url) return
  window.open(activeAttachment.value.url, '_blank', 'noopener,noreferrer')
}

async function copyAllText() {
  if (!textContent.value) return
  try {
    await copyText(textContent.value)
    ElMessage.success('已复制全文内容')
  } catch {
    ElMessage.error('复制失败，请手动选中复制')
  }
}

function adjustZoom(delta: number) {
  docxZoom.value = Math.min(150, Math.max(70, docxZoom.value + delta))
}
</script>

<template>
  <el-dialog
    v-model="previewVisible"
    :fullscreen="fullscreen"
    :width="fullscreen ? '100vw' : 'min(1040px, 95vw)'"
    top="4vh"
    class="pm-attachment-preview-dialog"
    append-to-body
    destroy-on-close
  >
    <template #header>
      <div v-if="activeAttachment" class="preview-header">
        <div class="preview-title-group">
          <span
            class="preview-ext-badge font-mono-code"
            :style="{
              color: kindMeta.color,
              backgroundColor: kindMeta.bgColor,
              borderColor: kindMeta.borderColor
            }"
          >
            {{ kindMeta.badge }}
          </span>
          <div class="min-w-0">
            <div class="preview-filename" :title="activeAttachment.name">
              {{ activeAttachment.name }}
            </div>
            <div class="preview-meta">
              <span>{{ kindMeta.label }}</span>
              <span v-if="formattedSize" class="font-mono-code">· {{ formattedSize }}</span>
            </div>
          </div>
        </div>

        <div class="preview-toolbar">
          <!-- Markdown mode switcher -->
          <el-radio-group
            v-if="previewMode === 'markdown' && !errorMsg"
            v-model="mdViewMode"
            size="small"
          >
            <el-radio-button value="rendered">排版预览</el-radio-button>
            <el-radio-button value="source">源码</el-radio-button>
          </el-radio-group>

          <!-- CSV mode switcher -->
          <el-radio-group
            v-if="previewMode === 'text' && isCsv && !errorMsg"
            v-model="csvViewMode"
            size="small"
          >
            <el-radio-button value="table">表格</el-radio-button>
            <el-radio-button value="source">原文</el-radio-button>
          </el-radio-group>

          <!-- Docx zoom controls -->
          <div v-if="previewMode === 'docx' && !errorMsg" class="zoom-controls">
            <button type="button" class="tool-icon-btn" title="缩小" @click="adjustZoom(-10)">
              <el-icon :size="13"><ZoomOut /></el-icon>
            </button>
            <button type="button" class="zoom-label font-mono-code" title="重置为 100%" @click="docxZoom = 100">
              {{ docxZoom }}%
            </button>
            <button type="button" class="tool-icon-btn" title="放大" @click="adjustZoom(10)">
              <el-icon :size="13"><ZoomIn /></el-icon>
            </button>
          </div>

          <el-button
            v-if="(previewMode === 'markdown' || previewMode === 'text') && textContent && !errorMsg"
            size="small"
            :icon="CopyDocument"
            @click="copyAllText"
          >
            复制全文
          </el-button>

          <el-button
            v-if="previewMode === 'pdf'"
            size="small"
            :icon="TopRight"
            @click="openInNewTab"
          >
            新窗口打开
          </el-button>

          <el-button type="primary" size="small" :icon="Download" @click="handleDownload">
            下载原文件
          </el-button>

          <button
            type="button"
            class="tool-icon-btn"
            :title="fullscreen ? '退出全屏' : '全屏查看'"
            @click="fullscreen = !fullscreen"
          >
            <el-icon :size="14"><FullScreen /></el-icon>
          </button>
        </div>
      </div>
    </template>

    <div v-if="activeAttachment" class="preview-stage" :class="{ 'is-fullscreen': fullscreen }">
      <!-- Loading -->
      <div v-if="loading" class="preview-state">
        <el-icon :size="26" class="is-loading text-blue-600"><Loading /></el-icon>
        <div class="text-sm font-medium text-slate-700 mt-2">正在加载附件预览...</div>
        <div class="text-xs text-slate-400 mt-1">{{ activeAttachment.name }}</div>
      </div>

      <!-- Error fallback -->
      <div v-else-if="errorMsg" class="preview-state">
        <el-icon :size="30" class="text-amber-500"><WarningFilled /></el-icon>
        <div class="text-sm font-semibold text-slate-800 mt-2">在线预览加载失败</div>
        <div class="text-xs text-slate-500 mt-1 max-w-md text-center">{{ errorMsg }}</div>
        <div class="flex items-center gap-2 mt-4">
          <el-button size="small" :icon="Refresh" @click="loadPreviewContent">重试预览</el-button>
          <el-button type="primary" size="small" :icon="Download" @click="handleDownload">
            下载原文件查看
          </el-button>
        </div>
      </div>

      <!-- PDF Preview -->
      <iframe
        v-else-if="previewMode === 'pdf'"
        :src="activeAttachment.url"
        :title="activeAttachment.name"
        class="pdf-frame"
      />

      <!-- Markdown Preview -->
      <div v-else-if="previewMode === 'markdown'" class="doc-scroll-body">
        <div v-if="mdViewMode === 'rendered'" class="md-paper">
          <HelpMarkdownRenderer :content="textContent" empty-hint="该 Markdown 文档内容为空" />
        </div>
        <pre v-else class="raw-source-code"><code>{{ textContent }}</code></pre>
      </div>

      <!-- Text / CSV Preview -->
      <div v-else-if="previewMode === 'text'" class="doc-scroll-body">
        <div v-if="isCsv && csvViewMode === 'table' && parsedCsvRows.length > 0" class="csv-wrap">
          <table class="csv-table">
            <thead>
              <tr>
                <th v-for="(cell, idx) in parsedCsvRows[0]" :key="idx">{{ cell }}</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="(r, rIdx) in parsedCsvRows.slice(1)" :key="rIdx">
                <td v-for="(cell, cIdx) in r" :key="cIdx">{{ cell }}</td>
              </tr>
            </tbody>
          </table>
        </div>
        <pre v-else class="raw-source-code"><code>{{ textContent }}</code></pre>
      </div>

      <!-- DOCX Preview -->
      <div v-else-if="previewMode === 'docx'" class="docx-scroll-body">
        <div
          class="docx-zoom-stage"
          :style="{
            transform: `scale(${docxZoom / 100})`,
            transformOrigin: 'top center'
          }"
        >
          <div ref="docxHostRef" class="docx-host" />
        </div>
      </div>

      <!-- Non-previewable formats (doc/xls/xlsx/ppt/pptx/zip) -->
      <div v-else class="preview-state">
        <div
          class="fallback-badge font-mono-code"
          :style="{
            color: kindMeta.color,
            backgroundColor: kindMeta.bgColor,
            borderColor: kindMeta.borderColor
          }"
        >
          {{ kindMeta.badge }}
        </div>
        <div class="text-base font-semibold text-slate-800 mt-3 max-w-lg text-center break-all">
          {{ activeAttachment.name }}
        </div>
        <div class="text-xs text-slate-500 mt-1.5">
          {{ kindMeta.label }}<span v-if="formattedSize"> · {{ formattedSize }}</span>
        </div>
        <p class="text-xs text-slate-400 mt-2 mb-4 text-center max-w-md leading-relaxed">
          {{
            activeAttachment.ext === 'doc'
              ? '旧版 Word 97-2003 (.doc) 暂不支持浏览器免下载渲染，建议直接下载后使用 Word / WPS 打开（.docx 格式支持直接在线预览）。'
              : '该格式暂不支持浏览器直接免下载预览，请点击下方按钮下载到本地打开。'
          }}
        </p>
        <el-button type="primary" :icon="Download" @click="handleDownload">
          下载原文件
        </el-button>
      </div>
    </div>
  </el-dialog>
</template>

<style scoped>
.preview-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
  padding-right: 26px;
}

.preview-title-group {
  display: flex;
  align-items: center;
  gap: 10px;
  min-width: 0;
  flex: 1;
}

.preview-ext-badge {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 34px;
  height: 34px;
  padding: 0 7px;
  border-radius: 8px;
  border: 1px solid;
  font-size: 11px;
  font-weight: 700;
  flex-shrink: 0;
}

.preview-filename {
  font-size: 14px;
  font-weight: 600;
  color: var(--text-primary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.preview-meta {
  font-size: 11.5px;
  color: var(--text-muted);
  display: flex;
  align-items: center;
  gap: 5px;
  margin-top: 1px;
}

.preview-toolbar {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
  flex-shrink: 0;
}

.zoom-controls {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  padding: 2px;
  border-radius: 6px;
  border: 1px solid var(--border-subtle);
  background: #f8fafc;
}

.zoom-label {
  border: none;
  background: transparent;
  padding: 0 6px;
  font-size: 11.5px;
  color: var(--text-secondary);
  cursor: pointer;
}

.tool-icon-btn {
  width: 26px;
  height: 26px;
  border-radius: 6px;
  border: 1px solid var(--border-subtle);
  background: #ffffff;
  color: var(--text-secondary);
  display: inline-grid;
  place-items: center;
  cursor: pointer;
  transition: border-color 120ms ease, color 120ms ease, background-color 120ms ease;
}

.tool-icon-btn:hover {
  border-color: var(--brand-primary);
  color: var(--brand-primary);
  background: var(--brand-soft);
}

.preview-stage {
  height: 76vh;
  background: #f1f5f9;
  border: 1px solid var(--border-subtle);
  border-radius: 10px;
  overflow: hidden;
  display: flex;
  flex-direction: column;
}

.preview-stage.is-fullscreen {
  height: calc(100vh - 104px);
}

.preview-state {
  flex: 1;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  padding: 32px 24px;
  background: #f8fafc;
}

.fallback-badge {
  width: 60px;
  height: 60px;
  border-radius: 14px;
  border: 1px solid;
  display: grid;
  place-items: center;
  font-size: 18px;
  font-weight: 700;
}

.pdf-frame {
  width: 100%;
  height: 100%;
  border: none;
  background: #525659;
}

.doc-scroll-body {
  flex: 1;
  overflow: auto;
  padding: 20px 24px;
}

.md-paper {
  max-width: 860px;
  margin: 0 auto;
  background: #ffffff;
  border: 1px solid var(--border-subtle);
  border-radius: 10px;
  padding: 24px 32px;
  box-shadow: 0 2px 12px rgba(15, 23, 42, 0.05);
}

.raw-source-code {
  max-width: 920px;
  margin: 0 auto;
  padding: 18px 22px;
  border-radius: 10px;
  border: 1px solid var(--border-subtle);
  background: #ffffff;
  color: #1e293b;
  font-family: var(--font-mono);
  font-size: 12.5px;
  line-height: 1.65;
  white-space: pre-wrap;
  word-break: break-word;
}

.csv-wrap {
  background: #ffffff;
  border: 1px solid var(--border-subtle);
  border-radius: 8px;
  overflow: auto;
}

.csv-table {
  width: 100%;
  border-collapse: collapse;
  font-size: 12.5px;
}

.csv-table th,
.csv-table td {
  padding: 7px 10px;
  border: 1px solid #e2e8f0;
  text-align: left;
  white-space: pre-wrap;
  word-break: break-word;
}

.csv-table th {
  background: #f8fafc;
  font-weight: 600;
  color: #334155;
  position: sticky;
  top: 0;
}

.docx-scroll-body {
  flex: 1;
  overflow: auto;
  padding: 16px;
  background: #e2e8f0;
}

.docx-zoom-stage {
  min-width: fit-content;
}

.docx-host :deep(.pm-docx-wrapper) {
  background: transparent !important;
  padding: 8px 0 24px !important;
}

.docx-host :deep(section.pm-docx) {
  box-shadow: 0 3px 16px rgba(15, 23, 42, 0.12) !important;
  margin-bottom: 16px !important;
}
</style>

<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue'
import { ElMessage, ElMessageBox } from 'element-plus'
import { Download, View, Refresh, ArrowUp, ArrowDown, Plus } from '@element-plus/icons-vue'
import { isAxiosError } from 'axios'
import type { WeeklyReport, WeeklyBlock } from '@proj-manager/shared'
import type { WorkItemQueryParams } from '@/api'
import { apiClient, isRequestCanceled } from '@/api/client'

const props = defineProps<{ sprintId: number; filters?: WorkItemQueryParams; filtered?: boolean }>()
const range = ref<'week' | 'all'>('week')
const entire = ref(false)
const extra = ref('')
const draft = ref<WeeklyReport>()
const busy = ref('')
const url = ref('')
const editing = ref(false)
const editor = ref<HTMLElement>()
const modified = ref(false)
const phase = ref<'progress' | 'plan'>('progress')
const sections = computed(() => draft.value?.[phase.value] ?? [])
const controller = new AbortController()
const params = computed(() => ({
  sprintId: props.sprintId,
  range: range.value,
  extra: extra.value,
  filters: props.filtered && !entire.value ? props.filters : {}
}))
const lastParams = ref('')
const changed = computed(() => !!draft.value && lastParams.value !== JSON.stringify(params.value))
const stats = computed(() => {
  const h = draft.value?.header
  return h
    ? [
        ['迭代需求', h.total],
        ['已上线', h.released],
        ['待上线', h.pending],
        ['开发及联调中', h.active],
        ['上线率', Math.round((h.released * 100) / h.total) + '%']
      ]
    : []
})

const reviewSummary = computed(() => {
  const info = draft.value?.review
  if (!info) return ''
  const parts: string[] = []
  if (info.accepted) parts.push('AI 归纳 ' + info.accepted + ' 组')
  if (info.total > info.accepted) parts.push('规则整理 ' + (info.total - info.accepted) + ' 组')
  if (info.notesKept) parts.push(info.notesKept + ' 条补充事项保留原文')
  return parts.join('，')
})

async function reviewPhase(key: 'progress' | 'plan') {
  phase.value = key
  editing.value = true
  await nextTick()
  editor.value?.querySelector?.('.needs-review')?.scrollIntoView({ block: 'nearest' })
}

function clearPdf() {
  if (url.value) URL.revokeObjectURL(url.value)
  url.value = ''
}
onBeforeUnmount(() => {
  controller.abort()
  clearPdf()
})

watch(
  () => [draft.value?.progress, draft.value?.plan],
  (_, old) => {
    if (old?.[0] === draft.value?.progress && draft.value) {
      modified.value = true
      clearPdf()
    }
  },
  { deep: true, flush: 'sync' }
)

function move(i: number, by: number) {
  const list = sections.value
  list.splice(i + by, 0, ...list.splice(i, 1))
}
function add() {
  const block: WeeklyBlock = {
    group: sections.value.at(-1)?.group || '内部协同',
    label: '',
    text: '',
    ids: []
  }
  sections.value.push(block)
}

async function run(action: 'download' | 'preview' | 'refresh') {
  if (busy.value) return
  const generate = action === 'refresh' || !draft.value || changed.value
  if (generate && modified.value) {
    try {
      await ElMessageBox.confirm('重新生成将替换本次手工修改的内容。', '重新生成周报', {
        confirmButtonText: '重新生成',
        cancelButtonText: '保留原稿'
      })
    } catch {
      return
    }
  }
  busy.value = action
  const config = { signal: controller.signal, timeout: 75000, silentError: true }
  try {
    if (generate) {
      const key = JSON.stringify(params.value)
      const { data } = await apiClient.post<WeeklyReport>('/weekly/draft', params.value, config)
      if (controller.signal.aborted || key !== JSON.stringify(params.value)) return
      clearPdf()
      draft.value = data
      lastParams.value = key
      modified.value = false
      if (action === 'download' && (data.mode === 'fallback' || !data.progress.length)) {
        action = 'preview'
        if (!data.progress.length) ElMessage.info('当前范围暂无可汇报进展，可切换至整个迭代或补充事项')
      }
    }
    const report = draft.value!
    if (!url.value) {
      const { header, signature, progress, plan } = report
      const { data } = await apiClient.post<Blob>(
        '/weekly/pdf',
        { header, signature, progress, plan },
        { ...config, responseType: 'blob' }
      )
      if (controller.signal.aborted) return
      url.value = URL.createObjectURL(data)
    }
    editing.value = false
    if (action === 'download') {
      const link = document.createElement('a')
      link.href = url.value
      link.download = report.header.date + '-研发团队工作周报.pdf'
      link.click()
    }
  } catch (error) {
    if (isRequestCanceled(error)) return
    const payload = isAxiosError(error) ? error.response?.data : null
    const message =
      payload instanceof Blob
        ? await payload
            .text()
            .then((t) => JSON.parse(t).message)
            .catch(() => '')
        : payload?.message
    ElMessage.error(message || '周报生成失败，请稍后重试')
    if (draft.value && !url.value) editing.value = true
  } finally {
    busy.value = ''
  }
}
</script>

<template>
  <div class="weekly">
    <div class="setup">
      <div class="bar">
        <strong>本周工作进展</strong>
        <el-radio-group v-model="range" size="small" :disabled="!!busy">
          <el-radio-button value="week">近 7 天变更</el-radio-button>
          <el-radio-button value="all">整个迭代</el-radio-button>
        </el-radio-group>
        <span>下周计划按未上线事项及截止日期整理</span>
      </div>
      <div v-if="filtered" class="scope">
        <span>{{ entire ? '本次汇报包含整个迭代' : '当前列表有筛选，周报统计和正文仅包含筛选结果' }}</span>
        <el-checkbox v-model="entire" :disabled="!!busy">忽略筛选，生成团队周报</el-checkbox>
      </div>
      <el-input
        v-model="extra"
        type="textarea"
        :disabled="!!busy"
        :rows="2"
        maxlength="2000"
        show-word-limit
        placeholder="补充事项（可选）　每行一条，例如内部协同平台、演示环境等迭代外进展。请勿填写凭据。"
      />
      <div class="bar">
        <el-button
          type="primary"
          :icon="Download"
          :disabled="!!busy"
          :loading="busy === 'download'"
          @click="run('download')"
        >
          {{ draft && !changed ? '下载当前 PDF' : '直接下载 PDF' }}
        </el-button>
        <el-button :icon="View" :disabled="!!busy" :loading="busy === 'preview'" @click="run('preview')">
          {{ editing ? '更新预览' : '预览并微调' }}
        </el-button>
        <el-button
          v-if="draft"
          :icon="Refresh"
          :loading="busy === 'refresh'"
          :disabled="!!busy"
          @click="run('refresh')"
          >重新生成</el-button
        >
        <span v-if="changed" class="notice">设置已变更，下次生成将更新稿件</span>
        <span v-else-if="!draft">A4 · 本周工作进展 / 下周工作计划</span>
      </div>
    </div>
    <div v-if="busy" class="hint">正在整理周报并生成 PDF…</div>
    <template v-if="draft">
      <div class="bar summary">
        <span v-for="[title, value] in stats" :key="title"
          >{{ title }} <strong>{{ value }}</strong></span
        >
        <el-button
          class="right"
          text
          type="primary"
          :disabled="!!busy"
          @click="editing ? run('preview') : (editing = true)"
        >
          {{ editing ? '查看 PDF' : '编辑正文及查看来源' }}
        </el-button>
      </div>
      <div class="bar meta">
        <span
          >{{ draft.header.date }} · {{ draft.header.sprint }} ·
          {{ draft.header.filtered ? '筛选结果' : '全迭代统计' }}</span
        >
        <span>进展范围　{{ draft.range }}</span>
        <span>{{
          {
            ai: 'AI 归纳',
            rules: '本地规则归纳',
            fallback: reviewSummary || '含规则归纳，请核对',
            empty: '暂无汇报内容'
          }[draft.mode]
        }}</span>
      </div>
      <div v-if="draft.review" class="review" role="status">
        <span>{{ draft.review.reasons.join('、') || '补充事项未通过校验' }}。请核对后下载。</span>
        <el-button
          v-if="draft.progress.some((b) => b.review)"
          link
          type="primary"
          :disabled="!!busy"
          @click="reviewPhase('progress')"
        >
          核对本周进展
        </el-button>
        <el-button
          v-if="draft.plan.some((b) => b.review)"
          link
          type="primary"
          :disabled="!!busy"
          @click="reviewPhase('plan')"
        >
          核对下周计划
        </el-button>
      </div>
      <div v-if="!draft.progress.length && !editing && !busy" class="scope">
        暂无本周进展，未开始的工作仅列入计划。可补充事项或切换到整个迭代查看。
      </div>
      <div v-if="editing" ref="editor" class="editor">
        <div class="bar">
          <el-radio-group v-model="phase" size="small">
            <el-radio-button value="progress">本周工作进展</el-radio-button>
            <el-radio-button value="plan">下周工作计划</el-radio-button>
          </el-radio-group>
          <span>清空正文即可隐藏该段，修改仅在本次导出中生效</span>
          <el-button class="right" :disabled="!!busy" :icon="Plus" size="small" @click="add"
            >添加段落</el-button
          >
        </div>
        <div v-for="(block, i) in sections" :key="i" class="block" :class="{ 'needs-review': block.review }">
          <div class="bar">
            <el-input
              v-model="block.group"
              style="width: 150px"
              :disabled="!!busy"
              placeholder="分组"
              maxlength="100"
            />
            <el-input
              v-model="block.label"
              style="width: 160px"
              :disabled="!!busy"
              placeholder="子项目（可选）"
              maxlength="100"
            />
            <el-button text :icon="ArrowUp" :disabled="!!busy || !i" aria-label="上移" @click="move(i, -1)" />
            <el-button
              text
              :icon="ArrowDown"
              :disabled="!!busy || i === sections.length - 1"
              aria-label="下移"
              @click="move(i, 1)"
            />
          </div>
          <el-input
            v-model="block.text"
            type="textarea"
            :disabled="!!busy"
            :autosize="{ minRows: 2, maxRows: 12 }"
            maxlength="6000"
            placeholder="输入汇报内容"
          />
          <div v-if="block.review" class="scope">请核对 · {{ block.review.join('，') }}</div>
          <details v-if="block.ids.length">
            <summary>查看 {{ block.ids.length }} 项来源</summary>
            <p v-for="id in block.ids" :key="id">{{ draft.sources[id] }}</p>
          </details>
        </div>
      </div>
      <iframe v-else-if="url" title="研发团队周报 PDF 预览" :src="url + '#view=FitH'" />
    </template>
    <div v-else-if="!busy" class="hint">
      首页统计所选范围内的全部需求，进展按上方时间范围归纳。下载前可预览、修改内容或核对来源。
    </div>
  </div>
</template>

<style scoped>
.weekly {
  font-size: 13px;
  color: var(--el-text-color-regular);
}
.setup,
.block {
  display: grid;
  gap: 14px;
  padding: 16px;
  background: var(--el-fill-color-light);
  border-radius: 10px;
}
.bar,
.scope {
  display: flex;
  align-items: center;
  gap: 12px;
  flex-wrap: wrap;
}
.bar > span,
.hint,
details {
  font-size: 12px;
  color: var(--el-text-color-secondary);
}
.bar strong {
  color: var(--el-text-color-primary);
  font-size: 14px;
}
.bar .el-button + .el-button {
  margin-left: 0;
}
.bar .right {
  margin-left: auto;
}
.hint {
  padding: 24px 8px;
  text-align: center;
}
.scope,
.bar .notice {
  color: var(--el-color-warning-dark-2);
}
.review {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
  padding: 10px 12px;
  margin-bottom: 12px;
  border-radius: 6px;
  background: var(--el-color-warning-light-9);
  color: var(--el-text-color-primary);
  line-height: 1.6;
}
.review .el-button {
  margin: 0;
}
.summary {
  margin-top: 14px;
  gap: 20px;
}
.meta {
  margin: 4px 0 12px;
}
.editor {
  display: grid;
  gap: 12px;
}
.block {
  gap: 9px;
  background: var(--el-bg-color);
  border: 1px solid var(--el-border-color-light);
}
.needs-review {
  border-color: var(--el-color-warning);
}
details summary {
  cursor: pointer;
  color: var(--el-color-primary);
}
details p {
  margin: 6px 0;
  overflow-wrap: anywhere;
}
iframe {
  width: 100%;
  height: max(540px, 65vh);
  border: 0;
  border-radius: 6px;
}
</style>

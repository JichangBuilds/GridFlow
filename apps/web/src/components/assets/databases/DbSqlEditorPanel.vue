<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { Compartment, EditorState } from '@codemirror/state'
import { EditorView, keymap, lineNumbers, highlightActiveLine, placeholder } from '@codemirror/view'
import { defaultKeymap, history, historyKeymap } from '@codemirror/commands'
import { defaultHighlightStyle, syntaxHighlighting } from '@codemirror/language'
import { autocompletion } from '@codemirror/autocomplete'
import { sql, MySQL } from '@codemirror/lang-sql'
import {
  CaretRight,
  Clock,
  Close,
  Collection,
  Cpu,
  Lock,
  MagicStick,
  Plus,
  Unlock,
  VideoPause
} from '@element-plus/icons-vue'

export interface SqlTabItem {
  id: string
  title: string
  sql: string
}

const props = defineProps<{
  tabs: SqlTabItem[]
  activeTabId: string
  running: boolean
  explaining: boolean
  isReadOnly: boolean
  canWrite: boolean
  maxRows: number
  schemaCompletion: Record<string, string[]>
}>()

const emit = defineEmits<{
  'update:activeTabId': [id: string]
  'update:maxRows': [rows: number]
  'update:tabSql': [tabId: string, sql: string]
  addTab: []
  closeTab: [tabId: string]
  run: [sqlToRun: string]
  cancel: []
  explain: [sqlToExplain: string]
  saveSnippet: [sqlText: string]
  openHistory: []
}>()

const editorHost = ref<HTMLElement | null>(null)
let view: EditorView | null = null
const sqlLangCompartment = new Compartment()
let syncingExternal = false

function currentTab() {
  return props.tabs.find((t) => t.id === props.activeTabId) ?? props.tabs[0]
}

function getEffectiveSql(): string {
  if (!view) return currentTab()?.sql ?? ''
  const sel = view.state.selection.main
  if (sel.from !== sel.to) {
    const selected = view.state.sliceDoc(sel.from, sel.to).trim()
    if (selected) return selected
  }
  return view.state.doc.toString()
}

function formatSqlLite(raw: string): string {
  const keywords = [
    'SELECT', 'FROM', 'WHERE', 'LEFT JOIN', 'RIGHT JOIN', 'INNER JOIN', 'JOIN',
    'GROUP BY', 'ORDER BY', 'HAVING', 'LIMIT', 'OFFSET', 'UNION ALL', 'UNION',
    'INSERT INTO', 'VALUES', 'UPDATE', 'SET', 'DELETE FROM'
  ]
  let text = raw.replace(/\s+/g, ' ').trim()
  for (const kw of keywords) {
    const re = new RegExp(`\\b${kw.replace(/\s+/g, '\\s+')}\\b`, 'gi')
    text = text.replace(re, (m) => `\n${m.toUpperCase()}`)
  }
  return text.replace(/^\n+/, '').replace(/\n{3,}/g, '\n\n')
}

function handleFormat() {
  if (!view) return
  const cur = view.state.doc.toString()
  if (!cur.trim()) return
  const formatted = formatSqlLite(cur)
  view.dispatch({
    changes: { from: 0, to: cur.length, insert: formatted }
  })
}

const editorTheme = EditorView.theme({
  '&': {
    height: '100%',
    fontSize: '13px',
    fontFamily: "'JetBrains Mono', ui-monospace, SFMono-Regular, Menlo, monospace",
    backgroundColor: '#ffffff'
  },
  '.cm-scroller': {
    overflow: 'auto',
    lineHeight: '1.6'
  },
  '.cm-content': {
    padding: '10px 8px'
  },
  '.cm-gutters': {
    backgroundColor: '#f8fafc',
    color: '#94a3b8',
    borderRight: '1px solid #e2e8f0'
  },
  '.cm-activeLine': {
    backgroundColor: '#f8fafc'
  },
  '&.cm-focused': {
    outline: 'none'
  }
})

onMounted(() => {
  if (!editorHost.value) return
  const runBinding = keymap.of([
    {
      key: 'Mod-Enter',
      run: () => {
        if (!props.running) emit('run', getEffectiveSql())
        return true
      }
    }
  ])

  const state = EditorState.create({
    doc: currentTab()?.sql ?? '',
    extensions: [
      lineNumbers(),
      highlightActiveLine(),
      history(),
      syntaxHighlighting(defaultHighlightStyle, { fallback: true }),
      sqlLangCompartment.of(
        sql({
          dialect: MySQL,
          schema: props.schemaCompletion,
          upperCaseKeywords: true
        })
      ),
      autocompletion(),
      placeholder('-- 输入 SQL 语句，支持 ⌘/Ctrl + Enter 运行（选中片段时仅执行选中部分）\nSELECT * FROM ... LIMIT 50;'),
      runBinding,
      keymap.of([...defaultKeymap, ...historyKeymap]),
      editorTheme,
      EditorView.updateListener.of((update) => {
        if (!update.docChanged || syncingExternal) return
        emit('update:tabSql', props.activeTabId, update.state.doc.toString())
      })
    ]
  })

  view = new EditorView({ state, parent: editorHost.value })
})

watch(
  () => props.activeTabId,
  () => {
    if (!view) return
    const nextDoc = currentTab()?.sql ?? ''
    if (view.state.doc.toString() === nextDoc) return
    syncingExternal = true
    view.dispatch({
      changes: { from: 0, to: view.state.doc.length, insert: nextDoc }
    })
    syncingExternal = false
  }
)

watch(
  () => currentTab()?.sql,
  (nextDoc) => {
    if (!view || nextDoc === undefined) return
    if (view.state.doc.toString() === nextDoc) return
    syncingExternal = true
    view.dispatch({
      changes: { from: 0, to: view.state.doc.length, insert: nextDoc }
    })
    syncingExternal = false
  }
)

watch(
  () => props.schemaCompletion,
  (nextSchema) => {
    if (!view) return
    view.dispatch({
      effects: sqlLangCompartment.reconfigure(
        sql({
          dialect: MySQL,
          schema: nextSchema,
          upperCaseKeywords: true
        })
      )
    })
  },
  { deep: true }
)

onBeforeUnmount(() => {
  view?.destroy()
  view = null
})
</script>

<template>
  <div class="editor-panel">
    <!-- Query Tabs Strip -->
    <div class="tabs-bar">
      <div class="tabs-list">
        <div
          v-for="tab in tabs"
          :key="tab.id"
          class="sql-tab"
          :class="{ 'is-active': tab.id === activeTabId }"
          @click="emit('update:activeTabId', tab.id)"
        >
          <span class="truncate">{{ tab.title }}</span>
          <button
            v-if="tabs.length > 1"
            type="button"
            class="tab-close"
            title="关闭标签页"
            @click.stop="emit('closeTab', tab.id)"
          >
            <el-icon :size="11"><Close /></el-icon>
          </button>
        </div>
        <button type="button" class="tab-add" title="新建查询标签页" @click="emit('addTab')">
          <el-icon :size="12"><Plus /></el-icon>
        </button>
      </div>

      <span class="mode-badge" :class="isReadOnly || !canWrite ? 'is-ro' : 'is-rw'">
        <el-icon :size="11">
          <Lock v-if="isReadOnly || !canWrite" />
          <Unlock v-else />
        </el-icon>
        <span>
          {{
            isReadOnly
              ? '只读锁已启用'
              : !canWrite
                ? '仅只读查询权限'
                : '读写模式（写操作需二次确认）'
          }}
        </span>
      </span>
    </div>

    <!-- Action Toolbar -->
    <div class="editor-toolbar">
      <el-button
        v-if="!running"
        size="small"
        type="primary"
        :icon="CaretRight"
        @click="emit('run', getEffectiveSql())"
      >
        执行 (⌘↵)
      </el-button>
      <el-button v-else size="small" type="danger" :icon="VideoPause" @click="emit('cancel')">
        取消执行
      </el-button>

      <el-button
        size="small"
        plain
        :icon="Cpu"
        :loading="explaining"
        :disabled="running"
        @click="emit('explain', getEffectiveSql())"
      >
        EXPLAIN
      </el-button>

      <el-button size="small" plain :icon="MagicStick" @click="handleFormat">格式化</el-button>

      <el-button size="small" plain :icon="Collection" @click="emit('saveSnippet', getEffectiveSql())">
        收藏片段
      </el-button>

      <el-button size="small" plain :icon="Clock" @click="emit('openHistory')">
        历史 / 片段
      </el-button>

      <div class="toolbar-right">
        <span class="limit-label">行数上限</span>
        <el-select
          :model-value="maxRows"
          size="small"
          style="width: 88px"
          @update:model-value="emit('update:maxRows', Number($event))"
        >
          <el-option :value="100" label="100 行" />
          <el-option :value="500" label="500 行" />
          <el-option :value="1000" label="1000 行" />
          <el-option :value="2000" label="2000 行" />
        </el-select>
      </div>
    </div>

    <!-- CodeMirror Host -->
    <div ref="editorHost" class="cm-host" />
  </div>
</template>

<style scoped>
.editor-panel {
  height: 100%;
  display: flex;
  flex-direction: column;
  min-height: 0;
  background: #ffffff;
}

.tabs-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 5px 10px 0;
  background: oklch(0.975 0.005 250);
  border-bottom: 1px solid var(--border-subtle);
  flex-shrink: 0;
}

.tabs-list {
  display: flex;
  align-items: center;
  gap: 4px;
  overflow-x: auto;
  min-width: 0;
}

.sql-tab {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  max-width: 150px;
  height: 28px;
  padding: 0 10px;
  border-radius: 7px 7px 0 0;
  border: 1px solid transparent;
  border-bottom: none;
  color: var(--text-secondary);
  font-size: 12px;
  cursor: pointer;
  white-space: nowrap;
}

.sql-tab:hover {
  color: var(--text-primary);
}

.sql-tab.is-active {
  background: #ffffff;
  border-color: var(--border-subtle);
  color: var(--brand-primary);
  font-weight: 600;
  margin-bottom: -1px;
  padding-bottom: 1px;
}

.tab-close {
  width: 16px;
  height: 16px;
  border: none;
  border-radius: 4px;
  background: transparent;
  color: var(--text-muted);
  display: inline-grid;
  place-items: center;
  cursor: pointer;
}

.tab-close:hover {
  background: oklch(0.92 0.01 250);
  color: var(--text-primary);
}

.tab-add {
  width: 24px;
  height: 24px;
  margin-bottom: 3px;
  border-radius: 5px;
  border: 1px dashed var(--border-default);
  background: transparent;
  color: var(--text-muted);
  display: inline-grid;
  place-items: center;
  cursor: pointer;
}

.tab-add:hover {
  border-color: var(--brand-primary);
  color: var(--brand-primary);
}

.mode-badge {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  height: 21px;
  margin-bottom: 4px;
  padding: 0 8px;
  border-radius: 999px;
  font-size: 11px;
  font-weight: 600;
  white-space: nowrap;
  flex-shrink: 0;
}

.mode-badge.is-ro {
  background: #eff6ff;
  color: #1d4ed8;
  border: 1px solid #bfdbfe;
}

.mode-badge.is-rw {
  background: #fffbeb;
  color: #b45309;
  border: 1px solid #fde68a;
}

.editor-toolbar {
  padding: 7px 10px;
  border-bottom: 1px solid var(--border-subtle);
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
  flex-shrink: 0;
}

.toolbar-right {
  margin-left: auto;
  display: inline-flex;
  align-items: center;
  gap: 6px;
}

.limit-label {
  font-size: 11.5px;
  color: var(--text-muted);
}

.cm-host {
  flex: 1;
  min-height: 0;
  overflow: hidden;
}
</style>

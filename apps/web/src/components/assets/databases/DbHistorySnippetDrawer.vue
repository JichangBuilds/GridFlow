<script setup lang="ts">
import { ref, watch } from 'vue'
import dayjs from 'dayjs'
import { ElMessage, ElMessageBox } from 'element-plus'
import { Delete, Plus, Promotion, Search } from '@element-plus/icons-vue'
import type { DatabaseQueryLogDTO, DatabaseSnippetDTO, DatabaseSnippetScope } from '@proj-manager/shared'
import { databaseApi } from '@/api'
import AppDrawer from '@/components/common/AppDrawer.vue'

const props = defineProps<{
  open: boolean
  databaseId: number
  initialTab?: 'history' | 'snippets'
}>()

const emit = defineEmits<{
  close: []
  applySql: [sql: string]
}>()

const activeTab = ref<'history' | 'snippets'>('history')
const historyScope = ref<'MINE' | 'ALL'>('MINE')
const canViewAllHistory = ref(false)
const historyPage = ref(1)
const historyTotal = ref(0)
const historyRows = ref<DatabaseQueryLogDTO[]>([])
const loadingHistory = ref(false)

const snippetKeyword = ref('')
const snippetScope = ref<'' | DatabaseSnippetScope>('')
const snippetRows = ref<DatabaseSnippetDTO[]>([])
const loadingSnippets = ref(false)

const createOpen = ref(false)
const draftTitle = ref('')
const draftScope = ref<DatabaseSnippetScope>('PERSONAL')
const draftSql = ref('')
const draftRemark = ref('')
const savingSnippet = ref(false)

const STATUS_META: Record<string, { label: string; color: string; bg: string }> = {
  SUCCESS: { label: '成功', color: '#15803d', bg: '#f0fdf4' },
  ERROR: { label: '报错', color: '#b91c1c', bg: '#fef2f2' },
  BLOCKED: { label: '拦截', color: '#b45309', bg: '#fffbeb' },
  TIMEOUT: { label: '超时', color: '#c2410c', bg: '#fff7ed' },
  CANCELLED: { label: '取消', color: '#475569', bg: '#f1f5f9' }
}

async function fetchHistory() {
  loadingHistory.value = true
  try {
    const res = await databaseApi.listHistory(props.databaseId, {
      scope: historyScope.value,
      page: historyPage.value,
      pageSize: 25
    })
    historyRows.value = res.items
    historyTotal.value = res.total
    canViewAllHistory.value = res.canViewAll
  } finally {
    loadingHistory.value = false
  }
}

async function fetchSnippets() {
  loadingSnippets.value = true
  try {
    snippetRows.value = await databaseApi.listSnippets({
      databaseId: props.databaseId,
      scope: snippetScope.value || undefined,
      keyword: snippetKeyword.value.trim() || undefined
    })
  } finally {
    loadingSnippets.value = false
  }
}

watch(
  () => props.open,
  (val) => {
    if (!val) return
    activeTab.value = props.initialTab ?? 'history'
    void fetchHistory()
    void fetchSnippets()
  }
)

watch([historyScope, historyPage], () => {
  if (props.open) void fetchHistory()
})

watch([snippetScope, snippetKeyword], () => {
  if (props.open) void fetchSnippets()
})

function openCreateSnippet() {
  draftTitle.value = ''
  draftScope.value = 'PERSONAL'
  draftSql.value = ''
  draftRemark.value = ''
  createOpen.value = true
}

async function handleCreateSnippet() {
  if (!draftTitle.value.trim() || !draftSql.value.trim()) {
    ElMessage.warning('请填写片段标题与 SQL 内容')
    return
  }
  savingSnippet.value = true
  try {
    await databaseApi.createSnippet({
      title: draftTitle.value.trim(),
      databaseId: props.databaseId,
      sqlText: draftSql.value.trim(),
      scope: draftScope.value,
      remark: draftRemark.value.trim() || null
    })
    ElMessage.success('SQL 片段已保存')
    createOpen.value = false
    await fetchSnippets()
  } finally {
    savingSnippet.value = false
  }
}

async function handleDeleteSnippet(row: DatabaseSnippetDTO) {
  try {
    await ElMessageBox.confirm(`确认删除 SQL 片段「${row.title}」吗？`, '删除片段', { type: 'warning' })
  } catch {
    return
  }
  await databaseApi.deleteSnippet(row.id)
  ElMessage.success('已删除片段')
  await fetchSnippets()
}

function useSql(sql: string) {
  emit('applySql', sql)
  emit('close')
}
</script>

<template>
  <AppDrawer :model-value="open" title="SQL 执行历史与常用片段" size="lg" @closed="emit('close')">
    <div class="hs-wrap">
      <div class="hs-tabs">
        <button type="button" class="hs-tab" :class="{ 'is-active': activeTab === 'history' }" @click="activeTab = 'history'">
          执行历史 ({{ historyTotal }})
        </button>
        <button type="button" class="hs-tab" :class="{ 'is-active': activeTab === 'snippets' }" @click="activeTab = 'snippets'">
          常用 SQL 片段 ({{ snippetRows.length }})
        </button>
      </div>

      <!-- History Tab -->
      <div v-if="activeTab === 'history'" class="hs-body">
        <div class="hs-toolbar">
          <el-radio-group v-if="canViewAllHistory" v-model="historyScope" size="small">
            <el-radio-button value="MINE">仅看本人</el-radio-button>
            <el-radio-button value="ALL">全部成员审计</el-radio-button>
          </el-radio-group>
          <span class="text-xs text-slate-400 ml-auto font-mono-code">共 {{ historyTotal }} 条执行记录</span>
        </div>

        <div v-loading="loadingHistory" class="hs-list">
          <div v-if="historyRows.length === 0" class="hs-empty">暂无 SQL 执行历史</div>
          <div v-for="item in historyRows" :key="item.id" class="hs-card">
            <div class="hs-card-head">
              <span
                class="status-tag"
                :style="{
                  color: STATUS_META[item.status]?.color,
                  backgroundColor: STATUS_META[item.status]?.bg
                }"
              >
                {{ STATUS_META[item.status]?.label || item.status }}
              </span>
              <span class="stmt-mini font-mono-code">{{ item.statementType }}</span>
              <span v-if="item.schemaName" class="text-xs text-slate-500 font-mono-code">{{ item.schemaName }}</span>
              <span class="text-xs text-slate-400 font-mono-code">
                {{ item.durationMs }}ms
                <template v-if="item.rowCount != null"> · {{ item.rowCount }}行</template>
                <template v-else-if="item.affectedRows != null"> · 影响{{ item.affectedRows }}行</template>
              </span>
              <span class="text-xs text-slate-400 ml-auto">
                {{ item.operatorName }} · {{ dayjs(item.createdAt).format('MM-DD HH:mm:ss') }}
              </span>

            </div>
            <span class="text-xs text-slate-400">审计仅保留执行摘要，SQL 原文未保存</span>
            <div v-if="item.errorMessage" class="hs-err">{{ item.errorMessage }}</div>
          </div>
        </div>

        <div class="hs-pager">
          <el-pagination
            v-model:current-page="historyPage"
            small
            background
            :page-size="25"
            :total="historyTotal"
            layout="total, prev, pager, next"
          />
        </div>
      </div>

      <!-- Snippets Tab -->
      <div v-else class="hs-body">
        <div class="hs-toolbar">
          <el-input
            v-model="snippetKeyword"
            size="small"
            clearable
            :prefix-icon="Search"
            placeholder="搜索片段标题或 SQL..."
            style="width: 220px"
          />
          <el-select v-model="snippetScope" size="small" clearable placeholder="可见范围" style="width: 112px">
            <el-option value="PERSONAL" label="仅本人" />
            <el-option value="TEAM" label="团队共享" />
          </el-select>
          <el-button size="small" type="primary" :icon="Plus" class="ml-auto" @click="openCreateSnippet">
            新建片段
          </el-button>
        </div>

        <div v-loading="loadingSnippets" class="hs-list">
          <div v-if="snippetRows.length === 0" class="hs-empty">暂无常用 SQL 片段，点击右上角创建</div>
          <div v-for="sn in snippetRows" :key="sn.id" class="hs-card">
            <div class="hs-card-head">
              <span class="font-semibold text-xs text-slate-800">{{ sn.title }}</span>
              <span class="scope-tag" :class="sn.scope === 'TEAM' ? 'is-team' : 'is-personal'">
                {{ sn.scope === 'TEAM' ? '团队共享' : '个人' }}
              </span>
              <span class="text-xs text-slate-400 ml-auto">{{ sn.ownerName }}</span>
              <el-button size="small" link type="primary" :icon="Promotion" @click="useSql(sn.sqlText)">
                载入
              </el-button>
              <el-button
                v-if="sn.canEdit"
                size="small"
                link
                type="danger"
                :icon="Delete"
                @click="handleDeleteSnippet(sn)"
              />
            </div>
            <div v-if="sn.remark" class="text-xs text-slate-500">{{ sn.remark }}</div>
            <pre class="hs-sql font-mono-code">{{ sn.sqlText }}</pre>
          </div>
        </div>
      </div>
    </div>

    <el-dialog v-model="createOpen" title="保存常用 SQL 片段" width="540px" append-to-body>
      <el-form label-position="top">
        <el-form-item label="片段标题" required>
          <el-input v-model="draftTitle" placeholder="如：按订单号排查支付流水" />
        </el-form-item>
        <el-form-item label="共享范围">
          <el-radio-group v-model="draftScope" size="small">
            <el-radio-button value="PERSONAL">仅自己可见</el-radio-button>
            <el-radio-button value="TEAM">团队共享</el-radio-button>
          </el-radio-group>
        </el-form-item>
        <el-form-item label="SQL 正文" required>
          <p class="text-xs text-slate-500">正文加密保存。共享后该库有查询权限的成员可查看，切勿填写真实密码或令牌。</p>
          <el-input v-model="draftSql" type="textarea" :rows="6" class="font-mono-code" />
        </el-form-item>
        <el-form-item label="备注说明（可选）">
          <el-input v-model="draftRemark" placeholder="填写参数替换说明等" />
        </el-form-item>
      </el-form>
      <template #footer>
        <el-button @click="createOpen = false">取消</el-button>
        <el-button type="primary" :loading="savingSnippet" @click="handleCreateSnippet">保存</el-button>
      </template>
    </el-dialog>
  </AppDrawer>
</template>

<style scoped>
.hs-wrap {
  height: 100%;
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.hs-tabs {
  display: flex;
  gap: 6px;
  border-bottom: 1px solid var(--border-subtle);
}

.hs-tab {
  height: 32px;
  padding: 0 12px;
  border: none;
  border-bottom: 2px solid transparent;
  background: transparent;
  color: var(--text-secondary);
  font-size: 12.5px;
  font-weight: 500;
  cursor: pointer;
}

.hs-tab.is-active {
  color: var(--brand-primary);
  border-bottom-color: var(--brand-primary);
  font-weight: 700;
}

.hs-body {
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.hs-toolbar {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.hs-list {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.hs-empty {
  text-align: center;
  padding: 36px 12px;
  color: var(--text-muted);
  font-size: 12.5px;
}

.hs-card {
  padding: 10px 12px;
  border-radius: 8px;
  border: 1px solid var(--border-subtle);
  background: var(--surface-subtle);
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.hs-card-head {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}

.status-tag {
  padding: 1px 6px;
  border-radius: 4px;
  font-size: 10.5px;
  font-weight: 700;
}

.stmt-mini {
  padding: 1px 5px;
  border-radius: 4px;
  background: var(--surface-track);
  color: var(--text-secondary);
  font-size: 10.5px;
  font-weight: 600;
}

.scope-tag {
  padding: 1px 6px;
  border-radius: 4px;
  font-size: 10.5px;
  font-weight: 600;
}

.scope-tag.is-team {
  background: var(--status-info-bg);
  color: var(--status-info-fg);
}

.scope-tag.is-personal {
  background: var(--surface-track);
  color: var(--text-secondary);
}

.hs-sql {
  margin: 0;
  padding: 8px 10px;
  border-radius: 6px;
  background: var(--surface-card);
  border: 1px solid var(--border-subtle);
  color: var(--text-primary);
  font-size: 11.5px;
  line-height: 1.5;
  max-height: 140px;
  overflow: auto;
  white-space: pre-wrap;
  word-break: break-all;
}

.hs-err {
  padding: 5px 8px;
  border-radius: 5px;
  background: var(--status-danger-bg);
  color: var(--status-danger-fg);
  font-size: 11.5px;
}

.hs-pager {
  display: flex;
  justify-content: flex-end;
}
</style>

<script setup lang="ts">
import { computed, reactive, ref, watch } from 'vue'
import dayjs from 'dayjs'
import { ElMessage } from 'element-plus'
import { WarningFilled } from '@element-plus/icons-vue'
import {
  DEFAULT_SELF_WEIGHT,
  getSprintStatusMeta,
  type PerformanceCycleDetailDTO,
  type PerformanceCyclePreviewDTO
} from '@proj-manager/shared'
import { performanceApi } from '@/api/performance'
import AppDrawer from '@/components/common/AppDrawer.vue'

const props = defineProps<{
  modelValue: boolean
  editingCycle?: PerformanceCycleDetailDTO | null
}>()

const emit = defineEmits<{
  'update:modelValue': [value: boolean]
  saved: [cycle: PerformanceCycleDetailDTO]
}>()

const WEIGHT_PRESETS = [
  { selfPct: 30, label: '30% 自评 / 70% 管理' },
  { selfPct: 40, label: '40% 自评 / 60% 管理（默认）' },
  { selfPct: 50, label: '50% 自评 / 50% 管理' }
]

const isEdit = computed(() => Boolean(props.editingCycle))
const loadingPreview = ref(false)
const submitting = ref(false)
const preview = ref<PerformanceCyclePreviewDTO | null>(null)
const titleTouched = ref(false)
const membersTouched = ref(false)

const form = reactive({
  month: dayjs().subtract(1, 'month').format('YYYY-MM'),
  title: '',
  sprintIds: [] as number[],
  memberUserIds: [] as number[],
  selfReviewEnabled: true,
  selfWeightPercent: Math.round(DEFAULT_SELF_WEIGHT * 100),
  selfReviewDeadline: '',
  allowSelfView: true,
  remark: ''
})

const managerWeightPercent = computed(() => Math.max(0, 100 - form.selfWeightPercent))

async function loadPreview(sprintIdsOverride?: number[]) {
  if (!form.month) return
  loadingPreview.value = true
  try {
    const res = await performanceApi.preview({
      month: form.month,
      sprintIds: sprintIdsOverride,
      cycleId: props.editingCycle?.id
    })
    preview.value = res
    if (sprintIdsOverride === undefined) {
      form.sprintIds = [...res.selectedSprintIds]
    }
    if (!titleTouched.value) {
      form.title = res.suggestedTitle
    }
    if (!membersTouched.value) {
      const recommendedIds = res.members.filter((m) => m.recommended).map((m) => m.id)
      form.memberUserIds =
        recommendedIds.length > 0 ? recommendedIds : res.members.map((m) => m.id)
    }
  } finally {
    loadingPreview.value = false
  }
}

watch(
  () => props.modelValue,
  async (open) => {
    if (!open) return
    if (props.editingCycle) {
      const c = props.editingCycle
      form.month = c.month
      form.title = c.title
      form.sprintIds = c.sprints
        .map((s) => s.sprintId)
        .filter((id): id is number => typeof id === 'number')
      form.memberUserIds = c.members.map((m) => m.userId)
      form.selfReviewEnabled = c.selfReviewEnabled
      form.selfWeightPercent = Math.round((c.selfWeight ?? DEFAULT_SELF_WEIGHT) * 100)
      form.selfReviewDeadline = c.selfReviewDeadline || ''
      form.allowSelfView = c.allowSelfView
      form.remark = c.remark || ''
      titleTouched.value = true
      membersTouched.value = true
      await loadPreview([...form.sprintIds])
    } else {
      form.month = dayjs().subtract(1, 'month').format('YYYY-MM')
      form.title = ''
      form.sprintIds = []
      form.memberUserIds = []
      form.selfReviewEnabled = true
      form.selfWeightPercent = Math.round(DEFAULT_SELF_WEIGHT * 100)
      form.selfReviewDeadline = ''
      form.allowSelfView = true
      form.remark = ''
      titleTouched.value = false
      membersTouched.value = false
      await loadPreview()
    }
  }
)

async function handleMonthChange() {
  if (isEdit.value) return
  titleTouched.value = false
  membersTouched.value = false
  await loadPreview()
}

async function toggleSprint(sprintId: number) {
  const idx = form.sprintIds.indexOf(sprintId)
  if (idx >= 0) {
    form.sprintIds.splice(idx, 1)
  } else {
    form.sprintIds.push(sprintId)
  }
  await loadPreview([...form.sprintIds])
}

function toggleMember(userId: number) {
  membersTouched.value = true
  const idx = form.memberUserIds.indexOf(userId)
  if (idx >= 0) {
    form.memberUserIds.splice(idx, 1)
  } else {
    form.memberUserIds.push(userId)
  }
}

function selectWithTasks() {
  if (!preview.value) return
  membersTouched.value = true
  form.memberUserIds = preview.value.members
    .filter((m) => m.taskCountInSprints > 0)
    .map((m) => m.id)
}

function selectAllMembers() {
  if (!preview.value) return
  membersTouched.value = true
  form.memberUserIds = preview.value.members.map((m) => m.id)
}

function clearMembers() {
  membersTouched.value = true
  form.memberUserIds = []
}

const existingConflict = computed(
  () => !isEdit.value && Boolean(preview.value?.existingCycleId)
)

const canSubmit = computed(
  () =>
    !submitting.value &&
    !existingConflict.value &&
    Boolean(form.month) &&
    form.sprintIds.length > 0 &&
    form.memberUserIds.length > 0
)

async function handleSubmit() {
  if (!canSubmit.value) return
  submitting.value = true
  try {
    const selfReviewDeadline =
      form.selfReviewEnabled && form.selfReviewDeadline ? form.selfReviewDeadline : null
    const selfWeight = Math.round(form.selfWeightPercent) / 100

    let cycle: PerformanceCycleDetailDTO
    if (isEdit.value && props.editingCycle) {
      cycle = await performanceApi.updateCycle(props.editingCycle.id, {
        title: form.title.trim() || undefined,
        sprintIds: [...form.sprintIds],
        memberUserIds: [...form.memberUserIds],
        selfReviewEnabled: form.selfReviewEnabled,
        selfReviewDeadline,
        selfWeight,
        allowSelfView: form.allowSelfView,
        remark: form.remark.trim() || null
      })
      ElMessage.success('考核周期配置已更新并同步迭代任务')
    } else {
      cycle = await performanceApi.createCycle({
        month: form.month,
        title: form.title.trim() || undefined,
        sprintIds: [...form.sprintIds],
        memberUserIds: [...form.memberUserIds],
        selfReviewEnabled: form.selfReviewEnabled,
        selfReviewDeadline,
        selfWeight,
        allowSelfView: form.allowSelfView,
        remark: form.remark.trim() || null
      })
      ElMessage.success(
        cycle.selfReviewEnabled
          ? `已创建 ${cycle.month} 绩效考核（共 ${cycle.taskCount} 条任务），研发成员现在可进入自评`
          : `已创建 ${cycle.month} 绩效考核，共汇总 ${cycle.taskCount} 条任务细项`
      )
    }
    emit('saved', cycle)
    emit('update:modelValue', false)
  } finally {
    submitting.value = false
  }
}
</script>

<template>
  <AppDrawer
    :model-value="modelValue"
    size="md"
    mode="form"
    :title="isEdit ? '调整考核周期与自评配置' : '新建月度绩效考核'"
    :subtitle="
      isEdit
        ? '调整草稿期绑定的双周迭代、参评名单或自评权重，已录入的自评分与管理复评分会自动保留'
        : '默认选择上个月并匹配该月双周迭代与非管理研发成员，支持 40% 员工自评 + 60% 管理复评加权计分'
    "
    @update:model-value="emit('update:modelValue', $event)"
  >
    <el-form v-loading="loadingPreview" label-position="top" size="small">
      <!-- 分区 1：基础考核信息 -->
      <div class="drawer-section">
        <div class="drawer-section-title">基础信息</div>
        <div class="grid grid-cols-2 gap-3">
          <el-form-item label="考核月份" required>
            <el-date-picker
              v-model="form.month"
              type="month"
              value-format="YYYY-MM"
              format="YYYY年MM月"
              :disabled="isEdit"
              :clearable="false"
              style="width: 100%"
              @change="handleMonthChange"
            />
          </el-form-item>
          <el-form-item label="考核周期名称" required>
            <el-input
              v-model="form.title"
              placeholder="例如：2026年11月研发团队绩效考核"
              maxlength="100"
              @input="titleTouched = true"
            />
          </el-form-item>
        </div>

        <div v-if="existingConflict" class="inline-alert is-danger mb-2">
          <el-icon><WarningFilled /></el-icon>
          <span>{{ form.month }} 已存在绩效考核记录，请直接关闭抽屉切换至该月份进行维护。</span>
        </div>

        <el-form-item label="月度备注（可选）" class="mb-0">
          <el-input
            v-model="form.remark"
            type="textarea"
            :rows="2"
            placeholder="记录本月考核背景或评审口径说明"
            maxlength="2000"
          />
        </el-form-item>
      </div>

      <!-- 分区 2：关联当月双周迭代 -->
      <div class="drawer-section">
        <div class="section-head-row">
          <div class="drawer-section-title mb-0">
            关联双周迭代
            <span class="count-pill font-mono-code">已选 {{ form.sprintIds.length }}</span>
          </div>
          <span class="section-tip">仅展示 {{ form.month }} 对应的双周迭代，跨月结转未完成项会自动纳入</span>
        </div>

        <div v-if="preview && preview.sprints.length > 0" class="sprint-grid mt-2.5">
          <button
            v-for="sp in preview.sprints"
            :key="sp.id"
            type="button"
            class="sprint-card"
            :class="{ 'is-selected': form.sprintIds.includes(sp.id) }"
            @click="toggleSprint(sp.id)"
          >
            <div class="sprint-card-top">
              <span class="sprint-name">{{ sp.name }}</span>
              <span
                class="pm-pill compact-pill"
                :style="{
                  color: getSprintStatusMeta(sp.status).color,
                  backgroundColor: getSprintStatusMeta(sp.status).bgColor,
                  borderColor: getSprintStatusMeta(sp.status).borderColor
                }"
              >
                <span class="pm-pill-dot" :style="{ backgroundColor: getSprintStatusMeta(sp.status).dotColor }" />
                {{ getSprintStatusMeta(sp.status).label }}
              </span>
            </div>
            <div class="sprint-card-meta font-mono-code">
              <span>{{ sp.startDate }} ~ {{ sp.endDate }}</span>
              <span>
                {{ sp.workItemCount }} 项任务
                <template v-if="sp.carriedOutCount > 0"> · 结转出 {{ sp.carriedOutCount }}</template>
              </span>
            </div>
          </button>
        </div>

        <div v-else class="empty-box mt-2.5">
          {{ form.month }} 暂无匹配的双周迭代，请切换考核月份或先在「迭代管理」中维护对应迭代。
        </div>

        <div v-if="preview && preview.unclosedSelectedSprints.length > 0" class="inline-alert is-warning mt-2.5">
          <el-icon><WarningFilled /></el-icon>
          <span>
            迭代「{{ preview.unclosedSelectedSprints.join('、') }}」尚未归档，创建后仍可随时点击「同步任务」更新最新状态。
          </span>
        </div>

        <div v-if="preview && preview.unassignedTaskCount > 0" class="inline-alert is-warning mt-2">
          <el-icon><WarningFilled /></el-icon>
          <span>
            所选迭代中存在 <strong>{{ preview.unassignedTaskCount }}</strong> 条未指派负责人的任务，暂不会计入个人分母，建议先在双周迭代补齐负责人。
          </span>
        </div>
      </div>

      <!-- 分区 3：参评研发成员（仅非管理角色） -->
      <div class="drawer-section">
        <div class="section-head-row">
          <div class="drawer-section-title mb-0">
            参评研发成员
            <span class="count-pill font-mono-code">已选 {{ form.memberUserIds.length }} 人</span>
          </div>
          <div class="quick-actions">
            <el-button link type="primary" size="small" @click="selectWithTasks">仅选有任务</el-button>
            <el-button link type="primary" size="small" @click="selectAllMembers">全选</el-button>
            <el-button link size="small" @click="clearMembers">清空</el-button>
          </div>
        </div>
        <div class="section-tip mt-1">仅列出非管理角色的在职研发成员（管理员已自动排除）</div>

        <div v-if="preview && preview.members.length > 0" class="member-grid mt-2.5">
          <button
            v-for="m in preview.members"
            :key="m.id"
            type="button"
            class="member-chip"
            :class="{
              'is-selected': form.memberUserIds.includes(m.id),
              'has-tasks': m.taskCountInSprints > 0
            }"
            @click="toggleMember(m.id)"
          >
            <span class="member-avatar">{{ m.realName.slice(0, 1) }}</span>
            <div class="member-info">
              <div class="member-name">{{ m.realName }}</div>
              <div class="member-sub font-mono-code">
                {{ m.taskCountInSprints > 0 ? `${m.taskCountInSprints} 项任务` : '本月无任务' }}
              </div>
            </div>
          </button>
        </div>

        <div v-else class="empty-box mt-2.5">
          暂无可选的非管理研发成员，请先在「系统管理 → 团队成员」中确认成员角色。
        </div>
      </div>

      <!-- 分区 4：员工自评与加权配置 -->
      <div class="drawer-section">
        <div class="drawer-section-title">员工自评与加权规则</div>
        <div class="switch-row">
          <div>
            <div class="switch-title">开启员工自评环节</div>
            <div class="switch-desc">
              开启后参评研发可见本人任务明细并逐项自评提交，管理员再做二次复评并按权重合成最终分；草稿期严禁员工查看管理复评分
            </div>
          </div>
          <el-switch v-model="form.selfReviewEnabled" />
        </div>

        <div v-if="form.selfReviewEnabled" class="self-review-config mt-3">
          <div class="weight-header">
            <span class="weight-label">双评权重配比</span>
            <div class="weight-presets">
              <button
                v-for="preset in WEIGHT_PRESETS"
                :key="preset.selfPct"
                type="button"
                class="weight-preset-btn"
                :class="{ 'is-active': form.selfWeightPercent === preset.selfPct }"
                @click="form.selfWeightPercent = preset.selfPct"
              >
                {{ preset.label }}
              </button>
            </div>
          </div>

          <div class="weight-slider-box">
            <div class="weight-visual-bar font-mono-code">
              <span class="weight-seg is-self" :style="{ flex: Math.max(form.selfWeightPercent, 8) }">
                员工自评 {{ form.selfWeightPercent }}%
              </span>
              <span class="weight-seg is-mgr" :style="{ flex: Math.max(managerWeightPercent, 8) }">
                管理复评 {{ managerWeightPercent }}%
              </span>
            </div>
            <el-slider
              v-model="form.selfWeightPercent"
              :min="0"
              :max="100"
              :step="5"
              :show-tooltip="false"
            />
          </div>

          <el-form-item label="自评建议截止日期（可选）" class="mb-0 mt-2">
            <el-date-picker
              v-model="form.selfReviewDeadline"
              type="date"
              value-format="YYYY-MM-DD"
              format="YYYY-MM-DD"
              clearable
              placeholder="留空则不限截止日期，仅作展示提醒"
              style="width: 100%"
            />
          </el-form-item>
        </div>

        <div v-else class="section-tip mt-2">
          已关闭员工自评：本月绩效将直接按 100% 管理员打分计算。
        </div>
      </div>

      <!-- 分区 5：隐私与可见性 -->
      <div class="drawer-section mb-0">
        <div class="switch-row">
          <div>
            <div class="switch-title">定稿归档后允许成员查看本人绩效凭据</div>
            <div class="switch-desc">开启后普通研发仅可查看自己的自评/复评对比、最终均分与等级，严禁查看其他同事数据</div>
          </div>
          <el-switch v-model="form.allowSelfView" />
        </div>
      </div>
    </el-form>

    <template #footer>
      <el-button :disabled="submitting" @click="emit('update:modelValue', false)">取消</el-button>
      <el-button type="primary" :loading="submitting" :disabled="!canSubmit" @click="handleSubmit">
        {{ isEdit ? '保存并同步任务' : '创建并汇总迭代任务' }}
      </el-button>
    </template>
  </AppDrawer>
</template>

<style scoped>
.drawer-section {
  background: var(--surface-subtle);
  border: 1px solid var(--border-subtle);
  border-radius: 10px;
  padding: 14px 16px;
  margin-bottom: 14px;
}

.drawer-section-title {
  font-size: 12.5px;
  font-weight: 700;
  color: var(--text-primary);
  margin-bottom: 12px;
  display: inline-flex;
  align-items: center;
  gap: 6px;
}

.section-head-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex-wrap: wrap;
}

.section-tip {
  font-size: 11.5px;
  color: var(--text-muted);
}

.count-pill {
  font-size: 11px;
  font-weight: 600;
  color: var(--brand-primary);
  background: var(--brand-soft);
  padding: 0 7px;
  border-radius: 999px;
  line-height: 18px;
}

.quick-actions {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}

.quick-actions :deep(.el-button + .el-button) {
  margin-left: 0;
}

.sprint-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 8px;
}

.sprint-card {
  text-align: left;
  padding: 10px 12px;
  border-radius: 8px;
  border: 1px solid var(--border-subtle);
  background: var(--surface-card);
  cursor: pointer;
  display: flex;
  flex-direction: column;
  gap: 6px;
  transition: border-color 120ms ease, background-color 120ms ease, box-shadow 120ms ease;
}

.sprint-card:hover {
  border-color: var(--border-strong);
  background: var(--surface-hover);
}

.sprint-card.is-selected {
  border-color: var(--brand-primary);
  background: var(--surface-selected);
  box-shadow: 0 0 0 1px var(--brand-primary);
}

.sprint-card-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
}

.sprint-name {
  font-size: 13px;
  font-weight: 600;
  color: var(--text-primary);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.sprint-card-meta {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  font-size: 11px;
  color: var(--text-muted);
}

.member-grid {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 8px;
}

.member-chip {
  display: flex;
  align-items: center;
  gap: 9px;
  padding: 8px 10px;
  border-radius: 8px;
  border: 1px solid var(--border-subtle);
  background: var(--surface-card);
  cursor: pointer;
  text-align: left;
  transition: border-color 120ms ease, background-color 120ms ease, box-shadow 120ms ease;
}

.member-chip:hover {
  border-color: var(--border-strong);
  background: var(--surface-hover);
}

.member-chip.is-selected {
  border-color: var(--brand-primary);
  background: var(--surface-selected);
  box-shadow: 0 0 0 1px var(--brand-primary);
}

.member-avatar {
  width: 28px;
  height: 28px;
  border-radius: 7px;
  background: var(--brand-soft);
  color: var(--text-primary);
  font-size: 12px;
  font-weight: 700;
  display: grid;
  place-items: center;
  flex-shrink: 0;
}

.member-chip.is-selected .member-avatar {
  background: var(--brand-primary);
  color: #fff;
}

.member-info {
  min-width: 0;
  flex: 1;
}

.member-name {
  font-size: 12.5px;
  font-weight: 600;
  color: var(--text-primary);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.member-sub {
  font-size: 11px;
  color: var(--text-muted);
  margin-top: 1px;
}

.member-chip.has-tasks .member-sub {
  color: var(--text-secondary);
}

.self-review-config {
  padding-top: 10px;
  border-top: 1px dashed var(--border-default);
}

.weight-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex-wrap: wrap;
  margin-bottom: 8px;
}

.weight-label {
  font-size: 12px;
  font-weight: 600;
  color: var(--text-secondary);
}

.weight-presets {
  display: flex;
  align-items: center;
  gap: 5px;
  flex-wrap: wrap;
}

.weight-preset-btn {
  border: 1px solid var(--border-subtle);
  background: var(--surface-card);
  color: var(--text-secondary);
  font-size: 11px;
  padding: 2px 8px;
  border-radius: 999px;
  cursor: pointer;
  transition: all 120ms ease;
}

.weight-preset-btn:hover {
  border-color: var(--brand-primary);
  color: var(--brand-primary);
}

.weight-preset-btn.is-active {
  background: var(--brand-soft);
  border-color: var(--brand-primary);
  color: var(--brand-primary);
  font-weight: 600;
}

.weight-slider-box {
  background: var(--surface-card);
  border: 1px solid var(--border-subtle);
  border-radius: 8px;
  padding: 10px 12px 4px;
}

.weight-visual-bar {
  display: flex;
  border-radius: 6px;
  overflow: hidden;
  height: 24px;
  font-size: 11px;
  font-weight: 700;
  margin-bottom: 4px;
}

.weight-seg {
  display: flex;
  align-items: center;
  justify-content: center;
  white-space: nowrap;
  padding: 0 6px;
  transition: flex 150ms ease;
}

.weight-seg.is-self {
  background: var(--status-info-bg);
  color: var(--status-info-fg);
}

.weight-seg.is-mgr {
  background: var(--status-info-bg);
  color: var(--status-info-fg);
}

.inline-alert {
  display: flex;
  align-items: flex-start;
  gap: 7px;
  padding: 8px 10px;
  border-radius: 8px;
  font-size: 12px;
  line-height: 1.5;
}

.inline-alert.is-warning {
  background: var(--status-warning-bg);
  border: 1px solid var(--status-warning-border);
  color: var(--status-warning-fg);
}

.inline-alert.is-danger {
  background: var(--status-danger-bg);
  border: 1px solid var(--status-danger-border);
  color: var(--status-danger-fg);
}

.switch-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
}

.switch-title {
  font-size: 12.5px;
  font-weight: 600;
  color: var(--text-primary);
}

.switch-desc {
  font-size: 11.5px;
  color: var(--text-muted);
  margin-top: 2px;
  line-height: 1.45;
}

.empty-box {
  padding: 18px 14px;
  text-align: center;
  font-size: 12px;
  color: var(--text-muted);
  background: var(--surface-card);
  border: 1px dashed var(--border-default);
  border-radius: 8px;
}
</style>

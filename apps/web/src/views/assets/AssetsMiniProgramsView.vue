<script setup lang="ts">
import { reactive, ref, shallowRef } from 'vue'
import { ElMessage } from 'element-plus'
import { ArrowDown, MoreFilled } from '@element-plus/icons-vue'
import type { AssetMiniProgramDTO } from '@proj-manager/shared'
import { assetApi } from '@/api'
import { useAssetsStore } from '@/stores/assets'
import { useAuthStore } from '@/stores/auth'
import { useProjectColor } from '@/composables/useProjectColor'
import AssetEditDialog from '@/components/assets/AssetEditDialog.vue'
import AssetList from '@/components/assets/AssetList.vue'
import AssetRecordDetailDrawer from '@/components/assets/AssetRecordDetailDrawer.vue'
import CopyValue from '@/components/assets/CopyValue.vue'
import SecretCell from '@/components/assets/SecretCell.vue'
import ExpiryBadge from '@/components/assets/ExpiryBadge.vue'
import AppDialog from '@/components/common/AppDialog.vue'
import {
  groupMiniPrograms,
  readAssetPref,
  writeAssetPref,
  type MiniProgramGroupBy
} from '@/components/assets/grouping'

const assets = useAssetsStore()
const auth = useAuthStore()
const { projectColor } = useProjectColor()

const groupBy = ref<MiniProgramGroupBy>(
  readAssetPref<MiniProgramGroupBy>('miniprograms_group', ['none', 'customer', 'project'], 'none')
)
const collapsedGroups = reactive<Record<string, boolean>>({})

const detailMini = ref<AssetMiniProgramDTO | null>(null)
const editingMini = shallowRef<Record<string, unknown> | null>(null)
const current = ref<AssetMiniProgramDTO>()
const nextDate = ref('')
const busy = ref(false)

function setGroupBy(val: MiniProgramGroupBy) {
  groupBy.value = val
  writeAssetPref('miniprograms_group', val)
}

function toggleGroup(key: string) {
  collapsedGroups[key] = !collapsedGroups[key]
}

function openReview(row: AssetMiniProgramDTO) {
  current.value = row
  const today = new Date()
  const original = row.annualReviewDate ? new Date(`${row.annualReviewDate}T00:00:00`) : today
  const base = original > today ? new Date(original) : new Date(today)
  const month = base.getMonth()
  base.setFullYear(base.getFullYear() + 1)
  if (base.getMonth() !== month) base.setDate(0)
  nextDate.value = [
    base.getFullYear(),
    String(base.getMonth() + 1).padStart(2, '0'),
    String(base.getDate()).padStart(2, '0')
  ].join('-')
}

async function confirmReview() {
  if (!current.value) return
  if (!nextDate.value) {
    ElMessage.warning('请选择下次年审到期日')
    return
  }
  busy.value = true
  try {
    await assetApi.completeReview(current.value.id, nextDate.value)
    ElMessage.success(`「${current.value.name}」年审已顺延至 ${nextDate.value}`)
    await assets.changed()
    current.value = undefined
  } finally {
    busy.value = false
  }
}

function buildGroups(rows: AssetMiniProgramDTO[]) {
  return groupMiniPrograms(rows, groupBy.value, projectColor)
}
</script>

<template>
  <AssetList
    kind="miniPrograms"
    :hide-filters="['urgency']"
    footer-hint="按年审紧急度置顶排序 · 点击小程序名称查看完整凭据与备注 · 支持按客户或项目分组盘点"
  >
    <template #quick-strip="{ filters, setFilter }">
      <div class="mp-strip-row">
        <div class="asset-quick-strip">
          <button
            type="button"
            class="asset-quick-pill"
            :class="{ 'is-active': !filters.urgency }"
            @click="setFilter('urgency', undefined)"
          >
            <span>全部</span>
            <span v-if="assets.summary" class="asset-quick-cnt font-mono-code">
              {{ assets.summary.miniPrograms.total }}
            </span>
          </button>

          <button
            type="button"
            class="asset-quick-pill is-danger"
            :class="{ 'is-active': filters.urgency === 'EXPIRED' }"
            @click="setFilter('urgency', filters.urgency === 'EXPIRED' ? undefined : 'EXPIRED')"
          >
            <span class="dot-ind" style="background: #dc2626" />
            <span>已逾期</span>
            <span v-if="assets.summary" class="asset-quick-cnt font-mono-code">
              {{ assets.summary.miniPrograms.expiredCount }}
            </span>
          </button>

          <button
            type="button"
            class="asset-quick-pill is-warn"
            :class="{ 'is-active': filters.urgency === 'EXPIRING' }"
            @click="setFilter('urgency', filters.urgency === 'EXPIRING' ? undefined : 'EXPIRING')"
          >
            <span class="dot-ind" style="background: #d97706" />
            <span>30天内临期</span>
            <span v-if="assets.summary" class="asset-quick-cnt font-mono-code">
              {{ assets.summary.miniPrograms.expiringCount }}
            </span>
          </button>

          <button
            type="button"
            class="asset-quick-pill"
            :class="{ 'is-active': filters.urgency === 'NORMAL' }"
            @click="setFilter('urgency', filters.urgency === 'NORMAL' ? undefined : 'NORMAL')"
          >
            <span class="dot-ind" style="background: #16a34a" />
            <span>年审正常</span>
          </button>

          <button
            type="button"
            class="asset-quick-pill"
            :class="{ 'is-active': filters.urgency === 'NONE' }"
            @click="setFilter('urgency', filters.urgency === 'NONE' ? undefined : 'NONE')"
          >
            <span>未设置日期</span>
          </button>
        </div>

        <div class="asset-segmented">
          <button
            type="button"
            class="asset-seg-btn"
            :class="{ 'is-active': groupBy === 'none' }"
            @click="setGroupBy('none')"
          >
            年审排序
          </button>
          <button
            type="button"
            class="asset-seg-btn"
            :class="{ 'is-active': groupBy === 'customer' }"
            @click="setGroupBy('customer')"
          >
            按客户分组
          </button>
          <button
            type="button"
            class="asset-seg-btn"
            :class="{ 'is-active': groupBy === 'project' }"
            @click="setGroupBy('project')"
          >
            按项目分组
          </button>
        </div>
      </div>
    </template>

    <template #table="{ rows, edit, remove, canEdit, hasActiveFilters, resetFilters }">
      <table
        class="pm-grid-table asset-ledger-table pm-table-sticky-left"
        :class="{ 'pm-table-sticky-right': canEdit }"
        style="min-width: 920px"
      >
        <colgroup>
          <col style="width: 248px" />
          <col style="width: 138px" />
          <col style="width: 158px" />
          <col style="width: 246px" />
          <col :style="{ width: canEdit ? '130px' : '74px' }" />
        </colgroup>

        <thead>
          <tr>
            <th>小程序 / 客户归属</th>
            <th>年审到期日</th>
            <th>管理员 / 联系</th>
            <th>开发凭据 (AppID / Secret)</th>
            <th>操作</th>
          </tr>
        </thead>

        <tbody>
          <tr v-if="rows.length === 0">
            <td colspan="5" class="asset-empty-td">
              <div class="text-sm font-medium text-slate-600">
                {{ hasActiveFilters ? '当前筛选条件下没有匹配的小程序' : '暂无微信小程序记录' }}
              </div>
              <div class="mt-2">
                <el-button v-if="hasActiveFilters" size="small" link type="primary" @click="resetFilters">
                  重置筛选条件
                </el-button>
                <el-button v-else-if="canEdit" size="small" type="primary" @click="edit()">
                  新增第一个小程序
                </el-button>
              </div>
            </td>
          </tr>

          <template v-for="group in buildGroups(rows)" :key="group.key">
            <tr
              v-if="groupBy !== 'none'"
              class="asset-group-row"
              @click="toggleGroup(group.key)"
            >
              <td colspan="5">
                <div class="asset-group-inner">
                  <div class="asset-group-left">
                    <span class="asset-group-caret" :class="{ 'is-collapsed': collapsedGroups[group.key] }">
                      <el-icon :size="12"><ArrowDown /></el-icon>
                    </span>
                    <span v-if="group.dotColor" class="asset-group-dot" :style="{ background: group.dotColor }" />
                    <span class="asset-group-title">{{ group.label }}</span>
                    <span class="asset-group-count font-mono-code">{{ group.items.length }} 个</span>
                  </div>
                </div>
              </td>
            </tr>

            <template v-if="!collapsedGroups[group.key]">
              <tr v-for="row in group.items" :key="row.id" class="pm-grid-row">
                <!-- Mini Program & Customer -->
                <td class="pm-grid-cell">
                  <div class="asset-cell-stack">
                    <button
                      type="button"
                      class="mp-name-btn"
                      title="点击查看小程序完整详情与凭据"
                      @click="detailMini = row"
                    >
                      {{ row.name }}
                    </button>
                    <div class="mp-sub-line">
                      <span v-if="groupBy !== 'customer'" class="mp-customer">{{ row.customerName }}</span>
                      <span v-if="row.project" class="asset-project-chip shrink-0">
                        <span class="asset-project-dot" :style="{ background: projectColor(row.project.id) }" />
                        <span>{{ row.project.name }}</span>
                      </span>
                      <span v-if="row.remark" class="asset-secondary-text truncate" :title="row.remark">
                        · {{ row.remark }}
                      </span>
                    </div>
                  </div>
                </td>

                <!-- Annual Review -->
                <td class="pm-grid-cell">
                  <ExpiryBadge
                    review
                    :state="row.reviewUrgency"
                    :days="row.daysToReview"
                    :date="row.annualReviewDate"
                  />
                </td>

                <!-- Admin & Contact -->
                <td class="pm-grid-cell">
                  <div class="asset-cell-stack">
                    <span class="text-xs font-medium text-slate-800">{{ row.adminName || '—' }}</span>
                    <CopyValue v-if="row.adminContact" :value="row.adminContact" subtle click-to-copy />
                  </div>
                </td>

                <!-- AppID & AppSecret merged -->
                <td class="pm-grid-cell">
                  <div class="asset-cell-stack">
                    <CopyValue :value="row.appId" click-to-copy />
                    <div class="asset-cell-row">
                      <SecretCell
                        :key="`mp-${row.id}`"
                        kind="miniPrograms"
                        :id="row.id"
                        field="appSecret"
                        :mask="row.appSecretMask"
                        compact
                        label="AppSecret"
                      />
                    </div>
                  </div>
                </td>

                <!-- Actions -->
                <td class="pm-grid-cell">
                  <div class="asset-action-group">
                    <el-button
                      v-if="canEdit"
                      link
                      :type="row.reviewUrgency === 'EXPIRED' || row.reviewUrgency === 'EXPIRING' ? 'warning' : 'success'"
                      size="small"
                      @click="openReview(row)"
                    >
                      完成年审
                    </el-button>
                    <el-button v-else link type="primary" size="small" @click="detailMini = row">
                      详情
                    </el-button>
                    <el-dropdown v-if="canEdit" trigger="click" placement="bottom-end">
                      <button type="button" class="asset-more-btn" aria-label="更多操作">
                        <el-icon :size="14"><MoreFilled /></el-icon>
                      </button>
                      <template #dropdown>
                        <el-dropdown-menu>
                          <el-dropdown-item @click="detailMini = row">查看详情</el-dropdown-item>
                          <el-dropdown-item @click="edit(row)">编辑小程序</el-dropdown-item>
                          <el-dropdown-item divided @click="remove(row)">
                            <span class="text-red-600">删除小程序</span>
                          </el-dropdown-item>
                        </el-dropdown-menu>
                      </template>
                    </el-dropdown>
                  </div>
                </td>
              </tr>
            </template>
          </template>
        </tbody>
      </table>
    </template>
  </AssetList>

  <AssetRecordDetailDrawer
    :record="detailMini ? { kind: 'miniPrograms', row: detailMini } : null"
    :can-edit="auth.can('asset:miniprogram:manage')"
    @close="detailMini = null"
    @edit="
      (row) => {
        detailMini = null
        editingMini = row
      }
    "
    @complete-review="
      (row) => {
        detailMini = null
        openReview(row)
      }
    "
  />

  <AssetEditDialog
    v-if="editingMini"
    kind="miniPrograms"
    :initial="editingMini"
    @close="editingMini = null"
  />

  <!-- Complete Annual Review Dialog -->
  <AppDialog
    :model-value="Boolean(current)"
    title="登记本次微信年审完成"
    size="xs"
    mode="form"
    @closed="current = undefined"
  >
    <div v-if="current" class="review-dialog-body">
      <div class="review-target-card">
        <div class="review-target-name">{{ current.name }}</div>
        <div class="review-target-meta">
          <span>客户：{{ current.customerName }}</span>
          <span class="mx-1.5 text-slate-300">|</span>
          <span>
            当前到期日：<strong class="font-mono-code text-slate-700">{{ current.annualReviewDate || '未设置' }}</strong>
          </span>
        </div>
      </div>

      <el-form label-position="top">
        <el-form-item label="下次年审到期日（默认自动顺延一年）" required>
          <el-date-picker
            v-model="nextDate"
            type="date"
            value-format="YYYY-MM-DD"
            placeholder="选择下次年审到期日"
            class="w-full"
          />
        </el-form-item>
      </el-form>
    </div>

    <template #footer>
      <div class="flex justify-end gap-2">
        <el-button @click="current = undefined">取消</el-button>
        <el-button type="primary" :loading="busy" :disabled="!nextDate" @click="confirmReview">确认完成年审</el-button>
      </div>
    </template>
  </AppDialog>
</template>

<style scoped>
.mp-strip-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  flex-wrap: wrap;
  flex-shrink: 0;
}

.dot-ind {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  flex-shrink: 0;
}

.mp-name-btn {
  border: none;
  background: transparent;
  padding: 0;
  font-size: 13px;
  font-weight: 600;
  color: var(--text-primary);
  text-align: left;
  cursor: pointer;
  line-height: 1.35;
  transition: color 120ms var(--ease-out-expo);
}

.mp-name-btn:hover {
  color: var(--brand-primary);
}

.mp-sub-line {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}

.mp-customer {
  font-size: 11.5px;
  font-weight: 500;
  color: var(--text-secondary);
  flex-shrink: 0;
}

.review-dialog-body {
  display: flex;
  flex-direction: column;
  gap: 14px;
}

.review-target-card {
  padding: 12px 14px;
  border-radius: 9px;
  border: 1px solid var(--border-subtle);
  background: oklch(0.985 0.005 250);
}

.review-target-name {
  font-size: 14px;
  font-weight: 700;
  color: var(--text-primary);
}

.review-target-meta {
  margin-top: 4px;
  font-size: 12px;
  color: var(--text-secondary);
}
</style>

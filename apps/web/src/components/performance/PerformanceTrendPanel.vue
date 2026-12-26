<script setup lang="ts">
import { nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import * as echarts from 'echarts/core'
import { LineChart } from 'echarts/charts'
import { GridComponent, LegendComponent, TooltipComponent } from 'echarts/components'
import { CanvasRenderer } from 'echarts/renderers'
import {
  getPerformanceGradeMeta,
  PERFORMANCE_SCORE_MAX,
  type PerformanceTrendsDTO
} from '@proj-manager/shared'
import { performanceApi } from '@/api/performance'
import { useUiPreferences } from '@/composables/useUiPreferences'
import { buildChartTooltipBase, getChartTheme } from '@/utils/chart-theme'

echarts.use([LineChart, GridComponent, LegendComponent, TooltipComponent, CanvasRenderer])

const { isDark } = useUiPreferences()
const loading = ref(false)
const data = ref<PerformanceTrendsDTO | null>(null)
const chartEl = ref<HTMLDivElement | null>(null)
let chart: echarts.ECharts | null = null

const SERIES_PALETTE = [
  '#2563eb',
  '#16a34a',
  '#d97706',
  '#7c3aed',
  '#0891b2',
  '#db2777',
  '#ea580c',
  '#4f46e5'
]

function disposeChart() {
  if (chart) {
    chart.dispose()
    chart = null
  }
}

function renderChart() {
  disposeChart()
  if (!chartEl.value || !data.value || data.value.months.length === 0) return

  const ct = getChartTheme(isDark.value)
  chart = echarts.init(chartEl.value)
  const months = data.value.months.map((m) => m.month)

  const series: echarts.EChartsCoreOption[] = [
    {
      name: '团队均分',
      type: 'line',
      smooth: true,
      symbolSize: 7,
      lineStyle: { width: 3, type: 'dashed', color: ct.teamLine },
      itemStyle: { color: ct.teamLine },
      data: data.value.months.map((m) => m.teamAvgScore)
    },
    ...data.value.members.map((member, idx) => {
      const color = SERIES_PALETTE[idx % SERIES_PALETTE.length]
      return {
        name: member.userName,
        type: 'line',
        smooth: true,
        connectNulls: true,
        symbolSize: 6,
        lineStyle: { width: 2, color },
        itemStyle: { color },
        data: months.map((mo) => member.records[mo]?.avgScore ?? null)
      }
    })
  ]

  chart.setOption({
    textStyle: { fontFamily: 'DM Sans, Noto Sans SC, PingFang SC, sans-serif', color: ct.textSecondary },
    tooltip: {
      ...buildChartTooltipBase(ct),
      trigger: 'axis',
      valueFormatter: (val: unknown) =>
        typeof val === 'number' ? `${val.toFixed(2)} / ${PERFORMANCE_SCORE_MAX}` : '—'
    },
    legend: {
      top: 0,
      type: 'scroll',
      itemWidth: 12,
      itemHeight: 8,
      textStyle: { fontSize: 11.5, color: ct.textSecondary },
      pageTextStyle: { color: ct.textMuted }
    },
    grid: { left: 42, right: 20, top: 40, bottom: 28 },
    xAxis: {
      type: 'category',
      data: months,
      axisLine: { lineStyle: { color: ct.axisLine } },
      axisTick: { show: false },
      axisLabel: { color: ct.textSecondary, fontSize: 11.5 }
    },
    yAxis: {
      type: 'value',
      min: 0,
      max: PERFORMANCE_SCORE_MAX,
      interval: 2,
      splitLine: { lineStyle: { color: ct.splitLine } },
      axisLabel: { color: ct.textMuted, fontSize: 11 }
    },
    series
  })
}

async function loadTrends() {
  loading.value = true
  try {
    data.value = await performanceApi.getTrends()
    await nextTick()
    renderChart()
  } finally {
    loading.value = false
  }
}

function handleResize() {
  chart?.resize()
}

onMounted(() => {
  window.addEventListener('resize', handleResize)
  void loadTrends()
})

onBeforeUnmount(() => {
  window.removeEventListener('resize', handleResize)
  disposeChart()
})

watch(
  [() => data.value, isDark],
  async () => {
    await nextTick()
    renderChart()
  }
)

defineExpose({ reload: loadTrends })
</script>

<template>
  <div v-loading="loading" class="trend-panel">
    <div v-if="!loading && (!data || data.months.length === 0)" class="pm-card empty-card">
      暂无月度绩效记录，创建考核月份后将自动沉淀历史趋势。
    </div>

    <template v-else-if="data && data.months.length > 0">
      <div class="pm-card panel-card">
        <div class="card-head">
          <div>
            <h3 class="card-title">近 {{ data.months.length }} 个月绩效均分走势（10 分制）</h3>
            <p class="card-sub">虚线为全队月度平均分，点击顶部图例可切换查看单人轨迹</p>
          </div>
        </div>
        <div ref="chartEl" class="trend-chart" />
      </div>

      <div class="pm-card panel-card">
        <div class="card-head">
          <div>
            <h3 class="card-title">成员月度绩效台账矩阵</h3>
            <p class="card-sub">一览每位研发成员各月平均分、排名与最终定级（A / B / C）</p>
          </div>
        </div>
        <div class="matrix-wrap">
          <table class="pm-grid-table matrix-table">
            <thead>
              <tr>
                <th class="sticky-col">研发成员</th>
                <th v-for="m in data.months" :key="m.cycleId" class="month-col">
                  <div class="font-mono-code">{{ m.month }}</div>
                  <div class="month-sub">
                    {{ m.status === 'FINALIZED' ? '已归档' : '草稿' }}
                    <template v-if="m.teamAvgScore !== null"> · 均 {{ m.teamAvgScore.toFixed(2) }}</template>
                  </div>
                </th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="member in data.members" :key="member.userId">
                <td class="sticky-col member-col">{{ member.userName }}</td>
                <td v-for="m in data.months" :key="m.cycleId" class="cell-col">
                  <div v-if="member.records[m.month]" class="matrix-cell">
                    <span class="cell-score font-mono-code">
                      {{
                        member.records[m.month].avgScore !== null
                          ? member.records[m.month].avgScore!.toFixed(2)
                          : '—'
                      }}
                    </span>
                    <span
                      v-if="member.records[m.month].finalGrade"
                      class="cell-grade"
                      :style="{
                        color: getPerformanceGradeMeta(member.records[m.month].finalGrade)!.color,
                        background: getPerformanceGradeMeta(member.records[m.month].finalGrade)!.bgColor,
                        borderColor: getPerformanceGradeMeta(member.records[m.month].finalGrade)!.borderColor
                      }"
                    >
                      {{ member.records[m.month].finalGrade }}
                    </span>
                    <span v-if="member.records[m.month].rankNo" class="cell-rank font-mono-code">
                      #{{ member.records[m.month].rankNo }}
                    </span>
                  </div>
                  <span v-else class="cell-empty">—</span>
                </td>
              </tr>
            </tbody>
          </table>
        </div>
      </div>
    </template>
  </div>
</template>

<style scoped>
.trend-panel {
  display: flex;
  flex-direction: column;
  gap: 16px;
}

.empty-card,
.panel-card {
  overflow: hidden;
  flex-shrink: 0;
}

.empty-card {
  padding: 48px 20px;
  text-align: center;
  font-size: 13px;
  color: var(--text-muted);
}

.card-head {
  padding: 14px 18px;
  border-bottom: 1px solid var(--border-subtle);
}

.card-title {
  margin: 0;
  font-size: 14px;
  font-weight: 700;
  color: var(--text-primary);
}

.card-sub {
  margin: 3px 0 0;
  font-size: 12px;
  color: var(--text-muted);
}

.trend-chart {
  height: 310px;
  padding: 12px 14px 6px;
}

.matrix-wrap {
  overflow-x: auto;
}

.matrix-table {
  width: 100%;
  border-collapse: collapse;
  font-size: 12.5px;
}

.matrix-table th,
.matrix-table td {
  padding: 10px 14px;
  border-bottom: 1px solid var(--border-subtle);
  white-space: nowrap;
}

.matrix-table th {
  background: var(--surface-table-header);
  text-align: center;
  font-weight: 600;
  color: var(--text-secondary);
}

.matrix-table th.sticky-col,
.matrix-table td.sticky-col {
  position: sticky;
  left: 0;
  text-align: left;
  background: var(--surface-card);
  border-right: 1px solid var(--border-subtle);
  z-index: 1;
}

.matrix-table th.sticky-col {
  background: var(--surface-table-header);
}

.member-col {
  font-weight: 600;
  color: var(--text-primary);
}

.month-sub {
  font-size: 10.5px;
  font-weight: 400;
  color: var(--text-muted);
  margin-top: 2px;
}

.cell-col {
  text-align: center;
}

.matrix-cell {
  display: inline-flex;
  align-items: center;
  gap: 5px;
}

.cell-score {
  font-weight: 700;
  color: var(--text-primary);
}

.cell-grade {
  font-size: 10.5px;
  font-weight: 700;
  padding: 0 5px;
  border-radius: 4px;
  border: 1px solid transparent;
  line-height: 17px;
}

.cell-rank {
  font-size: 10.5px;
  color: var(--text-muted);
}

.cell-empty {
  color: var(--text-muted);
}
</style>

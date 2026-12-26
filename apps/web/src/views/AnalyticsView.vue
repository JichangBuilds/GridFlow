<script setup lang="ts">
import { nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import * as echarts from 'echarts/core'
import { BarChart, LineChart, PieChart } from 'echarts/charts'
import { GridComponent, LegendComponent, TitleComponent, TooltipComponent } from 'echarts/components'
import { CanvasRenderer } from 'echarts/renderers'
import { analyticsApi, type AnalyticsOverview } from '@/api'
import { useWorkspaceStore } from '@/stores/workspace'
import { useUiPreferences } from '@/composables/useUiPreferences'
import { buildChartTooltipBase, getChartTheme } from '@/utils/chart-theme'

echarts.use([
  PieChart,
  BarChart,
  LineChart,
  TitleComponent,
  TooltipComponent,
  GridComponent,
  LegendComponent,
  CanvasRenderer
])

const workspace = useWorkspaceStore()
const { isDark } = useUiPreferences()
const selectedSprint = ref<number | 'all'>('all')
const loading = ref(false)
const data = ref<AnalyticsOverview | null>(null)

const statusChartEl = ref<HTMLDivElement | null>(null)
const projectChartEl = ref<HTMLDivElement | null>(null)
const memberChartEl = ref<HTMLDivElement | null>(null)
const trendChartEl = ref<HTMLDivElement | null>(null)

let charts: echarts.ECharts[] = []

function disposeCharts() {
  for (const c of charts) c.dispose()
  charts = []
}

function renderCharts() {
  disposeCharts()
  if (!data.value) return
  const ct = getChartTheme(isDark.value)
  const tooltipBase = buildChartTooltipBase(ct)

  // 1. Status Donut
  if (statusChartEl.value) {
    const c = echarts.init(statusChartEl.value)
    c.setOption({
      textStyle: { fontFamily: 'DM Sans, Noto Sans SC, PingFang SC, sans-serif', color: ct.textSecondary },
      tooltip: { ...tooltipBase, trigger: 'item', formatter: '{b}: {c} 条 ({d}%)' },
      title: {
        text: String(data.value.kpi.total),
        subtext: '总需求',
        left: '36%',
        top: '39%',
        textAlign: 'center',
        textStyle: { fontSize: 28, fontWeight: 700, color: ct.textPrimary },
        subtextStyle: { fontSize: 11, color: ct.textMuted }
      },
      legend: {
        orient: 'vertical',
        right: 6,
        top: 'middle',
        itemWidth: 8,
        itemHeight: 8,
        itemGap: 10,
        textStyle: { fontSize: 11.5, color: ct.textSecondary }
      },
      series: [
        {
          type: 'pie',
          radius: ['46%', '68%'],
          center: ['36%', '50%'],
          avoidLabelOverlap: true,
          itemStyle: { borderRadius: 5, borderColor: ct.pieBorder, borderWidth: 2 },
          label: { show: false },
          data: data.value.statusDistribution.map((s) => ({
            name: s.label,
            value: s.count,
            itemStyle: { color: s.color }
          }))
        }
      ]
    })
    charts.push(c)
  }

  // 2. Project Progress Horizontal Bar
  if (projectChartEl.value) {
    const c = echarts.init(projectChartEl.value)
    const rows = [...data.value.projectBreakdown].slice(0, 12).reverse()
    c.setOption({
      textStyle: { fontFamily: 'DM Sans, Noto Sans SC, PingFang SC, sans-serif', color: ct.textSecondary },
      tooltip: { ...tooltipBase, trigger: 'axis', axisPointer: { type: 'shadow' } },
      legend: { top: 0, right: 8, itemWidth: 9, itemHeight: 9, itemGap: 14, textStyle: { fontSize: 11, color: ct.textSecondary } },
      grid: { left: 90, right: 24, top: 34, bottom: 24 },
      xAxis: { type: 'value', minInterval: 1, splitLine: { lineStyle: { color: ct.splitLine } }, axisLabel: { color: ct.textMuted, fontSize: 10.5 } },
      yAxis: { type: 'category', data: rows.map((r) => r.projectName), axisLabel: { fontSize: 11.5, color: ct.textSecondary }, axisTick: { show: false }, axisLine: { show: false } },
      series: [
        {
          name: '已上线',
          type: 'bar',
          stack: 'total',
          barMaxWidth: 18,
          itemStyle: { color: '#22c55e' },
          data: rows.map((r) => r.done)
        },
        {
          name: '开发/联调中',
          type: 'bar',
          stack: 'total',
          barMaxWidth: 18,
          itemStyle: { color: '#3b82f6' },
          data: rows.map((r) => r.inProgress)
        },
        {
          name: '未开始/待上线',
          type: 'bar',
          stack: 'total',
          barMaxWidth: 18,
          itemStyle: { color: ct.neutralBar, borderRadius: [0, 4, 4, 0] },
          data: rows.map((r) => r.pending)
        }
      ]
    })
    charts.push(c)
  }

  // 3. Member Workload Stacked Bar
  if (memberChartEl.value) {
    const c = echarts.init(memberChartEl.value)
    const rows = data.value.memberWorkload
    c.setOption({
      textStyle: { fontFamily: 'DM Sans, Noto Sans SC, PingFang SC, sans-serif', color: ct.textSecondary },
      tooltip: { ...tooltipBase, trigger: 'axis', axisPointer: { type: 'shadow' } },
      legend: { top: 0, left: 'center', itemWidth: 9, itemHeight: 9, itemGap: 12, textStyle: { fontSize: 11, color: ct.textSecondary } },
      grid: { left: 38, right: 16, top: 38, bottom: 30 },
      xAxis: {
        type: 'category',
        data: rows.map((r) => r.ownerName),
        axisLabel: { fontSize: 11.5, interval: 0, margin: 10, color: ct.textSecondary },
        axisTick: { show: false },
        axisLine: { lineStyle: { color: ct.axisLine } }
      },
      yAxis: { type: 'value', minInterval: 1, splitLine: { lineStyle: { color: ct.splitLine } }, axisLabel: { color: ct.textMuted, fontSize: 10.5 } },
      series: [
        { name: '已上线', type: 'bar', stack: 'm', barMaxWidth: 28, itemStyle: { color: '#22c55e' }, data: rows.map((r) => r.released) },
        { name: '待上线', type: 'bar', stack: 'm', barMaxWidth: 28, itemStyle: { color: '#f59e0b' }, data: rows.map((r) => r.pendingRelease) },
        { name: '开发/联调', type: 'bar', stack: 'm', barMaxWidth: 28, itemStyle: { color: '#3b82f6' }, data: rows.map((r) => r.inProgress) },
        { name: '未开始', type: 'bar', stack: 'm', barMaxWidth: 28, itemStyle: { color: ct.neutralBar }, data: rows.map((r) => r.notStarted) }
      ]
    })
    charts.push(c)
  }

  // 4. Multi-Sprint Velocity Trend
  if (trendChartEl.value) {
    const c = echarts.init(trendChartEl.value)
    const rows = data.value.sprintTrend
    c.setOption({
      textStyle: { fontFamily: 'DM Sans, Noto Sans SC, PingFang SC, sans-serif', color: ct.textSecondary },
      tooltip: { ...tooltipBase, trigger: 'axis' },
      legend: { top: 0, right: 8, itemWidth: 9, itemHeight: 9, itemGap: 14, textStyle: { fontSize: 11, color: ct.textSecondary } },
      grid: { left: 40, right: 20, top: 36, bottom: 28 },
      xAxis: {
        type: 'category',
        data: rows.map((r) => r.sprintName),
        axisLabel: { fontSize: 11, margin: 10, color: ct.textSecondary },
        axisTick: { show: false },
        axisLine: { lineStyle: { color: ct.axisLine } }
      },
      yAxis: { type: 'value', minInterval: 1, splitLine: { lineStyle: { color: ct.splitLine } }, axisLabel: { color: ct.textMuted, fontSize: 10.5 } },
      series: [
        { name: '规划总量', type: 'bar', barMaxWidth: 26, itemStyle: { color: ct.neutralBarAlt, borderRadius: [4, 4, 0, 0] }, data: rows.map((r) => r.planned) },
        { name: '已上线', type: 'bar', barMaxWidth: 26, itemStyle: { color: '#3b82f6', borderRadius: [4, 4, 0, 0] }, data: rows.map((r) => r.done) },
        { name: '延期结转出', type: 'line', smooth: true, itemStyle: { color: '#f59e0b' }, data: rows.map((r) => r.carriedOut) }
      ]
    })
    charts.push(c)
  }
}

const analyticsBodyRef = ref<HTMLElement | null>(null)
let resizeObserver: ResizeObserver | null = null
let resizeRafId: number | null = null
let loadSeq = 0

async function loadData() {
  const seq = ++loadSeq
  loading.value = true
  try {
    const result = await analyticsApi.overview(selectedSprint.value)
    if (seq !== loadSeq) return
    data.value = result
    await nextTick()
    renderCharts()
  } finally {
    if (seq === loadSeq) {
      loading.value = false
    }
  }
}

function handleResize() {
  if (resizeRafId !== null) return
  resizeRafId = window.requestAnimationFrame(() => {
    resizeRafId = null
    for (const c of charts) c.resize()
  })
}

watch(selectedSprint, loadData)
watch(isDark, () => {
  if (data.value) renderCharts()
})

onMounted(async () => {
  window.addEventListener('resize', handleResize)
  if (typeof ResizeObserver !== 'undefined' && analyticsBodyRef.value) {
    resizeObserver = new ResizeObserver(handleResize)
    resizeObserver.observe(analyticsBodyRef.value)
  }
  if (!workspace.loaded) await workspace.refreshAll()
  if (workspace.activeSprint) {
    selectedSprint.value = workspace.activeSprint.id
  } else {
    await loadData()
  }
})

onBeforeUnmount(() => {
  window.removeEventListener('resize', handleResize)
  resizeObserver?.disconnect()
  resizeObserver = null
  if (resizeRafId !== null) {
    window.cancelAnimationFrame(resizeRafId)
    resizeRafId = null
  }
  disposeCharts()
})
</script>

<template>
  <div class="analytics-page">
    <header class="analytics-header">
      <div class="analytics-heading">
        <div class="analytics-title-line">
          <h1 class="analytics-title">迭代统计与负载概览</h1>
          <span class="analytics-kicker">ITERATION ANALYTICS</span>
        </div>
        <p class="text-xs text-slate-500 mt-1 mb-0">
          实时透视迭代交付完成率、各项目/客户产线进度与团队成员任务负荷
        </p>
      </div>

      <div class="analytics-scope">
        <span>数据范围</span>
        <el-select v-model="selectedSprint" class="w-56" size="small">
          <el-option label="全量需求数据" value="all" />
          <el-option
            v-for="s in workspace.sprints"
            :key="s.id"
            :label="s.name"
            :value="s.id"
          />
        </el-select>
      </div>
    </header>

    <div ref="analyticsBodyRef" class="analytics-body" :class="{ 'is-dimmed': loading && Boolean(data) }">
      <!-- Structured Skeleton on First Load -->
      <template v-if="loading && !data">
        <div class="kpi-grid">
          <div v-for="n in 5" :key="`kpi-sk-${n}`" class="pm-card kpi-card">
            <el-skeleton animated :rows="2" />
          </div>
        </div>
        <div class="chart-grid">
          <div v-for="n in 4" :key="`chart-sk-${n}`" class="pm-card chart-card">
            <el-skeleton animated :rows="6" />
          </div>
        </div>
      </template>

      <template v-else-if="data">
        <!-- KPI Cards -->
        <div class="kpi-grid">
          <div class="pm-card kpi-card kpi-total">
            <span class="kpi-label">需求总数</span>
            <b class="kpi-value">{{ data.kpi.total }}</b>
            <span class="kpi-note">未开始 {{ data.kpi.notStarted }} 项</span>
          </div>
          <div class="pm-card kpi-card kpi-rate">
            <span class="kpi-label">交付完成率</span>
            <b class="kpi-value">{{ data.kpi.completionRate }}<em>%</em></b>
            <span class="kpi-note">已上线 {{ data.kpi.released }} 项</span>
          </div>
          <div class="pm-card kpi-card kpi-released">
            <span class="kpi-label">已上线</span>
            <b class="kpi-value">{{ data.kpi.released }}</b>
            <span class="kpi-note">上线占比 {{ data.kpi.releaseRate }}%</span>
          </div>
          <div class="pm-card kpi-card kpi-progress">
            <span class="kpi-label">进行中 / 待上线</span>
            <b class="kpi-value">{{ data.kpi.inProgress }}<em> / </em>{{ data.kpi.pendingRelease }}</b>
            <span class="kpi-note">开发联调中 / 等待发版</span>
          </div>
          <div class="pm-card kpi-card kpi-carried">
            <span class="kpi-label">结转延期项</span>
            <b class="kpi-value">{{ data.kpi.carriedOver }}</b>
            <span class="kpi-note">跨迭代顺延需重点关注</span>
          </div>
        </div>

        <!-- Charts Grid -->
        <div class="chart-grid">
          <div class="pm-card chart-card">
            <div class="chart-card-head">
              <div><h3 class="chart-title">状态分布</h3><span class="chart-sub">当前范围 · 各状态需求数</span></div>
              <span class="chart-tag">{{ data.statusDistribution.length }} 个状态</span>
            </div>
            <div ref="statusChartEl" class="chart-box" />
          </div>

          <div class="pm-card chart-card">
            <div class="chart-card-head">
              <div><h3 class="chart-title">各项目 / 客户产线进度</h3><span class="chart-sub">按项目聚合 · 已上线 / 进行中 / 待开始</span></div>
              <span class="chart-tag font-mono-code">Top {{ Math.min(data.projectBreakdown.length, 12) }}</span>
            </div>
            <div ref="projectChartEl" class="chart-box" />
          </div>

          <div class="pm-card chart-card">
            <div class="chart-card-head">
              <div><h3 class="chart-title">团队成员任务负载</h3><span class="chart-sub">按负责人聚合 · 四状态堆叠</span></div>
              <span class="chart-tag">按负载排序</span>
            </div>
            <div ref="memberChartEl" class="chart-box" />
          </div>

          <div class="pm-card chart-card">
            <div class="chart-card-head">
              <div><h3 class="chart-title">跨迭代交付趋势</h3><span class="chart-sub">近 {{ data.sprintTrend.length }} 个双周 · 规划 / 交付 / 结转</span></div>
              <span class="chart-tag font-mono-code">{{ data.sprintTrend.length }} 期</span>
            </div>
            <div ref="trendChartEl" class="chart-box" />
          </div>
        </div>
      </template>
    </div>
  </div>
</template>

<style scoped>
.analytics-page {
  height: 100%;
  display: flex;
  flex-direction: column;
  overflow: hidden;
}

.analytics-header {
  padding: 12px 20px 10px;
  background: var(--surface-card);
  border-bottom: 1px solid var(--border-subtle);
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 16px;
}

.analytics-heading {
  min-width: 0;
}

.analytics-title-line {
  display: flex;
  align-items: baseline;
  gap: 10px;
  flex-wrap: wrap;
}

.analytics-title {
  font-size: 18px;
  font-weight: 700;
  line-height: 1.3;
  margin: 0;
  color: var(--text-primary);
  letter-spacing: -0.01em;
}

.analytics-kicker {
  font-family: var(--font-mono);
  font-size: 9.5px;
  letter-spacing: 0.16em;
  color: var(--text-muted);
}

.analytics-scope {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 11px;
  color: var(--text-muted);
  flex-shrink: 0;
}

.analytics-body {
  flex: 1;
  overflow-y: auto;
  padding: 16px 20px 28px;
  display: flex;
  flex-direction: column;
  gap: 14px;
  transition: opacity 150ms var(--ease-out-expo);
}

.analytics-body.is-dimmed {
  opacity: 0.58;
  pointer-events: none;
}

.kpi-grid {
  display: grid;
  grid-template-columns: repeat(5, minmax(0, 1fr));
  gap: 12px;
}

.kpi-card {
  position: relative;
  padding: 15px 17px 14px;
  border-radius: 12px;
  overflow: hidden;
}

.kpi-card::before {
  content: '';
  position: absolute;
  left: 0;
  top: 14px;
  bottom: 14px;
  width: 3px;
  border-radius: 0 3px 3px 0;
  background: #94a3b8;
}

.kpi-total::before { background: #64748b; }
.kpi-rate::before { background: #2563eb; }
.kpi-released::before { background: #16a34a; }
.kpi-progress::before { background: #6366f1; }
.kpi-carried::before { background: #d97706; }

.kpi-label {
  display: block;
  font-size: 11.5px;
  color: var(--text-muted);
}

.kpi-value {
  display: block;
  margin-top: 2px;
  font-family: var(--font-mono);
  font-variant-numeric: tabular-nums;
  font-size: 26px;
  font-weight: 700;
  line-height: 1.2;
  letter-spacing: -0.03em;
  color: var(--text-primary);
}

.kpi-value em {
  font-style: normal;
  font-size: 13px;
  font-weight: 500;
  letter-spacing: 0;
  color: var(--text-muted);
}

.kpi-note {
  display: block;
  margin-top: 3px;
  font-size: 11px;
  color: var(--text-muted);
}

.chart-grid {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 12px;
}

.chart-card {
  padding: 15px 17px 12px;
  border-radius: 12px;
}

.chart-card-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
  margin-bottom: 2px;
}

.chart-title {
  margin: 0;
  font-size: 14px;
  font-weight: 600;
  color: var(--text-primary);
}

.chart-sub {
  display: block;
  margin-top: 2px;
  font-size: 10.5px;
  color: var(--text-muted);
}

.chart-tag {
  flex-shrink: 0;
  padding: 2px 7px;
  border-radius: 999px;
  background: var(--surface-hover);
  color: var(--text-muted);
  font-size: 10px;
  line-height: 1.6;
  white-space: nowrap;
}

.chart-box {
  height: 286px;
  width: 100%;
}

@media (max-width: 1200px) {
  .kpi-grid { grid-template-columns: repeat(3, minmax(0, 1fr)); }
  .chart-grid { grid-template-columns: 1fr; }
}

@media (max-width: 760px) {
  .kpi-grid { grid-template-columns: 1fr; }
  .analytics-header { flex-direction: column; }
}
</style>

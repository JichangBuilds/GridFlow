import ExcelJS from 'exceljs'
import {
  formatRichTextSummary,
  getPriorityMeta,
  getStatusMeta,
  getTypeMeta,
  getWorkItemDueMeta,
  type PerformanceCycleDetailDTO,
  type PerformanceGrade,
  type PerformanceMemberReviewDTO,
  type PerformanceSelfReviewStatus,
  type PerformanceTaskScoreDTO
} from '@proj-manager/shared'

const HEADER_FILL: ExcelJS.Fill = {
  type: 'pattern',
  pattern: 'solid',
  fgColor: { argb: 'FF1E293B' }
}

const GRADE_ARGB: Record<PerformanceGrade, { bg: string; fg: string }> = {
  A: { bg: 'FFDCFCE7', fg: 'FF15803D' },
  B: { bg: 'FFDBEAFE', fg: 'FF1D4ED8' },
  C: { bg: 'FFFEE2E2', fg: 'FFB91C1C' }
}

const SELF_STATUS_LABELS: Record<PerformanceSelfReviewStatus, string> = {
  PENDING: '待自评',
  SUBMITTED: '已提交',
  SKIPPED: '已跳过'
}

function formatDeliveryNote(t: PerformanceTaskScoreDTO): string {
  if (t.isCarriedOutOfCycle) {
    return `跨月结转（结转时：${getStatusMeta(t.statusSnapshot).label}）`
  }
  const dueMeta = getWorkItemDueMeta({
    dueDate: t.dueDateSnapshot,
    completedAt: t.completedAtSnapshot,
    status: t.statusSnapshot
  })
  const parts: string[] = [getStatusMeta(t.statusSnapshot).label]
  if (dueMeta.state === 'DONE_ON_TIME') parts.push('按期完成')
  else if (dueMeta.state === 'DONE_LATE') parts.push(dueMeta.label)
  else if (dueMeta.state === 'OVERDUE') parts.push(dueMeta.label)
  if (t.carryOverCountSnapshot > 0) parts.push(`月内结转${t.carryOverCountSnapshot}次`)
  return parts.join(' · ')
}

export async function buildPerformanceExcelBuffer(
  detail: PerformanceCycleDetailDTO
): Promise<Buffer> {
  const wb = new ExcelJS.Workbook()
  wb.creator = 'ProjManager'
  wb.created = new Date()

  const selfPct = Math.round(detail.selfWeight * 100)
  const mgrPct = Math.round(detail.managerWeight * 100)
  const weightDesc = detail.selfReviewEnabled
    ? `${selfPct}%自评 + ${mgrPct}%管理`
    : '纯管理评分'

  // Sheet 1: 月度绩效汇总
  const summaryWs = wb.addWorksheet('月度绩效汇总', {
    views: [{ state: 'frozen', ySplit: 3 }]
  })

  const sprintText = detail.sprints.map((s) => s.sprintName).join(' + ') || '未关联迭代'
  const statusText = detail.status === 'FINALIZED' ? '已定稿归档' : '打分中（草稿）'

  summaryWs.mergeCells('A1:O1')
  const titleCell = summaryWs.getCell('A1')
  titleCell.value = `${detail.title}（${detail.scoreMax} 分制 · ${weightDesc}）`
  titleCell.font = { name: 'Microsoft YaHei', size: 13, bold: true, color: { argb: 'FF0F172A' } }
  titleCell.alignment = { vertical: 'middle', horizontal: 'left' }
  summaryWs.getRow(1).height = 28

  summaryWs.mergeCells('A2:O2')
  const subCell = summaryWs.getCell('A2')
  subCell.value = `考核月份：${detail.month} ｜ 关联迭代：${sprintText} ｜ 状态：${statusText} ｜ 参评：${detail.memberCount} 人 ｜ 团队均分：${detail.teamAvgScore !== null ? detail.teamAvgScore.toFixed(2) : '-'} / ${detail.scoreMax}`
  subCell.font = { name: 'Microsoft YaHei', size: 9.5, color: { argb: 'FF475569' } }
  subCell.alignment = { vertical: 'middle', horizontal: 'left' }
  summaryWs.getRow(2).height = 22

  summaryWs.columns = [
    { key: 'rank', width: 9 },
    { key: 'name', width: 12 },
    { key: 'selfStatus', width: 10 },
    { key: 'taskCount', width: 11 },
    { key: 'doneCount', width: 11 },
    { key: 'onTimeRate', width: 10 },
    { key: 'carriedOut', width: 11 },
    { key: 'excluded', width: 9 },
    { key: 'selfAvg', width: 12 },
    { key: 'managerAvg', width: 12 },
    { key: 'totalScore', width: 11 },
    { key: 'avgScore', width: 14 },
    { key: 'grade', width: 10 },
    { key: 'ruleHint', width: 22 },
    { key: 'behaviorComment', width: 38 }
  ]

  const headerValues = [
    '排名',
    '研发成员',
    '自评状态',
    '计分任务数',
    '完成/上线数',
    '按期完成率',
    '跨月结转数',
    '排除项数',
    '自评均分',
    '管理均分',
    '最终总分',
    `最终均分(${detail.scoreMax}分制)`,
    '最终等级',
    '规则说明',
    '平时表现与定级评语'
  ]
  const sHeaderRow = summaryWs.getRow(3)
  sHeaderRow.values = headerValues
  sHeaderRow.height = 26
  sHeaderRow.eachCell((cell) => {
    cell.fill = HEADER_FILL
    cell.font = { name: 'Microsoft YaHei', size: 10, bold: true, color: { argb: 'FFFFFFFF' } }
    cell.alignment = { vertical: 'middle', horizontal: 'center' }
  })

  for (const m of detail.members) {
    const onTimeRate =
      m.taskCount > 0 ? `${Math.round((m.onTimeTaskCount / m.taskCount) * 100)}%` : '—'
    const row = summaryWs.addRow({
      rank: m.rankNo !== null ? `第 ${m.rankNo} 名` : '—',
      name: m.userName,
      selfStatus: detail.selfReviewEnabled ? SELF_STATUS_LABELS[m.selfReviewStatus] : '未启用',
      taskCount: m.taskCount,
      doneCount: m.doneTaskCount,
      onTimeRate,
      carriedOut: m.carriedOutCount,
      excluded: m.excludedTaskCount,
      selfAvg: m.selfAvgScore !== null ? Number(m.selfAvgScore.toFixed(2)) : '—',
      managerAvg: m.managerAvgScore !== null ? Number(m.managerAvgScore.toFixed(2)) : '—',
      totalScore: Number(m.totalScore.toFixed(2)),
      avgScore: m.avgScore !== null ? Number(m.avgScore.toFixed(2)) : '—',
      grade: m.finalGrade ?? '—',
      ruleHint: m.ruleHint,
      behaviorComment: m.behaviorComment || ''
    })
    row.height = 24
    row.eachCell((cell, colIdx) => {
      cell.font = { name: 'Microsoft YaHei', size: 10 }
      cell.alignment = {
        vertical: 'middle',
        horizontal: colIdx === 15 ? 'left' : 'center',
        wrapText: true
      }
      cell.border = {
        top: { style: 'thin', color: { argb: 'FFE2E8F0' } },
        bottom: { style: 'thin', color: { argb: 'FFE2E8F0' } },
        left: { style: 'thin', color: { argb: 'FFE2E8F0' } },
        right: { style: 'thin', color: { argb: 'FFE2E8F0' } }
      }
    })
    if (m.selfAvgScore !== null) row.getCell(9).numFmt = '0.00'
    if (m.managerAvgScore !== null) row.getCell(10).numFmt = '0.00'
    if (m.avgScore !== null) {
      const avgCell = row.getCell(12)
      avgCell.font = { name: 'Microsoft YaHei', size: 10.5, bold: true, color: { argb: 'FF0F172A' } }
      avgCell.numFmt = '0.00'
    }
    if (m.finalGrade && GRADE_ARGB[m.finalGrade]) {
      const gCell = row.getCell(13)
      const style = GRADE_ARGB[m.finalGrade]
      gCell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: style.bg } }
      gCell.font = { name: 'Microsoft YaHei', size: 10.5, bold: true, color: { argb: style.fg } }
    }
  }

  // Sheet 2: 任务细项打分凭据
  const detailWs = wb.addWorksheet('任务细项打分凭据', {
    views: [{ state: 'frozen', ySplit: 1 }]
  })

  detailWs.columns = [
    { header: '研发成员', key: 'member', width: 12 },
    { header: '所属迭代', key: 'sprint', width: 18 },
    { header: '项目', key: 'project', width: 14 },
    { header: '功能模块', key: 'module', width: 15 },
    { header: '需求编号', key: 'code', width: 22 },
    { header: '类型', key: 'type', width: 8 },
    { header: '优先级', key: 'priority', width: 8 },
    { header: '任务细项描述', key: 'description', width: 42 },
    { header: '交付与结转状态', key: 'delivery', width: 24 },
    { header: '员工自评分', key: 'selfScore', width: 12 },
    { header: '员工自评说明', key: 'selfComment', width: 26 },
    { header: '管理复评分', key: 'managerScore', width: 12 },
    { header: `最终得分(${weightDesc})`, key: 'score', width: 16 },
    { header: '是否计入', key: 'included', width: 10 },
    { header: '管理评语 / 排除原因', key: 'comment', width: 30 }
  ]

  const dHeader = detailWs.getRow(1)
  dHeader.height = 26
  dHeader.eachCell((cell) => {
    cell.fill = HEADER_FILL
    cell.font = { name: 'Microsoft YaHei', size: 10, bold: true, color: { argb: 'FFFFFFFF' } }
    cell.alignment = { vertical: 'middle', horizontal: 'center' }
  })

  for (const m of detail.members) {
    for (const t of m.tasks) {
      const row = detailWs.addRow({
        member: m.userName,
        sprint: t.sprintName || '—',
        project: t.projectName,
        module: t.moduleName || '',
        code: t.workItemCode,
        type: getTypeMeta(t.workItemType).label,
        priority: getPriorityMeta(t.priority).label,
        description: formatRichTextSummary(t.description, 300),
        delivery: formatDeliveryNote(t),
        selfScore: t.isExcluded ? '—' : t.selfScore !== null ? Number(t.selfScore.toFixed(1)) : '—',
        selfComment: t.isExcluded ? '' : t.selfComment || '',
        managerScore: t.isExcluded
          ? '—'
          : t.managerScore !== null
            ? Number(t.managerScore.toFixed(1))
            : '未评',
        score: t.isExcluded ? '不计入' : t.score !== null ? Number(t.score.toFixed(2)) : '待双评',
        included: t.isExcluded ? '已排除' : '计入',
        comment: t.isExcluded
          ? `【排除原因】${t.excludeReason || '未说明'}`
          : t.comment || ''
      })
      row.eachCell((cell, colIdx) => {
        cell.font = {
          name: 'Microsoft YaHei',
          size: 9.5,
          color: { argb: t.isExcluded ? 'FF94A3B8' : 'FF0F172A' }
        }
        cell.alignment = {
          vertical: 'middle',
          horizontal: [1, 6, 7, 10, 12, 13, 14].includes(colIdx) ? 'center' : 'left',
          wrapText: true
        }
        cell.border = {
          top: { style: 'thin', color: { argb: 'FFE2E8F0' } },
          bottom: { style: 'thin', color: { argb: 'FFE2E8F0' } },
          left: { style: 'thin', color: { argb: 'FFE2E8F0' } },
          right: { style: 'thin', color: { argb: 'FFE2E8F0' } }
        }
      })
      if (!t.isExcluded && t.selfScore !== null) row.getCell(10).numFmt = '0.0'
      if (!t.isExcluded && t.managerScore !== null) row.getCell(12).numFmt = '0.0'
      if (!t.isExcluded && t.score !== null) {
        row.getCell(13).numFmt = '0.00'
        row.getCell(13).font = { name: 'Microsoft YaHei', size: 9.5, bold: true, color: { argb: 'FF1D4ED8' } }
      }
      if (t.isCarriedOutOfCycle && !t.isExcluded) {
        row.getCell(9).fill = {
          type: 'pattern',
          pattern: 'solid',
          fgColor: { argb: 'FFFEF3C7' }
        }
      }
    }
  }

  const arrayBuffer = await wb.xlsx.writeBuffer()
  return Buffer.from(arrayBuffer)
}

/**
 * 生成单人绩效凭据 Markdown（含自评 / 管理复评 / 40%+60% 加权最终分）
 */
export function buildMemberEvidenceMarkdown(options: {
  title: string
  month: string
  scoreMax: number
  selfReviewEnabled: boolean
  selfWeight: number
  managerWeight: number
  sprintNames: string[]
  userName: string
  selfReviewStatus: PerformanceSelfReviewStatus
  selfAvgScore: number | null
  managerAvgScore: number | null
  selfSummary: string | null
  taskCount: number
  doneTaskCount: number
  onTimeTaskCount: number
  carriedOutCount: number
  totalScore: number
  avgScore: number | null
  finalGrade: PerformanceGrade | null
  behaviorComment: string | null
  tasks: PerformanceTaskScoreDTO[]
  includeRank?: number | null
}): string {
  const onTimeRate =
    options.taskCount > 0 ? `${Math.round((options.onTimeTaskCount / options.taskCount) * 100)}%` : '—'
  const selfPct = Math.round(options.selfWeight * 100)
  const mgrPct = Math.round(options.managerWeight * 100)
  const modeNote =
    options.selfReviewEnabled && options.selfReviewStatus !== 'SKIPPED'
      ? `${selfPct}% 自评 + ${mgrPct}% 管理复评`
      : '100% 管理评分'

  const lines: string[] = [
    `# ${options.title} — ${options.userName} 绩效凭据单`,
    '',
    `- **考核月份**：${options.month}`,
    `- **汇总迭代**：${options.sprintNames.join(' + ') || '—'}`,
    `- **计分口径**：${options.scoreMax} 分制（${modeNote}）`,
    `- **最终等级**：**${options.finalGrade ?? '待定'}**`,
    `- **月度最终均分**：**${options.avgScore !== null ? options.avgScore.toFixed(2) : '—'} / ${options.scoreMax}**（最终总分 ${options.totalScore.toFixed(2)} ÷ 计分任务数 ${options.taskCount}）`,
    ...(options.selfReviewEnabled
      ? [
          `- **双评对照**：员工自评均分 **${options.selfAvgScore !== null ? options.selfAvgScore.toFixed(2) : '—'}**（${SELF_STATUS_LABELS[options.selfReviewStatus]}）｜ 管理复评均分 **${options.managerAvgScore !== null ? options.managerAvgScore.toFixed(2) : '—'}**`
        ]
      : []),
    ...(options.includeRank ? [`- **团队排名**：第 ${options.includeRank} 名`] : []),
    `- **交付概览**：计分 ${options.taskCount} 项 ｜ 完成/上线 ${options.doneTaskCount} 项 ｜ 按期率 ${onTimeRate} ｜ 跨月结转 ${options.carriedOutCount} 项`
  ]

  if (options.selfSummary) {
    lines.push(`- **员工自评总结**：${options.selfSummary}`)
  }
  if (options.behaviorComment) {
    lines.push(`- **管理平时表现与评语**：${options.behaviorComment}`)
  }

  lines.push('', '## 任务细项打分明细', '')

  const included = options.tasks.filter((t) => !t.isExcluded)
  const excluded = options.tasks.filter((t) => t.isExcluded)

  if (included.length === 0) {
    lines.push('> 本考核周期无纳入计分的任务细项。')
  } else {
    lines.push('| # | 迭代 | 项目/模块 | 任务描述 | 交付状态 | 自评 | 管理复评 | 最终分 | 评语 |')
    lines.push('|---|---|---|---|---|---:|---:|---:|---|')
    included.forEach((t, idx) => {
      const proj = t.moduleName ? `${t.projectName}/${t.moduleName}` : t.projectName
      const desc = formatRichTextSummary(t.description, 80).replace(/\|/g, '\\|')
      const delivery = formatDeliveryNote(t).replace(/\|/g, '\\|')
      const selfText = t.selfScore !== null ? t.selfScore.toFixed(1) : '—'
      const mgrText = t.managerScore !== null ? t.managerScore.toFixed(1) : '未评'
      const finalText = t.score !== null ? t.score.toFixed(2) : '待双评'
      const notes = [
        t.selfComment ? `自评：${t.selfComment}` : '',
        t.comment ? `管理：${t.comment}` : ''
      ]
        .filter(Boolean)
        .join('；')
        .replace(/\|/g, '\\|')
      lines.push(
        `| ${idx + 1} | ${t.sprintName || '—'} | ${proj} | [${t.workItemCode}] ${desc} | ${delivery} | ${selfText} | ${mgrText} | **${finalText}** | ${notes || '—'} |`
      )
    })
  }

  if (excluded.length > 0) {
    lines.push('', `### 排除不计分项（${excluded.length} 项）`, '')
    for (const t of excluded) {
      lines.push(
        `- [${t.workItemCode}] ${formatRichTextSummary(t.description, 80)}（排除原因：${t.excludeReason || '无'}）`
      )
    }
  }

  return lines.join('\n')
}

export function buildMemberEvidenceFromDetail(
  detail: PerformanceCycleDetailDTO,
  member: PerformanceMemberReviewDTO,
  includeRank = true
): string {
  return buildMemberEvidenceMarkdown({
    title: detail.title,
    month: detail.month,
    scoreMax: detail.scoreMax,
    selfReviewEnabled: detail.selfReviewEnabled,
    selfWeight: detail.selfWeight,
    managerWeight: detail.managerWeight,
    sprintNames: detail.sprints.map((s) => s.sprintName),
    userName: member.userName,
    selfReviewStatus: member.selfReviewStatus,
    selfAvgScore: member.selfAvgScore,
    managerAvgScore: member.managerAvgScore,
    selfSummary: member.selfSummary,
    taskCount: member.taskCount,
    doneTaskCount: member.doneTaskCount,
    onTimeTaskCount: member.onTimeTaskCount,
    carriedOutCount: member.carriedOutCount,
    totalScore: member.totalScore,
    avgScore: member.avgScore,
    finalGrade: member.finalGrade,
    behaviorComment: member.behaviorComment,
    tasks: member.tasks,
    includeRank: includeRank ? member.rankNo : null
  })
}

import {
  parseRichContent,
  getStatusMeta,
  type WeeklyBlock,
  type WeeklyHeader,
  type WorkItemStatus
} from '@proj-manager/shared'
import { z } from 'zod'
import type { ModelConnection } from '../model/client.js'
import { summarize } from './writer.js'

export interface Item {
  id: number
  project: { id: number; name: string }
  owner?: { realName: string } | null
  moduleName: string
  description: string
  status: WorkItemStatus
  dueDate: Date | null
  updatedAt: Date
  releasedAt: Date | null
  createdAt: Date
  logs: { action: string; fieldName: string | null }[]
}

const groups = ['重点事项', '平台建设', '通用产品']
const labels = ['演示环境', '帮助中心', '通用优化', 'AI能力']

function readProjectGroups(): Record<string, [string, string]> {
  try {
    return z
      .record(z.tuple([z.string().min(1).max(100), z.string().max(100)]))
      .parse(JSON.parse(process.env.WEEKLY_PROJECT_GROUPS || '{}'))
  } catch {
    return {}
  }
}

function classify(
  i: Item,
  text: string,
  projectGroups: Record<string, [string, string]>
): [string, string] {
  if (Object.hasOwn(projectGroups, String(i.project.id))) {
    return projectGroups[String(i.project.id)]
  }
  const name = i.project.name.trim()
  if (['平台建设', '产品建设', '内部协同'].includes(name)) {
    if (/演示环境/.test(i.moduleName) || /^演示环境/.test(text)) return ['平台建设', '演示环境']
    if (/帮助中心/.test(i.moduleName + text)) return ['平台建设', '帮助中心']
    if (/AI/i.test(i.moduleName)) return ['平台建设', 'AI能力']
    return ['平台建设', i.moduleName.trim() || '通用优化']
  }
  return [name || '其他项目', '']
}

export function clean(text: string) {
  return text
    .replace(
      /(?:https?:\/\/|www\.)[^\s，。]+|\b[\w.-]+@[\w.-]+\.[a-z]+|\b(?:\d{1,3}\.){3}\d{1,3}(?::\d+)?|\b1\d{10}\b/gi,
      ''
    )
    .replace(/(?:账号|密码|授权码|口令|密钥|token|api[_ -]?key)\s*[:：= ]+[^\s，。；]+/gi, '')
    .replace(/[（(]?@[^\s）)]+[）)]?|\[(?:附图|附件|结转|逾期|截止)[^\]]*\]/g, '')
    .replace(/^[\u4e00-\u9fa5]{1,4}(?:哥|姐|总|工)(?:反馈|需求|提出)[\s:：-]*/, '')
    .replace(/\b(?:[a-z0-9-]+\.)+(?:com|cn|net|org)\b\S*/gi, '')
    .replace(/\s+/g, ' ')
    .trim()
}

const subjects: [RegExp, string][] = [
  [/演示环境.*列表.*丰富/, '演示环境列表展示完善'],
  [/列表字段.*显示不全/, '列表字段显示修复'],
  [/演示账号.*每周/, '演示账号定期更新'],
  [/演示账号.*清理/, '演示数据清理'],
  [/帮助中心.*手册.*截图/, '操作手册更新及业务截图补充'],
  [/AI问答.*分页/, '问答列表手动翻页'],
  [/AI问答.*Excel.*导出/i, '问答列表导出 Excel'],
  [/意图.*规则.*在线配置/, '意图与规则在线配置'],
  [/数据库表结构.*同步/, '数据库结构同步'],
  [/演示环境.*数据隔离/, '演示环境数据隔离'],
  [/工作台.*404|跳转404/, '工作台跳转异常修复'],
  [/审批流.*部门/, '按部门审批流程优化'],
  [/预览.*拖拽/, '附件预览及拖拽上传'],
  [/上传.*图片.*清除/, '上传图片丢失问题修复'],
  [/历史数据.*导入/, '历史数据导入支持'],
  [/文档管理.*扩展/, '文档管理能力扩展'],
  [/主色.*统一/, '界面主色统一'],
  [/AI助手.*知识库/, 'AI助手与知识库对接'],
  [/会话分享.*收藏/, '会话分享及收藏'],
  [/各功能模块模[版板].*导入/, '各模块模板导入']
]

function topic(text: string, module: string) {
  const match = subjects.find(([pattern]) => pattern.test(text.replace(/\s/g, '')))
  if (match) return match[1]
  const first = text
    .replace(/^\d+[.、]\s*|^【[^】]+】|^(需要|完成|实现|新增|优化)/g, '')
    .split(/[；;。/？！\n：:]|[，,]\s*(?:需要|避免|用于|其中|支持)/)[0]
    .trim()
    .replace(
      /需要|应该|为什么|怎么|请问|这里|这个里面|已经|已上线|待上线|已完成|前后端开发|功能开发上线|完成接口打通|开发上线|优化上线|跟进$/g,
      ''
    )
  if (first.length >= 3 && first.length <= 28 && !/^(问题|支持点击|支持再次|如下)/.test(first)) {
    if (/错误|丢失|无法|不显示|异常/.test(first) && !/修复|修正/.test(first)) return first + '问题修复'
    return first
  }
  return module && !/需求反馈|通用优化/.test(module) ? module + '调整' : ''
}

export interface Batch {
  group: string
  label: string
  status: WorkItemStatus
  date: string
  entries: { id: number; text: string; module: string }[]
}

function localSummary(b: Batch) {
  const payment = b.entries.filter((e) => /原生.*(微信|支付宝)/.test(e.text))
  const topics = new Set<string>()
  if (payment.length) {
    const includes = (name: string) => payment.some((e) => e.text.toUpperCase().includes(name))
    const ends = ['APP', '鸿蒙'].filter(includes)
    const channels = ['微信', '支付宝'].filter(includes)
    topics.add((ends.length ? ends.join('及') + '端' : '') + '原生' + channels.join('、') + '支付')
  }
  const others = b.entries.filter((e) => !payment.includes(e))
  // 多个模块合并时优先各取一个业务主题，避免大量同类样式调整挤掉其他交付。
  const modules = new Map<string, string[]>()
  for (const e of others) {
    const list = modules.get(e.module) || []
    const subject = topic(e.text, e.module)
    if (subject && !list.includes(subject)) list.push(subject)
    modules.set(e.module, list)
  }
  for (const [module, list] of modules) {
    if (
      list.length >= 4 &&
      /^(移动端H5|数据大屏)$/.test(module) &&
      list.some((t) => /样式|布局|调整|展示/.test(t))
    ) {
      topics.add(module + '界面调整')
    } else if (list.length) topics.add(list[0])
  }
  for (const list of modules.values()) for (const t of list) topics.add(t)
  const chosen = [...topics].slice(0, 5)
  while (chosen.length > 1 && chosen.join('、').length > 66) chosen.pop()
  if (!chosen.length) return b.entries.length + '项需求'
  const count = b.entries.length
  const tail =
    topics.size > chosen.length ? '等' + count + '项需求' : count >= 5 ? '共' + count + '项需求' : ''
  return chosen.join('、') + tail
}

function rank(list: string[], key: string) {
  const idx = list.indexOf(key)
  return idx < 0 ? list.length : idx
}

export const weekMs = 7 * 86400000
export function shanghai(d: Date) {
  return new Date(d.getTime() + 8 * 3600000).toISOString().slice(0, 16).replace('T', ' ')
}

function recentlyChanged(item: Item, from: Date) {
  if (item.status === 'RELEASED' && item.releasedAt) return item.releasedAt >= from
  if (item.createdAt >= from) return true
  if (item.updatedAt < from) return false
  return item.logs.some(
    (l) =>
      l.action === 'UPDATE_STATUS' ||
      ['状态', 'status'].includes(l.fieldName ?? '') ||
      (item.status !== 'RELEASED' && ['详细描述', 'description'].includes(l.fieldName ?? ''))
  )
}

function sentence(b: Batch, subject: string, plan: boolean) {
  if (!plan) return subject + getStatusMeta(b.status).label
  const action =
    b.status === 'PENDING_RELEASE'
      ? '跟进' + subject + '上线'
      : b.status === 'INTEGRATING'
        ? '跟进' + subject + '联调'
        : /确认$|核对$|排查$/.test(subject)
          ? '跟进' + subject
          : '推进' + subject
  return action + (b.date ? '【' + b.date.slice(5).replace('-', '') + '】' : '')
}

export async function buildWeekly(
  items: Item[],
  sprint: string,
  now: Date,
  all: boolean,
  filtered: boolean,
  extra: string,
  loadModel?: () => Promise<ModelConnection | null>
) {
  const from = new Date(now.getTime() - weekMs)
  const date = shanghai(now).slice(0, 10)
  const end = new Date(date)
  end.setUTCDate(end.getUTCDate() + 14 - (end.getUTCDay() || 7))
  const until = end.toISOString().slice(0, 10)
  const header: WeeklyHeader = {
    date,
    sprint,
    filtered,
    total: items.length,
    released: items.filter((i) => i.status === 'RELEASED').length,
    pending: items.filter((i) => i.status === 'PENDING_RELEASE').length,
    active: items.filter((i) => ['IN_PROGRESS', 'INTEGRATING'].includes(i.status)).length
  }
  const projectGroups = readProjectGroups()
  const sources: Record<number, string> = {}
  const totals = new Map<string, { total: number; released: number }>()
  const buckets = new Map<string, Batch & { plan: boolean }>()
  const progress: WeeklyBlock[] = []
  const plan: WeeklyBlock[] = []
  for (const i of items) {
    const recent = all || recentlyChanged(i, from)
    const due = i.dueDate?.toISOString().slice(0, 10) || ''
    const started = i.status !== 'UNSCHEDULED' && i.status !== 'NOT_STARTED'
    const next = i.status !== 'RELEASED' && (due ? due <= until : started || recent)
    const raw = parseRichContent(i.description).text
    const text = clean(i.owner?.realName ? raw.replaceAll(i.owner.realName, '') : raw)
    const [group, label] = classify(i, text, projectGroups)
    const keyForTotal = JSON.stringify([group, label])
    const counts = totals.get(keyForTotal) ?? { total: 0, released: 0 }
    counts.total++
    if (i.status === 'RELEASED') counts.released++
    totals.set(keyForTotal, counts)
    if (!(recent && started) && !next) continue
    if (!/[a-z\u4e00-\u9fff]/i.test(text) && !i.moduleName) continue
    // 进展按状态合并，计划再按截止日拆分，避免把不同端的日期写到同一个承诺里。
    for (const isPlan of [false, true]) {
      if (isPlan ? !next : !(recent && started)) continue
      const deadline = isPlan && due >= date ? due : ''
      const key = JSON.stringify([group, label, i.status, deadline, isPlan])
      const batch = buckets.get(key) ?? {
        group,
        label,
        status: i.status,
        date: deadline,
        plan: isPlan,
        entries: []
      }
      batch.entries.push({ id: i.id, text, module: clean(i.moduleName) })
      buckets.set(key, batch)
    }
    sources[i.id] = [i.project.name, getStatusMeta(i.status).label, due, text || i.moduleName]
      .filter(Boolean)
      .join(' · ')
  }
  const order = ['RELEASED', 'PENDING_RELEASE', 'IN_PROGRESS', 'INTEGRATING']
  const batches = Array.from(buckets.values()).sort(
    (a, b) =>
      rank(groups, a.group) - rank(groups, b.group) ||
      a.group.localeCompare(b.group) ||
      rank(labels, a.label) - rank(labels, b.label) ||
      a.label.localeCompare(b.label) ||
      rank(order, a.status) - rank(order, b.status) ||
      a.date.localeCompare(b.date)
  )
  const notes = extra.split('\n').map(clean).filter(Boolean)
  // 进展、计划引用同一组工作项时只请求一次，复用同一个业务短语。
  const unique = new Map<string, Batch>()
  const sourceKey = (b: Batch) => b.entries.map((e) => e.id).join(',')
  for (const b of batches) unique.set(sourceKey(b), b)
  const inputs = Array.from(unique.values())
  const { mode, phrases, additions, issues, review } = await summarize(inputs, notes, loadModel)
  const summaries = new Map(
    inputs.map((b, i) => [sourceKey(b), { subject: phrases.get(i) || localSummary(b), issue: issues[i] }])
  )
  if (notes.length)
    progress.push({
      group: '重点事项',
      label: '',
      text: additions.join('\n'),
      ids: [],
      ...(review?.notesKept ? { review: [review.notesKept + ' 条补充事项保留原文'] } : {})
    })
  for (const b of batches) {
    const ids = b.entries.map((e) => e.id)
    const blocks = b.plan ? plan : progress
    const { subject, issue } = summaries.get(sourceKey(b))!
    const line = sentence(b, subject, b.plan)
    const prev = blocks.at(-1)
    if (prev && prev.group === b.group && prev.label === b.label && prev.ids.length) {
      prev.text += ((prev.text.split('\n').at(-1)?.length ?? 0) + line.length <= 44 ? ' / ' : '\n') + line
      prev.ids.push(...ids)
    } else blocks.push({ group: b.group, label: b.label, text: line, ids })
    if (issue) {
      const block = blocks.at(-1)!
      const scope = [getStatusMeta(b.status).label, b.date].filter(Boolean).join(' ')
      block.review ??= []
      block.review.push(scope + ' · ' + issue)
    }
  }
  for (const block of progress) {
    const counts = totals.get(JSON.stringify([block.group, block.label]))
    if (counts && counts.total >= 10 && counts.released && block.label && block.label !== '通用优化') {
      const prefix = counts.total + '项需求已上线' + counts.released + '项'
      block.text = prefix + (block.text.split('\n')[0].length > 30 ? '\n' : ' / ') + block.text
    }
  }
  return {
    header,
    progress,
    plan,
    sources,
    mode,
    review,
    range: all ? '整个迭代' : shanghai(from) + ' 至 ' + shanghai(now)
  }
}

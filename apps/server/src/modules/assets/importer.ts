import { randomUUID } from 'node:crypto'
import ExcelJS from 'exceljs'
import type { Prisma } from '@prisma/client'
import { z } from 'zod'
import {
  assetEnvLabels,
  assetPanelLabels,
  assetTitles,
  type AssetKind,
  type AssetImportResult,
  type AssetPreview
} from '@proj-manager/shared'
import { prisma } from '../../lib/prisma.js'
import {
  cloudData,
  cloudSchema,
  fail,
  miniData,
  miniSchema,
  serverData,
  serverSchema,
  serviceSchema
} from './schema.js'
import { recordAssetAudit } from './formatters.js'

export const headers = {
  servers: [
    '序号',
    '服务器名称',
    'IP 地址',
    '服务器账号',
    '服务器密码',
    '环境',
    '用途',
    '服务器过期时间',
    '面板类型',
    '面板地址',
    '面板账号',
    '面板密码',
    '服务器别名',
    'SSH 端口',
    '运行状态',
    '关联项目',
    '云账号厂商',
    '关联云账号',
    '备注'
  ],
  services: [
    '序号',
    '服务名称',
    '所属系统/模块',
    '生产服务器 IP',
    '服务端口号',
    'Redis 数据库序号',
    'Redis 地址',
    '环境',
    '关联项目',
    '备注'
  ],
  miniPrograms: [
    '序号',
    '客户名称',
    '小程序名称',
    'AppID',
    'AppSecret',
    '管理员姓名',
    '管理员手机/微信',
    '年审时间',
    '年审状态',
    '关联项目',
    '备注'
  ],
  cloudAccounts: ['序号', '云厂商', '控制台地址', '账号', '密码', '实名主体', '关联手机/邮箱', '备注']
}
export const importOrder: AssetKind[] = ['cloudAccounts', 'servers', 'services', 'miniPrograms']
export const maskedCell = '******（已脱敏）'

function cell(value: ExcelJS.CellValue, url = false, preserveWhitespace = false): string | null {
  if (value == null) return null
  if (value instanceof Date) return value.toISOString().slice(0, 10)
  if (typeof value === 'object') {
    if ('result' in value) return cell(value.result, url, preserveWhitespace)
    if ('hyperlink' in value) {
      const target =
        url && /^https?:\/\//i.test(value.hyperlink) ? value.hyperlink : value.text || value.hyperlink
      return cell(target.replace(/^mailto:/i, ''), url, preserveWhitespace)
    }
    if ('richText' in value)
      return cell(value.richText.map((run) => run.text).join(''), url, preserveWhitespace)
    return null
  }
  const text = typeof value === 'number' ? String(Math.trunc(value)) : String(value)
  return ['', '/', '-', '无'].includes(text.trim()) ? null : preserveWhitespace ? text : text.trim()
}
type LedgerServer = Prisma.AssetServerUncheckedCreateInput & {
  cloudProvider?: string | null
  cloudLogin?: string | null
}
type Ledger = {
  servers: LedgerServer[]
  services: Prisma.AssetServiceUncheckedCreateInput[]
  miniPrograms: Prisma.AssetMiniProgramUncheckedCreateInput[]
  cloudAccounts: Prisma.AssetCloudAccountUncheckedCreateInput[]
}
function labelKey(labels: Record<string, string>, value: string | null) {
  return Object.keys(labels).find((key) => key === value || labels[key] === value) ?? value
}
function matchProject(projects: { id: number; name: string }[], label: string, exact: string | null) {
  if (exact) return projects.find((p) => p.name === exact)?.id
  const hit = projects.find((p) => label.includes(p.name))
  return hit?.id
}
const cache = new Map<string, { user: number; ledger: Ledger; expires: number }>()
const ttl = 15 * 60_000
export async function previewLedger(buffer: Buffer, fileName: string, user: number): Promise<AssetPreview> {
  const book = new ExcelJS.Workbook()
  try {
    await book.xlsx.load(buffer as unknown as Parameters<typeof book.xlsx.load>[0])
  } catch {
    fail(400, '无法读取 Excel 工作簿')
  }
  const projects = await prisma.project.findMany({ select: { id: true, name: true } })
  const ledger: Ledger = { servers: [], services: [], miniPrograms: [], cloudAccounts: [] }
  const warnings: string[] = []
  for (const kind of importOrder) {
    const sheet =
      book.worksheets.find((s) => s.name.trim() === assetTitles[kind]) ??
      book.worksheets.find((s) => s.name.includes(assetTitles[kind]))
    if (!sheet) {
      warnings.push(`缺少「${assetTitles[kind]}」工作表`)
      continue
    }
    if (sheet.rowCount > 10001) fail(400, '单张工作表最多支持一万行')
    const columns = new Map<string, number>()
    sheet.getRow(1).eachCell((c, i) => columns.set(c.text.trim(), i))
    const requiredColumns = { servers: 12, services: 8, miniPrograms: 8, cloudAccounts: 7 }
    for (const title of headers[kind].slice(1, requiredColumns[kind])) {
      if (!columns.has(title)) fail(400, `${sheet.name} 缺少「${title}」列`)
    }
    sheet.eachRow((row, index) => {
      if (index === 1) return
      const get = (title: string, url = false) =>
        columns.has(title) ? cell(row.getCell(columns.get(title)!).value, url) : null
      const password = (title: string) => {
        const column = columns.get(title)
        const value = column ? cell(row.getCell(column).value, false, true) : null
        return value === maskedCell ? undefined : value
      }
      const number = (title: string) => (get(title) === null ? null : Number(get(title)))
      if (headers[kind].slice(1).every((h) => get(h) === null)) return
      const projectId = matchProject(
        projects,
        [get('用途'), get('服务名称'), get('所属系统/模块'), get('客户名称'), get('小程序名称')].join(' '),
        get('关联项目')
      )
      const env = labelKey(assetEnvLabels, get('环境'))
      const remark = get('备注') ?? undefined
      try {
        if (kind === 'servers') {
          const provider = get('服务器名称') ?? ''
          const purpose = get('用途') ?? ''
          const name =
            get('服务器别名') ||
            (['华为云', '阿里云', '腾讯云'].includes(provider) ? purpose.slice(0, 40) || provider : provider)
          const parsed = serverSchema.parse({
            name,
            provider,
            ip: get('IP 地址'),
            env,
            purpose,
            expireAt: get('服务器过期时间'),
            status: get('运行状态') ?? (purpose.includes('废弃') ? 'DEPRECATED' : 'ACTIVE'),
            sshPort: number('SSH 端口') ?? undefined,
            sshAccount: get('服务器账号'),
            sshPassword: password('服务器密码'),
            panelType: labelKey(assetPanelLabels, get('面板类型')) ?? 'NONE',
            panelUrl: get('面板地址', true),
            panelAccount: get('面板账号'),
            panelPassword: password('面板密码'),
            projectId,
            remark
          })
          ledger.servers.push({
            ...serverData(parsed),
            cloudProvider: get('云账号厂商'),
            cloudLogin: get('关联云账号')
          })
        } else if (kind === 'services') {
          const hostIp = z.string().ip().parse(get('生产服务器 IP'))
          ledger.services.push({
            ...serviceSchema.parse({
              name: get('服务名称'),
              systemModule: get('所属系统/模块') ?? '',
              hostIp,
              port: number('服务端口号'),
              redisDb: number('Redis 数据库序号'),
              redisHost: get('Redis 地址'),
              env,
              projectId,
              remark
            }),
            hostIp
          })
        } else if (kind === 'miniPrograms') {
          const parsed = miniSchema.parse({
            name: get('小程序名称'),
            customerName: get('客户名称'),
            appId: get('AppID'),
            appSecret: password('AppSecret'),
            adminName: get('管理员姓名'),
            adminContact: get('管理员手机/微信'),
            annualReviewDate: get('年审时间'),
            projectId,
            remark
          })
          ledger.miniPrograms.push(miniData(parsed))
        } else {
          const parsed = cloudSchema.parse({
            provider: get('云厂商'),
            account: get('账号')?.replace(/^mailto:/i, ''),
            entityName: get('实名主体'),
            consoleUrl: get('控制台地址', true),
            password: password('密码'),
            contact: get('关联手机/邮箱'),
            remark
          })
          ledger.cloudAccounts.push(cloudData(parsed))
        }
      } catch (error) {
        const fields = error instanceof z.ZodError ? error.issues.map((i) => i.path.join('.')).join('、') : ''
        fail(400, `${sheet.name} 第 ${index} 行格式错误（${fields}）`)
      }
    })
  }
  const existing = {
    servers: (await prisma.assetServer.findMany({ select: { ip: true } })).map((s) => [s.ip]),
    cloudAccounts: (
      await prisma.assetCloudAccount.findMany({ select: { provider: true, account: true } })
    ).map((s) => [s.provider, s.account]),
    services: (await prisma.assetService.findMany({ select: { hostIp: true, port: true } })).map((s) => [
      s.hostIp,
      s.port
    ]),
    miniPrograms: (await prisma.assetMiniProgram.findMany({ select: { appId: true } })).map((s) => [s.appId])
  }
  const keyFields = {
    servers: ['ip'],
    cloudAccounts: ['provider', 'account'],
    services: ['hostIp', 'port'],
    miniPrograms: ['appId']
  }
  const rows = {} as AssetPreview['rows']
  const stats = {} as AssetPreview['stats']
  for (const kind of importOrder) {
    const keys = new Set(existing[kind].map((k) => JSON.stringify(k).toLowerCase()))
    rows[kind] = ledger[kind].map((item) => {
      const fields = Object.fromEntries(
        Object.entries(item)
          .filter(([key]) => !key.endsWith('Encrypted'))
          .map(([k, v]) => [k, v instanceof Date ? v.toISOString().slice(0, 10) : v])
      )
      const existsInDb = keys.has(JSON.stringify(keyFields[kind].map((k) => fields[k])).toLowerCase())
      const hasSecret = Object.entries(item).some(([key, value]) => key.endsWith('Encrypted') && !!value)
      return { ...fields, existsInDb, hasSecret }
    })
    stats[kind] = { total: rows[kind].length, duplicates: rows[kind].filter((r) => r.existsInDb).length }
  }
  if (!importOrder.some((k) => rows[k].length)) fail(400, '未识别到可导入的台账明细')
  const previewToken = randomUUID()
  for (const [token, entry] of cache)
    if (entry.expires <= Date.now() || entry.user === user) cache.delete(token)
  cache.set(previewToken, { user, ledger, expires: Date.now() + ttl })
  const timer = setTimeout(() => cache.delete(previewToken), ttl)
  timer.unref()
  return { fileName, rows, warnings, stats, previewToken }
}

export async function commitLedger(token: string, strategy: 'skip' | 'overwrite', user: number) {
  const entry = cache.get(token)
  if (!entry || entry.expires <= Date.now() || entry.user !== user) fail(400, '预览已失效，请重新上传')
  cache.delete(token)
  const result = await prisma.$transaction(
    async (tx) => {
      const stats = Object.fromEntries(
        importOrder.map((k) => [k, { created: 0, updated: 0, skipped: 0 }])
      ) as AssetImportResult
      async function save(kind: AssetKind, exists: unknown, write: () => Promise<unknown>) {
        if (exists && strategy === 'skip') {
          stats[kind].skipped++
          return
        }
        await write()
        stats[kind][exists ? 'updated' : 'created']++
      }
      for (const data of entry.ledger.cloudAccounts) {
        const where = { provider_account: { provider: data.provider, account: data.account } }
        await save(
          'cloudAccounts',
          await tx.assetCloudAccount.findUnique({ where, select: { id: true } }),
          () => tx.assetCloudAccount.upsert({ where, create: data, update: data })
        )
      }
      const clouds = await tx.assetCloudAccount.findMany({
        select: { id: true, provider: true, account: true, entityName: true }
      })
      for (const { cloudProvider, cloudLogin, ...row } of entry.ledger.servers) {
        const cloud = cloudLogin
          ? clouds.find((c) => c.provider === cloudProvider && c.account === cloudLogin)
          : clouds.find((c) => c.provider === row.provider && row.purpose?.includes(c.entityName))
        const data = { ...row, cloudAccountId: cloud?.id }
        const where = { ip: data.ip }
        await save('servers', await tx.assetServer.findUnique({ where, select: { id: true } }), () =>
          tx.assetServer.upsert({ where, create: data, update: data })
        )
      }
      for (const row of entry.ledger.services) {
        const server = await tx.assetServer.findUnique({ where: { ip: row.hostIp }, select: { id: true } })
        const data = { ...row, serverId: server?.id ?? null }
        const where = { hostIp_port: { hostIp: data.hostIp, port: data.port } }
        await save('services', await tx.assetService.findUnique({ where, select: { id: true } }), () =>
          tx.assetService.upsert({ where, create: data, update: data })
        )
      }
      for (const data of entry.ledger.miniPrograms) {
        const where = { appId: data.appId }
        await save(
          'miniPrograms',
          await tx.assetMiniProgram.findUnique({ where, select: { id: true } }),
          () => tx.assetMiniProgram.upsert({ where, create: data, update: data })
        )
      }
      await recordAssetAudit(tx, user, 'LEDGER', null, '台账导入', 'IMPORT', JSON.stringify(stats))
      return stats
    },
    { timeout: 60000, isolationLevel: 'Serializable' }
  )
  return result
}

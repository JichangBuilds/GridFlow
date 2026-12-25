import ExcelJS from 'exceljs'
import {
  assetDomainSourceLabels,
  assetEnvLabels,
  assetPanelLabels,
  assetTitles,
  DATABASE_ENGINE_META,
  hasPermission,
  databaseConnectionModeLabels,
  type AssetKind
} from '@proj-manager/shared'
import { databaseScope, type DatabaseActor } from './databases/access.js'
import { prisma } from '../../lib/prisma.js'
import { headers, maskedCell } from './importer.js'
import { domainExpiry, domainProjectsInclude, iso, miniExpiry, project, serverExpiry } from './formatters.js'

export async function exportLedger(user: DatabaseActor) {
  const admin = hasPermission(user, 'asset:cloud_account:view')
  const includeDatabases = hasPermission(user, 'asset:database:view') && hasPermission(user, 'asset:database:export')
  const book = new ExcelJS.Workbook()
  const overview = book.addWorksheet('总览')
  overview.addRow(['资源类别', '记录数'])
  const secret = (cipher: string | null) => (cipher ? maskedCell : null)
  const [servers, services, minis, domains, databases, clouds] = await prisma.$transaction(async (tx) =>
    Promise.all([
      tx.assetServer.findMany({
        include: { project, cloudAccount: { select: { provider: true, account: true } } }
      }),
      tx.assetService.findMany({
        include: {
          project
        }
      }),
      tx.assetMiniProgram.findMany({ include: { project } }),
      tx.assetDomain.findMany({
        include: { project, domainProjects: domainProjectsInclude, cloudAccount: { select: { entityName: true } } },
        orderBy: [{ syncStatus: 'asc' }, { domainName: 'asc' }]
      }),
      includeDatabases
        ? tx.assetDatabase.findMany({
            where: databaseScope(user, true),
            include: {
              project,
              server: { select: { name: true, ip: true } },
              serviceLinks: { include: { service: { select: { name: true } } } }
            },
            orderBy: [{ env: 'asc' }, { name: 'asc' }]
          })
        : [],
      admin ? tx.assetCloudAccount.findMany() : []
    ])
  )
  function sheet(kind: AssetKind, count: number) {
    const s = book.addWorksheet(assetTitles[kind])
    s.addRow(headers[kind])
    overview.addRow([assetTitles[kind], count])
    return s
  }
  function color(cell: ExcelJS.Cell, state: string) {
    const colors: Record<string, string> = {
      EXPIRED: 'FFFECACA',
      URGENT: 'FFFECACA',
      EXPIRING: 'FFFEF3C7',
      WARNING: 'FFFEF3C7',
      NORMAL: 'FFDCFCE7'
    }
    if (colors[state]) cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: colors[state] } }
  }
  const ss = sheet('servers', servers.length)
  servers.forEach((s, i) => {
    const row = ss.addRow([
      i + 1,
      s.provider,
      s.ip,
      s.sshAccount,
      secret(s.sshPasswordEncrypted),
      assetEnvLabels[s.env],
      s.purpose,
      iso(s.expireAt),
      assetPanelLabels[s.panelType],
      s.panelUrl,
      s.panelAccount,
      secret(s.panelPasswordEncrypted),
      s.name,
      s.sshPort,
      s.status,
      s.project?.name,
      admin ? s.cloudAccount?.provider : null,
      admin ? s.cloudAccount?.account : null,
      s.remark
    ])
    color(row.getCell(8), serverExpiry(s).expireUrgency)
  })
  const sv = sheet('services', services.length)
  services.forEach((s, i) =>
    sv.addRow([
      i + 1,
      s.name,
      s.systemModule,
      s.hostIp,
      s.port,
      s.redisDb,
      s.redisHost,
      assetEnvLabels[s.env],
      s.project?.name,
      s.remark
    ])
  )
  const ms = sheet('miniPrograms', minis.length)
  const labels: Record<string, string> = {
    EXPIRED: '已逾期',
    EXPIRING: '临期',
    NONE: '未设置',
    NORMAL: '正常'
  }
  minis.forEach((s, i) => {
    const state = miniExpiry(s).reviewUrgency
    const row = ms.addRow([
      i + 1,
      s.customerName,
      s.name,
      s.appId,
      secret(s.appSecretEncrypted),
      s.adminName,
      s.adminContact,
      iso(s.annualReviewDate),
      labels[state],
      s.project?.name,
      s.remark
    ])
    color(row.getCell(9), state)
  })
  if (domains.length > 0) {
    const ds = book.addWorksheet('域名与解析')
    ds.addRow([
      '序号',
      '域名',
      '所属主体',
      '云厂商',
      '托管方式',
      '解析记录数',
      '到期时间',
      '云端状态',
      '只读锁',
      '关联项目',
      '备注'
    ])
    overview.addRow(['域名与解析', domains.length])
    domains.forEach((d, i) => {
      const projectNames =
        d.domainProjects.length > 0
          ? d.domainProjects.map((dp) => dp.project.name)
          : d.project
            ? [d.project.name]
            : []
      const row = ds.addRow([
        i + 1,
        d.domainName,
        d.cloudAccount?.entityName ?? '手工登记',
        d.provider,
        assetDomainSourceLabels[d.source],
        d.recordCount,
        iso(d.expireAt),
        d.syncStatus === 'REMOVED' ? '云端已移除' : d.domainStatus || '正常',
        d.isReadOnly ? '已锁定' : '允许修改',
        projectNames.join('、') || null,
        d.remark
      ])
      color(row.getCell(7), domainExpiry(d).expireUrgency)
    })
  }
  if (databases.length > 0) {
    const dbs = book.addWorksheet('数据库管理')
    dbs.addRow([
      '序号',
      '连接名称',
      '引擎类型',
      '环境',
      '主机地址',
      '端口',
      '默认库名',
      '账号',
      '密码',
      '接入方式',
      '只读锁',
      '连通状态',
      '版本',
      '关联服务',
      '关联项目',
      '备注'
    ])
    overview.addRow(['数据库管理', databases.length])
    databases.forEach((d, i) => {
      dbs.addRow([
        i + 1,
        d.name,
        DATABASE_ENGINE_META[d.engine]?.label ?? d.engine,
        assetEnvLabels[d.env],
        d.host,
        d.port,
        d.databaseName,
        d.username,
        secret(d.passwordEncrypted),
        databaseConnectionModeLabels[d.connectionMode],
        d.isReadOnly ? '只读保护' : '允许读写',
        d.lastCheckOk === true ? '在线' : d.lastCheckOk === false ? '异常' : '未检测',
        d.lastCheckVersion,
        d.serviceLinks.map((l) => l.service.name).join('、') || null,
        d.project?.name ?? null,
        d.remark
      ])
    })
  }
  if (admin) {
    const cs = sheet('cloudAccounts', clouds.length)
    clouds.forEach((s, i) =>
      cs.addRow([
        i + 1,
        s.provider,
        s.consoleUrl,
        s.account,
        secret(s.passwordEncrypted),
        s.entityName,
        s.contact,
        s.remark
      ])
    )
  }
  for (const s of book.worksheets) {
    s.views = [{ state: 'frozen', ySplit: 1 }]
    s.getRow(1).font = { bold: true, color: { argb: 'FFFFFFFF' } }
    s.getRow(1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF334E68' } }
    s.columns.forEach((c) => {
      let width = 8
      c.eachCell?.((cell) => {
        width = Math.max(width, cell.text.replace(/[^\x00-\x7F]/g, 'xx').length + 2)
      })
      c.width = Math.min(width, 64)
    })
  }
  return Buffer.from(await book.xlsx.writeBuffer())
}

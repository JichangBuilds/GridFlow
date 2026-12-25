import ExcelJS from 'exceljs'
import type { DatabaseQueryColumnDTO, DatabaseTableMetaDTO } from '@proj-manager/shared'

function formatCellText(val: unknown): string {
  if (val === null || val === undefined) return ''
  if (typeof val === 'object') {
    try {
      return JSON.stringify(val)
    } catch {
      return String(val)
    }
  }
  return String(val)
}

function escapeCsvCell(text: string): string {
  // Neutralize Excel formula injection on CSV export
  const safe = /^[=+\-@\t\r]/.test(text) ? `'${text}` : text
  if (/[",\r\n]/.test(safe)) {
    return `"${safe.replace(/"/g, '""')}"`
  }
  return safe
}

export function exportQueryToCsv(
  columns: DatabaseQueryColumnDTO[],
  rows: Array<Record<string, unknown>>
): Buffer {
  const headerLine = columns.map((c) => escapeCsvCell(c.name)).join(',')
  const bodyLines = rows.map((row) =>
    columns.map((c) => escapeCsvCell(formatCellText(row[c.name]))).join(',')
  )
  // UTF-8 BOM for Microsoft Excel Chinese compatibility
  return Buffer.from('\uFEFF' + [headerLine, ...bodyLines].join('\r\n'), 'utf8')
}

export function exportQueryToJson(rows: Array<Record<string, unknown>>): Buffer {
  return Buffer.from(JSON.stringify(rows, null, 2), 'utf8')
}

export async function exportQueryToXlsx(
  columns: DatabaseQueryColumnDTO[],
  rows: Array<Record<string, unknown>>,
  sheetName = '查询结果'
): Promise<Buffer> {
  const workbook = new ExcelJS.Workbook()
  const safeName = sheetName.replace(/[\\/?*[\]:]/g, '_').slice(0, 31) || '查询结果'
  const sheet = workbook.addWorksheet(safeName)

  sheet.addRow(columns.map((c) => c.name))
  for (const row of rows) {
    sheet.addRow(
      columns.map((c) => {
        const v = row[c.name]
        if (v === null || v === undefined) return null
        if (typeof v === 'object') return formatCellText(v)
        return v
      })
    )
  }

  sheet.views = [{ state: 'frozen', ySplit: 1 }]
  sheet.getRow(1).font = { bold: true, color: { argb: 'FFFFFFFF' } }
  sheet.getRow(1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF1E3A5F' } }
  sheet.columns.forEach((col) => {
    let maxLen = 10
    col.eachCell?.((cell) => {
      const len = String(cell.text ?? '').replace(/[^\x00-\x7F]/g, 'xx').length + 2
      if (len > maxLen) maxLen = len
    })
    col.width = Math.min(maxLen, 56)
  })

  return Buffer.from(await workbook.xlsx.writeBuffer())
}

function escapeMdCell(text: string | null | undefined): string {
  if (!text) return '—'
  return text.replace(/\|/g, '\\|').replace(/\r?\n/g, '<br>')
}

export function exportDataDictToMarkdown(
  connectionName: string,
  schema: string,
  tables: DatabaseTableMetaDTO[]
): Buffer {
  const lines: string[] = [
    `# ${connectionName} · 数据字典（${schema}）`,
    '',
    `> 共导出 **${tables.length}** 张数据表 / 视图。`,
    '',
    '## 目录概览',
    '',
    '| 序号 | 表名 | 类型 | 引擎 | 字段数 | 说明 |',
    '| :---: | :--- | :---: | :---: | :---: | :--- |'
  ]

  tables.forEach((t, idx) => {
    lines.push(
      `| ${idx + 1} | \`${t.table}\` | ${t.tableType === 'VIEW' ? '视图' : '表'} | ${t.engine || '—'} | ${t.columns.length} | ${escapeMdCell(t.comment)} |`
    )
  })

  for (const t of tables) {
    lines.push('')
    lines.push(`---`)
    lines.push('')
    lines.push(`## \`${t.table}\`${t.comment ? ` — ${t.comment}` : ''}`)
    lines.push('')
    lines.push(`- **类型**：${t.tableType === 'VIEW' ? '视图' : '数据表'}${t.engine ? ` · **引擎**：${t.engine}` : ''}`)
    lines.push('')
    lines.push('| # | 字段名 | 数据类型 | 允许为空 | 键 | 默认值 | 附加属性 | 注释说明 |')
    lines.push('| :---: | :--- | :--- | :---: | :---: | :--- | :--- | :--- |')
    t.columns.forEach((c, idx) => {
      lines.push(
        `| ${idx + 1} | \`${c.name}\` | \`${c.type}\` | ${c.nullable ? 'YES' : 'NO'} | ${c.key || '—'} | ${c.defaultValue !== null ? `\`${escapeMdCell(c.defaultValue)}\`` : '—'} | ${escapeMdCell(c.extra)} | ${escapeMdCell(c.comment)} |`
      )
    })

    if (t.indexes.length > 0) {
      lines.push('')
      lines.push('**索引列表**')
      lines.push('')
      lines.push('| 索引名 | 唯一性 | 类型 | 字段组合 | 备注 |')
      lines.push('| :--- | :---: | :---: | :--- | :--- |')
      for (const ix of t.indexes) {
        lines.push(
          `| \`${ix.name}\` | ${ix.unique ? 'UNIQUE' : 'NORMAL'} | ${ix.type} | \`${ix.columns.join(', ')}\` | ${escapeMdCell(ix.comment)} |`
        )
      }
    }
  }

  return Buffer.from(lines.join('\n') + '\n', 'utf8')
}

export async function exportDataDictToXlsx(
  schema: string,
  tables: DatabaseTableMetaDTO[]
): Promise<Buffer> {
  const workbook = new ExcelJS.Workbook()
  const overview = workbook.addWorksheet('表目录')
  overview.addRow(['序号', '表名', '类型', '存储引擎', '字段数', '索引数', '表注释'])
  tables.forEach((t, i) => {
    overview.addRow([
      i + 1,
      t.table,
      t.tableType === 'VIEW' ? '视图' : '数据表',
      t.engine || '—',
      t.columns.length,
      t.indexes.length,
      t.comment || ''
    ])
  })

  const colsSheet = workbook.addWorksheet('字段明细')
  colsSheet.addRow(['表名', '表注释', '序号', '字段名', '数据类型', '可空', '键', '默认值', '附加属性', '字段注释'])
  for (const t of tables) {
    for (const c of t.columns) {
      colsSheet.addRow([
        t.table,
        t.comment || '',
        c.ordinalPosition,
        c.name,
        c.type,
        c.nullable ? 'YES' : 'NO',
        c.key || '',
        c.defaultValue,
        c.extra || '',
        c.comment || ''
      ])
    }
  }

  const idxSheet = workbook.addWorksheet('索引明细')
  idxSheet.addRow(['表名', '索引名', '是否唯一', '索引类型', '包含字段', '注释'])
  for (const t of tables) {
    for (const ix of t.indexes) {
      idxSheet.addRow([
        t.table,
        ix.name,
        ix.unique ? '是' : '否',
        ix.type,
        ix.columns.join(', '),
        ix.comment || ''
      ])
    }
  }

  for (const s of workbook.worksheets) {
    s.views = [{ state: 'frozen', ySplit: 1 }]
    s.getRow(1).font = { bold: true, color: { argb: 'FFFFFFFF' } }
    s.getRow(1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF1E3A5F' } }
    s.columns.forEach((col) => {
      let maxLen = 10
      col.eachCell?.((cell) => {
        const len = String(cell.text ?? '').replace(/[^\x00-\x7F]/g, 'xx').length + 2
        if (len > maxLen) maxLen = len
      })
      col.width = Math.min(maxLen, 54)
    })
  }

  // Keep schema in workbook metadata
  workbook.subject = `Data Dictionary for ${schema}`
  return Buffer.from(await workbook.xlsx.writeBuffer())
}

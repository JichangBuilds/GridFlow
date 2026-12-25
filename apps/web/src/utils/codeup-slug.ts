import { pinyin } from 'pinyin-pro'

export const CODEUP_PATH_REGEX = /^[a-zA-Z0-9][a-zA-Z0-9._-]*$/

/**
 * 将中文或混合代码组/代码库名称转换为符合云效 Codeup 规范的 URL Path 建议值。
 */
export function suggestCodeupPath(rawName: string): string {
  const trimmed = rawName.trim()
  if (!trimmed) return ''

  const converted = trimmed.replace(/[\u4e00-\u9fff]+/g, (segment) => {
    const py = pinyin(segment, {
      toneType: 'none',
      type: 'string',
      separator: '-',
      v: true
    })
    return `-${py}-`
  })

  return converted
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/-{2,}/g, '-')
    .replace(/^[^a-z0-9]+/, '')
    .replace(/[-._]+$/, '')
    .slice(0, 80)
}

/**
 * 从外部 Git 仓库 URL 中提取仓库名作为默认填充建议。
 */
export function extractRepoNameFromGitUrl(rawUrl: string): string {
  const trimmed = rawUrl.trim()
  if (!trimmed) return ''
  try {
    const parsed = new URL(trimmed)
    const segs = parsed.pathname.split('/').filter(Boolean)
    const last = segs[segs.length - 1] || ''
    return last.replace(/\.git$/i, '').trim()
  } catch {
    const cleaned = trimmed.replace(/[?#].*$/, '').replace(/\/+$/, '')
    const last = cleaned.split('/').pop() || ''
    return last.replace(/\.git$/i, '').trim()
  }
}

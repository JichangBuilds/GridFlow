import fs from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { env } from '../config/env.js'

interface FontkitFontLike {
  postscriptName?: string
  fullName?: string
  hasGlyphForCodePoint?: (cp: number) => boolean
  fonts?: FontkitFontLike[]
}

interface FontkitModule {
  openSync(filePath: string): FontkitFontLike
}

interface ResolvedChineseFontSpec {
  regularPath: string
  regularFamily?: string
  boldPath: string
  boldFamily?: string
  displayName: string
}

let cachedFontkit: FontkitModule | null | undefined
let cachedFontSpec: ResolvedChineseFontSpec | null | undefined

function loadFontkit(): FontkitModule | null {
  if (cachedFontkit !== undefined) return cachedFontkit
  try {
    const serverReq = createRequire(import.meta.url)
    const pdfkitReq = createRequire(serverReq.resolve('pdfkit'))
    cachedFontkit = pdfkitReq('fontkit') as FontkitModule
  } catch {
    cachedFontkit = null
  }
  return cachedFontkit
}

function supportsBasicChinese(font: FontkitFontLike): boolean {
  if (typeof font.hasGlyphForCodePoint !== 'function') return true
  // '中'(0x4E2D) + '文'(0x6587) + '（'(0xFF08)
  return (
    font.hasGlyphForCodePoint(0x4e2d) &&
    font.hasGlyphForCodePoint(0x6587) &&
    font.hasGlyphForCodePoint(0xff08)
  )
}

function scoreSubfont(psName: string, wantBold: boolean): number {
  if (!psName || psName.startsWith('.')) return -1000
  let score = 0
  // Prefer Simplified Chinese faces over TC / HK / JP / KR
  if (/(?:^|[-_])(SC|CN|GB)(?:[-_]|$)|CJKsc|SansGB|PingFangSC|STHeitiSC|Songti-SC/i.test(psName)) score += 60
  if (/(?:^|[-_])(TC|HK|JP|KR)(?:[-_]|$)|CJKtc|CJKjp|CJKkr/i.test(psName)) score -= 40

  const isBold = /(Bold|Semibold|W6|W7|W8|Heavy|Black|Medium)/i.test(psName)
  const isRegular = /(Regular|W3|W4|Light|Normal|Book)/i.test(psName)
  const isHeavy = /(Black|Heavy|ExtraBold|W8|W9)/i.test(psName)

  if (wantBold) {
    if (/(Bold|Semibold|W6)/i.test(psName)) score += 50
    else if (/Medium/i.test(psName)) score += 35
    else if (isBold) score += 20
    else score -= 30
    if (isHeavy) score -= 15
  } else {
    if (/(Regular|W3)/i.test(psName)) score += 50
    else if (/(Light|W4|Normal)/i.test(psName)) score += 35
    else if (isRegular) score += 25
    else if (isBold) score -= 40
  }

  return score
}

function inspectFontFile(filePath: string): ResolvedChineseFontSpec | null {
  try {
    if (!fs.existsSync(filePath) || !fs.statSync(filePath).isFile()) return null
  } catch {
    return null
  }

  const fk = loadFontkit()
  const isCollection = /\.(ttc|dfont)$/i.test(filePath)

  if (!fk) {
    // Without fontkit inspection, only single-face TTF/OTF files are safe in pdfkit
    if (isCollection) return null
    return {
      regularPath: filePath,
      boldPath: filePath,
      displayName: path.basename(filePath)
    }
  }

  try {
    const opened = fk.openSync(filePath)
    if (Array.isArray(opened.fonts) && opened.fonts.length > 0) {
      const usable = opened.fonts.filter((f) => f.postscriptName && !f.postscriptName.startsWith('.') && supportsBasicChinese(f))
      if (usable.length === 0) return null

      const sortedRegular = [...usable].sort(
        (a, b) => scoreSubfont(b.postscriptName || '', false) - scoreSubfont(a.postscriptName || '', false)
      )
      const sortedBold = [...usable].sort(
        (a, b) => scoreSubfont(b.postscriptName || '', true) - scoreSubfont(a.postscriptName || '', true)
      )

      const regularFace = sortedRegular[0]
      const boldFace = sortedBold[0] ?? regularFace

      return {
        regularPath: filePath,
        regularFamily: regularFace.postscriptName,
        boldPath: filePath,
        boldFamily: boldFace.postscriptName,
        displayName: `${path.basename(filePath)} (${regularFace.postscriptName})`
      }
    }

    if (!supportsBasicChinese(opened)) return null
    return {
      regularPath: filePath,
      boldPath: filePath,
      displayName: opened.postscriptName || path.basename(filePath)
    }
  } catch {
    return null
  }
}

function scanFontDirectory(rootDir: string, matcher: RegExp, maxDirs = 400): string[] {
  const found: string[] = []
  try {
    if (!fs.existsSync(rootDir)) return found
    const stack = [rootDir]
    let visited = 0
    while (stack.length > 0 && visited < maxDirs) {
      const dir = stack.pop()!
      visited++
      let entries: fs.Dirent[]
      try {
        entries = fs.readdirSync(dir, { withFileTypes: true })
      } catch {
        continue
      }
      for (const e of entries) {
        const full = path.join(dir, e.name)
        if (e.isFile() && /\.(ttf|otf|ttc)$/i.test(e.name) && matcher.test(e.name)) {
          found.push(full)
        } else if (e.isDirectory() && !e.name.startsWith('.')) {
          stack.push(full)
        }
      }
    }
  } catch {
    // ignore
  }
  return found
}

export function resolveChineseFontSpec(): ResolvedChineseFontSpec | null {
  if (cachedFontSpec !== undefined) return cachedFontSpec

  const candidates: string[] = [
    env.HELP_PDF_FONT_PATH,
    path.resolve(process.cwd(), 'fonts/NotoSansSC-Regular.ttf'),
    path.resolve(process.cwd(), 'fonts/SourceHanSansSC-Regular.otf'),
    path.resolve(process.cwd(), 'fonts/FangSong_GB2312.ttf'),
    path.resolve(process.cwd(), 'apps/server/fonts/NotoSansSC-Regular.ttf'),
    path.resolve(process.cwd(), 'apps/server/fonts/FangSong_GB2312.ttf'),
    // macOS: prefer crisp horizontal-punctuation Chinese faces (Songti.ttc has vertical CJK brackets in pdfkit)
    '/System/Library/Fonts/Hiragino Sans GB.ttc',
    '/System/Library/Fonts/PingFang.ttc',
    '/System/Library/Fonts/STHeiti Light.ttc',
    '/System/Library/Fonts/STHeiti Medium.ttc',
    '/System/Library/Fonts/Supplemental/Arial Unicode.ttf',
    '/System/Library/Fonts/Supplemental/STFANGSO.ttf',
    '/Library/Fonts/STFANGSO.ttf',
    // Linux / Alpine / Debian / Ubuntu / CentOS
    '/usr/share/fonts/noto/NotoSansCJK-Regular.ttc',
    '/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc',
    '/usr/share/fonts/google-noto-cjk/NotoSansCJK-Regular.ttc',
    '/usr/share/fonts/noto-cjk/NotoSansCJK-Regular.ttc',
    '/usr/share/fonts/noto/NotoSerifCJK-Regular.ttc',
    '/usr/share/fonts/opentype/noto/NotoSerifCJK-Regular.ttc',
    '/usr/share/fonts/truetype/wqy/wqy-microhei.ttc',
    '/usr/share/fonts/truetype/wqy/wqy-zenhei.ttc',
    '/usr/share/fonts/wqy-zenhei/wqy-zenhei.ttc',
    '/usr/share/fonts/truetype/droid/DroidSansFallbackFull.ttf',
    '/usr/share/fonts/truetype/msttcorefonts/simfang.ttf',
    '/usr/share/fonts/truetype/msttcorefonts/SIMFANG.TTF',
    // Last fallback on macOS
    '/System/Library/Fonts/Supplemental/Songti.ttc'
  ].filter(Boolean)

  for (const p of candidates) {
    const spec = inspectFontFile(p)
    if (spec) {
      // Pair STHeiti Light with STHeiti Medium as bold face when available
      if (p === '/System/Library/Fonts/STHeiti Light.ttc') {
        const med = inspectFontFile('/System/Library/Fonts/STHeiti Medium.ttc')
        if (med) {
          spec.boldPath = med.regularPath
          spec.boldFamily = med.regularFamily
        }
      } else if (/Regular\.(ttc|ttf|otf)$/i.test(p)) {
        const boldSibling = p.replace(/Regular(\.(?:ttc|ttf|otf))$/i, 'Bold$1')
        const boldSpec = inspectFontFile(boldSibling)
        if (boldSpec) {
          spec.boldPath = boldSpec.boldPath
          spec.boldFamily = boldSpec.boldFamily
        }
      }
      cachedFontSpec = spec
      return spec
    }
  }

  // Dynamic fallback scans for non-standard Linux font paths or macOS downloadable AssetsV2
  const dynamicPaths = [
    ...scanFontDirectory('/usr/share/fonts', /(noto.*cjk|sourcehan|wqy|wenquanyi|droidsansfallback|simhei|simsun|fangsong)/i),
    ...scanFontDirectory('/System/Library/AssetsV2', /(pingfang|hiragino|stfangso|stheiti)/i)
  ]
  for (const p of dynamicPaths) {
    const spec = inspectFontFile(p)
    if (spec) {
      cachedFontSpec = spec
      return spec
    }
  }

  cachedFontSpec = null
  return null
}

import { pinyin } from 'pinyin-pro'

const SURNAME_OVERRIDES: Record<string, string> = {
  单: 'shan',
  解: 'xie',
  区: 'ou',
  查: 'zha',
  仇: 'qiu',
  曾: 'zeng',
  乐: 'yue',
  朴: 'piao',
  缪: 'miao',
  冼: 'xian',
  盖: 'ge',
  任: 'ren',
  华: 'hua',
  尉: 'yu'
}

export function nameToFullPinyinUsername(realName: string, fallbackIndex = 1): string {
  const trimmed = realName.trim()
  if (!trimmed) return `member_${fallbackIndex}`

  // If already ASCII letters/digits, normalize directly
  if (/^[a-zA-Z0-9._-]+$/.test(trimmed)) {
    return trimmed.toLowerCase()
  }

  const chars = Array.from(trimmed)
  let raw = ''
  if (chars.length > 0 && SURNAME_OVERRIDES[chars[0]]) {
    const surnamePy = SURNAME_OVERRIDES[chars[0]]
    const givenPy = pinyin(chars.slice(1).join(''), {
      toneType: 'none',
      type: 'string',
      separator: '',
      v: true
    })
    raw = surnamePy + givenPy
  } else {
    raw = pinyin(trimmed, {
      toneType: 'none',
      mode: 'surname',
      type: 'string',
      separator: '',
      v: true
    })
  }

  const cleaned = raw.replace(/[^a-zA-Z0-9]/g, '').toLowerCase()
  return cleaned.length >= 2 ? cleaned : `member_${fallbackIndex}`
}

export interface WeeklyBlock {
  group: string
  label: string
  text: string
  ids: number[]
  review?: string[]
}

export interface WeeklyHeader {
  date: string
  sprint: string
  filtered: boolean
  total: number
  released: number
  pending: number
  active: number
}

export interface WeeklyReport {
  header: WeeklyHeader
  signature: string
  progress: WeeklyBlock[]
  plan: WeeklyBlock[]
  sources: Record<number, string>
  range: string
  review?: { total: number; accepted: number; reasons: string[]; notesKept: number }
  mode: 'ai' | 'rules' | 'fallback' | 'empty'
}

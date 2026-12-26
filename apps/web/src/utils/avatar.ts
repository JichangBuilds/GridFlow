export interface AvatarTone {
  bg: string
  fg: string
  border: string
}

export const AVATAR_TONES: readonly AvatarTone[] = [
  { bg: 'var(--status-info-bg)', fg: 'var(--status-info-fg)', border: 'var(--status-info-border)' },
  { bg: 'var(--status-teal-bg)', fg: 'var(--status-teal-fg)', border: 'var(--status-teal-border)' },
  { bg: 'var(--status-purple-bg)', fg: 'var(--status-purple-fg)', border: 'var(--status-purple-border)' },
  { bg: 'var(--status-warning-bg)', fg: 'var(--status-warning-fg)', border: 'var(--status-warning-border)' },
  { bg: 'var(--status-danger-bg)', fg: 'var(--status-danger-fg)', border: 'var(--status-danger-border)' },
  { bg: 'var(--status-success-bg)', fg: 'var(--status-success-fg)', border: 'var(--status-success-border)' }
] as const

export function getAvatarTone(id?: number | null): AvatarTone {
  const safeId = typeof id === 'number' && Number.isFinite(id) ? Math.abs(Math.trunc(id)) : 0
  return AVATAR_TONES[safeId % AVATAR_TONES.length]
}

export function getAvatarInitial(name?: string | null, fallback = 'U'): string {
  const trimmed = (name || '').trim()
  return (trimmed || fallback).slice(0, 1).toUpperCase()
}

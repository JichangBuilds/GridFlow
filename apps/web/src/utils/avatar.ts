export interface AvatarTone {
  bg: string
  fg: string
  border: string
}

export const AVATAR_TONES: readonly AvatarTone[] = [
  { bg: '#eff6ff', fg: '#1d4ed8', border: '#bfdbfe' },
  { bg: '#f0fdfa', fg: '#0f766e', border: '#99f6e4' },
  { bg: '#f5f3ff', fg: '#6d28d9', border: '#ddd6fe' },
  { bg: '#fffbeb', fg: '#b45309', border: '#fde68a' },
  { bg: '#fef2f2', fg: '#b91c1c', border: '#fecaca' },
  { bg: '#f0fdf4', fg: '#15803d', border: '#bbf7d0' }
] as const

export function getAvatarTone(id?: number | null): AvatarTone {
  const safeId = typeof id === 'number' && Number.isFinite(id) ? Math.abs(Math.trunc(id)) : 0
  return AVATAR_TONES[safeId % AVATAR_TONES.length]
}

export function getAvatarInitial(name?: string | null, fallback = 'U'): string {
  const trimmed = (name || '').trim()
  return (trimmed || fallback).slice(0, 1).toUpperCase()
}

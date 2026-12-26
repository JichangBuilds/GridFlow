const MAX_PINNED_PIPELINES = 50

function buildPinStorageKey(userId: number | string | null | undefined, orgId: string | null | undefined): string {
  return `pm_pipeline_pinned_ids:${userId ?? 'anon'}:${(orgId || 'default').trim()}`
}

export function readPinnedPipelineIds(
  userId: number | string | null | undefined,
  orgId: string | null | undefined,
  storage?: Pick<Storage, 'getItem'> | null
): string[] {
  const store = storage ?? (typeof window !== 'undefined' ? window.localStorage : null)
  if (!store) return []
  try {
    const raw = store.getItem(buildPinStorageKey(userId, orgId))
    if (!raw) return []
    const parsed = JSON.parse(raw)
    if (!Array.isArray(parsed)) return []
    return Array.from(
      new Set(
        parsed
          .filter((v): v is string => typeof v === 'string' && v.trim().length > 0)
          .map((v) => v.trim())
      )
    ).slice(0, MAX_PINNED_PIPELINES)
  } catch {
    return []
  }
}

export function writePinnedPipelineIds(
  userId: number | string | null | undefined,
  orgId: string | null | undefined,
  ids: string[],
  storage?: Pick<Storage, 'setItem'> | null
): void {
  const store = storage ?? (typeof window !== 'undefined' ? window.localStorage : null)
  if (!store) return
  const normalized = Array.from(
    new Set(ids.map((id) => id.trim()).filter((id) => id.length > 0))
  ).slice(0, MAX_PINNED_PIPELINES)
  try {
    store.setItem(buildPinStorageKey(userId, orgId), JSON.stringify(normalized))
  } catch {
    // ignore storage quota errors
  }
}

export function togglePinnedPipelineId(
  currentIds: string[],
  pipelineId: string
): { nextIds: string[]; pinned: boolean } {
  const cleanId = pipelineId.trim()
  if (!cleanId) return { nextIds: [...currentIds], pinned: false }
  const exists = currentIds.includes(cleanId)
  if (exists) {
    return {
      nextIds: currentIds.filter((id) => id !== cleanId),
      pinned: false
    }
  }
  return {
    nextIds: [cleanId, ...currentIds.filter((id) => id !== cleanId)].slice(0, MAX_PINNED_PIPELINES),
    pinned: true
  }
}

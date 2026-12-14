import { onBeforeUnmount, readonly, ref, type Ref } from 'vue'

export interface UseDragSelectOptions<T extends string | number = number> {
  /** 当前已勾选的 ID 列表（响应式数组） */
  selectedIds: Ref<T[]>
  /** 返回当前界面按视觉顺序排列、允许被勾选的 ID 列表 */
  getOrderedIds: () => T[]
  /** 可选：判断单条 ID 是否允许勾选 */
  canSelect?: (id: T) => boolean
  /** 可选：当选区更新后回调 */
  onChange?: (nextIds: T[]) => void
}

const EDGE_ZONE_PX = 36

function findScrollableAncestor(el: HTMLElement | null): HTMLElement | null {
  let cur = el?.parentElement ?? null
  while (cur && cur !== document.body && cur !== document.documentElement) {
    const style = window.getComputedStyle(cur)
    const overflowY = style.overflowY
    if (
      (overflowY === 'auto' || overflowY === 'scroll' || overflowY === 'overlay') &&
      cur.scrollHeight > cur.clientHeight + 2
    ) {
      return cur
    }
    cur = cur.parentElement
  }
  return null
}

function findScopeRoot(el: HTMLElement | null): HTMLElement | null {
  if (!el) return null
  return (
    el.closest<HTMLElement>('[data-drag-select-root]') ??
    el.closest<HTMLElement>('table') ??
    findScrollableAncestor(el)
  )
}

/**
 * 通用鼠标按住上下拖动连选（兼顾单点、Shift 区间多选、反选与滚动容器边缘自动滚动）。
 *
 * 使用方式：
 * 1. 在行元素上添加 `data-drag-select-id="rowId"` 和 `@mouseenter="dragSelect.onRowMouseEnter(rowId)"`
 * 2. 在勾选框单元格（或行触发区）添加 `@mousedown.stop="dragSelect.onRowMouseDown(rowId, $event)"`
 * 3. 在 `<input type="checkbox">` 上添加 `@click.stop.prevent` 和 `@keydown.space.prevent="dragSelect.toggleSingle(rowId)"`
 */
export function useDragSelect<T extends string | number = number>(
  options: UseDragSelectOptions<T>
) {
  const isDragging = ref(false)
  const lastAnchorId = ref<T | null>(null) as Ref<T | null>

  let dragOrderedIds: T[] = []
  let dragIdByString = new Map<string, T>()
  let dragAnchorIdx = -1
  let dragTargetChecked = true
  let dragBaseSet = new Set<T>()
  let dragScopeRoot: HTMLElement | null = null
  let dragScrollContainer: HTMLElement | null = null
  let dragHeaderOffset = 0
  let lastClientX = 0
  let lastClientY = 0
  let lastAppliedIdx = -1
  let rafId: number | null = null
  let appliedBodyClass = false

  function writeSelection(nextSet: Set<T>) {
    const nextArr = Array.from(nextSet)
    options.selectedIds.value = nextArr
    options.onChange?.(nextArr)
  }

  function applyRangeToIndex(targetIdx: number) {
    if (dragAnchorIdx < 0 || targetIdx < 0 || targetIdx >= dragOrderedIds.length) return
    if (targetIdx === lastAppliedIdx) return
    lastAppliedIdx = targetIdx

    const [lo, hi] = dragAnchorIdx <= targetIdx ? [dragAnchorIdx, targetIdx] : [targetIdx, dragAnchorIdx]
    const next = new Set<T>(dragBaseSet)
    for (let i = lo; i <= hi; i++) {
      const id = dragOrderedIds[i]
      if (dragTargetChecked) next.add(id)
      else next.delete(id)
    }
    writeSelection(next)
  }

  function hitTestAndApply(clientX: number, clientY: number) {
    if (!isDragging.value) return
    const boundsEl = dragScrollContainer ?? dragScopeRoot
    let sampleX = clientX
    let sampleY = clientY

    if (boundsEl) {
      const rect = boundsEl.getBoundingClientRect()
      const minX = rect.left + 8
      const maxX = rect.right - 8
      const minY = rect.top + dragHeaderOffset + 4
      const maxY = rect.bottom - 4
      if (minX <= maxX) sampleX = Math.max(minX, Math.min(maxX, clientX))
      if (minY <= maxY) sampleY = Math.max(minY, Math.min(maxY, clientY))
    }

    const hit = document.elementFromPoint(sampleX, sampleY)
    const rowEl =
      hit?.closest<HTMLElement>('[data-drag-select-id]') ??
      hit?.closest('tr')?.querySelector<HTMLElement>('[data-drag-select-id]') ??
      null
    if (!rowEl) return
    if (dragScopeRoot && !dragScopeRoot.contains(rowEl)) return
    const rawId = rowEl.dataset.dragSelectId
    if (rawId === undefined) return
    const resolvedId = dragIdByString.get(rawId)
    if (resolvedId === undefined) return

    const idx = dragOrderedIds.indexOf(resolvedId)
    if (idx >= 0) {
      applyRangeToIndex(idx)
    }
  }

  function autoScrollTick() {
    if (!isDragging.value || !dragScrollContainer) {
      rafId = null
      return
    }
    const rect = dragScrollContainer.getBoundingClientRect()
    const topEdge = rect.top + dragHeaderOffset + EDGE_ZONE_PX
    const bottomEdge = rect.bottom - EDGE_ZONE_PX
    let delta = 0

    if (lastClientY > bottomEdge) {
      const over = Math.min(EDGE_ZONE_PX * 2, lastClientY - bottomEdge)
      delta = Math.max(4, Math.round((over / EDGE_ZONE_PX) * 10))
    } else if (lastClientY < topEdge) {
      const over = Math.min(EDGE_ZONE_PX * 2, topEdge - lastClientY)
      delta = -Math.max(4, Math.round((over / EDGE_ZONE_PX) * 10))
    }

    if (delta !== 0) {
      const prevTop = dragScrollContainer.scrollTop
      dragScrollContainer.scrollTop = prevTop + delta
      if (dragScrollContainer.scrollTop !== prevTop) {
        hitTestAndApply(lastClientX, lastClientY)
      }
    }

    rafId = window.requestAnimationFrame(autoScrollTick)
  }

  function onWindowMouseMove(event: MouseEvent) {
    if (!isDragging.value) return
    // If left mouse button was released outside window, end drag gracefully
    if ((event.buttons & 1) === 0) {
      stopDrag()
      return
    }
    lastClientX = event.clientX
    lastClientY = event.clientY
    hitTestAndApply(event.clientX, event.clientY)
  }

  function stopDrag() {
    if (!isDragging.value) return
    isDragging.value = false
    if (rafId !== null) {
      window.cancelAnimationFrame(rafId)
      rafId = null
    }
    window.removeEventListener('mousemove', onWindowMouseMove)
    window.removeEventListener('mouseup', stopDrag)
    window.removeEventListener('blur', stopDrag)
    if (appliedBodyClass) {
      document.body.classList.remove('pm-drag-selecting')
      appliedBodyClass = false
    }
    dragScopeRoot = null
    dragScrollContainer = null
    dragOrderedIds = []
    dragIdByString.clear()
    lastAppliedIdx = -1
  }

  function onRowMouseDown(id: T, event: MouseEvent) {
    if (event.button !== 0) return
    if (options.canSelect && !options.canSelect(id)) return

    event.preventDefault()

    const orderedIds = options.getOrderedIds()
    const clickedIdx = orderedIds.indexOf(id)
    if (clickedIdx < 0) return

    const currentSet = new Set<T>(options.selectedIds.value)

    // Shift + Click contiguous range selection
    if (event.shiftKey && lastAnchorId.value !== null && lastAnchorId.value !== id) {
      const prevIdx = orderedIds.indexOf(lastAnchorId.value)
      if (prevIdx >= 0) {
        const [lo, hi] = prevIdx <= clickedIdx ? [prevIdx, clickedIdx] : [clickedIdx, prevIdx]
        const targetChecked = !currentSet.has(id) || currentSet.has(lastAnchorId.value)
        const next = new Set<T>(currentSet)
        for (let i = lo; i <= hi; i++) {
          if (targetChecked) next.add(orderedIds[i])
          else next.delete(orderedIds[i])
        }
        writeSelection(next)
        lastAnchorId.value = id
        return
      }
    }

    // Start click-and-drag paint selection (supports dragging UP or DOWN, checking or unchecking)
    dragOrderedIds = orderedIds
    dragIdByString = new Map(orderedIds.map((itemId) => [String(itemId), itemId]))
    dragAnchorIdx = clickedIdx
    dragTargetChecked = !currentSet.has(id)
    dragBaseSet = currentSet
    lastAppliedIdx = -1
    lastAnchorId.value = id

    const targetEl = event.currentTarget as HTMLElement | null
    dragScopeRoot = findScopeRoot(targetEl)
    dragScrollContainer = findScrollableAncestor(targetEl)
    const thead = dragScrollContainer?.querySelector('thead')
    dragHeaderOffset = thead ? thead.getBoundingClientRect().height : 0
    lastClientX = event.clientX
    lastClientY = event.clientY

    isDragging.value = true
    document.body.classList.add('pm-drag-selecting')
    appliedBodyClass = true

    applyRangeToIndex(clickedIdx)

    window.addEventListener('mousemove', onWindowMouseMove)
    window.addEventListener('mouseup', stopDrag)
    window.addEventListener('blur', stopDrag)
    if (dragScrollContainer) {
      rafId = window.requestAnimationFrame(autoScrollTick)
    }
  }

  function onRowMouseEnter(id: T) {
    if (!isDragging.value) return
    const idx = dragOrderedIds.indexOf(id)
    if (idx >= 0) {
      applyRangeToIndex(idx)
    }
  }

  function toggleSingle(id: T) {
    if (options.canSelect && !options.canSelect(id)) return
    const next = new Set<T>(options.selectedIds.value)
    if (next.has(id)) next.delete(id)
    else next.add(id)
    lastAnchorId.value = id
    writeSelection(next)
  }

  function resetAnchor() {
    lastAnchorId.value = null
  }

  onBeforeUnmount(() => {
    stopDrag()
  })

  return {
    isDragging: readonly(isDragging),
    lastAnchorId: readonly(lastAnchorId),
    onRowMouseDown,
    onRowMouseEnter,
    toggleSingle,
    resetAnchor
  }
}

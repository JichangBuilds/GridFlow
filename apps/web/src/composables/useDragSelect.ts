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
  /** 可选：在数据行非勾选框区域长按触发连选的延迟（默认 220ms） */
  longPressDelayMs?: number
}

const EDGE_ZONE_PX = 36
const DEFAULT_LONG_PRESS_MS = 220
const LONG_PRESS_MOVE_TOLERANCE_PX = 6

const INTERACTIVE_SELECTOR = [
  'input',
  'textarea',
  'select',
  'option',
  'button',
  'a',
  'label',
  '[contenteditable="true"]',
  '[role="button"]',
  '[data-no-drag-select]',
  '.el-dropdown',
  '.el-select',
  '.el-input',
  '.el-button',
  '.el-checkbox',
  '.el-switch',
  '.inline-rich-editor',
  '.mini-thumb',
  '.el-image'
].join(', ')

function isInteractiveTarget(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) return false
  return Boolean(target.closest(INTERACTIVE_SELECTOR))
}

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

function swallowNextClick() {
  const handler = (e: MouseEvent) => {
    e.preventDefault()
    e.stopPropagation()
    e.stopImmediatePropagation()
    window.removeEventListener('click', handler, true)
  }
  window.addEventListener('click', handler, true)
  window.setTimeout(() => {
    window.removeEventListener('click', handler, true)
  }, 0)
}

/**
 * 通用鼠标按住上下滑动连选 composable：
 * - 勾选框列：按下即刻（0ms）触发，支持上下滑连选/反选与 Shift 区间多选
 * - 数据行任意非按钮区域：支持「长按 (~220ms) 触发连选」以及「按下直接垂直跨行滑动连选」
 *   （短按仍正常触发行内编辑，同行水平拖选仍可正常复制文本）
 */
export function useDragSelect<T extends string | number = number>(
  options: UseDragSelectOptions<T>
) {
  const isDragging = ref(false)
  const lastAnchorId = ref<T | null>(null) as Ref<T | null>

  const longPressDelay = options.longPressDelayMs ?? DEFAULT_LONG_PRESS_MS

  // Active drag state
  let dragOrderedIds: T[] = []
  let dragIdByString = new Map<string, T>()
  let dragAnchorIdx = -1
  let dragTargetChecked: boolean | null = true // null => adaptive (when long-pressing an already-checked row body)
  let dragBaseSet = new Set<T>()
  let dragScopeRoot: HTMLElement | null = null
  let dragScrollContainer: HTMLElement | null = null
  let dragHeaderOffset = 0
  let lastClientX = 0
  let lastClientY = 0
  let lastAppliedIdx = -1
  let startedFromRowBody = false
  let dragCrossedRow = false
  let rafId: number | null = null
  let appliedBodyClass = false
  let appliedCursorClass = false
  let dragStartClientX = 0
  let dragStartClientY = 0

  // Pending row-body press state (waiting for 220ms long-press OR cross-row vertical drag)
  let pendingRowPress: {
    id: T
    orderedIds: T[]
    idByString: Map<string, T>
    anchorIdx: number
    startX: number
    startY: number
    scopeRoot: HTMLElement | null
    scrollContainer: HTMLElement | null
    headerOffset: number
    timerId: number | null
  } | null = null

  function writeSelection(nextSet: Set<T>) {
    const nextArr = Array.from(nextSet)
    options.selectedIds.value = nextArr
    options.onChange?.(nextArr)
  }

  function enableCursorFeedback() {
    if (!appliedCursorClass) {
      document.body.classList.add('pm-drag-selecting-active')
      appliedCursorClass = true
    }
  }

  function applyRangeToIndex(targetIdx: number) {
    if (dragAnchorIdx < 0 || targetIdx < 0 || targetIdx >= dragOrderedIds.length) return

    if (targetIdx !== dragAnchorIdx) {
      dragCrossedRow = true
      enableCursorFeedback()
    }

    // Adaptive target resolution when starting from an already-checked row body:
    // sweeping into an unchecked neighbor extends selection (true); sweeping into a checked neighbor deselects (false).
    if (dragTargetChecked === null) {
      if (targetIdx === dragAnchorIdx) return
      const targetId = dragOrderedIds[targetIdx]
      dragTargetChecked = !dragBaseSet.has(targetId)
    }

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

  function resolveRowIdAtPoint(
    clientX: number,
    clientY: number,
    scopeRoot: HTMLElement | null,
    scrollContainer: HTMLElement | null,
    headerOffset: number,
    idByString: Map<string, T>
  ): T | undefined {
    const boundsEl = scrollContainer ?? scopeRoot
    let sampleX = clientX
    let sampleY = clientY

    if (boundsEl) {
      const rect = boundsEl.getBoundingClientRect()
      const minX = rect.left + 8
      const maxX = rect.right - 8
      const minY = rect.top + headerOffset + 4
      const maxY = rect.bottom - 4
      if (minX <= maxX) sampleX = Math.max(minX, Math.min(maxX, clientX))
      if (minY <= maxY) sampleY = Math.max(minY, Math.min(maxY, clientY))
    }

    const hit = document.elementFromPoint(sampleX, sampleY)
    const rowEl =
      hit?.closest<HTMLElement>('[data-drag-select-id]') ??
      hit?.closest('tr')?.querySelector<HTMLElement>('[data-drag-select-id]') ??
      null
    if (!rowEl) return undefined
    if (scopeRoot && !scopeRoot.contains(rowEl)) return undefined
    const rawId = rowEl.dataset.dragSelectId
    if (rawId === undefined) return undefined
    return idByString.get(rawId)
  }

  function hitTestAndApply(clientX: number, clientY: number) {
    if (!isDragging.value) return
    const resolvedId = resolveRowIdAtPoint(
      clientX,
      clientY,
      dragScopeRoot,
      dragScrollContainer,
      dragHeaderOffset,
      dragIdByString
    )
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
    if ((event.buttons & 1) === 0) {
      stopDrag()
      return
    }
    lastClientX = event.clientX
    lastClientY = event.clientY
    if (
      !appliedCursorClass &&
      (Math.abs(event.clientX - dragStartClientX) >= 4 ||
        Math.abs(event.clientY - dragStartClientY) >= 4)
    ) {
      enableCursorFeedback()
    }
    hitTestAndApply(event.clientX, event.clientY)
  }

  function clearPendingRowPress() {
    if (!pendingRowPress) return
    if (pendingRowPress.timerId !== null) {
      window.clearTimeout(pendingRowPress.timerId)
    }
    pendingRowPress = null
    window.removeEventListener('mousemove', onPendingMouseMove)
    window.removeEventListener('mouseup', clearPendingRowPress)
    window.removeEventListener('blur', clearPendingRowPress)
  }

  function activateDrag(params: {
    orderedIds: T[]
    idByString: Map<string, T>
    anchorIdx: number
    anchorId: T
    targetChecked: boolean | null
    scopeRoot: HTMLElement | null
    scrollContainer: HTMLElement | null
    headerOffset: number
    clientX: number
    clientY: number
    fromRowBody: boolean
    showCursorImmediately: boolean
    initialHoverIdx?: number
  }) {
    dragOrderedIds = params.orderedIds
    dragIdByString = params.idByString
    dragAnchorIdx = params.anchorIdx
    dragTargetChecked = params.targetChecked
    dragBaseSet = new Set<T>(options.selectedIds.value)
    dragScopeRoot = params.scopeRoot
    dragScrollContainer = params.scrollContainer
    dragHeaderOffset = params.headerOffset
    dragStartClientX = params.clientX
    dragStartClientY = params.clientY
    lastClientX = params.clientX
    lastClientY = params.clientY
    lastAppliedIdx = -1
    startedFromRowBody = params.fromRowBody
    dragCrossedRow = false
    lastAnchorId.value = params.anchorId

    if (params.fromRowBody) {
      window.getSelection()?.removeAllRanges()
    }

    isDragging.value = true
    document.body.classList.add('pm-drag-selecting')
    appliedBodyClass = true
    if (params.showCursorImmediately) {
      enableCursorFeedback()
    }

    if (params.initialHoverIdx !== undefined) {
      applyRangeToIndex(params.initialHoverIdx)
    } else if (params.targetChecked !== null) {
      applyRangeToIndex(params.anchorIdx)
    }

    window.addEventListener('mousemove', onWindowMouseMove)
    window.addEventListener('mouseup', stopDrag)
    window.addEventListener('blur', stopDrag)
    if (dragScrollContainer) {
      rafId = window.requestAnimationFrame(autoScrollTick)
    }
  }

  function promotePendingToDrag(clientX: number, clientY: number, initialHoverIdx?: number) {
    const p = pendingRowPress
    if (!p) return
    clearPendingRowPress()

    const currentSet = new Set<T>(options.selectedIds.value)
    const wasAnchorChecked = currentSet.has(p.id)
    // If anchor is unchecked -> check immediately.
    // If anchor is already checked -> adaptive mode: sweeping to unchecked neighbors extends selection!
    const targetChecked = wasAnchorChecked ? null : true

    activateDrag({
      orderedIds: p.orderedIds,
      idByString: p.idByString,
      anchorIdx: p.anchorIdx,
      anchorId: p.id,
      targetChecked,
      scopeRoot: p.scopeRoot,
      scrollContainer: p.scrollContainer,
      headerOffset: p.headerOffset,
      clientX,
      clientY,
      fromRowBody: true,
      showCursorImmediately: true,
      initialHoverIdx
    })
  }

  function onPendingMouseMove(event: MouseEvent) {
    const p = pendingRowPress
    if (!p) return
    if ((event.buttons & 1) === 0) {
      clearPendingRowPress()
      return
    }

    const dx = event.clientX - p.startX
    const dy = event.clientY - p.startY
    const absDx = Math.abs(dx)
    const absDy = Math.abs(dy)

    // Cancel stationary long-press timer once pointer moves noticeably (preserves intra-row text highlight)
    if (p.timerId !== null && (absDx > LONG_PRESS_MOVE_TOLERANCE_PX || absDy > LONG_PRESS_MOVE_TOLERANCE_PX)) {
      window.clearTimeout(p.timerId)
      p.timerId = null
    }

    // Immediate cross-row vertical drag detection (no need to pause 220ms when swiping across rows!)
    if (absDy >= 8 && absDy >= absDx * 0.65) {
      const hoveredId = resolveRowIdAtPoint(
        event.clientX,
        event.clientY,
        p.scopeRoot,
        p.scrollContainer,
        p.headerOffset,
        p.idByString
      )
      if (hoveredId !== undefined && hoveredId !== p.id) {
        const hoverIdx = p.orderedIds.indexOf(hoveredId)
        if (hoverIdx >= 0) {
          promotePendingToDrag(event.clientX, event.clientY, hoverIdx)
        }
      }
    }
  }

  function stopDrag() {
    if (!isDragging.value) return

    const wasRowBody = startedFromRowBody
    const wasAdaptiveUnmoved = wasRowBody && dragTargetChecked === null && !dragCrossedRow && dragAnchorIdx >= 0
    const anchorIdForToggle = wasAdaptiveUnmoved ? dragOrderedIds[dragAnchorIdx] : undefined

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
    if (appliedCursorClass) {
      document.body.classList.remove('pm-drag-selecting-active')
      appliedCursorClass = false
    }

    if (wasAdaptiveUnmoved && anchorIdForToggle !== undefined) {
      // User long-pressed an already-selected row without sweeping elsewhere -> deselect it cleanly
      const next = new Set<T>(dragBaseSet)
      next.delete(anchorIdForToggle)
      writeSelection(next)
    }

    if (wasRowBody) {
      swallowNextClick()
    }

    dragScopeRoot = null
    dragScrollContainer = null
    dragOrderedIds = []
    dragIdByString.clear()
    dragTargetChecked = true
    startedFromRowBody = false
    dragCrossedRow = false
    lastAppliedIdx = -1
  }

  /**
   * 勾选框单元格 mousedown：0ms 立即生效，按住上下滑动即可连选/反选（并支持 Shift 区间多选）。
   */
  function onRowMouseDown(id: T, event: MouseEvent) {
    if (event.button !== 0) return
    if (options.canSelect && !options.canSelect(id)) return

    clearPendingRowPress()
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

    const originEl =
      event.target instanceof HTMLElement
        ? event.target
        : (event.currentTarget as HTMLElement | null)
    const scopeRoot = findScopeRoot(originEl)
    const scrollContainer = findScrollableAncestor(originEl)
    const thead = scrollContainer?.querySelector('thead')
    const headerOffset = thead ? thead.getBoundingClientRect().height : 0

    activateDrag({
      orderedIds,
      idByString: new Map(orderedIds.map((itemId) => [String(itemId), itemId])),
      anchorIdx: clickedIdx,
      anchorId: id,
      targetChecked: !currentSet.has(id),
      scopeRoot,
      scrollContainer,
      headerOffset,
      clientX: event.clientX,
      clientY: event.clientY,
      fromRowBody: false,
      showCursorImmediately: false
    })
  }

  /**
   * 数据行主体 mousedown（无需点击勾选框）：
   * - 短按：不干扰行内编辑与正常点击
   * - 同行水平划选：不干扰复制文字
   * - 长按 (~220ms) 或 按下直接上下跨行滑动：自动激活批量滑动连选
   * - Shift + 点击非交互区域：同样支持区间多选
   */
  function onRowBodyMouseDown(id: T, event: MouseEvent) {
    if (event.button !== 0) return
    if (options.canSelect && !options.canSelect(id)) return
    if (isInteractiveTarget(event.target)) return

    clearPendingRowPress()

    const orderedIds = options.getOrderedIds()
    const clickedIdx = orderedIds.indexOf(id)
    if (clickedIdx < 0) return

    // Shift + Click anywhere on row body also performs range select
    if (event.shiftKey && lastAnchorId.value !== null && lastAnchorId.value !== id) {
      const prevIdx = orderedIds.indexOf(lastAnchorId.value)
      if (prevIdx >= 0) {
        event.preventDefault()
        const currentSet = new Set<T>(options.selectedIds.value)
        const [lo, hi] = prevIdx <= clickedIdx ? [prevIdx, clickedIdx] : [clickedIdx, prevIdx]
        const targetChecked = !currentSet.has(id) || currentSet.has(lastAnchorId.value)
        const next = new Set<T>(currentSet)
        for (let i = lo; i <= hi; i++) {
          if (targetChecked) next.add(orderedIds[i])
          else next.delete(orderedIds[i])
        }
        writeSelection(next)
        lastAnchorId.value = id
        swallowNextClick()
        return
      }
    }

    const originEl =
      event.target instanceof HTMLElement
        ? event.target
        : (event.currentTarget as HTMLElement | null)
    const scopeRoot = findScopeRoot(originEl)
    const scrollContainer = findScrollableAncestor(originEl)
    const thead = scrollContainer?.querySelector('thead')
    const headerOffset = thead ? thead.getBoundingClientRect().height : 0
    const startX = event.clientX
    const startY = event.clientY

    const timerId = window.setTimeout(() => {
      promotePendingToDrag(startX, startY)
    }, longPressDelay)

    pendingRowPress = {
      id,
      orderedIds,
      idByString: new Map(orderedIds.map((itemId) => [String(itemId), itemId])),
      anchorIdx: clickedIdx,
      startX,
      startY,
      scopeRoot,
      scrollContainer,
      headerOffset,
      timerId
    }

    window.addEventListener('mousemove', onPendingMouseMove)
    window.addEventListener('mouseup', clearPendingRowPress)
    window.addEventListener('blur', clearPendingRowPress)
  }

  /**
   * 适用于 Element Plus <el-table> 等无法直接给 <tr> 绑事件的容器：
   * 绑在列表外层容器的 @mousedown 上，自动从事件目标解析所属行的 data-drag-select-id。
   */
  function onContainerMouseDown(event: MouseEvent) {
    if (event.button !== 0) return
    if (isInteractiveTarget(event.target)) return
    const el = event.target instanceof Element ? event.target : null
    if (!el) return
    const rowEl =
      el.closest<HTMLElement>('[data-drag-select-id]') ??
      el.closest('tr')?.querySelector<HTMLElement>('[data-drag-select-id]') ??
      null
    const rawId = rowEl?.dataset.dragSelectId
    if (rawId === undefined) return
    const orderedIds = options.getOrderedIds()
    const matched = orderedIds.find((itemId) => String(itemId) === rawId)
    if (matched === undefined) return
    onRowBodyMouseDown(matched, event)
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
    clearPendingRowPress()
    stopDrag()
  })

  return {
    isDragging: readonly(isDragging),
    lastAnchorId: readonly(lastAnchorId),
    onRowMouseDown,
    onRowBodyMouseDown,
    onContainerMouseDown,
    onRowMouseEnter,
    toggleSingle,
    resetAnchor
  }
}

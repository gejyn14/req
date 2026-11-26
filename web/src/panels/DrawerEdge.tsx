import { useLayoutEffect, useRef, useState } from 'react'
import { keymap, matches } from '../keymap'

const MIN = 420
/** Room the grid keeps beside the drawer for 요구사항ID and 요구사항명 at their default widths, and the gap. */
const GRID_KEEP = 364 + 12
/** The row number's width when the list body does not say (`--rownum-w`, set by ListPage). */
const ROW_NUM = 56
const VAR = '--drawer-w'
/** What ← and → change the width by, and with Shift. */
const STEP = 16
const STEP_LARGE = 64

const storageKey = (userId: number) => `req.drawer.width.${userId}`

/** The width this user last gave the drawer, in px; null for the default. Storage may be missing or refuse. */
function load(userId: number): number | null {
  try {
    const n = Number(localStorage.getItem(storageKey(userId)) ?? '')
    return Number.isFinite(n) && n >= MIN ? n : null
  } catch {
    return null
  }
}

function save(userId: number, width: number | null): void {
  try {
    if (width === null) localStorage.removeItem(storageKey(userId))
    else localStorage.setItem(storageKey(userId), String(width))
  } catch {
    // refused: the width lasts as long as the page
  }
}

/** The widest the drawer may be in this list body: 75% of the window, and the grid keeps its first columns (app.css). */
function widest(body: HTMLElement): number {
  const rowNum = parseFloat(getComputedStyle(body).getPropertyValue('--rownum-w')) || ROW_NUM
  return Math.round(Math.max(MIN, Math.min(window.innerWidth * 0.75, body.getBoundingClientRect().width - GRID_KEEP - rowNum)))
}

/**
 * The left edge of the list's drawer, placed right before it in `.listbody`: dragging it sizes the drawer, a
 * double-click puts back the default; focused, keymap.drawerStep, drawerStepLarge and drawerReset do the same. The
 * width is the body's `--drawer-w`, set here directly so a resize never renders the list again; the stylesheet keeps it
 * within the same limits when the window is narrower than when it was saved. As a separator its value is the drawer's
 * width in px, as drawn.
 */
export function DrawerEdge({ userId }: { userId: number }) {
  const ref = useRef<HTMLDivElement>(null)
  const stop = useRef<(() => void) | null>(null)
  const [value, setValue] = useState<{ now: number; max: number } | null>(null)

  const parts = () => {
    const edge = ref.current
    const body = edge?.parentElement
    const drawer = edge?.nextElementSibling
    return body && drawer ? { body, drawer } : null
  }
  const measure = () => {
    const p = parts()
    if (p) setValue({ now: Math.round(p.drawer.getBoundingClientRect().width), max: widest(p.body) })
  }
  const measureRef = useRef(measure)
  measureRef.current = measure

  useLayoutEffect(() => {
    const body = ref.current?.parentElement
    const w = load(userId)
    if (!body) return
    if (w === null) body.style.removeProperty(VAR)
    else body.style.setProperty(VAR, `${w}px`)
    measureRef.current()
  }, [userId])
  // The window, the 댓글 panel or the stylesheet's limits change the drawer's width too.
  useLayoutEffect(() => {
    const p = parts()
    if (!p || typeof ResizeObserver === 'undefined') return
    const ro = new ResizeObserver(() => measureRef.current())
    ro.observe(p.body)
    ro.observe(p.drawer)
    return () => ro.disconnect()
  }, [])
  useLayoutEffect(() => () => stop.current?.(), [])

  /** Sizes the drawer, within its limits: px, or null for the default. */
  const size = (body: HTMLElement, width: number | null) => {
    if (width === null) body.style.removeProperty(VAR)
    else body.style.setProperty(VAR, `${width}px`)
    measure()
    return width
  }
  const fit = (body: HTMLElement, width: number) => Math.round(Math.max(MIN, Math.min(width, widest(body))))

  const onMouseDown = (e: React.MouseEvent) => {
    const body = ref.current?.parentElement
    if (e.button !== 0 || !body) return
    e.preventDefault()
    let width: number | null = null
    const move = (ev: MouseEvent) => {
      width = size(body, fit(body, body.getBoundingClientRect().right - ev.clientX))
    }
    const up = () => {
      stop.current?.()
      if (width !== null) save(userId, width)
    }
    stop.current = () => {
      window.removeEventListener('mousemove', move)
      window.removeEventListener('mouseup', up)
      ref.current?.classList.remove('on')
      stop.current = null
    }
    window.addEventListener('mousemove', move)
    window.addEventListener('mouseup', up)
    ref.current?.classList.add('on')
  }

  const onDoubleClick = () => {
    const body = ref.current?.parentElement
    if (body) save(userId, size(body, null))
  }

  const onKeyDown = (e: React.KeyboardEvent) => {
    const p = parts()
    if (!p) return
    const step = matches(e.nativeEvent, keymap.drawerStep) ? STEP : matches(e.nativeEvent, keymap.drawerStepLarge) ? STEP_LARGE : 0
    if (step) {
      e.preventDefault()
      const now = p.drawer.getBoundingClientRect().width
      save(userId, size(p.body, fit(p.body, now + (e.key === 'ArrowLeft' ? step : -step))))
    } else if (matches(e.nativeEvent, keymap.drawerReset)) {
      e.preventDefault()
      save(userId, size(p.body, null))
    }
  }

  return (
    <div ref={ref} className="drawer-edge" role="separator" aria-orientation="vertical" aria-label="상세 너비" tabIndex={0}
      aria-valuenow={value?.now} aria-valuemin={MIN} aria-valuemax={value?.max}
      title="끌어서 너비를 바꿉니다. 두 번 누르면 처음 너비로 돌아갑니다. 골라 두고 ←, →로도 바꿉니다."
      onMouseDown={onMouseDown} onDoubleClick={onDoubleClick} onKeyDown={onKeyDown} onFocus={measure} />
  )
}

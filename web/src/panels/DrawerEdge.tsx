import { useLayoutEffect, useRef } from 'react'

const MIN = 420
/** Room the grid keeps beside the drawer: the row number, 요구사항ID and 요구사항명 at their default widths. */
const GRID_KEEP = 420
/** `.listbody`'s gap. */
const GAP = 12
const VAR = '--drawer-w'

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

/**
 * The left edge of the list's drawer, placed right before it in `.listbody`: dragging it sizes the drawer, a
 * double-click puts back the default. The width is the body's `--drawer-w`, set here directly so a drag never renders
 * the list again; the stylesheet keeps it within the same limits when the window is narrower than when it was saved.
 */
export function DrawerEdge({ userId }: { userId: number }) {
  const ref = useRef<HTMLDivElement>(null)
  const stop = useRef<(() => void) | null>(null)

  useLayoutEffect(() => {
    const body = ref.current?.parentElement
    const w = load(userId)
    if (!body) return
    if (w === null) body.style.removeProperty(VAR)
    else body.style.setProperty(VAR, `${w}px`)
  }, [userId])
  useLayoutEffect(() => () => stop.current?.(), [])

  const onMouseDown = (e: React.MouseEvent) => {
    const body = ref.current?.parentElement
    if (e.button !== 0 || !body) return
    e.preventDefault()
    let width: number | null = null
    const move = (ev: MouseEvent) => {
      const r = body.getBoundingClientRect()
      width = Math.round(Math.max(MIN, Math.min(r.right - ev.clientX, window.innerWidth * 0.75, r.width - GAP - GRID_KEEP)))
      body.style.setProperty(VAR, `${width}px`)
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
    ref.current?.parentElement?.style.removeProperty(VAR)
    save(userId, null)
  }

  return (
    <div ref={ref} className="drawer-edge" role="separator" aria-orientation="vertical" aria-label="상세 너비"
      title="끌어서 너비를 바꿉니다. 두 번 누르면 처음 너비로 돌아갑니다." onMouseDown={onMouseDown} onDoubleClick={onDoubleClick} />
  )
}

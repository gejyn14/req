import { useEffect, useRef, useState, type RefObject } from 'react'

export interface RowDragOptions {
  scrollRef: RefObject<HTMLDivElement | null>
  headerHeight: number
  /** The row the dragged rows would land before at `y` px under the header (the row count: after the last). */
  rowAt: (y: number) => number
  /** Rows r1..r2 dropped before row `insertAt` (the row count = after the last row). */
  onDrop: (r1: number, r2: number, insertAt: number) => void
}

export interface RowDrop {
  r1: number
  r2: number
  at: number
}

/** Dragging selected rows by their row numbers: `drop` is where they would land while the button is held. */
export function useRowDrag(o: RowDragOptions) {
  const [drop, setDrop] = useState<RowDrop | null>(null)
  const latest = useRef(o)
  latest.current = o
  const stopDrag = useRef<(() => void) | null>(null)
  useEffect(() => () => stopDrag.current?.(), [])

  const start = (r1: number, r2: number) => {
    let at: number | null = null
    const move = (ev: MouseEvent) => {
      const { scrollRef, headerHeight, rowAt } = latest.current
      const el = scrollRef.current
      if (!el) return
      const y = ev.clientY - el.getBoundingClientRect().top + el.scrollTop - headerHeight
      at = rowAt(y)
      setDrop({ r1, r2, at })
    }
    const up = () => {
      stop()
      setDrop(null)
      if (at !== null) latest.current.onDrop(r1, r2, at)
    }
    const stop = () => {
      window.removeEventListener('mousemove', move)
      window.removeEventListener('mouseup', up)
      stopDrag.current = null
    }
    stopDrag.current?.()
    stopDrag.current = stop
    window.addEventListener('mousemove', move)
    window.addEventListener('mouseup', up)
  }

  return { start, drop }
}

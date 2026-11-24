import { useEffect, useRef, useState } from 'react'
import { fillTarget } from './fillPlan'
import type { Bounds, Cell, Range } from './selection'

/** A rectangle inside the grid's scroll content, in pixels. */
export interface Box {
  left: number
  top: number
  width: number
  height: number
}

export interface FillHandleProps {
  /** The selection the handle sits on. */
  source: Range
  bounds: Bounds
  /** Where a range is drawn; null when its right edge is scrolled under the frozen columns. */
  boxOf: (g: Range) => Box | null
  /** The cell under a viewport point, if any. */
  cellAt: (x: number, y: number) => Cell | null
  /** The drag ended over `target`; `copyOnly` when Ctrl/Cmd was held at release. */
  onFill: (target: Range, copyOnly: boolean) => void
  onAutoFill: () => void
}

const HALF = 3

/**
 * Excel's fill handle: a 6px square at the selection's bottom-right corner. Dragging it outlines the selection and the
 * cells it will fill, dashed; releasing fills them; a double-click fills down beside the block on the left.
 */
export function FillHandle({ source, bounds, boxOf, cellAt, onFill, onAutoFill }: FillHandleProps) {
  const [target, setTarget] = useState<Range | null>(null)
  const latest = useRef({ source, bounds, cellAt, onFill })
  latest.current = { source, bounds, cellAt, onFill }
  const stopDrag = useRef<(() => void) | null>(null)
  useEffect(() => () => stopDrag.current?.(), [])

  const onMouseDown = (e: React.MouseEvent) => {
    if (e.button !== 0) return
    e.preventDefault() // the grid's sink keeps the focus
    e.stopPropagation()
    let over: Range | null = null
    const move = (ev: MouseEvent) => {
      const cell = latest.current.cellAt(ev.clientX, ev.clientY)
      if (!cell) return
      over = fillTarget(latest.current.source, cell, latest.current.bounds)
      setTarget(over)
    }
    const up = (ev: MouseEvent) => {
      stop()
      setTarget(null)
      if (over) latest.current.onFill(over, ev.ctrlKey || ev.metaKey)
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

  const corner = boxOf(source)
  const outline = target
    ? boxOf({
      r1: Math.min(source.r1, target.r1), r2: Math.max(source.r2, target.r2),
      c1: Math.min(source.c1, target.c1), c2: Math.max(source.c2, target.c2),
    })
    : null
  return (
    <>
      {outline && <div className="gfill-target" aria-hidden="true" style={outline} />}
      {corner && (
        <div className="gfill" aria-hidden="true" data-testid="fill-handle"
          style={{ left: corner.left + corner.width - HALF - 1, top: corner.top + corner.height - HALF - 1 }}
          onMouseDown={onMouseDown}
          onDoubleClick={(e) => {
            e.stopPropagation()
            onAutoFill()
          }} />
      )}
    </>
  )
}

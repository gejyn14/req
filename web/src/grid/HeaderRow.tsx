import { useEffect, useRef, useState, type RefObject } from 'react'
import { ROW_NUM, type ColumnDef } from './columns'
import type { Filter, SortKey } from './viewModel'

/** What the list page lets the header do with its view. */
export interface HeaderControls {
  sort: SortKey[]
  filters: Filter[]
  groupBy: string | null
  onResize(key: string, width: number): void
  /** `key` dragged to right before `beforeKey` (null = last). */
  onReorder(key: string, beforeKey: string | null): void
  /** A click; Shift+click adds the column as another sort key. */
  onSort(key: string, additive: boolean): void
  /** Opens the column menu under the header cell; a plain click does too on a column the user may edit (editable). */
  onMenu(key: string, anchor: DOMRect): void
  editable?(key: string): boolean
  /** The + after the last header: a new column. Absent where the user may not add one. */
  onAddColumn?(anchor: DOMRect): void
}

export interface HeaderRowProps {
  columns: ColumnDef[]
  colIdx: number[]
  frozenCount: number
  offsets: number[]
  lead: number
  width: number
  height: number
  scrollRef: RefObject<HTMLDivElement | null>
  controls?: HeaderControls
  /** The 업무 that added a field column, for its mark. */
  bizName: (bizId: number) => string | undefined
}

const DRAG_PX = 5
const MIN_WIDTH = 40
const ADD_WIDTH = 36

/** Where header cell `ci` is on screen, drawn or not (the keyboard opens the menu of a column scrolled away too). */
export function headerRect(el: HTMLElement, offsets: number[], frozenCount: number, ci: number, height: number): DOMRect {
  const g = el.getBoundingClientRect()
  const x = ci < frozenCount ? offsets[ci] : offsets[ci] - el.scrollLeft
  return new DOMRect(g.left + el.clientLeft + x, g.top + el.clientTop, offsets[ci + 1] - offsets[ci], height)
}

/**
 * The sticky header row. Dragging a cell's right edge resizes the column; dragging the cell moves it; a click sorts by
 * it (Shift+click adds a key); ▾ or a right-click opens its menu. The accessible name of each header is its label.
 */
export function HeaderRow({ columns, colIdx, frozenCount, offsets, lead, width, height, scrollRef, controls, bizName }: HeaderRowProps) {
  const [drop, setDrop] = useState<{ key: string; x: number } | null>(null)
  const latest = useRef({ columns, offsets, frozenCount, lead, controls })
  latest.current = { columns, offsets, frozenCount, lead, controls }
  const stopDrag = useRef<(() => void) | null>(null)
  useEffect(() => () => stopDrag.current?.(), [])

  const follow = (move: (ev: MouseEvent) => void, up: (ev: MouseEvent) => void) => {
    const onUp = (ev: MouseEvent) => {
      stop()
      up(ev)
    }
    const stop = () => {
      window.removeEventListener('mousemove', move)
      window.removeEventListener('mouseup', onUp)
      stopDrag.current = null
    }
    stopDrag.current?.()
    stopDrag.current = stop
    window.addEventListener('mousemove', move)
    window.addEventListener('mouseup', onUp)
  }

  /** Where a drop at the pointer would put a column: before which column, and the x of that edge in the content. */
  const dropAt = (clientX: number): { before: number; x: number } | null => {
    const el = scrollRef.current
    if (!el) return null
    const { offsets: o, frozenCount: fc, lead: ld, columns: cols } = latest.current
    const vx = clientX - el.getBoundingClientRect().left - el.clientLeft
    const frozenX = vx < o[fc]
    const x = frozenX ? vx : vx + el.scrollLeft
    const [from, to] = frozenX ? [ld, fc] : [fc, cols.length]
    let i = from
    while (i < to - 1 && x >= o[i + 1]) i++
    const before = Math.max(ld, x > (o[i] + o[i + 1]) / 2 ? i + 1 : i)
    return { before, x: before < fc ? el.scrollLeft + o[before] : o[before] }
  }

  const onCellDown = (e: React.MouseEvent, col: ColumnDef) => {
    const c = latest.current.controls
    if (e.button !== 0 || !c || col.key === ROW_NUM) return
    const x0 = e.clientX
    const additive = e.shiftKey
    const at = (e.currentTarget as HTMLElement).getBoundingClientRect()
    let dragging = false
    let target: number | null = null
    follow((ev) => {
      if (!dragging && Math.abs(ev.clientX - x0) < DRAG_PX) return
      dragging = true
      const d = dropAt(ev.clientX)
      target = d?.before ?? null
      setDrop(d ? { key: col.key, x: d.x } : null)
    }, () => {
      setDrop(null)
      const ctl = latest.current.controls
      if (!ctl) return
      if (!dragging && !additive && ctl.editable?.(col.key)) {
        ctl.onMenu(col.key, at)
        return
      }
      if (!dragging) {
        ctl.onSort(col.key, additive)
        return
      }
      if (target === null) return
      const cols = latest.current.columns
      const from = cols.findIndex((x) => x.key === col.key)
      if (target === from || target === from + 1) return
      ctl.onReorder(col.key, cols[target]?.key ?? null)
    })
  }

  const onResizeDown = (e: React.MouseEvent, col: ColumnDef) => {
    if (e.button !== 0) return
    e.preventDefault() // the grid keeps the focus
    e.stopPropagation() // not a sort or a move
    const x0 = e.clientX
    const w0 = col.width
    follow((ev) => latest.current.controls?.onResize(col.key, Math.max(MIN_WIDTH, w0 + ev.clientX - x0)), () => {})
  }

  const openMenu = (e: React.MouseEvent, col: ColumnDef) => {
    e.preventDefault()
    const cell = (e.currentTarget as HTMLElement).closest('[role=columnheader]') as HTMLElement | null
    if (cell) controls?.onMenu(col.key, cell.getBoundingClientRect())
  }

  const cell = (i: number) => {
    const col = columns[i]
    const frozen = i < frozenCount
    const interactive = !!controls && col.key !== ROW_NUM
    const s = controls?.sort ?? []
    const si = s.findIndex((x) => x.key === col.key)
    const filtered = controls?.filters.some((f) => f.key === col.key)
    const biz = col.bizId != null ? bizName(col.bizId) : undefined
    const cls = ['ghcell']
    if (frozen) cls.push('frozen')
    if (col.readOnly) cls.push('ro')
    if (interactive) cls.push('live')
    if (drop?.key === col.key) cls.push('dragging')
    return (
      <div key={col.key} role="columnheader" aria-colindex={i + 1} aria-label={col.label} data-col={col.key} title={col.hint ?? col.label}
        aria-sort={si === 0 ? (s[0].dir === 'asc' ? 'ascending' : 'descending') : undefined}
        className={cls.join(' ')} style={{ width: col.width, left: offsets[i] }}
        onMouseDown={interactive ? (e) => onCellDown(e, col) : undefined}
        onContextMenu={interactive ? (e) => openMenu(e, col) : undefined}>
        <span className="ghlabel">{col.label}</span>
        {col.required && <span className="req" aria-hidden="true">*</span>}
        {col.help && (
          <>
            <button type="button" className="ghhelp" tabIndex={-1} aria-label={`${col.label} 설명`} aria-describedby={`ghhelp-${col.key}`} title={col.help}
              onMouseDown={(e) => {
                e.preventDefault()
                e.stopPropagation()
              }}>?</button>
            <span id={`ghhelp-${col.key}`} className="sr">{col.help}</span>
          </>
        )}
        {col.bizId != null && (
          <span className="gbizmark" aria-hidden="true" title={`${biz ?? `#${col.bizId}`} 업무에서 추가한 열`}>업무</span>
        )}
        {si >= 0 && (
          <span className="ghsort" aria-hidden="true">{s[si].dir === 'asc' ? '▲' : '▼'}{s.length > 1 ? si + 1 : ''}</span>
        )}
        {filtered && <span className="ghfilter" aria-hidden="true" title="필터 적용됨" />}
        {interactive && (
          <>
            <button type="button" className="ghmenu" tabIndex={-1} aria-label={`${col.label} 열 메뉴`}
              onMouseDown={(e) => {
                e.preventDefault()
                e.stopPropagation()
              }}
              onClick={(e) => openMenu(e, col)}>▾</button>
            <span className="ghresize" aria-hidden="true" onMouseDown={(e) => onResizeDown(e, col)} />
          </>
        )}
      </div>
    )
  }

  const add = controls?.onAddColumn
  return (
    <div className="ghead" role="row" aria-rowindex={1} style={{ width: add ? width + ADD_WIDTH : width, height }}>
      {colIdx.map(cell)}
      {add && (
        <div className="ghcell ghadd" style={{ width: ADD_WIDTH, left: width }}>
          <button type="button" aria-label="열 추가" title="열 추가"
            onMouseDown={(e) => {
              e.preventDefault()
              e.stopPropagation()
            }}
            onClick={(e) => add(e.currentTarget.getBoundingClientRect())}>+</button>
        </div>
      )}
      {drop && <div className="ghdrop" aria-hidden="true" style={{ left: drop.x - 1, height }} />}
    </div>
  )
}

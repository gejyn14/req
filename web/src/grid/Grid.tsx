import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { ItemDto } from '../api/types'
import { keymap, matches } from '../keymap'
import type { CellEdit, CellError, CellKey } from '../sync/ListStore'
import { anchorSel, gridIndex, sameAnchor, toSel, type SelAnchor } from './anchor'
import type { CellContext } from './cells'
import { choicesFor, ChoiceList, currentChoices, editorKind, filterChoices, initialText, isChoiceKind, toEdit, type EditorKind } from './CellEditor'
import type { ColumnDef } from './columns'
import { HeaderCell, Row } from './GridRow'
import { useGridLayout } from './layout'
import { move, moveTo, range, selectAll, single, type Bounds, type Cell, type Sel } from './selection'
import './grid.css'

/** One-line rows. Task 10's 줄 높이 passes 72 through the `rowHeight` prop. */
export const ROW_HEIGHT = 32
const HEADER_HEIGHT = 32
const LONG_TEXT_HEIGHT = 120

export interface GridProps {
  /** From buildColumns; a leading `rowNum` column becomes the frozen row header and is not selectable. */
  columns: ColumnDef[]
  /** Rows in display order. */
  rows: ItemDto[]
  pending: ReadonlyMap<CellKey, unknown>
  rejected: ReadonlyMap<CellKey, CellError>
  ctx: CellContext
  /** The only way out: the page sends these through ListStore.applyBatch. */
  onEdit: (edits: CellEdit[]) => void
  rowHeight?: number
  /** Data columns frozen after the row header. */
  frozen?: number
  label?: string
}

interface Editing {
  itemId: number
  key: string
  kind: EditorKind
  /** 'enter': started by typing, arrows commit and move; 'edit': F2/Enter/double-click, arrows move the caret. */
  mode: 'enter' | 'edit'
  initial: string
  filter: string
  hi: number
  checked: string[]
}

const ARROWS: Record<string, [number, number]> = { ArrowUp: [-1, 0], ArrowDown: [1, 0], ArrowLeft: [0, -1], ArrowRight: [0, 1] }

/**
 * The spreadsheet surface: rows and columns virtualized, the row header and the first `frozen` columns sticky.
 * One hidden textarea (the sink) holds focus while the grid is active. Typing a key or starting an IME composition
 * turns it into the visible editor over the active cell without clearing it, so the composition goes on inside it
 * and the first syllable is kept.
 */
export function Grid({ columns, rows, pending, rejected, ctx, onEdit, rowHeight = ROW_HEIGHT, frozen = 2, label }: GridProps) {
  const scrollRef = useRef<HTMLDivElement>(null)
  const sinkRef = useRef<HTMLTextAreaElement>(null)
  const { lead, dataCols, offsets, totalWidth, frozenCount, frozenWidth, rowV, colV } = useGridLayout(scrollRef, columns, rows.length, rowHeight, frozen)
  const bounds: Bounds = { rows: rows.length, cols: dataCols.length }

  // The selection is held by item id and column key: in a live list rows move under the user (others insert and
  // delete; a template push inserts a field), and every move starts from where the anchored item is now.
  const ix = useMemo(() => gridIndex(rows.map((r) => r.id), dataCols.map((c) => c.key)), [rows, dataCols])
  const [pos, setPosState] = useState<SelAnchor>(() => anchorSel(single(0, 0), ix))
  const [editing, setEditingState] = useState<Editing | null>(null)
  const posRef = useRef(pos)
  const editRef = useRef(editing)
  const setPos = useCallback((p: SelAnchor) => {
    posRef.current = p
    setPosState(p)
  }, [])
  const setEditing = useCallback((e: Editing | null) => {
    editRef.current = e
    setEditingState(e)
  }, [])
  const latest = useRef({ rows, dataCols, ix, ctx, onEdit, bounds, rowHeight })
  latest.current = { rows, dataCols, ix, ctx, onEdit, bounds, rowHeight }
  /** The selection in the rows last rendered. */
  const getSel = (): Sel => toSel(posRef.current, latest.current.ix)
  const setSel = useCallback((s: Sel) => setPos(anchorSel(s, latest.current.ix)), [setPos])
  // Re-anchor once rows or columns change: a deleted item gives way to the row now in its place.
  useLayoutEffect(() => {
    const next = anchorSel(toSel(posRef.current, ix), ix)
    if (!sameAnchor(next, posRef.current)) setPos(next)
  }, [ix, setPos])

  // The first paint that shows rows (Task 18 measures navigation → this mark).
  const marked = useRef(false)
  useEffect(() => {
    if (marked.current || rows.length === 0) return
    marked.current = true
    requestAnimationFrame(() => setTimeout(() => performance.mark('list:first-render'), 0))
  }, [rows.length])

  // ---- focus, scrolling, moving

  const focusSink = () => sinkRef.current?.focus({ preventScroll: true })
  useEffect(() => sinkRef.current?.focus({ preventScroll: true }), []) // the grid is active once it opens

  const ensureVisible = (cell: Cell) => {
    const el = scrollRef.current
    if (!el) return
    const rh = latest.current.rowHeight
    const top = cell.r * rh
    const viewH = el.clientHeight - HEADER_HEIGHT
    if (top < el.scrollTop) el.scrollTop = top
    else if (top + rh > el.scrollTop + viewH) el.scrollTop = top + rh - viewH
    const ci = cell.c + lead
    if (ci < frozenCount) return
    const left = offsets[ci]
    const right = offsets[ci + 1]
    if (left < el.scrollLeft + frozenWidth) el.scrollLeft = left - frozenWidth
    else if (right > el.scrollLeft + el.clientWidth) el.scrollLeft = right - el.clientWidth
  }

  const select = (s: Sel) => {
    setSel(s)
    ensureVisible(s.focus)
  }

  const moveBy = (dr: number, dc: number, extend = false) => select(move(getSel(), dr, dc, extend, latest.current.bounds))

  // ---- editing

  const clearSink = () => {
    const sink = sinkRef.current
    if (!sink) return
    sink.value = ''
    sink.style.height = ''
  }

  const beginEdit = (mode: Editing['mode'], fromSink: boolean): boolean => {
    const { rows: rs, dataCols: cols, ctx: cx } = latest.current
    const f = getSel().focus
    const item = rs[f.r]
    const col = cols[f.c]
    const sink = sinkRef.current
    if (!item || !col || col.readOnly || !sink) return false
    const kind = editorKind(col)
    const initial = initialText(col, item, cx)
    if (!fromSink) sink.value = isChoiceKind(kind) ? '' : initial
    const filter = isChoiceKind(kind) ? sink.value : ''
    const current = currentChoices(col, item, cx)
    const shown = filterChoices(choicesFor(col, cx), filter)
    setSel(single(f.r, f.c))
    setEditing({ itemId: item.id, key: col.key, kind, mode, initial, filter, hi: filter ? 0 : Math.max(0, shown.indexOf(current[0])), checked: current })
    if (!fromSink) sink.setSelectionRange(sink.value.length, sink.value.length)
    grow()
    return true
  }

  const grow = () => {
    const sink = sinkRef.current
    if (!sink || !editRef.current || isChoiceKind(editRef.current.kind)) return
    sink.style.height = ''
    if (sink.scrollHeight > sink.clientHeight) sink.style.height = `${Math.min(sink.scrollHeight + 4, 320)}px`
  }

  const endEdit = () => {
    setEditing(null)
    clearSink()
  }

  /** Ends the edit and sends what changed; `picked` overrides the highlighted choice (a click). */
  const commit = (picked?: string) => {
    const ed = editRef.current
    if (!ed) return
    const { rows: rs, dataCols: cols, ctx: cx, onEdit: send } = latest.current
    const idx = latest.current.ix.rowOf.get(ed.itemId)
    const item = idx === undefined ? undefined : rs[idx]
    const col = cols.find((c) => c.key === ed.key)
    let edit: CellEdit | null = null
    if (item && col && !col.readOnly) {
      if (!isChoiceKind(ed.kind)) {
        edit = toEdit(col, item, cx, { text: sinkRef.current?.value ?? '', initial: ed.initial })
      } else if (ed.kind === 'multi') {
        edit = toEdit(col, item, cx, { picked: ed.checked })
      } else {
        const choice = picked ?? filterChoices(choicesFor(col, cx), ed.filter)[ed.hi]
        if (choice !== undefined) edit = toEdit(col, item, cx, { picked: [choice] })
      }
    }
    endEdit()
    if (edit) send([edit])
  }

  const toggle = (choice: string | undefined) => {
    const ed = editRef.current
    if (!ed || choice === undefined) return
    const checked = ed.checked.includes(choice) ? ed.checked.filter((c) => c !== choice) : [...ed.checked, choice]
    setEditing({ ...ed, checked })
  }

  const shownChoices = (ed: Editing): string[] => {
    const col = latest.current.dataCols.find((c) => c.key === ed.key)
    return col ? filterChoices(choicesFor(col, latest.current.ctx), ed.filter) : []
  }

  // ---- keyboard

  const onEditKey = (e: React.KeyboardEvent<HTMLTextAreaElement>, ed: Editing) => {
    const plain = !e.altKey && !e.ctrlKey && !e.metaKey
    if (e.key === 'Escape') {
      e.preventDefault()
      endEdit()
      return
    }
    if (e.key === 'Tab') {
      e.preventDefault()
      commit()
      moveBy(0, e.shiftKey ? -1 : 1)
      return
    }
    if (isChoiceKind(ed.kind)) {
      const shown = shownChoices(ed)
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault()
        const hi = Math.max(0, Math.min(shown.length - 1, ed.hi + (e.key === 'ArrowDown' ? 1 : -1)))
        setEditing({ ...ed, hi })
      } else if (e.key === 'Enter' && plain) {
        e.preventDefault()
        commit()
        moveBy(1, 0)
      } else if (e.key === ' ' && ed.kind === 'multi') {
        e.preventDefault()
        toggle(shown[ed.hi])
      }
      return
    }
    if (e.key === 'Enter') {
      e.preventDefault()
      if (e.altKey) {
        if (ed.kind === 'longtext') {
          const sink = e.currentTarget
          sink.setRangeText('\n', sink.selectionStart, sink.selectionEnd, 'end')
          grow()
        }
        return
      }
      commit()
      if (!e.ctrlKey && !e.metaKey) moveBy(e.shiftKey ? -1 : 1, 0)
      return
    }
    const arrow = ARROWS[e.key]
    if (arrow && ed.mode === 'enter' && plain) {
      e.preventDefault()
      commit()
      moveBy(arrow[0], arrow[1], e.shiftKey)
    }
  }

  const onIdleKey = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    const ne = e.nativeEvent
    const arrow = ARROWS[e.key]
    if (arrow && !e.altKey && !e.ctrlKey && !e.metaKey) {
      e.preventDefault()
      moveBy(arrow[0], arrow[1], e.shiftKey)
    } else if (e.key === 'Tab' && !e.altKey && !e.ctrlKey && !e.metaKey) {
      e.preventDefault()
      moveBy(0, e.shiftKey ? -1 : 1)
    } else if ((e.key === 'Home' || e.key === 'End') && !e.altKey && !e.ctrlKey && !e.metaKey) {
      e.preventDefault()
      const s0 = getSel()
      select(moveTo(s0, { r: s0.focus.r, c: e.key === 'Home' ? 0 : latest.current.bounds.cols - 1 }, e.shiftKey, latest.current.bounds))
    } else if ((e.key === 'PageDown' || e.key === 'PageUp') && !e.altKey && !e.ctrlKey && !e.metaKey) {
      e.preventDefault()
      const page = Math.max(1, Math.floor(((scrollRef.current?.clientHeight ?? 0) - HEADER_HEIGHT) / latest.current.rowHeight) - 1)
      moveBy(e.key === 'PageDown' ? page : -page, 0, e.shiftKey)
    } else if (matches(ne, keymap.editCell)) {
      e.preventDefault()
      beginEdit('edit', false)
    } else if (matches(ne, keymap.selectAll)) {
      e.preventDefault()
      setSel(selectAll(latest.current.bounds))
    } else if (e.key === 'Escape') {
      const f = getSel().focus
      setSel(single(f.r, f.c))
    }
  }

  const onKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.nativeEvent.isComposing || e.keyCode === 229) return // the IME owns this key
    const ed = editRef.current
    if (ed) onEditKey(e, ed)
    else onIdleKey(e)
  }

  const onInput = (e: React.FormEvent<HTMLTextAreaElement>) => {
    const ed = editRef.current
    if (ed) {
      if (isChoiceKind(ed.kind)) setEditing({ ...ed, filter: e.currentTarget.value, hi: 0 })
      else grow()
      return
    }
    if ((e.nativeEvent as InputEvent).isComposing) return // compositionstart decided; a read-only cell clears at its end
    if (!beginEdit('enter', true)) clearSink()
  }

  const onCompositionStart = () => {
    if (!editRef.current) beginEdit('enter', true)
  }

  const onCompositionEnd = () => {
    if (!editRef.current) clearSink() // composed over a read-only cell
  }

  const onBlur = () => {
    if (editRef.current && document.hasFocus()) commit() // not when the whole window lost focus
  }

  // ---- mouse

  const dragging = useRef(false)
  useEffect(() => {
    const up = () => (dragging.current = false)
    window.addEventListener('mouseup', up)
    return () => window.removeEventListener('mouseup', up)
  }, [])

  const cellAt = (target: EventTarget): Cell | null => {
    const el = (target as HTMLElement).closest?.<HTMLElement>('[data-c]')
    return el ? { r: Number(el.dataset.r), c: Number(el.dataset.c) } : null
  }

  const onMouseDown = (e: React.MouseEvent) => {
    if (e.button !== 0) return
    const cell = cellAt(e.target)
    if (!cell) {
      if ((e.target as HTMLElement).closest('.ghead')) {
        e.preventDefault()
        focusSink()
      }
      return
    }
    e.preventDefault()
    if (editRef.current) commit()
    select(moveTo(getSel(), cell, e.shiftKey, latest.current.bounds))
    dragging.current = true
    focusSink()
  }

  const onMouseOver = (e: React.MouseEvent) => {
    if (!dragging.current || editRef.current) return
    const cell = cellAt(e.target)
    const s0 = getSel()
    if (cell && (cell.r !== s0.focus.r || cell.c !== s0.focus.c)) setSel(moveTo(s0, cell, true, latest.current.bounds))
  }

  const onDoubleClick = (e: React.MouseEvent) => {
    if (cellAt(e.target) && !editRef.current) beginEdit('edit', false)
  }

  // ---- render

  const cur = toSel(pos, ix)
  const rng = range(cur)
  const multiCell = rng.r1 !== rng.r2 || rng.c1 !== rng.c2
  const vCols = colV.getVirtualItems()
  const scrolling = vCols.filter((v) => v.index >= frozenCount)
  const colIdxKey = scrolling.map((v) => v.index).join(',')
  const colIdx = useMemo(
    () => [...Array.from({ length: frozenCount }, (_, i) => i), ...(colIdxKey ? colIdxKey.split(',').map(Number) : [])],
    [frozenCount, colIdxKey],
  )
  const spacer = scrolling.length ? scrolling[0].start - frozenWidth : 0
  const scrollLeft = colV.scrollOffset ?? 0

  const editRow = editing ? ix.rowOf.get(editing.itemId) ?? cur.focus.r : cur.focus.r
  const editCol = editing ? Math.max(0, dataCols.findIndex((c) => c.key === editing.key)) : cur.focus.c
  const ci = editCol + lead
  const sinkLeft = ci < frozenCount ? scrollLeft + offsets[ci] : offsets[ci] ?? 0
  const sinkTop = HEADER_HEIGHT + editRow * rowHeight
  const sinkWidth = Math.max(columns[ci]?.width ?? 120, editing?.kind === 'longtext' ? 280 : editing ? 160 : 0)
  const sinkStyle: React.CSSProperties = {
    left: sinkLeft,
    top: sinkTop,
    width: sinkWidth,
    minHeight: editing?.kind === 'longtext' ? LONG_TEXT_HEIGHT : rowHeight,
  }
  const editCol0 = editing ? dataCols[editCol] : undefined
  const choices = editing && editCol0 && isChoiceKind(editing.kind) ? filterChoices(choicesFor(editCol0, ctx), editing.filter) : null

  return (
    <div ref={scrollRef} className="grid" role="grid" aria-label={label} aria-rowcount={rows.length + 1} aria-colcount={columns.length}
      data-active={rows[cur.focus.r] ? `${cur.focus.r}:${dataCols[cur.focus.c]?.key ?? ''}` : ''}
      style={{ '--row-h': `${rowHeight}px` } as React.CSSProperties}
      onMouseDown={onMouseDown} onMouseOver={onMouseOver} onDoubleClick={onDoubleClick}>
      <div className="ginner" style={{ width: totalWidth, height: HEADER_HEIGHT + rowV.getTotalSize() }}>
        <div className="ghead" role="row" aria-rowindex={1} style={{ width: totalWidth, height: HEADER_HEIGHT }}>
          {colIdx.slice(0, frozenCount).map((i) => <HeaderCell key={columns[i].key} col={columns[i]} index={i} left={offsets[i]} frozen />)}
          {spacer > 0 && <div className="gspacer" style={{ width: spacer }} />}
          {colIdx.slice(frozenCount).map((i) => <HeaderCell key={columns[i].key} col={columns[i]} index={i} />)}
        </div>
        {rows.length === 0 && <p className="gempty meta">항목이 없습니다.</p>}
        {rowV.getVirtualItems().map((vr) => {
          const r = vr.index
          const inRows = r >= rng.r1 && r <= rng.r2
          return (
            <Row key={rows[r].id} item={rows[r]} r={r} top={HEADER_HEIGHT + vr.start} height={rowHeight} width={totalWidth}
              columns={columns} colIdx={colIdx} frozenCount={frozenCount} spacer={spacer} offsets={offsets} lead={lead}
              selC1={inRows && multiCell ? rng.c1 : -1} selC2={inRows && multiCell ? rng.c2 : -1}
              curC={r === cur.focus.r ? cur.focus.c : -1} pending={pending} rejected={rejected} ctx={ctx} />
          )
        })}
        <textarea ref={sinkRef} className={editing ? 'sink on' : 'sink'} aria-label="셀 입력" rows={1} spellCheck={false}
          autoComplete="off" autoCorrect="off" autoCapitalize="off" style={sinkStyle}
          onKeyDown={onKeyDown} onInput={onInput} onCompositionStart={onCompositionStart} onCompositionEnd={onCompositionEnd}
          onBlur={onBlur} />
        {editing && choices && (
          <ChoiceList choices={choices} highlighted={editing.hi} checked={editing.checked} multi={editing.kind === 'multi'}
            style={{ left: sinkLeft, top: sinkTop + rowHeight, minWidth: sinkWidth }}
            onHover={(hi) => setEditing({ ...editing, hi })}
            onPick={(c) => (editing.kind === 'multi' ? toggle(c) : commit(c))} />
        )}
      </div>
    </div>
  )
}

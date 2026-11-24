import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import type { ItemDto } from '../api/types'
import type { CellContext } from './cells'
import type { ColumnDef } from './columns'
import {
  clearSort, distinctValues, filterKind, freezeThrough, hiddenColumns, opsFor, setFilter, setGroup, setHidden, sortBy,
  type Filter, type FilterOp, type FilterValue, type ViewState,
} from './viewModel'

/** 열 추가 as the menu offers it: null when the user's role cannot add columns at all. */
export type AddColumn = { allowed: true } | { allowed: false; reason: string } | null

export interface ColumnMenuProps {
  col: ColumnDef
  /** Where the header cell is on screen. */
  anchor: DOMRect
  view: ViewState
  /** The list's columns before the view (hidden ones too). */
  base: ColumnDef[]
  /** The column's place among the shown data columns, and how many of those are frozen. */
  shownIndex: number
  frozen: number
  /** The rows the filter's 값 선택 counts. */
  items: ItemDto[]
  cells: CellContext
  onView: (next: ViewState) => void
  addColumn: AddColumn
  onAddColumn: () => void
  /** 열 편집 for a column the user's 업무 added; absent otherwise. */
  onEditColumn?: () => void
  onClose: () => void
}

const OP_LABELS: Record<FilterOp, string> = {
  contains: '포함', eq: '같음', neq: '같지 않음', empty: '비어 있음', notEmpty: '비어 있지 않음', in: '값 선택',
  gt: '보다 큼', lt: '보다 작음', between: '범위',
}

function opLabel(col: ColumnDef, op: FilterOp): string {
  if (col.key === 'biz' && op === 'empty') return '업무 없음'
  if (col.key === 'biz' && op === 'notEmpty') return '업무 있음'
  if (filterKind(col) === 'date' && op === 'gt') return '이후'
  if (filterKind(col) === 'date' && op === 'lt') return '이전'
  return OP_LABELS[op]
}

const MENU_WIDTH = 240

/**
 * A column's menu under its header: sort, filter, group, freeze, hide (and show hidden columns again), 열 추가. Arrow
 * keys move between items; Escape or a click elsewhere closes it.
 */
export function ColumnMenu(p: ColumnMenuProps) {
  const ref = useRef<HTMLDivElement>(null)
  const [panel, setPanel] = useState<'menu' | 'filter'>('menu')
  const [pos, setPos] = useState({ left: p.anchor.left, top: p.anchor.bottom + 2 })

  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    const h = el.offsetHeight
    const left = Math.max(4, Math.min(p.anchor.left, window.innerWidth - MENU_WIDTH - 8))
    const below = p.anchor.bottom + 2
    const top = below + h > window.innerHeight - 4 ? Math.max(4, p.anchor.top - h - 2) : below
    setPos({ left, top })
  }, [p.anchor, panel])

  useEffect(() => {
    const el = ref.current
    const first = panel === 'menu' ? el?.querySelector<HTMLElement>('[role=menuitem]:not([aria-disabled=true])') : el?.querySelector<HTMLElement>('select')
    first?.focus()
  }, [panel])

  const close = useRef(p.onClose)
  close.current = p.onClose
  useEffect(() => {
    const down = (e: MouseEvent) => {
      if (!ref.current?.contains(e.target as Node)) close.current()
    }
    document.addEventListener('mousedown', down, true)
    return () => document.removeEventListener('mousedown', down, true)
  }, [])

  const apply = (next: ViewState) => {
    p.onView(next)
    p.onClose()
  }

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Escape') {
      e.preventDefault()
      e.stopPropagation()
      if (panel === 'filter') setPanel('menu')
      else p.onClose()
      return
    }
    if (panel !== 'menu' || (e.key !== 'ArrowDown' && e.key !== 'ArrowUp')) return
    e.preventDefault()
    const items = [...(ref.current?.querySelectorAll<HTMLElement>('[role=menuitem]') ?? [])]
    const i = items.indexOf(document.activeElement as HTMLElement)
    const n = items.length
    items[(i + (e.key === 'ArrowDown' ? 1 : n - 1) + n) % n]?.focus()
  }

  const { col, view } = p
  const sortedBy = view.sort.find((s) => s.key === col.key)
  const filter = view.filters.find((f) => f.key === col.key)
  const frozenHere = p.frozen === p.shownIndex + 1
  const hidden = hiddenColumns(p.base, view)

  const item = (label: ReactNode, run: () => void, opts: { checked?: boolean; disabled?: string | boolean; key?: string } = {}) => {
    const reason = typeof opts.disabled === 'string' ? opts.disabled : undefined
    return (
      <button key={opts.key} type="button" role="menuitem" className={opts.checked ? 'mitem on' : 'mitem'} aria-disabled={opts.disabled ? true : undefined}
        title={reason} onClick={() => !opts.disabled && run()}>
        <span>{label}</span>
        {reason && <span className="mhint">{reason}</span>}
      </button>
    )
  }

  return createPortal(
    <div ref={ref} className="colmenu" role={panel === 'menu' ? 'menu' : 'dialog'} aria-label={`${col.label} 열`}
      style={{ left: pos.left, top: pos.top, width: MENU_WIDTH }} onKeyDown={onKeyDown}>
      {panel === 'menu' ? (
        <>
          {item('오름차순 정렬', () => apply(sortBy(view, col.key, 'asc')), { checked: sortedBy?.dir === 'asc' })}
          {item('내림차순 정렬', () => apply(sortBy(view, col.key, 'desc')), { checked: sortedBy?.dir === 'desc' })}
          {item('정렬 해제', () => apply(clearSort(view, col.key)), { disabled: !sortedBy })}
          <div className="msep" role="separator" />
          {item(filter ? '필터 바꾸기…' : '필터…', () => setPanel('filter'), { checked: !!filter })}
          {filter && item('필터 해제', () => apply(setFilter(view, col.key, null)))}
          {view.groupBy === col.key
            ? item('그룹 해제', () => apply(setGroup(view, null)), { checked: true })
            : item('이 열로 그룹', () => apply(setGroup(view, col.key)))}
          <div className="msep" role="separator" />
          {frozenHere
            ? item('고정 해제', () => apply(freezeThrough(view, 0)))
            : item('여기까지 고정', () => apply(freezeThrough(view, p.shownIndex + 1)))}
          {item('숨기기', () => apply(setHidden(view, p.base, col.key, true)))}
          {hidden.length > 0 && (
            <>
              <div className="mgroup">숨긴 열</div>
              {hidden.map((h) => item(`${h.label} 표시`, () => apply(setHidden(view, p.base, h.key, false)), { key: h.key }))}
            </>
          )}
          {(p.addColumn || p.onEditColumn) && <div className="msep" role="separator" />}
          {p.addColumn && item('열 추가…', p.onAddColumn, { disabled: p.addColumn.allowed ? false : p.addColumn.reason })}
          {p.onEditColumn && item('열 편집…', p.onEditColumn)}
        </>
      ) : (
        <FilterPanel col={col} filter={filter ?? null} items={p.items} cells={p.cells}
          onApply={(f) => apply(setFilter(view, col.key, f))} onBack={() => setPanel('menu')} />
      )}
    </div>,
    document.body,
  )
}

interface FilterPanelProps {
  col: ColumnDef
  filter: Filter | null
  items: ItemDto[]
  cells: CellContext
  onApply: (f: Filter | null) => void
  onBack: () => void
}

/** One condition on the column: 포함 / 같음 / … for text, ranges for numbers and dates, a checklist for choices. */
function FilterPanel({ col, filter, items, cells, onApply, onBack }: FilterPanelProps) {
  const ops = opsFor(col)
  const kind = filterKind(col)
  const [op, setOp] = useState<FilterOp>(filter && ops.includes(filter.op) ? filter.op : ops[0])
  const v = filter?.value
  const [text, setText] = useState(typeof v === 'string' || typeof v === 'number' ? String(v) : '')
  const [lo, setLo] = useState(Array.isArray(v) && filter?.op === 'between' ? String(v[0] ?? '') : '')
  const [hi, setHi] = useState(Array.isArray(v) && filter?.op === 'between' ? String(v[1] ?? '') : '')
  const [picked, setPicked] = useState<Set<FilterValue>>(() => new Set(filter?.op === 'in' && Array.isArray(v) ? (v as FilterValue[]) : []))
  const values = useMemo(() => (op === 'in' ? distinctValues(items, col, cells) : []), [op, items, col, cells])
  const inputType = kind === 'number' ? 'number' : kind === 'date' ? 'date' : 'text'
  const val = (s: string) => (kind === 'number' && s.trim() !== '' ? Number(s) : s)

  const build = (): Filter | null => {
    switch (op) {
      case 'empty':
      case 'notEmpty':
        return { key: col.key, op }
      case 'in':
        return picked.size ? { key: col.key, op, value: [...picked] } : null
      case 'between':
        return lo.trim() === '' && hi.trim() === '' ? null : { key: col.key, op, value: [lo.trim() === '' ? null : val(lo), hi.trim() === '' ? null : val(hi)] }
      default:
        return text.trim() === '' ? null : { key: col.key, op, value: val(text) }
    }
  }

  const toggle = (x: FilterValue) => {
    const next = new Set(picked)
    if (next.has(x)) next.delete(x)
    else next.add(x)
    setPicked(next)
  }

  return (
    <form className="mfilter" onSubmit={(e) => {
      e.preventDefault()
      onApply(build())
    }}>
      <div className="mgroup">{col.label} 필터</div>
      <select className="sel" aria-label="조건" value={op} onChange={(e) => setOp(e.target.value as FilterOp)}>
        {ops.map((o) => <option key={o} value={o}>{opLabel(col, o)}</option>)}
      </select>
      {(op === 'contains' || op === 'eq' || op === 'neq' || op === 'gt' || op === 'lt') && (
        <input className="inp" aria-label="값" type={inputType} value={text} onChange={(e) => setText(e.target.value)} />
      )}
      {op === 'between' && (
        <div className="mrange">
          <input className="inp" aria-label="시작" type={inputType} value={lo} onChange={(e) => setLo(e.target.value)} />
          <span>~</span>
          <input className="inp" aria-label="끝" type={inputType} value={hi} onChange={(e) => setHi(e.target.value)} />
        </div>
      )}
      {op === 'in' && (
        <div className="mchecks" role="group" aria-label="값 선택">
          {values.map((x) => (
            <label key={String(x.value)} className="mcheck">
              <input type="checkbox" checked={picked.has(x.value)} onChange={() => toggle(x.value)} />
              <span className="mlabel">{x.label}</span>
              <span className="meta">{x.count.toLocaleString('ko-KR')}</span>
            </label>
          ))}
        </div>
      )}
      <div className="mactions">
        <button type="button" className="btn ghost sm" onClick={onBack}>뒤로</button>
        <div className="grow" />
        {filter && <button type="button" className="btn sm" onClick={() => onApply(null)}>필터 해제</button>}
        <button type="submit" className="btn primary sm">적용</button>
      </div>
    </form>
  )
}

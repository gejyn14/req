import { useDeferredValue, useEffect, useRef, useState, type ReactNode } from 'react'
import type { ItemDto } from '../api/types'
import { keymap, matches as keyMatches } from '../keymap'
import { cellKey, type CellEdit, type CellKey } from '../sync/ListStore'
import type { GridIndex } from './anchor'
import type { CellContext } from './cells'
import type { ColumnDef } from './columns'
import { findMatches, findScope, nextMatch, planReplace, type FindOptions, type FindScope } from './findReplace'
import { isSingle, range, type Cell, type Sel } from './selection'

export type FindMode = 'find' | 'replace'

export interface FindDeps {
  /** The grid's item rows and data columns as shown. */
  rows: ItemDto[]
  cols: ColumnDef[]
  ctx: CellContext
  ix: GridIndex
  /** The selection now. */
  sel: () => Sel
  /** Makes a cell the active one and scrolls to it. */
  go: (cell: Cell) => void
  /** 모두 바꾸기's edits: one batch and one undo group (GridActions.replace). */
  replace: (edits: CellEdit[]) => void
  focusGrid: () => void
}

interface Found {
  /** What the cells were found for, so stale results are not navigated. */
  key: string
  cells: { id: number; col: string }[]
  set: Set<CellKey>
}

/** How long a live list waits before searching its changed rows again. */
const RESEARCH_MS = 250

/**
 * 찾기·바꾸기 for one grid: `open` from keymap.find / keymap.replace, `bar` to draw above the grid, `found` to highlight.
 * The scope is the selection when it covers more than one cell as the bar opens: those items × columns, fixed while the
 * bar is open (see FindScope), otherwise every row and column shown. Found cells are kept by item id and column key,
 * so a live list moving rows does not send Enter to the wrong row.
 */
export function useFind(d: FindDeps): { open: (mode: FindMode) => void; bar: ReactNode; found: ReadonlySet<CellKey> | null } {
  const [state, setState] = useState<{ mode: FindMode; scope: FindScope | null; seq: number } | null>(null)
  const [query, setQuery] = useState('')
  const [replacement, setReplacement] = useState('')
  const [matchCase, setMatchCase] = useState(false)
  const [wholeCell, setWholeCell] = useState(false)
  const [found, setFound] = useState<Found | null>(null)
  const deferred = useDeferredValue(query)
  const latest = useRef(d)
  latest.current = d

  const scope = state?.scope ?? null
  // The scope is fixed while the bar is open; `seq` tells a new one from the last.
  const optionsKey = `${matchCase ? 1 : 0}${wholeCell ? 1 : 0}|${scope ? state!.seq : ''}`
  const opts = (): FindOptions => ({ matchCase, wholeCell, scope, ctx: latest.current.ctx })

  const search = (q: string): Found => {
    const { rows, cols } = latest.current
    const cells = findMatches(rows, cols, q, opts()).map((m) => ({ id: rows[m.r].id, col: cols[m.c].key }))
    return { key: `${q}|${optionsKey}`, cells, set: new Set(cells.map((c) => cellKey(c.id, c.col))) }
  }

  // At once for a new query or option; a little later when only the list changed under the open bar.
  const searched = useRef('')
  useEffect(() => {
    if (!state || deferred === '') {
      setFound(null)
      searched.current = ''
      return
    }
    const key = `${deferred}|${optionsKey}`
    if (searched.current !== key) {
      searched.current = key
      setFound(search(deferred))
      return
    }
    const t = setTimeout(() => setFound(search(deferred)), RESEARCH_MS)
    return () => clearTimeout(t)
  }, [state !== null, deferred, optionsKey, d.rows, d.cols, d.ctx])

  /** The found cells as they sit now, for the typed query. */
  const cellsNow = (): Cell[] => {
    const f = found && found.key === `${query}|${optionsKey}` ? found : search(query)
    const { ix } = latest.current
    const out: Cell[] = []
    for (const m of f.cells) {
      const r = ix.rowOf.get(m.id)
      const c = ix.colOf.get(m.col)
      if (r !== undefined && c !== undefined) out.push({ r, c })
    }
    return out.sort((a, b) => a.r - b.r || a.c - b.c)
  }

  const step = (dir: 1 | -1) => {
    if (query === '') return
    const cells = cellsNow()
    const i = nextMatch(cells, latest.current.sel().focus, dir)
    if (i >= 0) latest.current.go(cells[i])
  }

  const replaceAll = () => {
    if (query === '') return
    const { rows, cols } = latest.current
    const m = findMatches(rows, cols, query, opts())
    latest.current.replace(planReplace(m, rows, cols, query, replacement, opts()))
  }

  const open = (mode: FindMode) => {
    const { sel, rows, cols } = latest.current
    const s = sel()
    const scope = isSingle(s) ? null : findScope(range(s), rows, cols)
    setState((prev) => ({
      mode: mode === 'replace' ? 'replace' : prev?.mode ?? 'find',
      scope: scope ?? prev?.scope ?? null,
      seq: (prev?.seq ?? 0) + 1,
    }))
  }

  const close = () => {
    setState(null)
    latest.current.focusGrid()
  }

  const active = d.sel().focus
  const activeKey = d.rows[active.r] && d.cols[active.c] ? cellKey(d.rows[active.r].id, d.cols[active.c].key) : null
  const n = found?.cells.length ?? 0
  const at = found && activeKey ? found.cells.findIndex((c) => cellKey(c.id, c.col) === activeKey) : -1

  const bar = state && (
    <FindBar mode={state.mode} seq={state.seq} scoped={scope !== null} query={query} replacement={replacement}
      matchCase={matchCase} wholeCell={wholeCell} count={`${at + 1}/${n}`}
      onQuery={setQuery} onReplacement={setReplacement} onMatchCase={setMatchCase} onWholeCell={setWholeCell}
      onStep={step} onReplaceAll={replaceAll} onMode={(m) => setState({ ...state, mode: m })} onClose={close} />
  )
  return { open, bar, found: found?.set ?? null }
}

interface FindBarProps {
  mode: FindMode
  /** Changes each time the bar is asked for: the query takes the focus again. */
  seq: number
  scoped: boolean
  query: string
  replacement: string
  matchCase: boolean
  wholeCell: boolean
  /** "{i}/{n}": the active cell's place among the found cells (0 when it is not one) and how many there are. */
  count: string
  onQuery: (q: string) => void
  onReplacement: (r: string) => void
  onMatchCase: (on: boolean) => void
  onWholeCell: (on: boolean) => void
  onStep: (dir: 1 | -1) => void
  onReplaceAll: () => void
  onMode: (m: FindMode) => void
  onClose: () => void
}

/** The bar above the grid: 찾기 with next and previous, and with keymap.replace the 바꾸기 row. */
export function FindBar(p: FindBarProps) {
  const queryRef = useRef<HTMLInputElement>(null)
  const replaceRef = useRef<HTMLInputElement>(null)
  useEffect(() => {
    const el = p.mode === 'replace' && p.query !== '' ? replaceRef.current : queryRef.current
    el?.focus()
    el?.select()
  }, [p.seq])

  const onKey = (e: React.KeyboardEvent<HTMLInputElement>) => {
    const ne = e.nativeEvent
    if (ne.isComposing || e.keyCode === 229) return
    if (keyMatches(ne, keymap.findPrevious)) {
      e.preventDefault()
      p.onStep(-1)
    } else if (keyMatches(ne, keymap.findNext)) {
      e.preventDefault()
      p.onStep(1)
    } else if (e.key === 'Escape') {
      e.preventDefault()
      p.onClose()
    } else if (keyMatches(ne, keymap.replace)) {
      e.preventDefault()
      p.onMode('replace')
      requestAnimationFrame(() => replaceRef.current?.focus())
    } else if (keyMatches(ne, keymap.find)) {
      e.preventDefault()
      queryRef.current?.focus()
      queryRef.current?.select()
    }
  }

  return (
    <div className="findbar" role="search" aria-label="찾기·바꾸기">
      <div className="findrow">
        <input ref={queryRef} className="inp" aria-label="찾기" placeholder="찾기" value={p.query} spellCheck={false}
          onChange={(e) => p.onQuery(e.target.value)} onKeyDown={onKey} />
        <span className="findcount" role="status" aria-label="찾은 칸">{p.count}</span>
        <button type="button" className="btn sm" title="이전 (Shift+Enter)" aria-label="이전 찾기" onClick={() => p.onStep(-1)}>↑</button>
        <button type="button" className="btn sm" title="다음 (Enter)" aria-label="다음 찾기" onClick={() => p.onStep(1)}>↓</button>
        <label className="findopt">
          <input type="checkbox" checked={p.matchCase} onChange={(e) => p.onMatchCase(e.target.checked)} />대소문자 구분
        </label>
        <label className="findopt">
          <input type="checkbox" checked={p.wholeCell} onChange={(e) => p.onWholeCell(e.target.checked)} />칸 전체 일치
        </label>
        {p.scoped && <span className="meta">선택 영역에서</span>}
        <div className="grow" />
        {p.mode === 'find' && <button type="button" className="btn ghost sm" onClick={() => p.onMode('replace')}>바꾸기…</button>}
        <button type="button" className="btn ghost sm" aria-label="찾기 닫기" onClick={p.onClose}>닫기</button>
      </div>
      {p.mode === 'replace' && (
        <div className="findrow">
          <input ref={replaceRef} className="inp" aria-label="바꿀 내용" placeholder="바꿀 내용" value={p.replacement} spellCheck={false}
            onChange={(e) => p.onReplacement(e.target.value)} onKeyDown={onKey} />
          <button type="button" className="btn primary sm" onClick={p.onReplaceAll} disabled={p.query === ''}>모두 바꾸기</button>
        </div>
      )}
    </div>
  )
}

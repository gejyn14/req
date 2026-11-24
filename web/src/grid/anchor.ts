import type { Cell, Sel } from './selection'

/**
 * A cell by identity: its row's item id and its column key, plus the indices it had when last placed. A live list
 * moves rows under the user (others insert, delete, reorder; a template push inserts a field), so the selection is
 * kept this way and turned into indices for the pure functions in selection.ts.
 */
export interface CellAnchor {
  /** Null when the list was empty. */
  id: number | null
  key: string | null
  r: number
  c: number
}

export interface SelAnchor {
  anchor: CellAnchor
  focus: CellAnchor
}

/** Row ids and column keys in display order, with their reverse lookups. */
export interface GridIndex {
  rowIds: readonly number[]
  colKeys: readonly string[]
  rowOf: ReadonlyMap<number, number>
  colOf: ReadonlyMap<string, number>
}

export function gridIndex(rowIds: readonly number[], colKeys: readonly string[]): GridIndex {
  const rowOf = new Map<number, number>()
  rowIds.forEach((id, i) => rowOf.set(id, i))
  const colOf = new Map<string, number>()
  colKeys.forEach((k, i) => colOf.set(k, i))
  return { rowIds, colKeys, rowOf, colOf }
}

const clamp = (v: number, n: number) => Math.max(0, Math.min(n - 1, v))

/** Where the anchored cell is now; a row or column that is gone keeps its last index, clamped to what is left. */
export function locate(a: CellAnchor, ix: GridIndex): Cell {
  const r = a.id === null ? undefined : ix.rowOf.get(a.id)
  const c = a.key === null ? undefined : ix.colOf.get(a.key)
  return { r: r ?? clamp(a.r, ix.rowIds.length), c: c ?? clamp(a.c, ix.colKeys.length) }
}

export function anchorAt(cell: Cell, ix: GridIndex): CellAnchor {
  const r = clamp(cell.r, ix.rowIds.length)
  const c = clamp(cell.c, ix.colKeys.length)
  return { id: ix.rowIds[r] ?? null, key: ix.colKeys[c] ?? null, r, c }
}

export function toSel(s: SelAnchor, ix: GridIndex): Sel {
  return { anchor: locate(s.anchor, ix), focus: locate(s.focus, ix) }
}

export function anchorSel(sel: Sel, ix: GridIndex): SelAnchor {
  return { anchor: anchorAt(sel.anchor, ix), focus: anchorAt(sel.focus, ix) }
}

const same = (a: CellAnchor, b: CellAnchor) => a.id === b.id && a.key === b.key && a.r === b.r && a.c === b.c

export function sameAnchor(a: SelAnchor, b: SelAnchor): boolean {
  return same(a.anchor, b.anchor) && same(a.focus, b.focus)
}

/**
 * Follows rows whose id changed: a created row's temp id becomes its real id once acked, and the temp row is dropped
 * when the sender's echo already put the real row in. `resolve` is ListStore.realIdOf.
 */
export function followIds(s: SelAnchor, ix: GridIndex, resolve: (id: number) => number | null): SelAnchor {
  const follow = (a: CellAnchor): CellAnchor => {
    if (a.id === null || ix.rowOf.has(a.id)) return a
    const real = resolve(a.id)
    return real !== null && ix.rowOf.has(real) ? { ...a, id: real } : a
  }
  const anchor = follow(s.anchor)
  const focus = follow(s.focus)
  return anchor === s.anchor && focus === s.focus ? s : { anchor, focus }
}

/** The row index of an item, following its temp id to the real one. */
export function rowIndexOf(id: number, ix: GridIndex, resolve: (id: number) => number | null): number | undefined {
  const r = ix.rowOf.get(id)
  if (r !== undefined) return r
  const real = resolve(id)
  return real === null ? undefined : ix.rowOf.get(real)
}

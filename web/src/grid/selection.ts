/** Grid selection as pure values: a cell is (row index, column index) in the current display order. */
export interface Cell {
  r: number
  c: number
}

/** `anchor` stays put while Shift extends; `focus` is the active cell. */
export interface Sel {
  anchor: Cell
  focus: Cell
}

export interface Bounds {
  rows: number
  cols: number
}

/** Inclusive on both ends. */
export interface Range {
  r1: number
  r2: number
  c1: number
  c2: number
}

const clamp = (v: number, max: number) => Math.max(0, Math.min(Math.max(0, max - 1), v))

export function single(r: number, c: number): Sel {
  return { anchor: { r, c }, focus: { r, c } }
}

/** Moves the focus by (dr, dc) inside the bounds; without `extend` the anchor follows it. */
export function move(sel: Sel, dr: number, dc: number, extend: boolean, bounds: Bounds): Sel {
  const focus = { r: clamp(sel.focus.r + dr, bounds.rows), c: clamp(sel.focus.c + dc, bounds.cols) }
  return extend ? { anchor: sel.anchor, focus } : { anchor: focus, focus: { ...focus } }
}

/** Puts the focus on a cell (clamped); with `extend` the anchor stays. */
export function moveTo(sel: Sel, cell: Cell, extend: boolean, bounds: Bounds): Sel {
  return move(sel, cell.r - sel.focus.r, cell.c - sel.focus.c, extend, bounds)
}

export function range(sel: Sel): Range {
  return {
    r1: Math.min(sel.anchor.r, sel.focus.r),
    r2: Math.max(sel.anchor.r, sel.focus.r),
    c1: Math.min(sel.anchor.c, sel.focus.c),
    c2: Math.max(sel.anchor.c, sel.focus.c),
  }
}

/** Every cell of the selection, row by row. */
export function cells(sel: Sel): Cell[] {
  const { r1, r2, c1, c2 } = range(sel)
  const out: Cell[] = []
  for (let r = r1; r <= r2; r++) for (let c = c1; c <= c2; c++) out.push({ r, c })
  return out
}

export function selectAll(bounds: Bounds): Sel {
  return { anchor: { r: 0, c: 0 }, focus: { r: Math.max(0, bounds.rows - 1), c: Math.max(0, bounds.cols - 1) } }
}

export function contains(rng: Range, r: number, c: number): boolean {
  return r >= rng.r1 && r <= rng.r2 && c >= rng.c1 && c <= rng.c2
}

export function isSingle(sel: Sel): boolean {
  return sel.anchor.r === sel.focus.r && sel.anchor.c === sel.focus.c
}

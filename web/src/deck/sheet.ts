import type { SheetCell, SheetGrid } from './api'

/** 0 is A, 26 is AA. */
export function column(c: number): string {
  let s = ''
  for (let n = c + 1; n > 0; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + ((n - 1) % 26)) + s
  return s
}

export interface LaidCell {
  c: number
  cell?: SheetCell
  rowSpan: number
  colSpan: number
}

export interface LaidSheet {
  /** The columns shown, by index. */
  cols: number[]
  rows: { r: number; cells: LaidCell[] }[]
}

/**
 * The sheet's first `upTo` rows as table cells: a merged range is one cell spanning the rows and columns shown, and the
 * cells it covers are left out. Hidden rows and columns are left out unless `showHidden`; a merge whose first cell is
 * hidden is drawn unmerged.
 */
export function laySheet(grid: SheetGrid, rows: number, cols: number, upTo: number, showHidden: boolean): LaidSheet {
  const hiddenRows = new Set(showHidden ? [] : grid.hiddenRows)
  const hiddenCols = new Set(showHidden ? [] : grid.hiddenCols)
  const last = Math.min(rows, upTo)
  const at = new Map<number, SheetCell>()
  for (const cell of grid.cells) if (cell.r < last && cell.c < cols) at.set(cell.r * cols + cell.c, cell)

  const span = new Map<number, [number, number]>()
  const covered = new Set<number>()
  for (const [r1, c1, r2, c2] of grid.merges) {
    if (r1 >= last || hiddenRows.has(r1) || hiddenCols.has(c1)) continue
    let rowSpan = 0
    for (let r = r1; r <= Math.min(r2, last - 1); r++) if (!hiddenRows.has(r)) rowSpan++
    let colSpan = 0
    for (let c = c1; c <= Math.min(c2, cols - 1); c++) if (!hiddenCols.has(c)) colSpan++
    span.set(r1 * cols + c1, [rowSpan, colSpan])
    for (let r = r1; r <= Math.min(r2, last - 1); r++) {
      for (let c = c1; c <= Math.min(c2, cols - 1); c++) if (r !== r1 || c !== c1) covered.add(r * cols + c)
    }
  }

  const shownCols: number[] = []
  for (let c = 0; c < cols; c++) if (!hiddenCols.has(c)) shownCols.push(c)
  const out: LaidSheet = { cols: shownCols, rows: [] }
  for (let r = 0; r < last; r++) {
    if (hiddenRows.has(r)) continue
    const cells: LaidCell[] = []
    for (const c of shownCols) {
      const key = r * cols + c
      if (covered.has(key)) continue
      const [rowSpan, colSpan] = span.get(key) ?? [1, 1]
      cells.push({ c, cell: at.get(key), rowSpan, colSpan })
    }
    out.rows.push({ r, cells })
  }
  return out
}

/** Excel puts numbers on the right when a cell names no alignment. */
export const looksNumeric = (v: string) => /^[-+]?[\d,]*\.?\d+%?$/.test(v.trim())

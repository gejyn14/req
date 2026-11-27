import type { FieldEdit, FieldType, ItemDto } from '../api/types'
import { fieldValue, sameValue } from '../sync/fields'
import type { ColumnDef } from './columns'
import { domainOf } from './pastePlan'
import type { Bounds, Cell, Range } from './selection'

const DAY_MS = 86_400_000
const TRAILING_DIGITS = /^(.*?)(\d+)$/
const ISO_DATE = /^(\d{4})-(\d{2})-(\d{2})$/
/** Core columns holding ids or choices: they repeat, never count up. */
const REPEATING_CORE = new Set(['biz', 'system', 'owner', 'status', 'origin'])

/**
 * The next `n` values after a run, as Excel's fill handle continues it. Two or more numbers in arithmetic progression
 * continue their step; so do two or more dates (by days), and a single date steps a day. A single text ending in digits
 * steps that number keeping its zero padding (AC0110 → AC0111, 화면9 → 화면10); several with one prefix and a steady
 * step continue it. Everything else, a single number, a rich text body and choice, flag or user columns included,
 * repeats in order.
 */
export function nextInSeries(values: unknown[], fieldType: FieldType | undefined, n: number): unknown[] {
  if (n <= 0 || values.length === 0) return []
  const repeat = () => Array.from({ length: n }, (_, i) => values[i % values.length])
  switch (fieldType) {
    case 'SELECT':
    case 'MULTI_SELECT':
    case 'BOOLEAN':
    case 'USER':
    case 'ITEM_REF':
    case 'RICH_TEXT':
      return repeat()
    case 'DATE':
      return dateSeries(values, n) ?? repeat()
    default:
      return numberSeries(values, n) ?? textSeries(values, n) ?? repeat()
  }
}

/** The common difference of two or more numbers, or null. */
function stepOf(xs: number[]): number | null {
  if (xs.length < 2) return null
  const d = xs[1] - xs[0]
  const tolerance = 1e-9 * xs.reduce((m, x) => Math.max(m, Math.abs(x)), 1)
  for (let i = 2; i < xs.length; i++) if (Math.abs(xs[i] - xs[i - 1] - d) > tolerance) return null
  return d
}

function decimals(x: number): number {
  const m = /\.(\d+)$/.exec(String(x))
  return m ? Math.min(m[1].length, 10) : 0
}

function numberSeries(values: unknown[], n: number): number[] | null {
  if (!values.every((v) => typeof v === 'number' && Number.isFinite(v))) return null
  const xs = values as number[]
  const d = stepOf(xs)
  if (d === null) return null
  const places = xs.reduce((m, x) => Math.max(m, decimals(x)), 0)
  const last = xs[xs.length - 1]
  return Array.from({ length: n }, (_, i) => Number((last + d * (i + 1)).toFixed(places)))
}

function dateSeries(values: unknown[], n: number): string[] | null {
  const days: number[] = []
  for (const v of values) {
    const m = typeof v === 'string' ? ISO_DATE.exec(v) : null
    if (!m) return null
    days.push(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])) / DAY_MS)
  }
  const d = days.length === 1 ? 1 : stepOf(days)
  if (d === null) return null
  const last = days[days.length - 1]
  return Array.from({ length: n }, (_, i) => new Date((last + d * (i + 1)) * DAY_MS).toISOString().slice(0, 10))
}

function textSeries(values: unknown[], n: number): string[] | null {
  const parts: [string, string][] = []
  for (const v of values) {
    const m = typeof v === 'string' ? TRAILING_DIGITS.exec(v) : null
    if (!m || m[2].length > 15 || (parts.length && m[1] !== parts[0][0])) return null
    parts.push([m[1], m[2]])
  }
  const nums = parts.map(([, digits]) => Number(digits))
  const d = nums.length === 1 ? 1 : stepOf(nums)
  if (d === null) return null
  const [prefix, lastDigits] = parts[parts.length - 1]
  const last = nums[nums.length - 1]
  return Array.from({ length: n }, (_, i) => prefix + String(Math.abs(last + d * (i + 1))).padStart(lastDigits.length, '0'))
}

/** A link cell's codes repeat: REQ-B-0001 filled down links every row to it, never to REQ-B-0002. */
function seriesType(col: ColumnDef): FieldType | undefined {
  return REPEATING_CORE.has(col.key) || col.kind === 'link' ? 'SELECT' : col.fieldType
}

type Direction = 'down' | 'up' | 'right' | 'left'

function directionOf(source: Range, target: Range): Direction | null {
  if (target.r1 > source.r2) return 'down'
  if (target.r2 < source.r1) return 'up'
  if (target.c1 > source.c2) return 'right'
  if (target.c2 < source.c1) return 'left'
  return null
}

/** from..to inclusive, counting up or down. */
function span(from: number, to: number): number[] {
  const out: number[] = []
  if (from <= to) for (let i = from; i <= to; i++) out.push(i)
  else for (let i = from; i >= to; i--) out.push(i)
  return out
}

export interface FillOptions {
  /** Ctrl/Cmd held at release: repeat, never continue a series. */
  copyOnly: boolean
  /** What a cell shows (cellText); a sideways fill sends it into a column of another kind. */
  text?: (item: ItemDto, col: ColumnDef) => string
}

/** Without a cell context: the stored value as text. */
function storedText(item: ItemDto, col: ColumnDef): string {
  const v = fieldValue(item, col.key)
  return v == null ? '' : Array.isArray(v) ? v.join(', ') : String(v)
}

/**
 * The fill handle: fills `target`, the cells next to `source` on one side, from it. Each column (each row, for a
 * sideways fill) is filled on its own by {@link nextInSeries}, running away from the source; `copyOnly` (Ctrl/Cmd held
 * at release) always repeats. Read-only cells are skipped, the fill stops at the last row (it never creates rows), and
 * cells that already hold their value are left out. Indices are data-column indices.
 *
 * A sideways fill crosses kinds of column. As in a paste, a stored value goes only into a column of its own kind
 * ({@link domainOf}: an 업무, system or user id, an item ref, a list); any other column gets the series of what the
 * source cells show, as text for the server to read, so an id never lands as another kind of id.
 */
export function planFill(source: Range, target: Range, cols: ColumnDef[], rows: ItemDto[], opts: FillOptions): FieldEdit[] {
  const dir = directionOf(source, target)
  if (!dir) return []
  const lastRow = rows.length - 1
  const lastCol = cols.length - 1
  const edits: FieldEdit[] = []
  const show = opts.text ?? storedText
  // A link cell has no stored value: its codes are what it holds.
  const valueOf = (item: ItemDto, col: ColumnDef) => (col.kind === 'link' ? show(item, col) : fieldValue(item, col.key))
  const put = (item: ItemDto, col: ColumnDef, v: unknown) => {
    if (!col.readOnly && !sameValue(valueOf(item, col), v)) edits.push({ itemId: item.id, field: col.key, value: v === undefined ? null : v })
  }
  const series = (values: unknown[], type: FieldType | undefined, n: number) =>
    opts.copyOnly ? nextInSeries(values, 'SELECT', n) : nextInSeries(values, type, n)

  if (dir === 'down' || dir === 'up') {
    const end = Math.min(target.r2, lastRow)
    if (end < target.r1) return []
    const from = dir === 'down' ? span(source.r1, Math.min(source.r2, lastRow)) : span(Math.min(source.r2, lastRow), source.r1)
    const to = dir === 'down' ? span(target.r1, end) : span(end, target.r1)
    for (let c = source.c1; c <= Math.min(source.c2, lastCol); c++) {
      const col = cols[c]
      if (col.readOnly) continue
      const next = series(from.map((r) => valueOf(rows[r], col)), seriesType(col), to.length)
      to.forEach((r, k) => put(rows[r], col, next[k]))
    }
    return edits
  }

  const end = Math.min(target.c2, lastCol)
  if (end < target.c1) return []
  const from = dir === 'right' ? span(source.c1, source.c2) : span(source.c2, source.c1)
  const to = dir === 'right' ? span(target.c1, end) : span(end, target.c1)
  const types = new Set(from.map((c) => seriesType(cols[c])))
  const type = types.size === 1 ? [...types][0] : undefined
  const domains = new Set(from.map((c) => domainOf(cols[c])))
  const domain = domains.size === 1 ? [...domains][0] : undefined // undefined: the source mixes kinds
  for (let r = source.r1; r <= Math.min(source.r2, lastRow); r++) {
    const row = rows[r]
    const stored = domain === undefined ? [] : series(from.map((c) => valueOf(row, cols[c])), type, to.length)
    let shown: unknown[] | null = null
    to.forEach((c, k) => {
      if (domainOf(cols[c]) === domain) return put(row, cols[c], stored[k])
      shown ??= series(from.map((s) => show(row, cols[s])), type, to.length)
      put(row, cols[c], shown[k])
    })
  }
  return edits
}

/**
 * Where a fill-handle drag over `over` fills: the source extended toward the pointer along the axis it moved farther
 * out on (a tie goes vertical), or null while the pointer is inside the source.
 */
export function fillTarget(source: Range, over: Cell, bounds: Bounds): Range | null {
  const down = over.r - source.r2
  const up = source.r1 - over.r
  const right = over.c - source.c2
  const left = source.c1 - over.c
  const v = Math.max(down, up)
  const h = Math.max(right, left)
  if (v <= 0 && h <= 0) return null
  const { r1, r2, c1, c2 } = source
  if (v >= h) {
    return down > 0
      ? { r1: r2 + 1, r2: Math.min(over.r, bounds.rows - 1), c1, c2 }
      : { r1: Math.max(0, over.r), r2: r1 - 1, c1, c2 }
  }
  return right > 0
    ? { r1, r2, c1: c2 + 1, c2: Math.min(over.c, bounds.cols - 1) }
    : { r1, r2, c1: Math.max(0, over.c), c2: c1 - 1 }
}

/**
 * The last row a double-click on the fill handle fills to, as in Excel: the end of the block of filled cells below the
 * selection in the column to its left, or else to its right. The selection's own last row means nothing to fill.
 */
export function autoFillEnd(sel: Range, rowCount: number, isFilled: (r: number, c: number) => boolean): number {
  const scan = (c: number) => {
    let r = sel.r2
    while (r + 1 < rowCount && isFilled(r + 1, c)) r++
    return r
  }
  if (sel.c1 > 0) {
    const end = scan(sel.c1 - 1)
    if (end > sel.r2) return end
  }
  return scan(sel.c2 + 1)
}

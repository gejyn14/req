import type { FieldEdit, ItemDto } from '../api/types'
import { fieldValue } from '../sync/fields'
import { cellText, type CellContext } from './cells'
import type { ColumnDef } from './columns'
import type { Cell, Range } from './selection'

/** 찾기·바꾸기 options. `scope` limits the search to a range of the grid (null = every row and column shown). */
export interface FindOptions {
  /** 대소문자 구분. */
  matchCase: boolean
  /** 칸 전체 일치: the whole cell is the query. */
  wholeCell: boolean
  scope?: Range | null
  ctx: CellContext
}

function pattern(query: string, o: Pick<FindOptions, 'matchCase' | 'wholeCell'>, global: boolean): RegExp {
  const text = query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  return new RegExp(o.wholeCell ? `^${text}$` : text, (o.matchCase ? '' : 'i') + (global ? 'g' : ''))
}

/**
 * The cells whose shown text (what cellText gives: names for ids, codes in link columns) holds the query, row by row
 * in the order shown. `rows` and `cols` are the grid's item rows and data columns; cells are their indices.
 */
export function findMatches(rows: ItemDto[], cols: ColumnDef[], query: string, opts: FindOptions): Cell[] {
  if (query === '') return []
  const re = pattern(query, opts, false)
  const s = opts.scope
  const r1 = Math.max(0, s ? s.r1 : 0)
  const r2 = Math.min(rows.length - 1, s ? s.r2 : rows.length - 1)
  const c1 = Math.max(0, s ? s.c1 : 0)
  const c2 = Math.min(cols.length - 1, s ? s.c2 : cols.length - 1)
  const out: Cell[] = []
  for (let r = r1; r <= r2; r++) {
    for (let c = c1; c <= c2; c++) {
      const t = cellText(cols[c], rows[r], opts.ctx)
      if (t !== '' && re.test(t)) out.push({ r, c })
    }
  }
  return out
}

/** The columns 모두 바꾸기 writes: code, name and the TEXT and LONG_TEXT fields, unless read-only. */
export function replaceable(col: ColumnDef): boolean {
  if (col.readOnly) return false
  if (col.key === 'code' || col.key === 'name') return true
  return col.kind === 'field' && (col.fieldType === 'TEXT' || col.fieldType === 'LONG_TEXT')
}

/**
 * The edits of 모두 바꾸기 over `matches`: every occurrence of the query in a replaceable cell (or the whole cell with
 * 칸 전체 일치) becomes `replacement`, taken literally. Other cells, and cells it would leave as they are, are left out.
 */
export function planReplace(matches: Cell[], rows: ItemDto[], cols: ColumnDef[], query: string, replacement: string,
  opts: FindOptions): FieldEdit[] {
  if (query === '') return []
  const re = pattern(query, opts, true)
  const edits: FieldEdit[] = []
  for (const { r, c } of matches) {
    const col = cols[c]
    const item = rows[r]
    if (!col || !item || !replaceable(col)) continue
    const v = fieldValue(item, col.key)
    if (typeof v !== 'string' || v === '') continue
    const next = v.replace(re, () => replacement)
    if (next !== v) edits.push({ itemId: item.id, field: col.key, value: next })
  }
  return edits
}

const before = (a: Cell, b: Cell) => a.r < b.r || (a.r === b.r && a.c < b.c)

/** The match after (dir 1) or before (-1) the active cell, wrapping around; -1 when there is none. */
export function nextMatch(matches: Cell[], from: Cell, dir: 1 | -1): number {
  if (!matches.length) return -1
  if (dir === 1) {
    const i = matches.findIndex((m) => before(from, m))
    return i < 0 ? 0 : i
  }
  for (let i = matches.length - 1; i >= 0; i--) if (before(matches[i], from)) return i
  return matches.length - 1
}

/** The index of the match at the cell, or -1. */
export function matchIndex(matches: Cell[], at: Cell): number {
  return matches.findIndex((m) => m.r === at.r && m.c === at.c)
}

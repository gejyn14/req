import type { ItemDto } from '../api/types'
import type { ColumnDef } from './columns'
import { range, type Sel } from './selection'

/**
 * Comment marks in the grid: the open threads of each item by field address (`_row` for row threads, `_doc` for those on
 * a text range of its document), as the list store holds them. Every lookup is O(1) for a cell and O(fields with threads) for a row: nothing scans the list.
 */
export type CommentCounts = ReadonlyMap<number, ItemCommentCounts>

export const ROW_THREAD = '_row'
/** The address of threads on the document's text. */
export const DOC_THREAD = '_doc'

const CORE_CELLS = new Set(['code', 'name', 'biz', 'system', 'owner', 'status'])

/** One item's entry: open threads by field address. */
export type ItemCommentCounts = Readonly<Record<string, number>>

/** Open threads on one cell (its column key is the field address). */
export function openOnCell(counts: CommentCounts, itemId: number, key: string): number {
  return counts.get(itemId)?.[key] ?? 0
}

/** Every open thread of the row: its cells' and the row's own. */
export function openOnRow(counts: CommentCounts, itemId: number): number {
  return rowTotal(counts.get(itemId))
}

/** Every open thread of one item's entry. */
export function rowTotal(c: ItemCommentCounts | undefined): number {
  if (!c) return 0
  let n = 0
  for (const k in c) n += c[k]
  return n
}

/** The field a comment on this column's cell is anchored to; null for derived columns (the comment is on the row). */
export function commentField(col: ColumnDef | undefined): string | null {
  if (!col) return null
  if (col.kind === 'field') return col.key
  return col.kind === 'core' && CORE_CELLS.has(col.key) ? col.key : null
}

/**
 * What keymap.comment comments on: the active cell, or the row when whole rows are selected (the row number) or the
 * column is derived. 'unsaved' for a row whose create the server has not answered; null when there is no row.
 */
export function commentTarget(sel: Sel, rows: readonly ItemDto[], cols: readonly ColumnDef[]): { itemId: number; field: string | null } | 'unsaved' | null {
  const item = rows[sel.focus.r]
  if (!item) return null
  if (item.id < 0) return 'unsaved'
  const g = range(sel)
  const wholeRow = cols.length > 1 && g.c1 === 0 && g.c2 === cols.length - 1
  return { itemId: item.id, field: wholeRow ? null : commentField(cols[sel.focus.c]) }
}

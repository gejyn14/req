import type { ItemDto } from '../api/types'
import { ROW_NUM, type ColumnDef } from '../grid/columns'
import type { Filter } from '../grid/viewModel'
import type { ListRights } from '../permissions'
import type { BlockKind, ChangeMark, ListChanges } from './api'

/** What a list compared with another point marks a row with (req.excel.ExportColumns.addChanges labels them alike). */
export const MARK_LABELS: Record<ChangeMark, string> = { ADDED: '추가', REMOVED: '삭제', CHANGED: '변경', OUTSIDE: '기준선 밖' }

/** A document block's kind as 기준선 비교 names it; a heading adds its level. */
export const BLOCK_KIND_LABELS: Record<BlockKind, string> = {
  PARAGRAPH: '문단', HEADING: '제목', LIST_ITEM: '목록', TABLE_ROW: '표 행', CODE: '코드', IMAGE: '그림 파일', IO: 'IO 항목 표',
  DRAWING: '화면 그림', RULE: '구분선',
}

export const CHANGE_MARK = 'change:mark'
export const CHANGE_CELLS = 'change:cells'

/** The two columns a compared list shows first: 비교 (the mark) and 바뀐 곳 (the changed cells, then 문서 and 그림). */
export const CHANGE_COLUMNS: ColumnDef[] = [
  { key: CHANGE_MARK, label: '비교', kind: 'change', readOnly: true, required: false, width: 64 },
  { key: CHANGE_CELLS, label: '바뀐 곳', kind: 'change', readOnly: true, required: false, width: 180 },
]

/** 바뀐 행만: the rows with a mark. Applied over the view, never saved into it. */
export const CHANGED_ONLY: Filter = { key: CHANGE_MARK, op: 'notEmpty' }

/** A changed row as the grid reads it: the columns of its changed cells, and what its 바뀐 곳 says. */
export interface ChangedRow {
  mark: ChangeMark
  keys: ReadonlySet<string>
  text: string
}

/** Each row that differs, by item id (CellContext.changes). */
export interface ChangeIndex {
  rows: ReadonlyMap<number, ChangedRow>
}

/** A cell address of the compare as the grid's column key: 구분 is compared by `origin`. */
const columnKey = (cell: string) => (cell === 'origin' ? 'originLabel' : cell)

/** The changes by row, each changed cell named by the list's column label (its address when the list has no such column). */
export function changeIndex(changes: ListChanges, columns: readonly ColumnDef[], childLabel: string | null = null): ChangeIndex {
  const labels = new Map(columns.map((c) => [c.key, c.label]))
  const rows = new Map<number, ChangedRow>()
  for (const r of changes.rows) {
    const keys = r.cells.map(columnKey)
    const what = keys.map((k) => labels.get(k) ?? k)
    if (r.document) what.push('문서')
    if (r.drawing) what.push('그림')
    if (r.children > 0) what.push(`${childLabel ?? '하위 항목'} ${r.children}건`)
    if (r.links > 0) what.push(`연결 ${r.links}건`)
    rows.set(r.id, { mark: r.mark, keys: new Set(keys), text: what.join(', ') })
  }
  return { rows }
}

/** The grid's columns with the two change columns right after the row number, frozen with whatever was. */
export function withChangeColumns(shown: { columns: ColumnDef[]; frozen: number }): { columns: ColumnDef[]; frozen: number } {
  const lead = shown.columns[0]?.key === ROW_NUM ? 1 : 0
  return {
    columns: [...shown.columns.slice(0, lead), ...CHANGE_COLUMNS, ...shown.columns.slice(lead)],
    frozen: shown.frozen + CHANGE_COLUMNS.length,
  }
}

/** The list's rights, with nothing changed on a row only the other point has: it is not in the list's point. */
export function compareRights(rights: ListRights, others: readonly ItemDto[]): ListRights {
  if (others.length === 0) return rights
  const theirs = new Set(others.map((i) => i.id))
  return {
    cell: (item, field) => !theirs.has(item.id) && rights.cell(item, field),
    create: rights.create,
    remove: (item) => !theirs.has(item.id) && rights.remove(item),
    restore: (item) => !theirs.has(item.id) && rights.restore(item),
  }
}

import type { ItemDto } from '../api/types'
import type { ColumnDef } from './columns'
import { computeRows, splitRows, type RowsContext, type ViewState } from './viewModel'

/**
 * The list's 건수, saying what it counts (F37): every row, or those of what narrows the list, with the whole beside
 * ("수신 업무 1,680건 (전체 20,027건)").
 */
export function countLabel(shown: number, total: number, by: string[]): string {
  const n = (x: number) => x.toLocaleString('ko-KR')
  if (shown === total && by.length === 0) return `${n(total)}건`
  return `${by.length ? `${by.join(' · ')} ` : ''}${n(shown)}건 (전체 ${n(total)}건)`
}

/** A 업무 as the count names it: "수신 업무", without a second 업무 when the name has one ("업무 0"). */
export function bizPart(name: string): string {
  return name.includes('업무') ? name : `${name} 업무`
}

/** The list's rows by every condition but the column's own filter: what that filter's checklist counts in (F37). */
export function rowsBesides(items: ItemDto[], view: ViewState, cols: ColumnDef[], ctx: RowsContext, key: string): ItemDto[] {
  const rest: ViewState = { ...view, filters: view.filters.filter((f) => f.key !== key), sort: [], groupBy: null }
  return splitRows(computeRows(items, rest, cols, { ...ctx, pinned: undefined })).items
}

import { commentField } from '../grid/commentMarks'
import type { ColumnDef } from '../grid/columns'
import type { ThreadView } from './types'

export const ROW_LABEL = '행 전체'
export const DOC_LABEL = '문서'

/** What a thread is on, as the list's columns name it: 문서 for a range of the document. */
export function anchorLabel(t: Pick<ThreadView, 'field' | 'anchor'>, columns: readonly ColumnDef[] | null): string {
  if (t.anchor) return DOC_LABEL
  if (t.field === null) return ROW_LABEL
  return columns?.find((c) => c.key === t.field)?.label ?? t.field
}

/** The anchors a new thread may take: the row, then each column that is a cell of the item ('' is the row). */
export function anchorOptions(columns: readonly ColumnDef[] | null, extra: string | null = null): { value: string; label: string }[] {
  const out = [{ value: '', label: ROW_LABEL }]
  for (const c of columns ?? []) if (commentField(c) !== null) out.push({ value: c.key, label: c.label })
  if (extra !== null && !out.some((o) => o.value === extra)) out.push({ value: extra, label: extra })
  return out
}

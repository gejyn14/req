import { commentField } from '../grid/commentMarks'
import type { ColumnDef } from '../grid/columns'

export const ROW_LABEL = '행 전체'

/** What a thread is on, as the list's columns name it. */
export function anchorLabel(field: string | null, columns: readonly ColumnDef[] | null): string {
  if (field === null) return ROW_LABEL
  return columns?.find((c) => c.key === field)?.label ?? field
}

/** The anchors a new thread may take: the row, then each column that is a cell of the item ('' is the row). */
export function anchorOptions(columns: readonly ColumnDef[] | null, extra: string | null = null): { value: string; label: string }[] {
  const out = [{ value: '', label: ROW_LABEL }]
  for (const c of columns ?? []) if (commentField(c) !== null) out.push({ value: c.key, label: c.label })
  if (extra !== null && !out.some((o) => o.value === extra)) out.push({ value: extra, label: extra })
  return out
}

import { ROW_NUM, type ColumnDef } from '../grid/columns'

/** How many sections a page of the document shows: each body is a rich text editor, and a list may hold 70,000 rows. */
export const PAGE_SIZES = [50, 100, 200] as const
export const DEFAULT_PAGE_SIZE = 100

/** The size an address asks for, if it is one of {@link PAGE_SIZES}. */
export function pageSizeOf(raw: string | null): number {
  const n = Number(raw)
  return (PAGE_SIZES as readonly number[]).includes(n) ? n : DEFAULT_PAGE_SIZE
}

/** The field each section reads as its text: the template's first rich text, else its first long text (as 개발 명세). */
export function bodyColumn(columns: readonly ColumnDef[]): ColumnDef | null {
  const fields = columns.filter((c) => c.kind === 'field')
  return fields.find((c) => c.fieldType === 'RICH_TEXT') ?? fields.find((c) => c.fieldType === 'LONG_TEXT') ?? null
}

/**
 * The section's table: the view's visible columns in its order, but for what the section shows elsewhere (code and
 * name in its heading, the body, the links as chips) and the counts, which a printed document does not keep.
 */
export function fieldColumns(shown: readonly ColumnDef[], body: ColumnDef | null): ColumnDef[] {
  return shown.filter((c) => c.key !== ROW_NUM && c.key !== 'code' && c.key !== 'name' && c.key !== body?.key && (c.kind === 'core' || c.kind === 'field'))
}

/** A long text takes a table row of its own; the other fields go two to a row. */
export const wideField = (c: ColumnDef) => c.fieldType === 'RICH_TEXT' || c.fieldType === 'LONG_TEXT'

export function fieldRows(cols: readonly ColumnDef[]): ColumnDef[][] {
  const rows: ColumnDef[][] = []
  let open: ColumnDef[] | null = null
  for (const c of cols) {
    if (wideField(c)) {
      rows.push([c])
      open = null
    } else if (open && open.length === 1) {
      open.push(c)
      open = null
    } else {
      open = [c]
      rows.push(open)
    }
  }
  return rows
}

/** One page of the sections: `page` is 1-based and kept within the pages there are. */
export interface DocPage<T> {
  items: T[]
  page: number
  pages: number
  /** 1-based positions of the first and last section shown; 0 for none. */
  first: number
  last: number
  total: number
}

export function pageOf<T>(all: readonly T[], page: number, size: number): DocPage<T> {
  const pages = Math.max(1, Math.ceil(all.length / size))
  const p = Math.min(Math.max(1, Math.floor(page) || 1), pages)
  const items = all.slice((p - 1) * size, p * size)
  const first = items.length ? (p - 1) * size + 1 : 0
  return { items, page: p, pages, first, last: first ? first + items.length - 1 : 0, total: all.length }
}

/** What the page says it shows: every section, or which of how many. */
export function shownText(p: DocPage<unknown>): string {
  const n = (x: number) => x.toLocaleString('ko-KR')
  if (p.pages === 1) return `${n(p.total)}건`
  return `전체 ${n(p.total)}건 중 ${n(p.first)}~${n(p.last)}번째`
}

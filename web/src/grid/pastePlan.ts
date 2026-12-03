import type { FieldEdit, NewItem } from '../api/types'
import { isBlank } from '../sync/fields'
import type { ColumnDef } from './columns'
import type { Range } from './selection'

/** Creates plus edits one batch may carry (req.item.ItemService.MAX_CELLS). */
export const MAX_CELLS = 10_000

export class PasteTooLarge extends Error {
  constructor(readonly cells: number) {
    super('한 번에 10,000칸까지 붙여 넣을 수 있습니다.')
    this.name = 'PasteTooLarge'
  }
}

/** A value copied in this app, with the kind of column it came from. */
export interface RawCell {
  domain: string
  value: unknown
}

/**
 * Columns whose stored value is not the text they show: ids (업무, 현행 시스템, users, item references), choice lists
 * and rich text bodies. A value copied from one of these goes into a column of the same domain as it is, so a copy and
 * paste inside the app never depends on a name being unique and a body keeps its headings, tables and pictures;
 * elsewhere the shown text goes.
 */
export function domainOf(col: ColumnDef): string | null {
  if (col.key === 'biz' || col.key === 'system') return col.key
  if (col.key === 'owner') return 'owners' // a list of users: into a single-user column it goes as names
  if (col.fieldType === 'USER') return 'user'
  if (col.fieldType === 'ITEM_REF') return 'item'
  if (col.fieldType === 'MULTI_SELECT') return 'multi'
  if (col.fieldType === 'RICH_TEXT') return 'rich'
  return null
}

export interface PasteContext {
  /** The list's item type, for the rows a paste creates. */
  type: string
  /** A child type: created rows need `parentId` and take their parent's 업무. */
  child?: boolean
  /** The parent of created rows (a child list). */
  parentId?: number | null
  /** The selected 업무 (null = 전체: the server picks the creator's). */
  bizId?: number | null
  /** The same cells as copied in this app, when the clip is that copy. */
  raw?: (RawCell | null)[][]
}

export interface PastePlan {
  edits: FieldEdit[]
  creates: NewItem[]
  /** The cells of read-only columns the clip put text in, left out: on a row (`itemId`) or past the end (null). */
  readOnly: { col: ColumnDef; itemId: number | null; text: string }[]
  /** The cells the clip covers. */
  cells: number
}

/**
 * Excel's paste. A 1×1 clip fills the whole selection; a larger clip goes at the selection's top-left at its own size.
 * Read-only columns (and link columns on rows past the end) are skipped and columns past the last are dropped; a clip row shorter than the others leaves the
 * cells it does not reach as they are. Rows past the end become creates, all after the last row so they land in clip
 * order (blank cells left out, blank rows not created; a create without 업무 gets the selected one). Values are the
 * raw text: the server coerces them per field type and refuses cell by cell. Throws {@link PasteTooLarge} above
 * {@link MAX_CELLS} cells. `sel` and the result use data-column indices.
 */
export function planPaste(sel: Range, clip: string[][], cols: ColumnDef[], rowIds: readonly number[], ctx: PasteContext): PastePlan {
  const fill = clip.length === 1 && clip[0].length === 1
  const height = fill ? sel.r2 - sel.r1 + 1 : clip.length
  const width = Math.min(fill ? sel.c2 - sel.c1 + 1 : clip.reduce((m, r) => Math.max(m, r.length), 0), cols.length - sel.c1)
  if (height * width > MAX_CELLS) throw new PasteTooLarge(height * width)

  const edits: FieldEdit[] = []
  const creates: NewItem[] = []
  const readOnly: PastePlan['readOnly'] = []
  let cells = 0
  const afterId = rowIds.length ? rowIds[rowIds.length - 1] : null
  for (let i = 0; i < height; i++) {
    const r = sel.r1 + i
    const values: Record<string, unknown> = {}
    for (let j = 0; j < width; j++) {
      const col = cols[sel.c1 + j]
      const ci = fill ? 0 : i
      const cj = fill ? 0 : j
      const text = clip[ci]?.[cj]
      if (text === undefined) continue // a short row: Excel leaves the cells it does not reach alone
      cells++
      // A new row's links wait for its id: the server links saved items only.
      if (col.readOnly || (col.kind === 'link' && r >= rowIds.length)) {
        if (text.trim() !== '') readOnly.push({ col, itemId: r < rowIds.length ? rowIds[r] : null, text })
        continue
      }
      const raw = ctx.raw?.[ci]?.[cj]
      const value = raw && raw.domain === domainOf(col) ? raw.value : text
      if (r < rowIds.length) edits.push({ itemId: rowIds[r], field: col.key, value })
      else if (value !== '') values[col.key] = value
    }
    if (r < rowIds.length || Object.values(values).every(isBlank)) continue
    if (!ctx.child && ctx.bizId != null && !('biz' in values)) values.biz = ctx.bizId
    const create: NewItem = { type: ctx.type, afterId, values }
    if (ctx.parentId !== undefined) create.parentId = ctx.parentId
    creates.push(create)
  }
  return { edits, creates, readOnly, cells }
}

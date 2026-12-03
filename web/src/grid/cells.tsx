import type { ResolvedLink } from '../api/links'
import { CHANGE_MARK, MARK_LABELS, type ChangeIndex } from '../baseline/changes'
import type { AnalysisMark, ItemDto, ItemLabel } from '../api/types'
import type { BizItem } from '../biz/BizContext'
import type { ItemKind, Meta } from '../meta'
import { platform } from '../platform'
import { textOf } from '../richtext/value'
import { fieldValue } from '../sync/ListStore'
import { openOnRow, type CommentCounts } from './commentMarks'
import { AI_COUNT, originLabel, PROPOSAL_COUNT, ROW_NUM, USED_CHANGES, type ColumnDef } from './columns'

/** The other ends of each item's links, by link type and direction. */
export interface LinkIndex {
  ends(type: string, dir: 'out' | 'in', itemId: number): ItemLabel[]
}

export function buildLinkIndex(links: readonly ResolvedLink[]): LinkIndex {
  const m = new Map<string, ItemLabel[]>()
  const add = (k: string, ref: ItemLabel) => {
    const list = m.get(k)
    if (list) list.push(ref)
    else m.set(k, [ref])
  }
  for (const l of links) {
    add(`${l.type}:out:${l.from.id}`, l.to)
    add(`${l.type}:in:${l.to.id}`, l.from)
  }
  return { ends: (type, dir, itemId) => m.get(`${type}:${dir}:${itemId}`) ?? [] }
}

/** Everything cells need besides the item: lookups for ids and the derived columns. */
export interface CellContext {
  kind: ItemKind
  links: LinkIndex
  /** Undirected link types: their one column shows both directions. */
  lateral: Set<string>
  bizList: BizItem[]
  bizById: Map<number, BizItem>
  users: Map<number, string>
  systems: Map<number, string>
  /** The item's attachments by item id (ListSnapshot.attachmentCounts). */
  attachmentCounts: AttachmentCounts
  /** Open 영향확인 flags by item id (ListSnapshot.impactCounts). */
  impactCounts: ImpactCounts
  /** 현행 분석 marks by item id (ListSnapshot.analysis). */
  analysis: AnalysisMarks
  /** Open comment threads by item id, then field address (ListSnapshot.commentCounts). */
  commentCounts: CommentCounts
  /** 쓰는 것 변경 by 프로그램 id (req.baseline.UsedChanges); a row without any has no entry. */
  usedChanges: UsedCounts
  /** Codes of the items ITEM_REF values and a child's parent point to, as far as they are loaded (lookups.loadLabels). */
  refs: ReadonlyMap<number, ItemLabel>
  /** A link chip was clicked: the row's item and the item the chip shows. Without it, chips are plain text. */
  onChip?: (rowId: number, ref: ItemLabel) => void
  /**
   * Link ends a 기준선 holds only by their label then (an 업무 it left out), by id: true while the item is live. Their
   * chip opens the item as it is now, or is plain text once it is gone. Absent outside a 기준선.
   */
  outside?: ReadonlyMap<number, boolean>
  /** The list compared with another point (무엇이 바뀌었나): each row that differs. Null when it is not compared. */
  changes: ChangeIndex | null
  /**
   * A 문서화 미완료 list (a 현황 count): the columns each row must fill, by its 업무. Their empty cells are marked even where
   * the user cannot edit, in place of the template's required flag. Absent elsewhere.
   */
  need?: (item: ItemDto) => ReadonlySet<string>
}

/** Attachments by item id; an item without any has no entry. */
export type AttachmentCounts = ReadonlyMap<number, number>

/** Open 영향확인 flags by item id; an item without any has no entry. */
export type ImpactCounts = ReadonlyMap<number, number>

/** 현행 분석 marks by item id; an item no import wrote, or reviewed without proposals, has no entry. */
export type AnalysisMarks = ReadonlyMap<number, AnalysisMark>

/** 쓰는 것 변경 by item id; a row without any has no entry. */
export type UsedCounts = ReadonlyMap<number, number>

const NO_REFS: ReadonlyMap<number, ItemLabel> = new Map()
const NO_COUNTS: CommentCounts = new Map()
const NO_FILES: AttachmentCounts = new Map()
const NO_FLAGS: ImpactCounts = new Map()
const NO_MARKS: AnalysisMarks = new Map()
export const NO_USED: UsedCounts = new Map()

export function makeCellContext(o: {
  kind: ItemKind
  meta: Meta
  links: readonly ResolvedLink[]
  bizList: BizItem[]
  users?: Map<number, string>
  systems?: Map<number, string>
  attachmentCounts?: AttachmentCounts
  impactCounts?: ImpactCounts
  analysis?: AnalysisMarks
  commentCounts?: CommentCounts
  refs?: ReadonlyMap<number, ItemLabel>
  onChip?: (rowId: number, ref: ItemLabel) => void
  outside?: ReadonlyMap<number, boolean>
}): CellContext {
  return {
    kind: o.kind,
    links: buildLinkIndex(o.links),
    lateral: new Set(o.meta.linkTypes.filter((t) => t.lateral).map((t) => t.code)),
    bizList: o.bizList,
    bizById: new Map(o.bizList.map((b) => [b.id, b])),
    users: o.users ?? new Map(),
    systems: o.systems ?? new Map(),
    attachmentCounts: o.attachmentCounts ?? NO_FILES,
    impactCounts: o.impactCounts ?? NO_FLAGS,
    analysis: o.analysis ?? NO_MARKS,
    commentCounts: o.commentCounts ?? NO_COUNTS,
    usedChanges: NO_USED,
    refs: o.refs ?? NO_REFS,
    onChip: o.onChip,
    outside: o.outside,
    changes: null,
  }
}

/**
 * The context with the list's comment counts. They are kept apart from the rest (built once per links, lookups…
 * change) so a counts change neither rebuilds the link index nor, through {@link changedCounts}, plans the view again.
 */
export function withComments(ctx: CellContext, counts: CommentCounts): CellContext {
  return ctx.commentCounts === counts ? ctx : { ...ctx, commentCounts: counts }
}

/** The context with the list's attachment counts, kept apart like the comment counts ({@link withComments}). */
export function withAttachments(ctx: CellContext, counts: AttachmentCounts): CellContext {
  return ctx.attachmentCounts === counts ? ctx : { ...ctx, attachmentCounts: counts }
}

/** The context with the list's 영향확인 counts, kept apart like the comment counts ({@link withComments}). */
export function withImpact(ctx: CellContext, counts: ImpactCounts): CellContext {
  return ctx.impactCounts === counts ? ctx : { ...ctx, impactCounts: counts }
}

/** The context with the list's 현행 분석 marks, kept apart like the comment counts ({@link withComments}). */
export function withAnalysis(ctx: CellContext, marks: AnalysisMarks): CellContext {
  return ctx.analysis === marks ? ctx : { ...ctx, analysis: marks }
}

/** The context marking what each row must fill (a 문서화 미완료 list), or not (undefined). */
export function withNeed(ctx: CellContext, need: ((item: ItemDto) => ReadonlySet<string>) | undefined): CellContext {
  return ctx.need === need ? ctx : { ...ctx, need }
}

/** The context with the 프로그램 list's 쓰는 것 변경. */
export function withUsedChanges(ctx: CellContext, counts: UsedCounts): CellContext {
  return ctx.usedChanges === counts ? ctx : { ...ctx, usedChanges: counts }
}

/** The context with a compare's changes (null: none). */
export function withChanges(ctx: CellContext, changes: ChangeIndex | null): CellContext {
  return ctx.changes === changes ? ctx : { ...ctx, changes }
}

/** The counts kept apart from the rest of the context, and the count columns each feeds. */
const COUNT_COLUMNS: Partial<Record<keyof CellContext, readonly string[]>> = {
  commentCounts: ['count:comments'], attachmentCounts: ['count:attachments'], impactCounts: ['count:impact'],
  analysis: [AI_COUNT, PROPOSAL_COUNT], usedChanges: [USED_CHANGES],
}

/**
 * The count columns whose counts differ between two contexts that differ in nothing else ([] for the same context);
 * null when anything else differs.
 */
export function changedCounts(a: CellContext, b: CellContext): string[] | null {
  if (a === b) return []
  const out: string[] = []
  for (const k of Object.keys(a) as (keyof CellContext)[]) {
    if (a[k] === b[k]) continue
    const cols = COUNT_COLUMNS[k]
    if (!cols) return null
    out.push(...cols)
  }
  return out
}

/** The stored value behind a column: a field address, or null for derived columns. */
export function rawValue(col: ColumnDef, item: ItemDto): unknown {
  if (col.kind === 'link' || col.kind === 'count' || col.kind === 'change' || col.key === ROW_NUM || col.key === 'originLabel' || col.key === 'parent') return null
  return fieldValue(item, col.key)
}

export function isEmpty(v: unknown): boolean {
  return v === null || v === undefined || v === '' || (Array.isArray(v) && v.length === 0)
}

/** Whether a field address is a link column's (`link:<TYPE>:out|in`): its cell holds codes, sent as link cells. */
export const isLinkKey = (key: string) => key.startsWith('link:')

/** The other ends shown in a link column; a lateral type's one column lists both directions. */
export function linkEnds(col: Pick<ColumnDef, 'key'>, item: ItemDto, ctx: CellContext): ItemLabel[] {
  const [, type, dir] = col.key.split(':')
  const ends = ctx.links.ends(type, dir as 'out' | 'in', item.id)
  return ctx.lateral.has(type) ? [...ends, ...ctx.links.ends(type, 'in', item.id)] : ends
}

/** A link cell as text: its codes joined as the cell shows them, what copy gives and an edit starts from. */
export function linkText(key: string, item: ItemDto, ctx: CellContext): string {
  return linkEnds({ key }, item, ctx).map((r) => r.code).join(', ')
}

function lookup(v: unknown, names: Map<number, string>): string {
  if (typeof v === 'number') return names.get(v) ?? `#${v}`
  return isEmpty(v) ? '' : String(v)
}

/** What a cell shows, as plain text (also what copy puts on the clipboard). */
export function cellText(col: ColumnDef, item: ItemDto, ctx: CellContext): string {
  switch (col.kind) {
    case 'link':
      return linkText(col.key, item, ctx)
    case 'count': {
      const n = col.key === 'count:attachments' ? ctx.attachmentCounts.get(item.id)
        : col.key === 'count:impact' ? ctx.impactCounts.get(item.id)
          : col.key === USED_CHANGES ? ctx.usedChanges.get(item.id)
          : col.key === AI_COUNT ? (ctx.analysis.get(item.id)?.unreviewed ? 1 : 0)
            : col.key === PROPOSAL_COUNT ? Object.keys(ctx.analysis.get(item.id)?.proposals ?? {}).length
              : openOnRow(ctx.commentCounts, item.id)
      return n ? String(n) : ''
    }
    case 'change': {
      const r = ctx.changes?.rows.get(item.id)
      if (!r) return ''
      return col.key === CHANGE_MARK ? MARK_LABELS[r.mark] : r.text
    }
  }
  switch (col.key) {
    case 'originLabel':
      return originLabel(ctx.kind, item.origin, ctx.links.ends('REQ_ITEM', 'in', item.id).length)
    case 'biz': {
      const v = item.bizId as unknown
      if (typeof v === 'number') return ctx.bizById.get(v)?.name ?? `#${v}`
      return isEmpty(v) ? '' : String(v)
    }
    case 'system':
      return lookup(item.systemId, ctx.systems)
    case 'owner':
      return (item.ownerIds ?? []).map((v) => lookup(v, ctx.users)).join(', ')
    case 'parent':
      return item.parentId == null ? '' : ctx.refs.get(item.parentId)?.code ?? `#${item.parentId}`
  }
  const v = rawValue(col, item)
  if (isEmpty(v)) return ''
  switch (col.fieldType) {
    case 'BOOLEAN':
      return v === true ? '예' : v === false ? '아니오' : String(v)
    case 'MULTI_SELECT':
      return Array.isArray(v) ? v.join(', ') : String(v)
    case 'USER':
      return lookup(v, ctx.users)
    case 'ITEM_REF':
      return typeof v === 'number' ? ctx.refs.get(v)?.code ?? `#${v}` : String(v)
    case 'RICH_TEXT':
      return textOf(v)
    default:
      return String(v)
  }
}

/** The ids of the items the cells of these rows point to by id (ITEM_REF values, a child's parent): what refs needs. */
export function refIds(items: readonly ItemDto[], cols: readonly ColumnDef[]): number[] {
  const keys = cols.filter((c) => c.fieldType === 'ITEM_REF' && c.kind === 'field').map((c) => c.key.slice('fields.'.length))
  const parent = cols.some((c) => c.key === 'parent')
  if (!keys.length && !parent) return []
  const ids = new Set<number>()
  for (const it of items) {
    if (parent && it.parentId != null) ids.add(it.parentId)
    for (const k of keys) {
      const v = it.fields?.[k]
      if (typeof v === 'number') ids.add(v)
    }
  }
  return [...ids]
}

/**
 * A link end a 기준선 holds only by its label then: it opens the item as it is now in a window, the baseline staying
 * where it is, or is plain text once the item is gone.
 */
export function OutsideChip({ end, live }: { end: ItemLabel; live: boolean }) {
  const title = `${end.name ? `${end.name}. ` : ''}이 기준선에 담지 않은 업무의 항목입니다. ${live ? '누르면 지금 항목을 엽니다.' : '지금은 없는 항목입니다.'}`
  return live ? (
    <button type="button" className="chip outside" tabIndex={-1} title={title} onClick={() => platform.openWindow(`/items/${end.id}`)}>{end.code}</button>
  ) : (
    <span className="chip outside" title={title}>{end.code}</span>
  )
}

/** A chip's width in a one-line cell: its code in the 11.5px code font (about 7px a character), padding and gap. */
const chipWidth = (code: string) => code.length * 7 + 14
/** Room kept for "외 N건" while codes are left out. */
const MORE_WIDTH = 44

/** How many of the codes fit in `fit` px, keeping room for "외 N건" while some are left out; at least one. */
export function chipsThatFit(codes: string[], fit: number): number {
  let used = 0
  for (let i = 0; i < codes.length; i++) {
    used += chipWidth(codes[i])
    const rest = codes.length - i - 1
    if (i > 0 && used + (rest > 0 ? MORE_WIDTH : 0) > fit) return i
  }
  return codes.length
}

/**
 * The inside of one cell: link columns as code chips (buttons that open 연결 보기 at that item when the list handles
 * them; the grid keeps the keyboard, so they take no tab stop), everything else as text. `fit`: the width a one-line
 * cell has for chips; the codes past it read "외 N건", which names them on hover and opens 연결 보기 at the first.
 */
export function CellContent({ col, item, ctx, fit }: { col: ColumnDef; item: ItemDto; ctx: CellContext; fit?: number }) {
  if (col.kind === 'link') {
    const onChip = ctx.onChip
    const ends = linkEnds(col, item, ctx)
    const shown = fit === undefined ? ends.length : chipsThatFit(ends.map((r) => r.code), fit)
    const rest = ends.slice(shown)
    const restCodes = rest.map((r) => r.code).join(', ')
    return (
      <>
        {ends.slice(0, shown).map((r) => {
          const live = ctx.outside?.get(r.id)
          if (live !== undefined) return <OutsideChip key={r.id} end={r} live={live} />
          return onChip ? (
            <button key={r.id} type="button" className="chip" tabIndex={-1} title={`${r.name ? `${r.name}. ` : ''}연결 보기를 엽니다.`}
              onClick={() => onChip(item.id, r)}>{r.code}</button>
          ) : (
            <span key={r.id} className="chip" title={r.name ?? undefined}>{r.code}</span>
          )
        })}
        {rest.length > 0 && (onChip ? (
          <button type="button" className="chip chipmore" tabIndex={-1} title={restCodes} onClick={() => onChip(item.id, rest[0])}>외 {rest.length}건</button>
        ) : (
          <span className="chip chipmore" title={restCodes}>외 {rest.length}건</span>
        ))}
      </>
    )
  }
  return <>{cellText(col, item, ctx)}</>
}

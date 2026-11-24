import type { ItemDto, ItemRef, LinkView } from '../api/types'
import type { BizItem } from '../biz/BizContext'
import type { ItemKind, Meta } from '../meta'
import { fieldValue } from '../sync/ListStore'
import { originLabel, ROW_NUM, type ColumnDef } from './columns'

/** The other ends of each item's links, by link type and direction. */
export interface LinkIndex {
  ends(type: string, dir: 'out' | 'in', itemId: number): ItemRef[]
}

export function buildLinkIndex(links: LinkView[]): LinkIndex {
  const m = new Map<string, ItemRef[]>()
  const add = (k: string, ref: ItemRef) => {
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
  attachmentCounts: Record<string, number>
  commentCounts: Record<string, Record<string, number>>
}

export function makeCellContext(o: {
  kind: ItemKind
  meta: Meta
  links: LinkView[]
  bizList: BizItem[]
  users?: Map<number, string>
  systems?: Map<number, string>
  attachmentCounts?: Record<string, number>
  commentCounts?: Record<string, Record<string, number>>
}): CellContext {
  return {
    kind: o.kind,
    links: buildLinkIndex(o.links),
    lateral: new Set(o.meta.linkTypes.filter((t) => t.lateral).map((t) => t.code)),
    bizList: o.bizList,
    bizById: new Map(o.bizList.map((b) => [b.id, b])),
    users: o.users ?? new Map(),
    systems: o.systems ?? new Map(),
    attachmentCounts: o.attachmentCounts ?? {},
    commentCounts: o.commentCounts ?? {},
  }
}

/** The stored value behind a column: a field address, or null for derived columns. */
export function rawValue(col: ColumnDef, item: ItemDto): unknown {
  if (col.kind === 'link' || col.kind === 'count' || col.key === ROW_NUM || col.key === 'originLabel') return null
  return fieldValue(item, col.key)
}

export function isEmpty(v: unknown): boolean {
  return v === null || v === undefined || v === '' || (Array.isArray(v) && v.length === 0)
}

/** The other ends shown in a link column; a lateral type's one column lists both directions. */
export function linkEnds(col: ColumnDef, item: ItemDto, ctx: CellContext): ItemRef[] {
  const [, type, dir] = col.key.split(':')
  const ends = ctx.links.ends(type, dir as 'out' | 'in', item.id)
  return ctx.lateral.has(type) ? [...ends, ...ctx.links.ends(type, 'in', item.id)] : ends
}

function lookup(v: unknown, names: Map<number, string>): string {
  if (typeof v === 'number') return names.get(v) ?? `#${v}`
  return isEmpty(v) ? '' : String(v)
}

/** What a cell shows, as plain text (also what copy puts on the clipboard). */
export function cellText(col: ColumnDef, item: ItemDto, ctx: CellContext): string {
  switch (col.kind) {
    case 'link':
      return linkEnds(col, item, ctx).map((r) => r.code).join(', ')
    case 'count': {
      const n = col.key === 'count:attachments'
        ? ctx.attachmentCounts[String(item.id)]
        : Object.values(ctx.commentCounts[String(item.id)] ?? {}).reduce((a, b) => a + b, 0)
      return n ? String(n) : ''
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
      return lookup(item.ownerId, ctx.users)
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
      return typeof v === 'number' ? `#${v}` : String(v)
    default:
      return String(v)
  }
}

/** The inside of one cell: link columns as code chips, everything else as text. */
export function CellContent({ col, item, ctx }: { col: ColumnDef; item: ItemDto; ctx: CellContext }) {
  if (col.kind === 'link') {
    return (
      <>
        {linkEnds(col, item, ctx).map((r) => (
          <span key={r.id} className="chip" title={r.name ?? undefined}>{r.code}</span>
        ))}
      </>
    )
  }
  return <>{cellText(col, item, ctx)}</>
}

import type { ResolvedLink } from '../api/links'
import type { ItemLabel } from '../api/types'
import type { Meta } from '../meta'

/** A link the item can take part in: one link type, one direction, one type at the other end. */
export interface LinkOption {
  key: string
  type: string
  /** 'out': the item is the link's from end. */
  dir: 'out' | 'in'
  otherType: string
  /** The forward label going out, the reverse one coming in, with the other end's type. */
  label: string
}

/** The links valid for an item of `itemType` in either direction (/api/meta allowed pairs); a lateral type once. */
export function linkOptions(meta: Meta, itemType: string): LinkOption[] {
  const typeLabel = (code: string) => meta.itemTypes.find((t) => t.code === code)?.label ?? code
  const out: LinkOption[] = []
  const add = (type: string, dir: 'out' | 'in', otherType: string, label: string) => {
    const key = `${type}:${dir}:${otherType}`
    if (!out.some((o) => o.key === key)) out.push({ key, type, dir, otherType, label: `${label} (${typeLabel(otherType)})` })
  }
  for (const lt of meta.linkTypes) {
    for (const [from, to] of lt.pairs) {
      if (lt.lateral) {
        if (from === itemType || to === itemType) add(lt.code, 'out', from === itemType ? to : from, lt.forwardLabel)
        continue
      }
      if (from === itemType) add(lt.code, 'out', to, lt.forwardLabel)
      if (to === itemType) add(lt.code, 'in', from, lt.reverseLabel)
    }
  }
  return out
}

export type AttrKey = 'crud' | 'cardinality' | 'label' | 'note'

/** The attributes a link may carry (req.link.LinkService): CRUD only on 프로그램 → 테이블 사용, cardinality and label on ERD 관계, a 메모 on 요구사항 → 산출물. */
export function attrEditors(type: string, fromType: string, toType: string): AttrKey[] {
  if (type === 'USES' && fromType === 'PROGRAM' && toType === 'TABLE') return ['crud']
  if (type === 'ERD_REL') return ['cardinality', 'label']
  if (type === 'REQ_ITEM') return ['note']
  return []
}

/** The longest 연결 메모 (req.link.LinkService). */
export const NOTE_MAX = 500

export const CRUD = ['C', 'R', 'U', 'D'] as const
export const CARDINALITIES = ['1:1', '1:N', 'N:M'] as const

/** The full attrs map with one CRUD letter set or cleared (letters in CRUD order; none left: no crud key). */
export function withCrud(attrs: Record<string, unknown>, letter: string, on: boolean): Record<string, unknown> {
  const now = new Set(String(attrs.crud ?? '').toUpperCase().split('').filter(Boolean))
  if (on) now.add(letter)
  else now.delete(letter)
  const crud = CRUD.filter((c) => now.has(c)).join('')
  const { crud: _, ...rest } = attrs
  return crud ? { ...rest, crud } : rest
}

/** The full attrs map with one key set, or removed when blank. */
export function withAttr(attrs: Record<string, unknown>, key: string, value: string): Record<string, unknown> {
  const { [key]: _, ...rest } = attrs
  return value.trim() === '' ? rest : { ...rest, [key]: value.trim() }
}

/** One of the item's links as the item sees it. */
export interface ItemLink {
  link: ResolvedLink
  dir: 'out' | 'in'
  other: ItemLabel
  label: string
}

/** The links touching item `itemId`, in link type order, then by the other end's code. */
export function itemLinks(meta: Meta, links: readonly ResolvedLink[], itemId: number): ItemLink[] {
  const order = new Map(meta.linkTypes.map((t, i) => [t.code, i]))
  const out: ItemLink[] = []
  for (const l of links) {
    if (l.from.id !== itemId && l.to.id !== itemId) continue
    const lt = meta.linkTypes.find((t) => t.code === l.type)
    const dir = l.from.id === itemId ? 'out' : 'in'
    out.push({
      link: l, dir, other: dir === 'out' ? l.to : l.from,
      label: (dir === 'out' || lt?.lateral ? lt?.forwardLabel : lt?.reverseLabel) ?? l.type,
    })
  }
  return out.sort((a, b) => (order.get(a.link.type) ?? 99) - (order.get(b.link.type) ?? 99) || a.other.code.localeCompare(b.other.code, 'ko')
    || a.link.id - b.link.id)
}

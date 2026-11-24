import type { Meta } from '../meta'
import type { ItemHit } from './api'

/** The code of a hit: a child shows its parent's, PARENT › CODE, so equal child codes of two parents differ. */
export function hitCode(h: Pick<ItemHit, 'item' | 'parentCode'>): string {
  return h.parentCode ? `${h.parentCode} › ${h.item.code}` : h.item.code
}

export interface HitGroup {
  type: string
  label: string
  hits: ItemHit[]
}

/** Hits by type, in /api/meta order with the type's label; the order inside a group is the server's. */
export function groupHits(hits: readonly ItemHit[], meta: Meta | null): HitGroup[] {
  const order = new Map((meta?.itemTypes ?? []).map((t, i) => [t.code, i]))
  const byType = new Map<string, ItemHit[]>()
  for (const h of hits) {
    const list = byType.get(h.item.type)
    if (list) list.push(h)
    else byType.set(h.item.type, [h])
  }
  return [...byType.entries()]
    .sort((a, b) => (order.get(a[0]) ?? 99) - (order.get(b[0]) ?? 99))
    .map(([type, list]) => ({ type, label: meta?.itemTypes.find((t) => t.code === type)?.label ?? type, hits: list }))
}

export interface Piece {
  text: string
  hit: boolean
}

/** `text` cut at each occurrence of `q` (ignoring case, as plain text, no pattern), the occurrences marked. */
export function splitMatch(text: string, q: string): Piece[] {
  const needle = q.trim().toLowerCase()
  if (!needle) return [{ text, hit: false }]
  const lower = text.toLowerCase()
  // A lower-casing that changes the length would shift the positions: show the text plain.
  if (lower.length !== text.length) return [{ text, hit: false }]
  const out: Piece[] = []
  let at = 0
  for (let i = lower.indexOf(needle); i >= 0; i = lower.indexOf(needle, at)) {
    if (i > at) out.push({ text: text.slice(at, i), hit: false })
    out.push({ text: text.slice(i, i + needle.length), hit: true })
    at = i + needle.length
  }
  if (at < text.length) out.push({ text: text.slice(at), hit: false })
  return out.length ? out : [{ text, hit: false }]
}

/** `text` with the matches in bold (React elements, never HTML). */
export function Marked({ text, q }: { text: string; q: string }) {
  return <>{splitMatch(text, q).map((p, i) => (p.hit ? <mark key={i}>{p.text}</mark> : p.text))}</>
}

/** PARENT › CODE name, with the match in bold. */
export function HitLabel({ hit, q }: { hit: Pick<ItemHit, 'item' | 'parentCode'>; q: string }) {
  return (
    <>
      <span className="tcode"><Marked text={hitCode(hit)} q={q} /></span>{hit.item.name ? <> <Marked text={hit.item.name} q={q} /></> : null}
    </>
  )
}

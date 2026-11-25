import type { ItemLabel, LinkView } from './types'

/** A link as the client holds it: a LinkView with its ends' labels in place of their ids. */
export interface ResolvedLink {
  id: number
  type: string
  from: ItemLabel
  to: ItemLabel
  attrs: Record<string, unknown>
}

/** The links with their ends' labels; the server sends every end of `links` among `ends`. */
export function resolveLinks(links: readonly LinkView[], ends: readonly ItemLabel[]): ResolvedLink[] {
  const byId = new Map(ends.map((e) => [e.id, e]))
  return links.map((l) => ({ id: l.id, type: l.type, from: byId.get(l.fromId)!, to: byId.get(l.toId)!, attrs: l.attrs }))
}

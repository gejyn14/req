import type { LinkTypeMeta, Meta } from '../meta'

/**
 * The screens a user gets, for the A/B test (/api/auth/me's uiVariant): A as before; B with 소속, a short menu, and the
 * 현업 and BA 요구사항 called 요청 and 명세. The data is the same for both; nothing is renamed on the server.
 */
export type Variant = 'A' | 'B'

let current: Variant = 'A'

/** Set by the AuthProvider whenever the signed-in user changes, before any page under it reads the labels. */
export function setVariant(v: Variant | undefined | null): void {
  current = v === 'B' ? 'B' : 'A'
}

export function variant(): Variant {
  return current
}

/** B's names of the two requirement types. */
const B_TYPES: Record<string, string> = { BIZ_REQ: '요청', BA_REQ: '명세' }

/** B's link names that say those types. */
const B_LINKS: Record<string, Partial<Pick<LinkTypeMeta, 'forwardLabel' | 'reverseLabel'>>> = {
  GOAL_REQ: { forwardLabel: '요청' },
  GOAL_BA: { forwardLabel: '명세' },
  REFINES: { forwardLabel: '명세', reverseLabel: '요청' },
  IT_BA: { forwardLabel: '관련 명세' },
}

/** The type's label as the variant says it. */
export function typeLabel(code: string, label: string, v: Variant = current): string {
  return v === 'B' ? B_TYPES[code] ?? label : label
}

/** The meta with B's labels; A's as it came. */
export function relabel(meta: Meta, v: Variant): Meta {
  if (v === 'A') return meta
  return {
    ...meta,
    itemTypes: meta.itemTypes.map((t) => (B_TYPES[t.code] ? { ...t, label: B_TYPES[t.code] } : t)),
    linkTypes: meta.linkTypes.map((l) => (B_LINKS[l.code] ? { ...l, ...B_LINKS[l.code] } : l)),
  }
}

/** The types a requirement may be written under (its 소속). */
export const OWNER_TYPES = ['SCREEN', 'RULE'] as const

/** The types that may have a 소속: 요청 and 명세. */
export const OWNED_TYPES = ['BIZ_REQ', 'BA_REQ'] as const

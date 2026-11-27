import type { ItemRef } from '../api/types'

/** The items opened in this tab, the newest first: a few, for 추천 to lead with the one seen just before. */
const KEY = 'req.seen'
const KEEP = 5

function read(): ItemRef[] {
  try {
    const v: unknown = JSON.parse(sessionStorage.getItem(KEY) ?? '[]')
    return Array.isArray(v) ? (v as ItemRef[]) : []
  } catch {
    return []
  }
}

/** The item is open now. */
export function rememberSeen(item: ItemRef) {
  const ref: ItemRef = { id: item.id, type: item.type, code: item.code, name: item.name, origin: item.origin, status: item.status, bizId: item.bizId }
  try {
    sessionStorage.setItem(KEY, JSON.stringify([ref, ...read().filter((x) => x.id !== item.id)].slice(0, KEEP)))
  } catch {
    // no storage: 추천 goes without it
  }
}

/** The item opened just before this one, if any. */
export function seenBefore(itemId: number): ItemRef | null {
  return read().find((x) => x.id !== itemId) ?? null
}

/**
 * Where a 추적표 list was left, per list and filter (a key the page makes): its scroll offset, the items chosen and the
 * groups open. Module memory, so leaving for an item and coming back (the page mounts again) finds them, and a reload
 * starts afresh.
 */
export interface Kept {
  top: number
  selected: readonly number[]
  open: readonly number[]
}

const kept = new Map<string, Kept>()
const NONE: Kept = { top: 0, selected: [], open: [] }

export function recall(key: string): Kept {
  return kept.get(key) ?? NONE
}

export function keep(key: string, change: Partial<Kept>): void {
  kept.set(key, { ...recall(key), ...change })
}

/** For tests. */
export function forgetAll(): void {
  kept.clear()
}

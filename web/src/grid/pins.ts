import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { ItemDto } from '../api/types'
import type { GridStore } from './actions'

/**
 * Rows held where the user saw them, by id, each with the row shown before it (null: first): rows this client created
 * (행 추가, a paste past the end), and the active row and rows edited here once a filter or sort would take them away
 * (see holdRows). A filtered or sorted view would hide such a row or sort it away from the cursor, so the next
 * keystroke would land in another row; pinned, it stays where it was (see RowsContext.pinned) until the user changes
 * the view.
 */
export type Pins = ReadonlyMap<number, number | null>

export const NO_PINS: Pins = new Map()

export interface CreatedRow {
  id: number
  afterId: number | null
}

export function addPins(pins: Pins, created: readonly CreatedRow[]): Pins {
  const next = new Map(pins)
  for (const c of created) next.set(c.id, c.afterId)
  return next
}

const NONE: ReadonlySet<number> = new Set()

/**
 * The pins after creates were answered, in one pass however many: each id and afterId that `realIdOf` knows becomes the
 * real one; a `refused` row goes, and rows created after it take its own anchor. The same map when nothing changed.
 */
export function remapPins(pins: Pins, realIdOf: (id: number) => number | null, refused: ReadonlySet<number> = NONE): Pins {
  const answered = (id: number | null) => id !== null && id < 0 && (refused.has(id) || realIdOf(id) !== null)
  let any = false
  for (const [id, after] of pins) {
    if (answered(id) || answered(after)) {
      any = true
      break
    }
  }
  if (!any) return pins
  const follow = (id: number) => (id < 0 ? realIdOf(id) ?? id : id)
  const anchors = new Map<number, number | null>() // a refused row's anchor, through refused rows before it
  const anchorOf = (after: number | null): number | null => {
    if (after === null || !refused.has(after)) return after === null ? null : follow(after)
    let a = anchors.get(after)
    if (a === undefined) {
      a = anchorOf(pins.get(after) ?? null)
      anchors.set(after, a)
    }
    return a
  }
  const next = new Map<number, number | null>()
  for (const [id, after] of pins) if (!refused.has(id)) next.set(follow(id), anchorOf(after))
  return next
}

const sameKey = (a: readonly unknown[], b: readonly unknown[]) => a.length === b.length && a.every((x, i) => x === b[i])

/**
 * The pins that keep `watched` rows (the active one, those edited here) where they were in `prev`, the item rows last
 * shown, now that the same view gives `next`; null when nothing has to change.
 *
 * - A live watched row has gone when it is not in `next` (a filter drops it), or, in a view that `reorders` (sorted or
 *   grouped), when the nearest row before it that both lists show and the nearest one after it both changed (the sort
 *   moved it; a neighbour leaving or arriving does not). It is pinned right after the nearest row before it in `prev`
 *   that is still shown where it was.
 * - A pin whose row was deleted goes. A pin whose row before it was deleted, left the view or moved away follows that
 *   row's own pin, or else the nearest row before that one still shown where it was: never the end of the list.
 * - A deleted watched row is let go: nothing stands in for it.
 */
export function holdRows(
  prev: readonly number[], next: readonly number[], watched: Iterable<number>, live: (id: number) => boolean, pins: Pins, reorders: boolean,
): Pins | null {
  const prevPos = new Map<number, number>()
  prev.forEach((id, i) => prevPos.set(id, i))
  const nextPos = new Map<number, number>()
  next.forEach((id, i) => nextPos.set(id, i))
  const near = (list: readonly number[], other: ReadonlyMap<number, number>, i: number, step: 1 | -1): number | null => {
    for (let k = i + step; k >= 0 && k < list.length; k += step) if (other.has(list[k])) return list[k]
    return null
  }
  const moved = (id: number): boolean => {
    if (!reorders) return false
    const i = prevPos.get(id)
    const j = nextPos.get(id)
    if (i === undefined || j === undefined) return false
    return near(prev, nextPos, i, -1) !== near(next, prevPos, j, -1) && near(prev, nextPos, i, 1) !== near(next, prevPos, j, 1)
  }

  const toHold = new Set<number>()
  for (const id of watched) {
    if (pins.has(id) || toHold.has(id) || !prevPos.has(id) || !live(id)) continue
    if (!nextPos.has(id) || moved(id)) toHold.add(id)
  }
  const inPlace = (id: number): boolean =>
    live(id) && (pins.has(id) || toHold.has(id) || (nextPos.has(id) && !moved(id)))
  /** The nearest row before `id` in `prev` still shown where it was (null: none); undefined when `prev` lacks `id`. */
  const before = (id: number): number | null | undefined => {
    const i = prevPos.get(id)
    if (i === undefined) return undefined
    for (let k = i - 1; k >= 0; k--) if (inPlace(prev[k])) return prev[k]
    return null
  }
  const anchor = (after: number | null): number | null | undefined => {
    for (let hops = 0; after !== null && hops <= pins.size; hops++) {
      if (inPlace(after)) return after
      if (!pins.has(after)) return before(after)
      after = pins.get(after)!
    }
    return after === null ? null : undefined
  }

  let changed = toHold.size > 0
  const out = new Map<number, number | null>()
  for (const [id, after] of pins) {
    if (!live(id)) {
      changed = true
      continue
    }
    const a = anchor(after)
    const to = a === undefined ? after : a
    if (to !== after) changed = true
    out.set(id, to)
  }
  if (toHold.size) {
    for (const id of prev) {
      if (!toHold.has(id)) continue
      out.set(id, before(id) ?? null)
    }
  }
  return changed ? out : null
}

/** What {@link usePins}' `hold` needs besides the rows. */
export interface HoldContext {
  /** The active row (the grid's cursor), if any. */
  active: number | null
  /** Rows with this client's edits pending: remembered as edited until the view changes. */
  editing: Iterable<number>
  /** Whether the list still has the row (false: deleted). */
  live: (id: number) => boolean
  /** The view is sorted or grouped. */
  reorders: boolean
}

/** At most this many pin updates while one set of rows waits to be shown (they settle in one or two). */
const MAX_HOLDS_PER_COMMIT = 3

/**
 * The pins of a list for the view identified by `viewKey` (its sort, filters and group, the 업무…, by identity):
 * another key starts over with none. `pin` adds the rows a grid created. `hold`, called while rendering with the item
 * rows computed under `pins`, keeps the active row and the rows edited here where they were shown (holdRows): when it
 * has to, it sets new pins during the render, so the rows without them are never shown.
 */
export function usePins(store: Pick<GridStore, 'onTempMapped' | 'realIdOf'> | null, viewKey: readonly unknown[]): {
  pins: Pins
  pin: (created: readonly CreatedRow[]) => void
  hold: (rows: readonly ItemDto[], c: HoldContext) => void
} {
  const [state, setState] = useState<{ key: readonly unknown[]; pins: Pins }>({ key: viewKey, pins: NO_PINS })
  let cur = state
  const keyChanged = !sameKey(state.key, viewKey)
  if (keyChanged) {
    cur = { key: viewKey, pins: NO_PINS } // a changed view lets its pins go (and never brings them back)
    setState(cur)
  }
  const keyRef = useRef(viewKey)
  keyRef.current = viewKey

  // An ack maps its temps one by one: the first queues one update, which then remaps them all in one pass.
  const refused = useRef(new Set<number>())
  const queued = useRef(false)
  useEffect(() => store?.onTempMapped((temp, real) => {
    if (real === null) refused.current.add(temp)
    if (queued.current) return
    queued.current = true
    setState((s) => {
      queued.current = false
      return { ...s, pins: remapPins(s.pins, (id) => store.realIdOf(id), refused.current) }
    })
  }), [store])

  const pin = useCallback((created: readonly CreatedRow[]) => {
    if (!created.length) return
    setState((s) => {
      const key = keyRef.current
      return { key, pins: addPins(sameKey(s.key, key) ? s.pins : NO_PINS, created) }
    })
  }, [])

  // An ack whose rows render before its onTempMapped update: follow it now, or the row would drop out for a render.
  const pins = store && cur.pins.size ? remapPins(cur.pins, (id) => store.realIdOf(id)) : cur.pins

  /** The rows last shown, under which view key; what `hold` compares the new rows with. */
  const shown = useRef<{ key: readonly unknown[]; rows: readonly ItemDto[] } | null>(null)
  const pendingShown = useRef<{ key: readonly unknown[]; rows: readonly ItemDto[] } | null>(null)
  const holds = useRef(0)
  const edited = useRef<{ key: readonly unknown[]; ids: Set<number> }>({ key: viewKey, ids: new Set() })
  useLayoutEffect(() => {
    if (pendingShown.current) shown.current = pendingShown.current
    holds.current = 0
  })

  const hold = (rows: readonly ItemDto[], c: HoldContext) => {
    if (!sameKey(edited.current.key, viewKey)) edited.current = { key: viewKey, ids: new Set() }
    const ids = edited.current.ids
    for (const id of c.editing) ids.add(id)
    pendingShown.current = { key: viewKey, rows }
    const last = shown.current
    if (keyChanged || !last || !sameKey(last.key, viewKey) || last.rows === rows) return
    if (holds.current >= MAX_HOLDS_PER_COMMIT) return
    const prev = last.rows
    let same = prev.length === rows.length
    for (let i = 0; same && i < rows.length; i++) same = prev[i].id === rows[i].id
    if (same) return // nothing moved, nothing left
    const real = (id: number) => (id < 0 ? store?.realIdOf(id) ?? id : id)
    const watched = new Set<number>()
    if (c.active !== null) watched.add(real(c.active))
    for (const id of ids) watched.add(real(id))
    const next = holdRows(prev.map((r) => real(r.id)), rows.map((r) => r.id), watched, c.live, pins, c.reorders)
    if (!next) return
    holds.current++
    setState({ key: viewKey, pins: next })
  }
  return { pins, pin, hold }
}

import { useCallback, useEffect, useRef, useState } from 'react'
import type { GridStore } from './actions'

/**
 * Rows this client created (행 추가, a paste past the end), by id, each with the row it was created after (null: first).
 * A filtered or sorted view would hide a new row or sort it away from the cursor, so the next keystroke would land in
 * another row; pinned, it stays where it was added (see RowsContext.pinned) until the user changes the view.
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
 * The pins of a list for the view identified by `viewKey` (its sort, filters and group, the saved view, the 업무…, by
 * identity): another key starts over with none. `pin` adds the rows a grid created.
 */
export function usePins(store: Pick<GridStore, 'onTempMapped' | 'realIdOf'> | null, viewKey: readonly unknown[]): {
  pins: Pins
  pin: (created: readonly CreatedRow[]) => void
} {
  const [state, setState] = useState<{ key: readonly unknown[]; pins: Pins }>({ key: viewKey, pins: NO_PINS })
  let cur = state
  if (!sameKey(state.key, viewKey)) {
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
  return { pins, pin }
}

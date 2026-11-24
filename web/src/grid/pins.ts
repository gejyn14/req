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

/** A create answered: its temp id becomes `real` everywhere, or (null: refused) it goes and rows after it take its place. */
export function remapPin(pins: Pins, temp: number, real: number | null): Pins {
  if (!pins.has(temp) && ![...pins.values()].includes(temp)) return pins
  const anchor = pins.get(temp) ?? null
  const next = new Map<number, number | null>()
  for (const [id, after] of pins) {
    if (id === temp) {
      if (real !== null) next.set(real, after)
      continue
    }
    next.set(id, after === temp ? (real ?? anchor) : after)
  }
  return next
}

/** The pins with the temp ids already acked followed to their real ids; the same map when there are none. */
export function resolvePins(pins: Pins, realIdOf: (id: number) => number | null): Pins {
  let next: Pins = pins
  for (const id of [...pins.keys(), ...pins.values()]) {
    if (id === null || id >= 0) continue
    const real = realIdOf(id)
    if (real !== null) next = remapPin(next, id, real)
  }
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

  useEffect(() => store?.onTempMapped((temp, real) => setState((s) => ({ ...s, pins: remapPin(s.pins, temp, real) }))), [store])

  const pin = useCallback((created: readonly CreatedRow[]) => {
    if (!created.length) return
    setState((s) => {
      const key = keyRef.current
      return { key, pins: addPins(sameKey(s.key, key) ? s.pins : NO_PINS, created) }
    })
  }, [])

  // An ack whose rows render before its onTempMapped update: follow it now, or the row would drop out for a render.
  const pins = store && cur.pins.size ? resolvePins(cur.pins, (id) => store.realIdOf(id)) : cur.pins
  return { pins, pin }
}

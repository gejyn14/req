import { useEffect, useState } from 'react'
import { homeApi } from './api'

/** How long a drawer's item stays open before it counts as seen: stepping through rows records only where the user stops. */
export const SEEN_AFTER_MS = 1500

/**
 * An item opened puts it first under the user's 최근 본 항목: at once when it was opened directly (its page: a link, the
 * search, the bell), after {@link SEEN_AFTER_MS} in a drawer (`dwell`). Also whether it is 고정 (null until known); the
 * toggle shows its new state at once and goes back if the server refuses.
 */
export function useSeenAndPinned(itemId: number, dwell: boolean): [boolean | null, () => void] {
  const [pinned, setPinned] = useState<boolean | null>(null)
  useEffect(() => {
    let live = true
    setPinned(null)
    const show = (r: { pinned: boolean }) => live && setPinned(r.pinned)
    if (!dwell) {
      homeApi.seen(itemId).then(show, () => {})
      return () => {
        live = false
      }
    }
    homeApi.pinned(itemId).then(show, () => {})
    const t = setTimeout(() => homeApi.seen(itemId).catch(() => {}), SEEN_AFTER_MS)
    return () => {
      live = false
      clearTimeout(t)
    }
  }, [itemId, dwell])
  const toggle = () => {
    if (pinned === null) return
    const on = !pinned
    setPinned(on)
    homeApi.pin(itemId, on).then((r) => setPinned(r.pinned), () => setPinned(!on))
  }
  return [pinned, toggle]
}

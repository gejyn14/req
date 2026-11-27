import { platform } from '../platform'

/** How {@link reloadGate} reloads: one reload at most this often. */
export const RELOAD_GAP_MS = 2000
/** How long a push waits for the rest of its burst: one drain of the server's lanes tells a user in a few pushes. */
export const SETTLE_MS = 300

export interface ReloadGate {
  /** Something changed: reload when the gap since the last one is over, and the page is in view. */
  push(): void
  /** The page came into view: reload now, or when the gap since the last one is over. */
  visible(): void
  stop(): void
}

/**
 * The home's reloads for one tab: a burst of pushes gives one reload, {@link SETTLE_MS} after its first push, so 내 할 일
 * says what the bell says (D1); then one at most every {@link RELOAD_GAP_MS}, and none while the page is hidden; it
 * reloads when the page shows again. 400–500 users pushing at once would otherwise read the home once per push per
 * open tab.
 */
export function reloadGate(run: () => void, opts: { hidden?: () => boolean } = {}): ReloadGate {
  const hidden = opts.hidden ?? (() => platform.pageHidden())
  let last = -Infinity
  let timer: ReturnType<typeof setTimeout> | null = null
  let stopped = false
  const fire = () => {
    timer = null
    if (stopped || hidden()) return // visible() reloads when the page shows again
    last = Date.now()
    run()
  }
  const at = (delay: number) => {
    if (timer === null && !stopped) timer = setTimeout(fire, delay)
  }
  return {
    push() {
      if (!hidden()) at(Math.max(SETTLE_MS, last + RELOAD_GAP_MS - Date.now()))
    },
    visible() {
      if (stopped || timer !== null) return
      const wait = last + RELOAD_GAP_MS - Date.now()
      if (wait > 0) at(wait)
      else fire()
    },
    stop() {
      stopped = true
      if (timer !== null) clearTimeout(timer)
      timer = null
    },
  }
}

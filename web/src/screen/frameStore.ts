/**
 * What a screen's HTML keeps in localStorage. Its frame has no origin, where the browser refuses storage, so the frame's
 * script (screen-frame.js) keeps it for the page and sends it here. req keeps it per screen in its own storage and opens
 * the frame with it again through the frame's name, which that script reads before the page's scripts run. Like a
 * browser's storage, it stays in this browser.
 */
const PREFIX = 'screen-store:'
const NAME = 'req-store:'
/** One screen's storage, in characters: the frame's script refuses more, as a full browser storage would. */
export const SCREEN_LIMIT = 1_000_000
/** All screens together, so req's own storage keeps its room: the screen saved longest ago goes first. */
export const TOTAL_LIMIT = 3_000_000

const strings = (v: unknown): v is Record<string, string> =>
  !!v && typeof v === 'object' && !Array.isArray(v) && Object.values(v).every((s) => typeof s === 'string')

// Kept as "<saved at> <json>", so making room reads each screen's time without parsing its data.
function read(raw: string | null): { t: number; json: string } | null {
  const at = raw?.indexOf(' ') ?? -1
  if (!raw || at < 1) return null
  const t = Number(raw.slice(0, at))
  return Number.isFinite(t) ? { t, json: raw.slice(at + 1) } : null
}

/** The name the screen's frame opens with: its storage, or '' when it has none. */
export function frameName(itemId: number): string {
  try {
    const kept = read(localStorage.getItem(PREFIX + itemId))
    return kept ? NAME + JSON.stringify({ l: JSON.parse(kept.json) }) : ''
  } catch {
    return ''
  }
}

/** Keeps what the frame sent, when it is a storage: an object of strings within the limit. */
export function keepFrameStore(itemId: number, data: unknown): void {
  if (typeof data !== 'string' || data.length > SCREEN_LIMIT * 2) return
  let l: unknown
  try {
    l = JSON.parse(data)
  } catch {
    return
  }
  if (!strings(l)) return
  const key = PREFIX + itemId
  const value = `${Date.now()} ${JSON.stringify(l)}`
  try {
    makeRoom(key, value.length)
    localStorage.setItem(key, value)
  } catch {
    // Storage full or turned off: the page keeps what it has while it stays open.
  }
}

function makeRoom(key: string, need: number) {
  const others: { key: string; t: number; size: number }[] = []
  for (let i = 0; i < localStorage.length; i++) {
    const k = localStorage.key(i)
    if (!k || !k.startsWith(PREFIX) || k === key) continue
    const raw = localStorage.getItem(k) ?? ''
    others.push({ key: k, t: read(raw)?.t ?? 0, size: raw.length })
  }
  let total = need + others.reduce((n, o) => n + o.size, 0)
  for (const o of others.sort((a, b) => a.t - b.t)) {
    if (total <= TOTAL_LIMIT) break
    localStorage.removeItem(o.key)
    total -= o.size
  }
}

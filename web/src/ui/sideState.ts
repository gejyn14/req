import { useSyncExternalStore } from 'react'

/**
 * The left menu's place, shared by the top bar's button and the menu: whether it is tucked away (Notion's 사이드바
 * 접기) and how wide it was dragged. Both are kept per browser.
 */
export const SIDE_MIN = 200
export const SIDE_MAX = 400
export const SIDE_DEFAULT = 240

const FOLDED_KEY = 'req.sideFolded'
const WIDTH_KEY = 'req.sideWidth'

export interface Side {
  folded: boolean
  width: number
  /** Tucked away but shown over the page while the pointer is on the left edge, the button or the menu. */
  peek: boolean
}

const read = (key: string): string | null => {
  try {
    return localStorage.getItem(key)
  } catch {
    return null
  }
}
const keep = (key: string, value: string) => {
  try {
    localStorage.setItem(key, value)
  } catch {
    // A browser that keeps nothing still has the menu this way for this visit.
  }
}

export const clampWidth = (w: number) => Math.round(Math.min(SIDE_MAX, Math.max(SIDE_MIN, w)))

const load = (): Side => {
  const w = Number(read(WIDTH_KEY))
  return { folded: read(FOLDED_KEY) === '1', width: Number.isFinite(w) && w > 0 ? clampWidth(w) : SIDE_DEFAULT, peek: false }
}

let side: Side = load()
const listeners = new Set<() => void>()

function set(next: Side) {
  side = next
  listeners.forEach((l) => l())
}

export function toggleSide() {
  keep(FOLDED_KEY, side.folded ? '0' : '1')
  set({ ...side, folded: !side.folded, peek: false })
}

let hide: ReturnType<typeof setTimeout> | undefined

/** Shows the tucked-away menu at once, or hides it a moment after the pointer leaves, so it can cross a gap. */
export function peekSide(on: boolean) {
  clearTimeout(hide)
  if (on) {
    if (side.folded && !side.peek) set({ ...side, peek: true })
    return
  }
  hide = setTimeout(() => {
    if (side.peek) set({ ...side, peek: false })
  }, 300)
}

export function setSideWidth(width: number) {
  const w = clampWidth(width)
  if (w === side.width) return
  keep(WIDTH_KEY, String(w))
  set({ ...side, width: w })
}

// The desktop app's strip has the menu button beside the window buttons (desktop/src-tauri/src/main.rs "side").
window.addEventListener('req:toggle-side', () => toggleSide())

/** Reads the stored place again, for a test that changed localStorage. */
export function reloadSide() {
  set(load())
}

export function useSide(): Side {
  return useSyncExternalStore((l) => {
    listeners.add(l)
    return () => listeners.delete(l)
  }, () => side)
}

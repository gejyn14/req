import { platform } from './platform'

export type KeyAction =
  | 'undo' | 'redo' | 'fillDown'
  | 'copy' | 'paste' | 'selectAll'
  | 'openDetail' | 'openDetailWindow'
  | 'insertRow' | 'deleteRow' | 'toFirstRow' | 'toLastRow' | 'toFirstCell' | 'toLastCell'
  | 'search' | 'searchTrace' | 'comment' | 'commentSubmit' | 'commentCancel' | 'editCell' | 'clearCells'
  | 'find' | 'replace' | 'findNext' | 'findPrevious' | 'columnMenu'
  | 'dialogSubmit' | 'dialogClose' | 'closePanel' | 'closeViewer' | 'drawerStep' | 'drawerStepLarge' | 'drawerReset'
  | 'nudge' | 'nudgeFine' | 'fitView' | 'removeBoxes' | 'openLine' | 'removeLine'
  | 'bringForward' | 'sendBackward' | 'bringToFront' | 'sendToBack'
  | 'alignLeft' | 'alignRight' | 'alignTop' | 'alignBottom'

/** Every keyboard shortcut of the app. `Mod` is Ctrl on Windows/Linux and Meta on macOS. */
export const keymap: Record<KeyAction, string | string[]> = {
  undo: 'Mod+Z',
  redo: ['Mod+Y', 'Mod+Shift+Z'],
  fillDown: 'Mod+D',
  copy: 'Mod+C',
  paste: 'Mod+V',
  selectAll: 'Mod+A',
  openDetail: 'Mod+Enter',
  openDetailWindow: 'Mod+Shift+Enter',
  insertRow: 'Mod+Shift+=',
  deleteRow: 'Mod+-',
  /** In a list: the first or last row of the column, or the first or last cell; with Shift, selecting what lies between. */
  toFirstRow: ['Mod+ArrowUp', 'Mod+Shift+ArrowUp'],
  toLastRow: ['Mod+ArrowDown', 'Mod+Shift+ArrowDown'],
  toFirstCell: ['Mod+Home', 'Mod+Shift+Home'],
  toLastCell: ['Mod+End', 'Mod+Shift+End'],
  /** Focuses the search box of the top bar. */
  search: 'Mod+K',
  /** In the search box: 연결 보기 of the highlighted hit (Enter alone opens it). */
  searchTrace: 'Shift+Enter',
  /**
   * A comment thread on the active cell (on the row from the row number), in the detail drawer's 댓글 tab; in a
   * document, on the selected words.
   */
  comment: 'Shift+F2',
  /** In a comment composer: send, and close it (Enter alone is a line break; @-picker keys come first). */
  commentSubmit: 'Mod+Enter',
  commentCancel: 'Escape',
  editCell: ['Enter', 'F2'],
  clearCells: ['Delete', 'Backspace'],
  /** 찾기·바꾸기 over the grid; Mod+Shift+H where the system takes Mod+H (Cmd+H hides the app on macOS). */
  find: 'Mod+F',
  replace: ['Mod+H', 'Mod+Shift+H'],
  /** In the find bar. */
  findNext: 'Enter',
  findPrevious: 'Shift+Enter',
  /** The active column's menu (sort, filter, group, hide, freeze, 열 추가). */
  columnMenu: 'Alt+ArrowDown',
  /** In a dialog: does what its main button does, from any field (Enter alone does it from a one-line field). */
  dialogSubmit: 'Mod+Enter',
  /** Closes a dialog or a menu and puts the focus back where it was. */
  dialogClose: 'Escape',
  /** Closes the detail drawer, from anywhere inside it but its nested grid. */
  closePanel: 'Escape',
  /** Closes an attachment image shown full size (before the drawer's Esc). */
  closeViewer: 'Escape',
  /** On the drawer's left edge: ← widens the drawer 16 px, → narrows it; with Shift, 64 px; Home, its default width. */
  drawerStep: ['ArrowLeft', 'ArrowRight'],
  drawerStepLarge: ['Shift+ArrowLeft', 'Shift+ArrowRight'],
  drawerReset: 'Home',
  /** On a diagram: moves the chosen boxes 10 points, or 1 with Shift. */
  nudge: ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'],
  nudgeFine: ['Shift+ArrowLeft', 'Shift+ArrowRight', 'Shift+ArrowUp', 'Shift+ArrowDown'],
  /** On a diagram: every box in view. */
  fitView: 'F',
  /** On a diagram: takes the chosen boxes off it; the items stay in their list. */
  removeBoxes: ['Delete', 'Backspace'],
  /** On an ERD: the chosen 관계's 차수 and name. */
  openLine: 'Enter',
  /** On an ERD: deletes the chosen 관계, after asking; it is the lists' link. */
  removeLine: ['Delete', 'Backspace'],
  /** On a 화면 drawing: the chosen elements one step over or under the next, or over or under everything. */
  bringForward: 'Mod+]',
  sendBackward: 'Mod+[',
  bringToFront: 'Mod+Shift+]',
  sendToBack: 'Mod+Shift+[',
  /** On a 화면 drawing: the chosen elements lined up on the edge of what they span. */
  alignLeft: 'Alt+Shift+ArrowLeft',
  alignRight: 'Alt+Shift+ArrowRight',
  alignTop: 'Alt+Shift+ArrowUp',
  alignBottom: 'Alt+Shift+ArrowDown',
}

/** What Shift turns these keys into on most layouts: under Shift the two are interchangeable. */
const SHIFTED: Record<string, string> = { '=': '+', ']': '}', '[': '{' }

function sameKey(eventKey: string, bindingKey: string, shift: boolean): boolean {
  if (eventKey.toLowerCase() === bindingKey.toLowerCase()) return true
  return shift && SHIFTED[bindingKey] === eventKey
}

/** A binding's modifiers and key: `Mod+Shift+=` is Mod and Shift, then `=`. */
function parse(binding: string): { mods: string[]; key: string } {
  const parts = binding.split('+')
  return binding.endsWith('+') ? { mods: parts.slice(0, -2), key: '+' } : { mods: parts.slice(0, -1), key: parts[parts.length - 1] }
}

function matchesOne(e: KeyboardEvent, binding: string): boolean {
  const { key, mods: list } = parse(binding)
  const mods = new Set(list)
  const mac = platform.isMac()
  const wantMod = mods.has('Mod')
  const wantShift = mods.has('Shift')
  if (e.shiftKey !== wantShift || e.altKey !== mods.has('Alt')) return false
  if ((mac ? e.metaKey : e.ctrlKey) !== wantMod) return false
  if (wantMod && (mac ? e.ctrlKey : e.metaKey)) return false
  if (!wantMod && (e.ctrlKey || e.metaKey)) return false
  return sameKey(e.key, key, wantShift)
}

const MAC_MODS: Record<string, string> = { Mod: '⌘', Shift: '⇧', Alt: '⌥' }
const KEY_NAMES: Record<string, string> = { ArrowDown: '↓', ArrowUp: '↑', ArrowLeft: '←', ArrowRight: '→', Escape: 'Esc' }

/** A binding as the keys to press on this platform: `Ctrl+Shift+Z`, or `⌘⇧Z` on a Mac. */
export function keyLabel(binding: string, mac = platform.isMac()): string {
  const { key, mods } = parse(binding)
  const name = KEY_NAMES[key] ?? key
  if (mac) return mods.map((m) => MAC_MODS[m] ?? m).join('') + name
  return [...mods.map((m) => (m === 'Mod' ? 'Ctrl' : m)), name].join('+')
}

export function matches(e: KeyboardEvent, binding: string | string[]): boolean {
  return (Array.isArray(binding) ? binding : [binding]).some((b) => matchesOne(e, b))
}

/**
 * A key the IME owns: during a composition (Safari and WKWebView report `isComposing` false on the Enter that commits
 * Hangul, but keyCode 229). Handlers of Enter, Escape and the arrows return early on it.
 */
export function isImeKey(e: { nativeEvent: { isComposing: boolean }; keyCode: number }): boolean {
  return e.nativeEvent.isComposing || e.keyCode === 229
}

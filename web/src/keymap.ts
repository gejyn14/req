export type KeyAction =
  | 'undo' | 'redo' | 'fillDown'
  | 'copy' | 'paste' | 'selectAll'
  | 'openDetail' | 'openDetailWindow'
  | 'insertRow' | 'deleteRow'
  | 'search' | 'comment' | 'editCell' | 'clearCells'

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
  search: 'Mod+K',
  comment: 'Shift+F2',
  editCell: ['Enter', 'F2'],
  clearCells: ['Delete', 'Backspace'],
}

function isMac(): boolean {
  return /Mac|iPhone|iPad/.test(navigator.platform)
}

// Shift+= produces '+' on most layouts, so the two are interchangeable under Shift.
function sameKey(eventKey: string, bindingKey: string, shift: boolean): boolean {
  if (eventKey.toLowerCase() === bindingKey.toLowerCase()) return true
  return shift && bindingKey === '=' && eventKey === '+'
}

function matchesOne(e: KeyboardEvent, binding: string): boolean {
  const parts = binding.split('+')
  const key = binding.endsWith('+') ? '+' : parts[parts.length - 1]
  const mods = new Set(binding.endsWith('+') ? parts.slice(0, -2) : parts.slice(0, -1))
  const mac = isMac()
  const wantMod = mods.has('Mod')
  const wantShift = mods.has('Shift')
  if (e.shiftKey !== wantShift || e.altKey !== mods.has('Alt')) return false
  if ((mac ? e.metaKey : e.ctrlKey) !== wantMod) return false
  if (wantMod && (mac ? e.ctrlKey : e.metaKey)) return false
  if (!wantMod && (e.ctrlKey || e.metaKey)) return false
  return sameKey(e.key, key, wantShift)
}

export function matches(e: KeyboardEvent, binding: string | string[]): boolean {
  return (Array.isArray(binding) ? binding : [binding]).some((b) => matchesOne(e, b))
}

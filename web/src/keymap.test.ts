import { afterEach, describe, expect, it, vi } from 'vitest'
import { keyLabel, keymap, matches } from './keymap'

function setPlatform(p: string) {
  vi.spyOn(navigator, 'platform', 'get').mockReturnValue(p)
}
function kd(init: KeyboardEventInit) {
  return new KeyboardEvent('keydown', init)
}

describe('keymap', () => {
  afterEach(() => vi.restoreAllMocks())

  it('Mod+D matches ctrl on windows', () => {
    setPlatform('Win32')
    expect(matches(kd({ key: 'd', ctrlKey: true }), keymap.fillDown)).toBe(true)
    expect(matches(kd({ key: 'd', metaKey: true }), keymap.fillDown)).toBe(false)
  })

  it('Mod+D matches meta on mac', () => {
    setPlatform('MacIntel')
    expect(matches(kd({ key: 'd', metaKey: true }), keymap.fillDown)).toBe(true)
    expect(matches(kd({ key: 'd', ctrlKey: true }), keymap.fillDown)).toBe(false)
  })

  it('a binding reads as the keys to press: Ctrl on Windows, the Mac symbols on a Mac', () => {
    setPlatform('Win32')
    expect(keyLabel('Mod+Shift+Z')).toBe('Ctrl+Shift+Z')
    expect(keyLabel('Alt+ArrowDown')).toBe('Alt+↓')
    expect(keyLabel('Escape')).toBe('Esc')
    expect(keyLabel('Mod+-')).toBe('Ctrl+-')
    setPlatform('MacIntel')
    expect(keyLabel('Mod+Shift+Z')).toBe('⌘⇧Z')
    expect(keyLabel('Alt+ArrowDown')).toBe('⌥↓')
    expect(keyLabel('Mod+Enter')).toBe('⌘Enter')
    expect(keyLabel('Shift+F2')).toBe('⇧F2')
  })

  it('redo accepts either binding', () => {
    setPlatform('Win32')
    expect(matches(kd({ key: 'y', ctrlKey: true }), keymap.redo)).toBe(true)
    expect(matches(kd({ key: 'Z', ctrlKey: true, shiftKey: true }), keymap.redo)).toBe(true)
  })

  it('Shift+F2 does not match F2 alone', () => {
    expect(matches(kd({ key: 'F2' }), keymap.comment)).toBe(false)
    expect(matches(kd({ key: 'F2', shiftKey: true }), keymap.comment)).toBe(true)
  })

  it('a comment is sent with Mod+Enter, never with Enter alone', () => {
    setPlatform('Win32')
    expect(matches(kd({ key: 'Enter', ctrlKey: true }), keymap.commentSubmit)).toBe(true)
    expect(matches(kd({ key: 'Enter' }), keymap.commentSubmit)).toBe(false)
    expect(matches(kd({ key: 'Escape' }), keymap.commentCancel)).toBe(true)
  })

  it('undo does not match when shift is also held', () => {
    setPlatform('Win32')
    expect(matches(kd({ key: 'z', ctrlKey: true }), keymap.undo)).toBe(true)
    expect(matches(kd({ key: 'z', ctrlKey: true, shiftKey: true }), keymap.undo)).toBe(false)
  })

  it('insertRow and deleteRow match Excel bindings', () => {
    setPlatform('Win32')
    expect(matches(kd({ key: '+', ctrlKey: true, shiftKey: true }), keymap.insertRow)).toBe(true)
    expect(matches(kd({ key: '=', ctrlKey: true, shiftKey: true }), keymap.insertRow)).toBe(true)
    expect(matches(kd({ key: '-', ctrlKey: true }), keymap.deleteRow)).toBe(true)
  })

  it('editCell accepts Enter or F2', () => {
    expect(matches(kd({ key: 'Enter' }), keymap.editCell)).toBe(true)
    expect(matches(kd({ key: 'F2' }), keymap.editCell)).toBe(true)
  })

  it('find is Mod+F and replace Mod+H or Mod+Shift+H', () => {
    setPlatform('Win32')
    expect(matches(kd({ key: 'f', ctrlKey: true }), keymap.find)).toBe(true)
    expect(matches(kd({ key: 'h', ctrlKey: true }), keymap.replace)).toBe(true)
    expect(matches(kd({ key: 'H', ctrlKey: true, shiftKey: true }), keymap.replace)).toBe(true)
    expect(matches(kd({ key: 'h', ctrlKey: true }), keymap.find)).toBe(false)
    expect(matches(kd({ key: 'Enter', shiftKey: true }), keymap.findNext)).toBe(false)
    expect(matches(kd({ key: 'Enter', shiftKey: true }), keymap.findPrevious)).toBe(true)
  })

  it('search is Mod+K, and Shift+Enter in its box shows the hit\'s 연결', () => {
    setPlatform('Win32')
    expect(matches(kd({ key: 'k', ctrlKey: true }), keymap.search)).toBe(true)
    expect(matches(kd({ key: 'k' }), keymap.search)).toBe(false)
    expect(matches(kd({ key: 'Enter', shiftKey: true }), keymap.searchTrace)).toBe(true)
    expect(matches(kd({ key: 'Enter' }), keymap.searchTrace)).toBe(false)
  })

  it('the drawing’s front and back keys take the bracket Shift makes on the layout', () => {
    setPlatform('Win32')
    expect(matches(kd({ key: ']', ctrlKey: true }), keymap.bringForward)).toBe(true)
    expect(matches(kd({ key: '}', ctrlKey: true, shiftKey: true }), keymap.bringToFront)).toBe(true)
    expect(matches(kd({ key: '}', ctrlKey: true, shiftKey: true }), keymap.bringForward)).toBe(false)
    expect(matches(kd({ key: '{', ctrlKey: true, shiftKey: true }), keymap.sendToBack)).toBe(true)
    expect(matches(kd({ key: 'ArrowLeft', altKey: true, shiftKey: true }), keymap.alignLeft)).toBe(true)
    expect(matches(kd({ key: 'ArrowLeft', altKey: true, shiftKey: true }), keymap.nudgeFine)).toBe(false)
  })

  it('clearCells is Delete or Backspace with no modifier', () => {
    setPlatform('Win32')
    expect(matches(kd({ key: 'Delete' }), keymap.clearCells)).toBe(true)
    expect(matches(kd({ key: 'Backspace' }), keymap.clearCells)).toBe(true)
    expect(matches(kd({ key: 'Backspace', ctrlKey: true }), keymap.clearCells)).toBe(false)
  })
})

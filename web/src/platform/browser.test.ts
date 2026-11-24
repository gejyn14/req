import { afterEach, describe, expect, it, vi } from 'vitest'
import { browserPlatform } from './browser'

describe('browserPlatform', () => {
  afterEach(() => vi.restoreAllMocks())

  it('saveFile clicks a temporary download anchor with the file name', async () => {
    URL.createObjectURL = vi.fn(() => 'blob:x')
    URL.revokeObjectURL = vi.fn()
    let seen: HTMLAnchorElement | undefined
    let attachedWhenClicked = false
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
      seen = this
      attachedWhenClicked = document.body.contains(this)
    })
    await browserPlatform.saveFile('화면목록.xlsx', new Blob(['x']))
    expect(seen?.download).toBe('화면목록.xlsx')
    expect(attachedWhenClicked).toBe(true)
    expect(document.body.contains(seen!)).toBe(false)
    expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:x')
  })

  it('writeClipboardText uses the async clipboard', async () => {
    const writeText = vi.fn(async () => {})
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true })
    await browserPlatform.writeClipboardText('a\tb')
    expect(writeText).toHaveBeenCalledWith('a\tb')
  })

  it('openWindow opens the path in a new window', () => {
    const open = vi.spyOn(window, 'open').mockReturnValue(null)
    browserPlatform.openWindow('/items/1')
    expect(open).toHaveBeenCalledWith('/items/1', '_blank', 'noopener')
  })

  it('onBeforeUnload asks to stay only while the check says so, until it is removed', () => {
    let unsaved = true
    const off = browserPlatform.onBeforeUnload(() => unsaved)
    const fire = () => {
      const e = new Event('beforeunload', { cancelable: true })
      window.dispatchEvent(e)
      return e.defaultPrevented
    }
    expect(fire()).toBe(true)
    unsaved = false
    expect(fire()).toBe(false)
    unsaved = true
    off()
    expect(fire()).toBe(false)
  })

  it('is not desktop', () => {
    expect(browserPlatform.isDesktop).toBe(false)
  })
})

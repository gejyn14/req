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

  it('download clicks a temporary anchor at the URL itself (the browser streams it; nothing is read into memory)', () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch')
    let seen: HTMLAnchorElement | undefined
    let attachedWhenClicked = false
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
      seen = this
      attachedWhenClicked = document.body.contains(this)
    })
    browserPlatform.download('/api/attachments/7', '화면 설명서.hwp')
    expect(seen?.getAttribute('href')).toBe('/api/attachments/7')
    expect(seen?.download).toBe('화면 설명서.hwp')
    expect(attachedWhenClicked).toBe(true)
    expect(document.body.contains(seen!)).toBe(false)
    expect(fetchSpy).not.toHaveBeenCalled()
  })

  it('writeClipboardText uses the async clipboard', async () => {
    const writeText = vi.fn(async () => {})
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true })
    await browserPlatform.writeClipboardText('a\tb')
    expect(writeText).toHaveBeenCalledWith('a\tb')
  })

  describe('writeClipboardText where the async clipboard is missing (plain http) or refuses', () => {
    /** document.execCommand as the browser has it: 'copy' fires a copy event at the page, true when it was allowed. */
    function copyCommand(allowed: boolean) {
      const data = new Map<string, string>()
      const exec = vi.fn((command: string) => {
        if (command !== 'copy' || !allowed) return false
        const e = new Event('copy', { bubbles: true, cancelable: true })
        Object.defineProperty(e, 'clipboardData', { value: { setData: (t: string, v: string) => data.set(t, v) } })
        document.body.dispatchEvent(e)
        return true
      })
      Object.defineProperty(document, 'execCommand', { value: exec, configurable: true })
      return { data, exec }
    }
    afterEach(() => {
      Reflect.deleteProperty(document, 'execCommand')
      Reflect.deleteProperty(navigator, 'clipboard')
    })

    it('copies through the copy command, the text put on its event, which no other copy handler sees', async () => {
      Object.defineProperty(navigator, 'clipboard', { value: undefined, configurable: true })
      const { data, exec } = copyCommand(true)
      const grid = vi.fn()
      document.body.addEventListener('copy', grid)
      await browserPlatform.writeClipboardText('지운 행에 쓰던 글')
      document.body.removeEventListener('copy', grid)
      expect(exec).toHaveBeenCalledWith('copy')
      expect(data.get('text/plain')).toBe('지운 행에 쓰던 글')
      expect(grid).not.toHaveBeenCalled()
    })

    it('falls back the same way when the async clipboard refuses', async () => {
      Object.defineProperty(navigator, 'clipboard', { value: { writeText: vi.fn(async () => Promise.reject(new Error('denied'))) }, configurable: true })
      const { data } = copyCommand(true)
      await browserPlatform.writeClipboardText('a')
      expect(data.get('text/plain')).toBe('a')
    })

    it('fails, rather than saying nothing, when the copy command is not allowed either', async () => {
      Object.defineProperty(navigator, 'clipboard', { value: undefined, configurable: true })
      copyCommand(false)
      await expect(browserPlatform.writeClipboardText('a')).rejects.toThrow()
    })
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

  it('notifyPermission says insecure on a page that is not a secure context, else the browser\'s answer', () => {
    vi.stubGlobal('isSecureContext', false)
    expect(browserPlatform.notifyPermission()).toBe('insecure')
    vi.stubGlobal('isSecureContext', true)
    vi.stubGlobal('Notification', { permission: 'denied' })
    expect(browserPlatform.notifyPermission()).toBe('denied')
    vi.unstubAllGlobals()
  })

  it('pageHidden follows the document visibility', () => {
    const state = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden')
    expect(browserPlatform.pageHidden()).toBe(true)
    state.mockReturnValue('visible')
    expect(browserPlatform.pageHidden()).toBe(false)
  })
})


import type { Platform } from './index'

/** The desktop app's IPC, which Tauri puts in every page of the app before the page's own scripts run. */
function app(): { invoke(cmd: string, args: object): Promise<unknown> } | undefined {
  return typeof window === 'undefined' ? undefined : (window as { __TAURI_INTERNALS__?: ReturnType<typeof app> }).__TAURI_INTERNALS__
}

/**
 * The copy command, for a page without the async clipboard (plain http) or where it refuses: the text goes on the copy
 * event the command fires, which no other handler sees (the grid's would copy its selection instead). False when the
 * browser did not allow the command.
 */
function copyCommand(text: string): boolean {
  let put = false
  const onCopy = (e: Event) => {
    const data = (e as ClipboardEvent).clipboardData
    e.stopImmediatePropagation()
    if (!data) return
    data.setData('text/plain', text)
    e.preventDefault()
    put = true
  }
  document.addEventListener('copy', onCopy, true)
  try {
    return document.execCommand('copy') && put
  } catch {
    return false
  } finally {
    document.removeEventListener('copy', onCopy, true)
  }
}

export const browserPlatform: Platform = {
  isDesktop: app() !== undefined,

  isMac() {
    return /Mac|iPhone|iPad/.test(navigator.platform)
  },

  async saveFile(name, data) {
    const url = URL.createObjectURL(data)
    const a = document.createElement('a')
    a.href = url
    a.download = name
    document.body.appendChild(a)
    try {
      a.click()
    } finally {
      a.remove()
      URL.revokeObjectURL(url)
    }
  },

  download(url, fileName) {
    const a = document.createElement('a')
    a.href = url
    a.download = fileName
    document.body.appendChild(a)
    try {
      a.click()
    } finally {
      a.remove()
    }
  },

  notifyPermission() {
    // The app shows them itself (the webview refuses Notification), asking the OS the first time.
    if (app()) return 'granted'
    if (!window.isSecureContext) return 'insecure'
    if (typeof Notification === 'undefined') return 'unsupported'
    return Notification.permission
  },

  async requestNotifyPermission() {
    const now = browserPlatform.notifyPermission()
    if (now !== 'default') return now
    return Notification.requestPermission()
  },

  notify(title, body, opts = {}) {
    const desktop = app()
    if (desktop) {
      desktop.invoke('os_notify', { title, body, tag: opts.tag ?? '' }).catch(() => {})
      return
    }
    if (typeof Notification === 'undefined' || Notification.permission !== 'granted') return
    const n = new Notification(title, { body, tag: opts.tag })
    n.onclick = () => {
      window.focus()
      n.close()
      opts.onClick?.()
    }
  },

  pageHidden() {
    return document.visibilityState === 'hidden'
  },

  openWindow(path) {
    window.open(path, '_blank', 'noopener')
  },

  async writeClipboardText(text) {
    if (navigator.clipboard?.writeText) {
      try {
        await navigator.clipboard.writeText(text)
        return
      } catch {
        // refused (no permission, the page not focused): the copy command below
      }
    }
    if (!copyCommand(text)) throw new Error('클립보드에 복사할 수 없습니다.')
  },

  onBeforeUnload(shouldStay) {
    const guard = (e: BeforeUnloadEvent) => {
      if (!shouldStay()) return
      e.preventDefault()
      e.returnValue = '' // older engines show the prompt only with returnValue set
    }
    window.addEventListener('beforeunload', guard)
    return () => window.removeEventListener('beforeunload', guard)
  },

  reload() {
    window.location.reload()
  },

  print() {
    window.print()
  },

  setBadge(count) {
    app()?.invoke('badge', { count }).catch(() => {})
  },
}

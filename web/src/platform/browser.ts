import type { Platform } from './index'

export const browserPlatform: Platform = {
  isDesktop: false,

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

  notify(title, body) {
    if (typeof Notification !== 'undefined' && Notification.permission === 'granted') {
      new Notification(title, { body })
    }
  },

  openWindow(path) {
    window.open(path, '_blank', 'noopener')
  },

  async writeClipboardText(text) {
    await navigator.clipboard.writeText(text)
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
}

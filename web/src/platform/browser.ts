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
}

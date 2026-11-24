import { browserPlatform } from './browser'

/** The only door to downloads, notifications, new windows and clipboard writes (Tauri readiness). */
export interface Platform {
  isDesktop: boolean
  saveFile(name: string, data: Blob): Promise<void>
  notify(title: string, body: string): void
  openWindow(path: string): void
  writeClipboardText(text: string): Promise<void>
}

export const platform: Platform = browserPlatform

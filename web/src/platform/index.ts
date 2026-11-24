import { browserPlatform } from './browser'

/** The only door to downloads, notifications, new windows, clipboard writes, unload guards and reloads (Tauri readiness). */
export interface Platform {
  isDesktop: boolean
  saveFile(name: string, data: Blob): Promise<void>
  notify(title: string, body: string): void
  openWindow(path: string): void
  writeClipboardText(text: string): Promise<void>
  /** While `shouldStay` says so, leaving or closing the page asks first; returns the remover. */
  onBeforeUnload(shouldStay: () => boolean): () => void
  reload(): void
}

export const platform: Platform = browserPlatform

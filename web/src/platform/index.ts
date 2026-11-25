import { browserPlatform } from './browser'

/** The only door to downloads, notifications, new windows, clipboard writes, unload guards, reloads and printing (Tauri readiness). */
export interface Platform {
  isDesktop: boolean
  saveFile(name: string, data: Blob): Promise<void>
  /** Downloads what a same-origin URL serves, under `fileName`, without reading it into memory (files up to 200MB). */
  download(url: string, fileName: string): void
  notify(title: string, body: string): void
  openWindow(path: string): void
  /** Puts the text on the clipboard, by the copy command where the async clipboard is missing; rejects when it could not. */
  writeClipboardText(text: string): Promise<void>
  /** While `shouldStay` says so, leaving or closing the page asks first; returns the remover. */
  onBeforeUnload(shouldStay: () => boolean): () => void
  reload(): void
  /** The print dialog for the page as it is. */
  print(): void
}

export const platform: Platform = browserPlatform

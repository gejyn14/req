import { browserPlatform } from './browser'

/** Whether OS notifications can be shown: the browser's answer, or why it cannot ask (plain http, no Notification API). */
export type NotifyPermission = 'insecure' | 'unsupported' | 'default' | 'granted' | 'denied'

/** The only door to downloads, notifications, new windows, clipboard writes, unload guards, reloads and printing (Tauri readiness). */
export interface Platform {
  isDesktop: boolean
  /** Mod is ⌘ here, not Ctrl. */
  isMac(): boolean
  saveFile(name: string, data: Blob): Promise<void>
  /** Downloads what a same-origin URL serves, under `fileName`, without reading it into memory (files up to 200MB). */
  download(url: string, fileName: string): void
  notifyPermission(): NotifyPermission
  /** Asks the user once; afterwards the browser answers what was chosen without asking. */
  requestNotifyPermission(): Promise<NotifyPermission>
  /** An OS notification, when permission is granted. One `tag` shows once however many tabs send it; a click focuses the tab, then runs `onClick`. */
  notify(title: string, body: string, opts?: { tag?: string; onClick?: () => void }): void
  /** The page is out of sight: another tab, a minimized window. */
  pageHidden(): boolean
  openWindow(path: string): void
  /** Puts the text on the clipboard, by the copy command where the async clipboard is missing; rejects when it could not. */
  writeClipboardText(text: string): Promise<void>
  /** While `shouldStay` says so, leaving or closing the page asks first; returns the remover. */
  onBeforeUnload(shouldStay: () => boolean): () => void
  reload(): void
  /** The print dialog for the page as it is. */
  print(): void
  /** The unread count on the desktop app's Dock or taskbar icon; nothing in a browser. */
  setBadge(count: number): void
}

export const platform: Platform = browserPlatform

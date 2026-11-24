import { platform } from '../platform'
import { fileUrl } from './api'
import type { AttachmentView } from './types'

/**
 * The files a paste or a drop carries. A paste with text is a paste of text (the browser's own, or the grid's cells),
 * so it carries none; pass `text: false` for a drop, where text does not count.
 */
export function filesOf(data: DataTransfer | null | undefined, text = true): File[] {
  if (!data) return []
  if (text && data.getData?.('text/plain')) return []
  const fromItems = Array.from(data.items ?? [])
    .filter((i) => i.kind === 'file')
    .map((i) => i.getAsFile())
    .filter((f): f is File => f !== null)
  return fromItems.length ? fromItems : Array.from(data.files ?? [])
}

/** Whether a drag carries files (so the zone takes it). */
export function dragsFiles(data: DataTransfer | null | undefined): boolean {
  return !!data && Array.from(data.types ?? []).includes('Files')
}

/** Shown inline as a picture: what the server serves as an image (never SVG, which it serves as a download). */
export const isImage = (a: AttachmentView) => a.contentType.startsWith('image/')

/** Opens a file: an image in the viewer (`showImage`), a PDF in a window of its own, anything else as a download. */
export function openFile(a: AttachmentView, showImage: (a: AttachmentView) => void): void {
  if (isImage(a)) showImage(a)
  else if (a.contentType === 'application/pdf') platform.openWindow(fileUrl(a.id))
  else platform.download(fileUrl(a.id), a.fileName)
}

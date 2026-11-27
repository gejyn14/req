import { useEffect, useState } from 'react'
import { api, ApiError } from '../api/http'
import { loadMeta } from '../meta'
import type { AttachmentView } from './types'

/** Where a file is served (inline for images and PDFs, a download otherwise). */
export const fileUrl = (id: number) => `/api/attachments/${id}`

/** The limit as the server words it (ApiErrorHandler.sizeText): the largest whole unit, 200MB, 1KB, 1536B. */
export function limitText(bytes: number): string {
  const units: [string, number][] = [['GB', 1024 ** 3], ['MB', 1024 ** 2], ['KB', 1024]]
  for (const [u, n] of units) if (bytes >= n && bytes % n === 0) return `${bytes / n}${u}`
  return `${bytes}B`
}

/** A file's size for people: 300 B, 1.5 KB, 2.0 MB, 150 MB. */
export function fileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  const units = ['KB', 'MB', 'GB']
  let v = bytes / 1024
  let i = 0
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024
    i++
  }
  return `${v < 100 ? v.toFixed(1) : Math.round(v)} ${units[i]}`
}

/** The server's 413 for a file over the limit, made here so the file is never sent. */
export function tooLarge(max: number): ApiError {
  return new ApiError(413, 'FILE_TOO_LARGE', `파일이 너무 큽니다. ${limitText(max)}까지 올릴 수 있습니다.`, { maxSize: max })
}

/** /api/meta's maxAttachmentSize; null while it is not known (the server checks anyway). */
async function limit(): Promise<number | null> {
  try {
    return (await loadMeta()).maxAttachmentSize ?? null
  } catch {
    return null
  }
}

async function upload(path: string, file: File): Promise<AttachmentView> {
  const max = await limit()
  if (max !== null && file.size > max) throw tooLarge(max)
  return api.upload<AttachmentView>(path, file)
}

/** The attachment endpoints (req.attachment.AttachmentController). Uploads carry the CSRF header like every write. */
export const attachmentApi = {
  /** Newest first; `removed`: the removed ones (삭제된 파일). */
  forItem: (itemId: number, removed = false) =>
    api.get<AttachmentView[]>(`/api/items/${itemId}/attachments${removed ? '?removed=true' : ''}`),
  toItem: (itemId: number, file: File) => upload(`/api/items/${itemId}/attachments`, file),
  toComment: (commentId: number, file: File) => upload(`/api/comments/${commentId}/attachments`, file),
  remove: (id: number) => api.del<AttachmentView>(`/api/attachments/${id}`),
  restore: (id: number) => api.post<AttachmentView>(`/api/attachments/${id}/restore`),
}

/** The attachment limit once /api/meta has loaded (null before, or when it failed). */
export function useAttachmentLimit(): number | null {
  const [max, setMax] = useState<number | null>(null)
  useEffect(() => {
    let live = true
    limit().then((m) => live && setMax(m), () => {})
    return () => {
      live = false
    }
  }, [])
  return max
}

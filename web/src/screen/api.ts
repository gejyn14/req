import { api } from '../api/http'

/** One upload of a screen's HTML (req.screen.ScreenHtmlService.Version); its files are served under `base`. */
export interface ScreenHtmlVersion {
  version: number
  base: string
  entry: string
  pages: string[]
  uploadedBy: string
  uploadedAt: string
  files: number
  size: number
}

export interface ScreenHtmlList {
  canUpload: boolean
  /** Newest first. */
  versions: ScreenHtmlVersion[]
}

/** A file to upload with its path inside the folder it came from. */
export interface PathedFile {
  file: File
  path: string
}

export const screenHtmlApi = {
  list: (itemId: number) => api.get<ScreenHtmlList>(`/api/items/${itemId}/screen-html`),
  upload: (itemId: number, files: PathedFile[]) => {
    const form = new FormData()
    for (const f of files) {
      form.append('file', f.file, f.file.name)
      form.append('path', f.path)
    }
    return api.uploadForm<{ version: ScreenHtmlVersion; skipped: string[] }>(`/api/items/${itemId}/screen-html`, form)
  },
}

/** A page's address under its version: each segment encoded, the slashes kept. */
export function pageUrl(v: ScreenHtmlVersion, page: string): string {
  return v.base + page.split('/').map(encodeURIComponent).join('/')
}

/** The files of a drop, folders walked, each with its path from the dropped folder down. */
export async function droppedFiles(items: DataTransferItemList): Promise<PathedFile[]> {
  const out: PathedFile[] = []
  const walk = async (e: FileSystemEntry, prefix: string): Promise<void> => {
    if (e.isFile) {
      const file = await new Promise<File>((ok, fail) => (e as FileSystemFileEntry).file(ok, fail))
      out.push({ file, path: prefix + file.name })
      return
    }
    if (!e.isDirectory) return
    const reader = (e as FileSystemDirectoryEntry).createReader()
    for (;;) {
      // readEntries hands a folder over in batches until an empty one
      const batch = await new Promise<FileSystemEntry[]>((ok, fail) => reader.readEntries(ok, fail))
      if (batch.length === 0) return
      for (const c of batch) await walk(c, `${prefix}${e.name}/`)
    }
  }
  const entries = [...items].map((i) => i.webkitGetAsEntry()).filter((e): e is FileSystemEntry => e !== null)
  for (const e of entries) await walk(e, '')
  return out
}

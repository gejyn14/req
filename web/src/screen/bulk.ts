import type { PathedFile } from './api'

/** One 화면 to make: its name and the files of its first version. */
export interface PlannedScreen {
  key: string
  name: string
  files: PathedFile[]
  /** The page whose title names it, when it has one. */
  page: File | null
}

const HTML = /\.html?$/i
const ZIP = /\.zip$/i
const stem = (name: string) => name.replace(/\.[^.]*$/, '')

/**
 * The 화면 a set of files makes: each HTML file at the top its own, with the other loose files there (its CSS, JS and
 * pictures) beside it; each folder one, all its files its version; each zip one, unpacked by the server. A folder
 * picked whole counts from inside it.
 */
export function planScreens(files: PathedFile[]): PlannedScreen[] {
  let all = files.map((f) => ({ ...f, path: f.path.replace(/\\/g, '/').replace(/^\/+/, '') }))
  for (;;) {
    const first = all[0]?.path.split('/')[0]
    if (!first || !all.every((f) => f.path.startsWith(first + '/'))) break
    all = all.map((f) => ({ ...f, path: f.path.slice(first.length + 1) }))
  }
  const loose = all.filter((f) => !f.path.includes('/'))
  const assets = loose.filter((f) => !HTML.test(f.path) && !ZIP.test(f.path))
  const out: PlannedScreen[] = []
  for (const f of loose) {
    if (HTML.test(f.path)) out.push({ key: f.path, name: stem(f.path), files: [f, ...assets], page: f.file })
    else if (ZIP.test(f.path)) out.push({ key: f.path, name: stem(f.path), files: [f], page: null })
  }
  const folders = new Map<string, PathedFile[]>()
  for (const f of all) {
    const slash = f.path.indexOf('/')
    if (slash < 0) continue
    const folder = f.path.slice(0, slash)
    folders.set(folder, [...(folders.get(folder) ?? []), f])
  }
  for (const [folder, group] of folders) {
    const pages = group.filter((f) => HTML.test(f.path))
    if (pages.length === 0) continue
    const index = pages.find((f) => /(^|\/)index\.html?$/i.test(f.path)) ?? [...pages].sort((a, b) => a.path.split('/').length - b.path.split('/').length)[0]
    out.push({ key: folder + '/', name: folder, files: group, page: index.file })
  }
  return out
}

/** The text of a page's <title>, spaces collapsed; null when it has none. */
export function titleOf(html: string): string | null {
  const m = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(html)
  if (!m) return null
  const t = m[1].replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'")
    .replace(/\s+/g, ' ').trim()
  return t || null
}

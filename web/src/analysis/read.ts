import { Node } from '@tiptap/pm/model'
import { readZip } from '../doc/zip'
import { documentSchema } from '../doc/readable'
import { fromMarkdown } from '../richtext/markdown'
import type { RichNode } from '../richtext/value'

/**
 * A 현행 분석 file (docs/import/analysis.md) read in the browser into what the server checks (req.analysis.AnalysisUpload):
 * every JSON file of the upload, each item's markdown turned into the editor's document by the app's own markdown import,
 * and each `item:<유형>/<코드>` link a chip with a negative id the server resolves. req itself makes no AI call: the file
 * is what a tool outside it wrote.
 */

export const FORMAT = 'req-analysis/1'

/** What is wrong and where: the file, the item (its code, or its place) and the field. */
export interface Problem {
  file: string
  item: string
  field: string
  message: string
}

export interface Ref {
  id: number
  type: string
  code: string
}

export interface UploadDoc {
  file: string | null
  markdown: string
  doc: RichNode
  refs: Ref[]
}

export interface UploadEntry {
  file: string
  index: number
  type?: string
  biz?: string
  code?: string
  name?: string
  system?: string
  fields?: Record<string, unknown>
  children?: { code?: string; name?: string; fields?: Record<string, unknown> }[]
  links?: Record<string, unknown>
  document?: UploadDoc
}

export interface Upload {
  fileName: string
  format: string | null
  analyzedAt: string | null
  tool: string | null
  problems: Problem[]
  items: UploadEntry[]
}

type Obj = Record<string, unknown>
const isObj = (v: unknown): v is Obj => v !== null && typeof v === 'object' && !Array.isArray(v)
const str = (v: unknown): string | undefined => (typeof v === 'string' ? v : typeof v === 'number' ? String(v) : undefined)

/** `item:<유형>/<코드>` (each part may be percent-encoded): the item a document links to. */
export function itemLink(href: string): { type: string; code: string } | null {
  const m = /^item:([^/]+)\/(.+)$/.exec(href.trim())
  if (!m) return null
  try {
    return { type: decodeURIComponent(m[1]), code: decodeURIComponent(m[2]) }
  } catch {
    return { type: m[1], code: m[2] }
  }
}

/**
 * The document of one item's markdown, normalized by the editor's schema (every attribute as an editor would give it),
 * and the items its `item:` links name: each chip carries the negative id of its ref.
 */
export function analysisDocument(markdown: string): { doc: RichNode; refs: Ref[] } {
  const refs: Ref[] = []
  const byKey = new Map<string, number>()
  const json = fromMarkdown(markdown, {
    itemOf: (href) => {
      const l = itemLink(href)
      if (!l) return null
      const key = `${l.type}\u0000${l.code}`
      let id = byKey.get(key)
      if (id === undefined) {
        id = -(refs.length + 1)
        byKey.set(key, id)
        refs.push({ id, ...l })
      }
      return id
    },
    users: [],
    picture: () => null,
  })
  const doc = Node.fromJSON(documentSchema(), json).toJSON() as RichNode
  return { doc, refs }
}

const textOf = (bytes: Uint8Array) => new TextDecoder('utf-8').decode(bytes).replace(/^﻿/, '')

/** The folder of a path in a zip, '' at its root. */
const dirOf = (p: string) => (p.includes('/') ? p.slice(0, p.lastIndexOf('/')) : '')

/** `path` from the folder `dir`, with `.` and `..` worked out; null when it leaves the zip. */
function resolvePath(dir: string, path: string): string | null {
  const out = dir ? dir.split('/') : []
  for (const part of path.replace(/\\/g, '/').split('/')) {
    if (part === '' || part === '.') continue
    if (part === '..') {
      if (out.length === 0) return null
      out.pop()
    } else out.push(part)
  }
  return out.join('/')
}

/**
 * Reads the upload: one `.json`, or a `.zip` of `.json` files and the `.md` files their items name. Never throws: what
 * cannot be read is a problem of the file it is in.
 */
export async function readAnalysis(file: File): Promise<Upload> {
  const up: Upload = { fileName: file.name, format: null, analyzedAt: null, tool: null, problems: [], items: [] }
  const bytes = new Uint8Array(await file.arrayBuffer())
  const jsons: { name: string; text: string }[] = []
  const mds = new Map<string, string>()
  if (bytes[0] === 0x50 && bytes[1] === 0x4b) {
    try {
      for (const e of await readZip(bytes)) {
        const name = e.name.replace(/\\/g, '/')
        if (name.startsWith('__MACOSX/') || name.split('/').pop()!.startsWith('._')) continue
        if (/\.json$/i.test(name)) jsons.push({ name, text: textOf(e.data) })
        else if (/\.(md|markdown)$/i.test(name)) mds.set(name, textOf(e.data))
      }
    } catch {
      up.problems.push({ file: file.name, item: '', field: '', message: 'zip 파일을 읽지 못했습니다.' })
      return up
    }
    if (jsons.length === 0) up.problems.push({ file: file.name, item: '', field: '', message: 'zip 안에 .json 파일이 없습니다.' })
  } else {
    jsons.push({ name: file.name, text: textOf(bytes) })
  }
  const zipped = jsons.length > 0 && jsons[0].name !== file.name
  for (const j of jsons.sort((a, b) => a.name.localeCompare(b.name))) readJson(up, j.name, j.text, mds, zipped)
  return up
}

function readJson(up: Upload, name: string, text: string, mds: ReadonlyMap<string, string>, zipped: boolean) {
  const problem = (item: string, field: string, message: string) => up.problems.push({ file: name, item, field, message })
  let root: unknown
  try {
    root = JSON.parse(text)
  } catch (e) {
    problem('', '', `JSON을 읽지 못했습니다: ${e instanceof Error ? e.message : ''}`)
    return
  }
  if (!isObj(root)) {
    problem('', '', '파일은 { "format": ..., "items": [...] } 모양의 객체여야 합니다.')
    return
  }
  for (const [key, field] of [['format', 'format'], ['analyzedAt', 'analyzedAt'], ['tool', 'tool']] as const) {
    const v = str(root[key])
    if (v === undefined) continue
    if (up[field] !== null && up[field] !== v) problem('', key, `${key}이(가) 다른 파일과 다릅니다: ${v} / ${up[field]}`)
    else up[field] = v
  }
  if (!Array.isArray(root.items)) {
    problem('', 'items', 'items 목록이 없습니다.')
    return
  }
  root.items.forEach((raw, index) => {
    const where = isObj(raw) && str(raw.code) ? str(raw.code)! : `items[${index}]`
    if (!isObj(raw)) {
      problem(where, '', '항목은 객체여야 합니다.')
      return
    }
    const entry: UploadEntry = {
      file: name, index, type: str(raw.type), biz: str(raw.biz), code: str(raw.code), name: str(raw.name), system: str(raw.system),
      fields: isObj(raw.fields) ? raw.fields : undefined,
      links: isObj(raw.links) ? raw.links : undefined,
    }
    if (raw.fields !== undefined && !isObj(raw.fields)) problem(where, 'fields', 'fields는 { "키나 이름": 값 } 객체여야 합니다.')
    if (raw.links !== undefined && !isObj(raw.links)) problem(where, 'links', 'links는 { "연결 열": ["코드"] } 객체여야 합니다.')
    if (raw.children !== undefined) {
      if (!Array.isArray(raw.children)) problem(where, 'children', 'children은 목록이어야 합니다.')
      else {
        entry.children = raw.children.map((c, i) => {
          if (!isObj(c)) {
            problem(where, `children[${i}]`, '하위 행은 객체여야 합니다.')
            return {}
          }
          if (c.fields !== undefined && !isObj(c.fields)) problem(where, `children[${i}].fields`, 'fields는 객체여야 합니다.')
          return { code: str(c.code), name: str(c.name), fields: isObj(c.fields) ? c.fields : undefined }
        })
      }
    }
    const d = raw.document
    if (d !== undefined && d !== null) {
      let markdown: string | null = null
      let mdFile: string | null = null
      if (typeof d === 'string') {
        mdFile = d
        if (!zipped) problem(where, `document ${d}`, '문서 파일은 .json과 함께 zip에 담아 올립니다.')
        else {
          const at = resolvePath(dirOf(name), d)
          const found = at === null ? undefined : mds.get(at)
          if (found === undefined) problem(where, `document ${d}`, `zip 안에 문서 파일이 없습니다: ${d}`)
          else markdown = found
        }
      } else if (isObj(d) && typeof d.markdown === 'string') {
        markdown = d.markdown
      } else {
        problem(where, 'document', 'document는 .md 파일 경로나 { "markdown": "..." }입니다.')
      }
      if (markdown !== null) {
        try {
          const { doc, refs } = analysisDocument(markdown)
          entry.document = { file: mdFile, markdown, doc, refs }
        } catch (e) {
          problem(where, mdFile ? `document ${mdFile}` : 'document', `문서를 읽지 못했습니다: ${e instanceof Error ? e.message : ''}`)
        }
      }
    }
    up.items.push(entry)
  })
}

/** The upload as the server takes it: gzip JSON when the browser can make it. */
export async function uploadBody(up: Upload): Promise<Blob> {
  const json = new Blob([JSON.stringify(up)], { type: 'application/json' })
  if (typeof CompressionStream === 'undefined') return json
  const gz = json.stream().pipeThrough(new CompressionStream('gzip'))
  return new Blob([await new Response(gz).arrayBuffer()], { type: 'application/gzip' })
}

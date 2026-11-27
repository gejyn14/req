import type { Editor } from '@tiptap/core'
import { yUndoPluginKey } from '@tiptap/y-tiptap'
import { useCallback, useEffect, useRef } from 'react'
import type { UndoManager } from 'yjs'
import { api } from '../api/http'
import { fileUrl } from '../attachments/api'
import { knownLabel, loadUsers, type UserRef } from '../lookups'
import { fromMarkdown, itemIdOfHref, picturesIn, toMarkdown, type IoTable, type MarkdownOut } from '../richtext/markdown'
import type { RichNode } from '../richtext/value'
import { makeZip, readZip } from './zip'

/** A name every file system takes, as req.doc.DocExport.fileSafe makes it for a list's documents. */
export function fileSafe(s: string): string {
  let r = s.replace(/[\\/:*?"<>|\u0000-\u001F\u007F]/g, '').trim()
  if (r.length > 120) r = r.slice(0, 120).trim()
  return r || '문서'
}

/** How a document of `ownId` in `projectId` is written out: chips as they read now, IO views as last drawn. */
export function markdownOut(projectId: number, ownId: number, users: () => readonly UserRef[] | null,
  tables: ReadonlyMap<number, IoTable>): MarkdownOut {
  return {
    itemUrl: (id) => `${location.origin}/items/${id}`,
    itemText: (id, label) => {
      const l = knownLabel(projectId, id)
      return l ? `${l.code} ${l.name ?? ''}`.trim() : label ?? ''
    },
    userName: (id, label) => users()?.find((u) => u.id === id)?.displayName ?? label ?? '',
    ioTable: (screen) => tables.get(screen ?? ownId) ?? null,
  }
}

/**
 * A page's way of writing the document of `itemId` out: `out` reads the people (loaded once) and the IO views' rows as
 * the page last gave them through `onTable`, so both are current whenever the copy is made.
 */
export function useMarkdownOut(projectId: number, itemId: number): { out: () => MarkdownOut; onTable: (screen: number, table: IoTable) => void } {
  const tables = useRef(new Map<number, IoTable>())
  const users = useRef<UserRef[] | null>(null)
  useEffect(() => {
    let live = true
    loadUsers().then((list) => {
      if (live) users.current = list
    }, () => {})
    return () => {
      live = false
    }
  }, [])
  const onTable = useCallback((screen: number, table: IoTable) => {
    tables.current.set(screen, table)
  }, [])
  const out = useCallback(() => markdownOut(projectId, itemId, () => users.current, tables.current), [projectId, itemId])
  return { out, onTable }
}

/** `<base>.zip`: `<base>.md` and the pictures it links under images/. A picture whose file is gone is left out. */
export async function exportDocument(doc: RichNode, base: string, out: MarkdownOut): Promise<{ name: string; zip: Blob }> {
  const { markdown, pictures } = toMarkdown(doc, out)
  const entries = [{ name: `${base}.md`, data: new TextEncoder().encode(markdown) }]
  for (const p of pictures) {
    try {
      const blob = await api.get<Blob>(fileUrl(p.id))
      entries.push({ name: p.path, data: new Uint8Array(await blob.arrayBuffer()) })
    } catch {
      // the document still goes; its link to the picture stays
    }
  }
  return { name: `${base}.zip`, zip: makeZip(entries) }
}

/** A file to import: the markdown, the other files beside it by their path in the zip, and the markdown's folder. */
export interface Imported {
  markdown: string
  files: ReadonlyMap<string, Uint8Array>
  dir: string
}

/** Reads a `.md`, or a `.zip` holding exactly one `.md` and its pictures. Throws why it cannot. */
export async function readImport(file: File): Promise<Imported> {
  const bytes = new Uint8Array(await file.arrayBuffer())
  if (bytes[0] === 0x50 && bytes[1] === 0x4b && (bytes[2] === 3 || bytes[2] === 5)) { // PK: a zip whatever its name
    const entries = await readZip(bytes)
    const mds = entries.filter((e) => /\.(md|markdown)$/i.test(e.name) && !e.name.startsWith('__MACOSX/') && !baseName(e.name).startsWith('._'))
    if (mds.length !== 1) throw new Error('.md 파일이 하나 든 zip만 가져올 수 있습니다.')
    const files = new Map<string, Uint8Array>()
    for (const e of entries) if (e !== mds[0]) files.set(e.name.replace(/\\/g, '/'), e.data)
    const name = mds[0].name.replace(/\\/g, '/')
    return { markdown: textOf(mds[0].data), files, dir: name.includes('/') ? name.slice(0, name.lastIndexOf('/')) : '' }
  }
  if (!/\.(md|markdown|txt)$/i.test(file.name)) throw new Error('.md나 .zip 파일만 가져올 수 있습니다.')
  return { markdown: textOf(bytes), files: new Map(), dir: '' }
}

const PICTURE_TYPES: Record<string, string> = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', bmp: 'image/bmp' }

/**
 * The imported document: each picture the markdown names whose file is in the zip goes up first as a file of the item
 * (one that cannot stays as its text); links to this app's items become chips, `@이름` of one person a person chip.
 */
export async function importedDoc(imp: Imported, upload: (file: File) => Promise<number>, users: readonly UserRef[],
  onError: (text: string) => void): Promise<RichNode> {
  const ids = new Map<string, number>()
  for (const path of picturesIn(imp.markdown)) {
    const at = resolve(imp.dir, path)
    const data = at === null ? undefined : imp.files.get(at)
    const type = PICTURE_TYPES[(/\.([A-Za-z]+)$/.exec(path)?.[1] ?? '').toLowerCase()]
    if (!data || !type) continue
    try {
      ids.set(path, await upload(new File([data as BlobPart], baseName(at!), { type })))
    } catch (e) {
      onError(e instanceof Error && e.message ? e.message : `${baseName(at!)} 그림을 올리지 못했습니다. 잠시 뒤 다시 해 보세요.`)
    }
  }
  return fromMarkdown(imp.markdown, { itemOf: (href) => itemIdOfHref(href, location.origin), users, picture: (p) => ids.get(p) ?? null })
}

/**
 * Puts the imported document in as one change, which the room gets as one update and its writer's Ctrl+Z takes back
 * whole: in place of what is there, or after it.
 */
export function putImported(editor: Editor, doc: RichNode, how: 'append' | 'replace') {
  const undo = (yUndoPluginKey.getState(editor.state) as { undoManager?: UndoManager } | undefined)?.undoManager
  undo?.stopCapturing() // not one step with what was typed just before
  if (how === 'replace' || editor.isEmpty) editor.commands.setContent(doc)
  else editor.commands.insertContentAt(editor.state.doc.content.size, doc.content ?? [])
  undo?.stopCapturing()
}

/** UTF-8 (without its BOM), else EUC-KR as Windows Korean files are. */
function textOf(bytes: Uint8Array): string {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes).replace(/^﻿/, '')
  } catch {
    return new TextDecoder('euc-kr').decode(bytes)
  }
}

const baseName = (path: string) => path.slice(path.lastIndexOf('/') + 1)

/** A path in the markdown against its folder, as a zip names it; null when it leaves the zip. */
function resolve(dir: string, path: string): string | null {
  let p = path.replace(/\\/g, '/')
  try {
    p = decodeURI(p)
  } catch {
    // a % that is not an escape: the path as written
  }
  const out: string[] = []
  for (const s of [...(dir ? dir.split('/') : []), ...p.split('/')]) {
    if (s === '' || s === '.') continue
    if (s === '..') {
      if (!out.length) return null
      out.pop()
    } else out.push(s)
  }
  return out.join('/')
}

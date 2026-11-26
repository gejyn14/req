import { getSchema } from '@tiptap/core'
import type { Schema } from '@tiptap/pm/model'
import { yXmlFragmentToProseMirrorFragment } from '@tiptap/y-tiptap'
import type * as Y from 'yjs'
import { richExtensions } from '../richtext/extensions'
import { toMarkdown, type MarkdownOut } from '../richtext/markdown'
import type { RichNode } from '../richtext/value'

/** The Yjs fragment the document lives in. */
export const FIELD = 'default'

/** What READABLE carries (req.doc.DocService.saveReadable). */
export interface ReadableCopy {
  doc: RichNode
  markdown: string
}

let schema: Schema | null = null

/** The schema a 문서 editor binds the fragment with (DocEditor's extensions); node views and hooks add nothing to it. */
function documentSchema(): Schema {
  return (schema ??= getSchema(richExtensions({ shared: true, document: true })))
}

/**
 * The readable copy of the document in `doc`: what an editor bound to it shows, as ProseMirror JSON, and its markdown.
 * It needs the Y.Doc alone, so any socket of the document answers the server's request for it, the 그림 tab's too.
 * The root is filled as the editor fills it, so a document nobody has written in reads as one empty paragraph.
 */
export function readableCopy(doc: Y.Doc, out: MarkdownOut): ReadableCopy {
  const s = documentSchema()
  const content = yXmlFragmentToProseMirrorFragment(doc.getXmlFragment(FIELD), s)
  const root = s.topNodeType.createAndFill(null, content) ?? s.topNodeType.create(null, content)
  const json = root.toJSON() as RichNode
  return { doc: json, markdown: toMarkdown(json, out).markdown }
}

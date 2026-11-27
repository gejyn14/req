/** A pause in typing this long sends what was typed: a body to its `onCommit`, a text field of 정보 to the store. */
export const IDLE_COMMIT_MS = 1000

/** A ProseMirror node as TipTap's getJSON gives it. */
export interface RichNode {
  type: string
  attrs?: Record<string, unknown>
  content?: RichNode[]
  marks?: { type: string; attrs?: Record<string, unknown> }[]
  text?: string
}

/**
 * A RICH_TEXT field's value (req.template.RichText): the document and its plain text. The server derives `text` and
 * never takes the client's; the client derives it only to show an edit before the server answers.
 */
export interface RichValue {
  doc: RichNode
  text: string
}

export function isRichValue(v: unknown): v is RichValue {
  return typeof v === 'object' && v !== null && !Array.isArray(v) && 'doc' in v && typeof (v as RichValue).text === 'string'
}

/** The plain text of a value: a rich value's text, a string as it is (a paste not yet answered, an old history row). */
export function textOf(v: unknown): string {
  if (typeof v === 'string') return v
  return isRichValue(v) ? v.text : ''
}

/** One paragraph per line, as the server reads plain text into a body (RichText.fromPlain). */
export function fromPlain(s: string): RichNode {
  return {
    type: 'doc',
    content: s.split('\n').map((line) => (line ? { type: 'paragraph', content: [{ type: 'text', text: line }] } : { type: 'paragraph' })),
  }
}

/** The document of a value; plain text becomes paragraphs. */
export function docOf(v: unknown): RichNode | null {
  if (isRichValue(v)) return v.doc
  return typeof v === 'string' && v !== '' ? fromPlain(v) : null
}

export function richValue(doc: RichNode): RichValue {
  return { doc, text: projectText(doc) }
}

/** An empty body, as the editor holds one. */
export const EMPTY_DOC: RichNode = { type: 'doc', content: [{ type: 'paragraph' }] }

/** Nothing to read in it: no text but spaces, and no picture. */
export function blankDoc(doc: RichNode | null): boolean {
  if (!doc) return true
  if (doc.type === 'image' || (doc.text ?? '').trim() !== '') return false
  return (doc.content ?? []).every(blankDoc)
}

/** The same document whatever order its keys come in (the server's jsonb keeps its own). */
export function sameDoc(a: RichNode | null, b: RichNode | null): boolean {
  return canonical(a ?? EMPTY_DOC) === canonical(b ?? EMPTY_DOC)
}

function canonical(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canonical).join(',')}]`
  if (v && typeof v === 'object') {
    const o = v as Record<string, unknown>
    return `{${Object.keys(o).sort().map((k) => `${JSON.stringify(k)}:${canonical(o[k])}`).join(',')}}`
  }
  return JSON.stringify(v ?? null)
}

/** What Java's String.strip removes (Character.isWhitespace), so both sides project the same text. */
const JAVA_SPACE = '[\\t\\n\\u000B\\f\\r\\u001C-\\u001F \\u1680\\u2000-\\u2006\\u2008-\\u200A\\u2028\\u2029\\u205F\\u3000]'
const STRIP = new RegExp(`^${JAVA_SPACE}+|${JAVA_SPACE}+$`, 'g')

/**
 * The plain text of a document, as req.template.RichText projects it: a line per paragraph, heading and code block (a
 * hard break is a line end), nothing for images and rules, a line per table row with cells joined by a tab.
 */
export function projectText(doc: RichNode): string {
  const out: string[] = []
  lines(doc, out)
  return out.join('\n').replace(STRIP, '')
}

function lines(node: RichNode, out: string[]): void {
  switch (node.type) {
    case 'paragraph':
    case 'heading':
    case 'codeBlock':
      out.push(inline(node))
      return
    case 'horizontalRule':
    case 'image':
      return
    case 'table':
      for (const row of node.content ?? []) {
        out.push((row.content ?? []).map((cell) => {
          const inCell: string[] = []
          lines(cell, inCell)
          return inCell.join(' ').replaceAll('\n', ' ')
        }).join('\t'))
      }
      return
    default:
      for (const c of node.content ?? []) lines(c, out)
  }
}

function inline(block: RichNode): string {
  let s = ''
  for (const n of block.content ?? []) {
    if (n.type === 'text') s += n.text ?? ''
    else if (n.type === 'hardBreak') s += '\n'
    else if (n.type in CHIPS) s += CHIPS[n.type] + (typeof n.attrs?.label === 'string' ? n.attrs.label : '')
  }
  return s
}

/** What the chip of a trashed or missing item reads as, in a body or a comment. */
export const GONE_ITEM = '삭제된 항목'

/** The server keeps a label to this length (req.template.RichText). */
const MAX_LABEL = 200

/** What the writer sees in a chip, kept as its `label`: one line, at most MAX_LABEL long. */
export function chipLabel(text: string): string {
  return text.replace(/\p{Cc}+/gu, ' ').trim().slice(0, MAX_LABEL)
}

/** A chip's node type and the character its text starts with (`#` an item, `@` a person). */
const CHIPS: Record<string, string> = { itemMention: '#', userMention: '@' }

/** The ids of the items a body's chips name, each once. */
export function itemMentionIds(doc: RichNode | null): number[] {
  const out = new Set<number>()
  const walk = (n: RichNode) => {
    if (n.type === 'itemMention' && typeof n.attrs?.id === 'number') out.add(n.attrs.id)
    n.content?.forEach(walk)
  }
  if (doc) walk(doc)
  return [...out]
}

/** The body with every match of `re` (global) replaced inside each text node; a match across two nodes is not seen. */
export function replaceInDoc(doc: RichNode, re: RegExp, replacement: string): RichNode {
  if (doc.type === 'text') {
    const text = (doc.text ?? '').replace(re, () => replacement)
    return text === doc.text ? doc : { ...doc, text }
  }
  if (!doc.content) return doc
  const content = doc.content
    .map((c) => replaceInDoc(c, re, replacement))
    .filter((c) => c.type !== 'text' || c.text !== '')
  return content.length === doc.content.length && content.every((c, i) => c === doc.content![i]) ? doc : { ...doc, content }
}

/** Where a link may go, as the server allows it: http, https, mailto, or a path in this app. */
export function allowedHref(href: string): boolean {
  return href.length <= 2048 && !/[\u0000-\u001F\u007F]/.test(href)
    && (/^(https?:\/\/|mailto:)[^\u0085\u2028\u2029]+$/i.test(href) || (href.startsWith('/') && !href.startsWith('//') && !href.startsWith('/\\')))
}

/**
 * A pasted address with no scheme, which autolink turns into an https link: allowed when allowedHref would allow it with
 * https:// in front. Written without that prefix because the bundle must name no external URL (checkNoExternalUrls).
 */
export function allowedSchemeless(addr: string): boolean {
  return addr.length > 0 && addr.length <= 2040 && !/^[a-z][a-z0-9+.-]*:/i.test(addr) && !/[\u0000-\u001F\u007F\u0085\u2028\u2029]/.test(addr)
}

const ATTACHMENT_SRC = /^attachment:([1-9][0-9]{0,17})$/

/** An image's stored source names one of the item's files. */
export const attachmentSrc = (id: number) => `attachment:${id}`

export function attachmentIdOf(src: unknown): number | null {
  const m = typeof src === 'string' ? ATTACHMENT_SRC.exec(src) : null
  return m ? Number(m[1]) : null
}

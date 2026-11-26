import { MarkdownManager } from '@tiptap/markdown'
import { allowedHref, attachmentIdOf, attachmentSrc, chipLabel, type RichNode } from './value'

/** An IO view's rows as the 문서 tab shows them now: the column labels and each row's cell texts. */
export interface IoTable {
  columns: string[]
  rows: string[][]
}

/** What writing a document out needs to know beyond the document. */
export interface MarkdownOut {
  /** This app's page of the item, absolute, so the link works from the file. */
  itemUrl: (id: number) => string
  /** `코드 이름` of the live item; else the chip's label. */
  itemText: (id: number, label: string | null) => string
  /** The person's current name; else the chip's label. */
  userName: (id: number, label: string | null) => string
  /** The IO view's rows as shown now (`screen` null: the document's own 화면), or null when none are shown. */
  ioTable: (screen: number | null) => IoTable | null
}

/** What reading a markdown into a document needs to know beyond the text. */
export interface MarkdownIn {
  /** The item a link goes to when it is this app's item page, else null. */
  itemOf: (href: string) => number | null
  /** The people `@이름` may name. */
  users: readonly { id: number; displayName: string }[]
  /** The attachment a picture path was uploaded as, else null. */
  picture: (path: string) => number | null
}

/** One token of marked's lexer, as far as this file reads it. */
interface Tok {
  type: string
  raw: string
  text?: string
  tokens?: Tok[]
  [key: string]: unknown
}

let manager: MarkdownManager | null = null

/** marked's GFM lexer, which comes with @tiptap/markdown. The tokens are walked here; marked renders nothing. */
function lex(src: string): Tok[] {
  manager ??= new MarkdownManager({ extensions: [] })
  return manager.instance.lexer(src, { gfm: true, breaks: false, pedantic: false }) as unknown as Tok[]
}

// ---- out

type Mark = { type: string; attrs?: Record<string, unknown> }
type Where = 'paragraph' | 'heading' | 'cell'

/** The marks markdown writes around text, outermost first; `code` is the text itself. */
const ORDER = ['link', 'bold', 'italic', 'strike', 'underline']
/** Marks written as delimiter runs, with the HTML that says the same where CommonMark would not read the run. */
const DELIM: Record<string, { md: string; open: string; close: string; char: string }> = {
  bold: { md: '**', open: '<strong>', close: '</strong>', char: '*' },
  italic: { md: '*', open: '<em>', close: '</em>', char: '*' },
  strike: { md: '~~', open: '<del>', close: '</del>', char: '~' },
}
const PICTURE_EXT = /\.(png|jpe?g|gif|webp|bmp)$/i
const LANGUAGE = /^[A-Za-z0-9_+#.-]{1,40}$/
const WORD = /[\p{L}\p{N}]/u
const SPACE = /\s/u
const PUNCT = /[\p{P}\p{S}]/u
/** An empty paragraph: markdown has no empty block, so a non-breaking space stands for it. */
const EMPTY_PARAGRAPH = '&nbsp;'
const IO_MISSING = '화면 IO 항목'

/**
 * The document as GFM markdown, and the pictures it links (`images/<id>.<ext>`, the file to put beside it). Chips
 * become a link to the item's page (`#코드 이름`) and `@이름`; an IO view becomes a table of its rows now.
 */
export function toMarkdown(doc: RichNode, out: MarkdownOut): { markdown: string; pictures: { id: number; path: string }[] } {
  const blocks = doc.content ?? []
  if (blocks.length === 0 || (blocks.length === 1 && blocks[0].type === 'paragraph' && !blocks[0].content?.length)) {
    return { markdown: '', pictures: [] }
  }
  const w = new Writer(out)
  const markdown = w.blocks(blocks, false)
  return { markdown: markdown ? `${markdown}\n` : '', pictures: [...w.pictures].map(([id, path]) => ({ id, path })) }
}

class Writer {
  readonly pictures = new Map<number, string>()
  constructor(private readonly out: MarkdownOut) {}

  blocks(nodes: RichNode[], inItem: boolean): string {
    let s = ''
    let prev: RichNode | null = null
    for (const n of nodes) {
      const b = this.block(n, prev)
      if (b === '') continue
      if (s) s += inItem && prev?.type === 'paragraph' && interrupts(n) ? '\n' : '\n\n'
      s += b
      prev = n
    }
    return s
  }

  private block(n: RichNode, prev: RichNode | null): string {
    switch (n.type) {
      case 'paragraph':
        return this.inline(n.content ?? [], 'paragraph') || EMPTY_PARAGRAPH
      case 'heading': {
        const text = this.inline(n.content ?? [], 'heading')
        return '#'.repeat(clamp(n.attrs?.level, 1, 3, 1)) + (text ? ` ${text}` : '')
      }
      case 'codeBlock':
        return codeBlock(plain(n), n.attrs?.language)
      case 'blockquote':
        return this.blocks(n.content ?? [], false).split('\n').map((l) => (l ? `> ${l}` : '>')).join('\n') || '>'
      case 'bulletList': {
        const marker = prev?.type === 'bulletList' ? '* ' : '- ' // another marker starts another list
        return this.list(n, () => marker)
      }
      case 'orderedList': {
        const start = clamp(n.attrs?.start, 0, 1_000_000, 1)
        const delim = prev?.type === 'orderedList' ? ') ' : '. '
        return this.list(n, (i) => `${start + i}${delim}`)
      }
      case 'horizontalRule':
        return '---'
      case 'table':
        return this.table(n)
      case 'image':
        return this.image(n)
      case 'screenIo': {
        const io = this.out.ioTable(typeof n.attrs?.screen === 'number' ? n.attrs.screen : null)
        return io ? gridTable([io.columns.map(cellText), ...io.rows.map((r) => r.map(cellText))], []) : IO_MISSING
      }
      default:
        return n.content ? this.blocks(n.content, false) : ''
    }
  }

  private list(n: RichNode, marker: (i: number) => string): string {
    const items = n.content ?? []
    const tight = items.every((it) => {
      const c = it.content ?? []
      return c[0]?.type === 'paragraph' && (c.length === 1 || (c.length === 2 && interrupts(c[1])))
    })
    return items.map((it, i) => {
      const m = marker(i)
      const pad = ' '.repeat(m.length)
      return this.blocks(it.content ?? [], true).split('\n').map((l, k) => (k === 0 ? m + l : l ? pad + l : '')).join('\n').trimEnd()
    }).join(tight ? '\n' : '\n\n')
  }

  private image(n: RichNode): string {
    const id = attachmentIdOf(n.attrs?.src)
    if (id === null) return ''
    const alt = typeof n.attrs?.alt === 'string' ? n.attrs.alt : ''
    let path = this.pictures.get(id)
    if (!path) {
      path = `images/${id}.${(PICTURE_EXT.exec(alt)?.[1] ?? 'png').toLowerCase()}`
      this.pictures.set(id, path)
    }
    const title = typeof n.attrs?.title === 'string' && n.attrs.title ? ` "${n.attrs.title.replace(/[\\"]/g, '\\$&')}"` : ''
    return `![${escapeText(alt.replace(/\n/g, ' '), false, false)}](${dest(path)}${title})`
  }

  private table(n: RichNode): string {
    const rows: string[][] = []
    const aligns: (string | null)[] = []
    const covered: number[] = [] // per column: rows still under a cell spanning down from above
    for (const r of n.content ?? []) {
      const cells: string[] = []
      let col = 0
      const skipCovered = () => {
        while ((covered[col] ?? 0) > 0) {
          covered[col]--
          cells.push('')
          col++
        }
      }
      for (const c of r.content ?? []) {
        skipCovered()
        const span = clamp(c.attrs?.colspan, 1, 1000, 1)
        const down = clamp(c.attrs?.rowspan, 1, 1000, 1)
        if (aligns[col] === undefined) aligns[col] = alignOf(c.attrs?.align)
        cells.push(this.cell(c))
        for (let k = 0; k < span; k++) {
          if (k > 0) cells.push('')
          if (down > 1) covered[col] = down - 1
          col++
        }
      }
      skipCovered()
      for (; col < covered.length; col++) if ((covered[col] ?? 0) > 0) covered[col]--
      rows.push(cells)
    }
    return gridTable(rows, aligns)
  }

  /** A cell's blocks on one line: `<br>` between them (a picture needs none), lists and code as their lines of text. */
  private cell(c: RichNode): string {
    const parts: { s: string; picture: boolean }[] = []
    const add = (b: RichNode) => {
      switch (b.type) {
        case 'paragraph':
        case 'heading':
          parts.push({ s: this.inline(b.content ?? [], 'cell'), picture: false })
          return
        case 'image':
          parts.push({ s: this.image(b), picture: true })
          return
        case 'codeBlock':
          for (const line of plain(b).split('\n')) parts.push({ s: cellText(line), picture: false })
          return
        case 'horizontalRule':
          return
        case 'screenIo':
          parts.push({ s: IO_MISSING, picture: false })
          return
        default:
          for (const k of b.content ?? []) add(k)
      }
    }
    for (const b of c.content ?? []) add(b)
    let s = ''
    parts.forEach((p, i) => {
      if (i > 0 && !p.picture && !parts[i - 1].picture) s += '<br>'
      s += p.s
    })
    return s
  }

  /** Inline content: marks as delimiter runs (HTML where CommonMark would not read them), chips, breaks. */
  private inline(nodes: RichNode[], where: Where): string {
    const pieces = trimLineEnds(nodes.filter((n) => n.type !== 'text' || n.text))
    const segs: Seg[] = []
    const active: { mark: Mark; pair: number }[] = []
    let pairs = 0
    let lineSegs = 0
    const push = (s: Seg) => {
      segs.push(s)
      lineSegs++
    }
    pieces.forEach((n, idx) => {
      const want = markupOf(n)
      let k = 0
      while (k < active.length && k < want.length && sameMark(active[k].mark, want[k])) k++
      while (active.length > k) {
        const a = active.pop()!
        push({ k: 'd', mark: a.mark, open: false, pair: a.pair })
      }
      for (const m of want.slice(k)) {
        const pair = pairs++
        active.push({ mark: m, pair })
        push({ k: 'd', mark: m, open: true, pair })
      }
      if (n.type === 'hardBreak') {
        const html = where !== 'paragraph' || idx === 0 || idx === pieces.length - 1
        push({ k: 's', s: html ? '<br>' : '\\\n' })
        if (!html) lineSegs = 0
        return
      }
      push({ k: 's', s: this.piece(n, lineSegs === 0, where) })
    })
    while (active.length) {
      const a = active.pop()!
      segs.push({ k: 'd', mark: a.mark, open: false, pair: a.pair })
    }
    return render(segs)
  }

  private piece(n: RichNode, lineStart: boolean, where: Where): string {
    const heading = where === 'heading'
    const flat = (s: string) => (where === 'paragraph' ? s : s.replace(/\n/g, ' '))
    switch (n.type) {
      case 'text': {
        const text = flat(n.text ?? '')
        return n.marks?.some((m) => m.type === 'code') ? codeSpan(text) : escapeText(text, lineStart, heading)
      }
      case 'itemMention': {
        const id = Number(n.attrs?.id)
        const label = typeof n.attrs?.label === 'string' ? n.attrs.label : null
        return `[#${escapeText(flat(this.out.itemText(id, label)), false, heading)}](${dest(this.out.itemUrl(id))})`
      }
      case 'userMention': {
        const label = typeof n.attrs?.label === 'string' ? n.attrs.label : null
        return `@${escapeText(flat(this.out.userName(Number(n.attrs?.id), label)), false, heading)}`
      }
      default:
        return ''
    }
  }
}

type Seg = { k: 's'; s: string } | { k: 'd'; mark: Mark; open: boolean; pair: number }

/** The marks written around a piece, outermost first. A chip is a link itself; a code span holds no markup. */
function markupOf(n: RichNode): Mark[] {
  return (n.marks ?? [])
    .filter((m) => ORDER.includes(m.type) && !(m.type === 'link' && n.type !== 'text'))
    .sort((a, b) => ORDER.indexOf(a.type) - ORDER.indexOf(b.type))
}

function sameMark(a: Mark, b: Mark): boolean {
  return a.type === b.type && (a.type !== 'link' || (a.attrs?.href === b.attrs?.href && (a.attrs?.title ?? null) === (b.attrs?.title ?? null)))
}

/** Spaces at the end of a line say nothing in markdown (and two of them break the line), so they go. */
function trimLineEnds(nodes: RichNode[]): RichNode[] {
  const out = [...nodes]
  const trimBefore = (end: number) => {
    let i = end - 1
    while (i >= 0 && out[i].type === 'text' && !out[i].marks?.some((m) => m.type === 'code')) {
      const text = (out[i].text ?? '').replace(/[ \t]+$/, '')
      if (text) {
        out[i] = { ...out[i], text }
        return
      }
      out.splice(i, 1)
      i--
    }
  }
  for (let i = out.length - 1; i >= 0; i--) if (out[i].type === 'hardBreak') trimBefore(i)
  trimBefore(out.length)
  return out
}

/** The segments as text: each delimiter pair as markdown, or as HTML when CommonMark would not read it so. */
function render(segs: Seg[]): string {
  const html = new Set<number>()
  const charAt = (i: number, step: -1 | 1): string => {
    for (let j = i + step; j >= 0 && j < segs.length; j += step) {
      const s = segs[j]
      if (s.k === 'd') return '*' // every delimiter, markdown or HTML, starts and ends with punctuation
      if (s.s) return step < 0 ? s.s[s.s.length - 1] : s.s[0]
    }
    return ' ' // the start or end of a line reads as whitespace
  }
  const openAt = new Map<number, number>()
  segs.forEach((s, i) => {
    if (s.k !== 'd' || !DELIM[s.mark.type]) return
    if (s.open) {
      openAt.set(s.pair, i)
      // a run that closes one pair and opens another of the same character reads as one run
      for (let j = i - 1; j >= 0 && segs[j].k === 'd'; j--) if (closesSame(segs[j], s)) html.add(s.pair)
      for (let j = i + 1; j < segs.length && segs[j].k === 'd'; j++) if (closesSame(segs[j], s)) html.add(s.pair)
      return
    }
    const o = openAt.get(s.pair)!
    if (!leftFlanking(charAt(o, -1), charAt(o, 1)) || !rightFlanking(charAt(i, -1), charAt(i, 1))) html.add(s.pair)
  })
  let out = ''
  for (const s of segs) {
    if (s.k === 's') {
      out += s.s
      continue
    }
    const d = DELIM[s.mark.type]
    if (d) out += html.has(s.pair) ? (s.open ? d.open : d.close) : d.md
    else if (s.mark.type === 'underline') out += s.open ? '<u>' : '</u>'
    else if (s.mark.type === 'link') {
      const title = typeof s.mark.attrs?.title === 'string' && s.mark.attrs.title ? ` "${s.mark.attrs.title.replace(/[\\"]/g, '\\$&')}"` : ''
      out += s.open ? '[' : `](${dest(String(s.mark.attrs?.href ?? ''))}${title})`
    }
  }
  return out
}

function closesSame(other: Seg, open: Seg & { k: 'd' }): boolean {
  return other.k === 'd' && !other.open && other.pair !== open.pair && DELIM[other.mark.type]?.char === DELIM[open.mark.type].char
}

const leftFlanking = (prev: string, next: string) => !SPACE.test(next) && (!PUNCT.test(next) || SPACE.test(prev) || PUNCT.test(prev))
const rightFlanking = (prev: string, next: string) => !SPACE.test(prev) && (!PUNCT.test(prev) || SPACE.test(next) || PUNCT.test(next))

/** Text that markdown reads back as itself. `lineStart`: nothing before it on its line. */
function escapeText(s: string, lineStart: boolean, heading: boolean): string {
  let r = ''
  for (let i = 0; i < s.length; i++) {
    const c = s[i]
    switch (c) {
      case '\\': case '*': case '[': case ']': case '<': case '`': case '~':
        r += `\\${c}`
        break
      case '_': // inside a word it is never emphasis
        r += WORD.test(s[i - 1] ?? '') && WORD.test(s[i + 1] ?? '') ? '_' : '\\_'
        break
      case '&': // only what would read as a character reference
        r += /^&(?:#[0-9]{1,7}|#[xX][0-9a-fA-F]{1,6}|[A-Za-z][A-Za-z0-9]{0,31});/.test(s.slice(i)) ? '&amp;' : '&'
        break
      case '@': // before a name it would come back as a person's chip, before a domain as a mail link
        r += SPACE.test(s[i + 1] ?? ' ') ? '@' : '\\@'
        break
      case '#':
        r += heading ? '\\#' : '#'
        break
      case '!': // before a link it would be a picture
        r += i === s.length - 1 ? '\\!' : '!'
        break
      default:
        r += c
    }
  }
  r = r.replace(/([A-Za-z])(:\/\/)/g, '$1\\$2').replace(/(www)\./gi, '$1\\.') // no autolink of a plain address
  if (lineStart) {
    if (r[0] === ' ') r = `&#32;${r.slice(1)}`
    else if (r[0] === '\t') r = `&#9;${r.slice(1)}`
    else r = r.replace(/^([#>+=-])/, '\\$1').replace(/^(\d{1,9})([.)])/, '$1\\$2')
  }
  return r
}

/** A code span: a backtick run longer than any inside, with a space against a backtick or kept spaces at its ends. */
function codeSpan(text: string): string {
  const fence = '`'.repeat(Math.max(0, ...(text.match(/`+/g) ?? []).map((r) => r.length)) + 1)
  const pad = text.startsWith('`') || text.endsWith('`') || (text.startsWith(' ') && text.endsWith(' ') && text.trim() !== '') ? ' ' : ''
  return fence + pad + text + pad + fence
}

function codeBlock(text: string, language: unknown): string {
  const fence = '`'.repeat(Math.max(3, Math.max(0, ...(text.match(/`+/g) ?? []).map((r) => r.length)) + 1))
  const lang = typeof language === 'string' && LANGUAGE.test(language) ? language : ''
  return text === '' ? `${fence}${lang}\n${fence}` : `${fence}${lang}\n${text}\n${fence}`
}

/** A link destination: in angle brackets when it holds a space, a parenthesis or an angle bracket. */
function dest(href: string): string {
  return /[\s()<>]/.test(href) || href === '' ? `<${href.replace(/[\\<>]/g, '\\$&')}>` : href.replace(/\\/g, '\\\\')
}

/** Plain text in a table cell. */
const cellText = (s: string) => escapeText(s.replace(/\n/g, ' '), true, false)

/** A GFM table of cells already written; the first row is its header. */
function gridTable(rows: string[][], aligns: (string | null)[]): string {
  const width = Math.max(1, ...rows.map((r) => r.length))
  const line = (cells: string[]) => `| ${Array.from({ length: width }, (_, i) => (cells[i] ?? '').replace(/\|/g, '\\|')).join(' | ')} |`
  const delim = Array.from({ length: width }, (_, i) => {
    const a = aligns[i]
    return a === 'left' ? ':---' : a === 'center' ? ':---:' : a === 'right' ? '---:' : '---'
  })
  return [line(rows[0] ?? []), `| ${delim.join(' | ')} |`, ...rows.slice(1).map(line)].join('\n')
}

const alignOf = (v: unknown) => (v === 'left' || v === 'center' || v === 'right' ? v : null)

function clamp(v: unknown, min: number, max: number, dflt: number): number {
  return typeof v === 'number' && Number.isInteger(v) ? Math.min(max, Math.max(min, v)) : dflt
}

/** Whether a list may follow a paragraph line in a list item without a blank line between (CommonMark). */
function interrupts(n: RichNode): boolean {
  return n.type === 'bulletList' || (n.type === 'orderedList' && clamp(n.attrs?.start, 0, 1_000_000, 1) === 1)
}

/** The text of a node's text children (a code block's code). */
const plain = (n: RichNode) => (n.content ?? []).map((c) => c.text ?? '').join('')

// ---- in

/** The item an href names when it is this app's item page (absolute on `origin`, or a path), else null. */
export function itemIdOfHref(href: string, origin: string): number | null {
  if (!(href.startsWith('/') && !href.startsWith('//')) && !/^https?:\/\//i.test(href)) return null
  try {
    const base = new URL(origin)
    const u = new URL(href, base)
    if (u.origin !== base.origin || u.search || u.hash) return null
    const m = /^\/items\/([1-9][0-9]{0,15})$/.exec(u.pathname)
    return m ? Number(m[1]) : null
  } catch {
    return null
  }
}

/** The picture paths a markdown names relative to itself (not web addresses or this app's paths), each once, in order. */
export function picturesIn(markdown: string): string[] {
  const out = new Set<string>()
  const walk = (toks: Tok[] | undefined) => {
    for (const t of toks ?? []) {
      if (t.type === 'image' && typeof t.href === 'string' && relative(t.href)) out.add(t.href)
      walk(t.tokens)
      if (t.type === 'list') for (const it of t.items as Tok[]) walk(it.tokens)
      if (t.type === 'table') for (const c of [...(t.header as Tok[]), ...(t.rows as Tok[][]).flat()]) walk(c.tokens)
    }
  }
  walk(lex(markdown))
  return [...out]
}

const relative = (href: string) => href !== '' && !/^[a-z][a-z0-9+.-]*:/i.test(href) && !href.startsWith('/') && !href.startsWith('#')

/**
 * A document from GFM markdown, always one the schema takes: what it cannot hold (raw HTML, footnotes, task boxes, a
 * picture whose file is not there, a link the server refuses) comes in as its text. A link to this app's item page is
 * an item chip, `@이름` of exactly one person a person chip, a picture the file uploaded for its path.
 */
export function fromMarkdown(markdown: string, into: MarkdownIn): RichNode {
  const content = new Reader(into).blocks(lex(markdown.replace(/^\uFEFF/, '')))
  return { type: 'doc', content: content.length ? content : [{ type: 'paragraph' }] }
}

/** Inline content as it is read: text, chips and breaks, and pictures that stand as blocks of their own. */
type Piece = RichNode | { picture: RichNode }

const TAG_MARKS: Record<string, string> = { u: 'underline', strong: 'bold', b: 'bold', em: 'italic', i: 'italic', del: 'strike', s: 'strike' }

class Reader {
  /** A task item's box, put in front of its first paragraph's text. */
  private box: string | null = null
  /** Marks opened by HTML tags in the block being read, by how many times. */
  private tagged = new Map<string, number>()
  private inLink = 0
  private readonly names: Map<string, number[]>

  constructor(private readonly into: MarkdownIn) {
    this.names = new Map()
    for (const u of into.users) {
      if (!u.displayName) continue
      this.names.set(u.displayName, [...(this.names.get(u.displayName) ?? []), u.id])
    }
  }

  blocks(tokens: Tok[]): RichNode[] {
    const out: RichNode[] = []
    for (const t of tokens) {
      switch (t.type) {
        case 'space':
          break
        case 'paragraph':
        case 'text':
          out.push(...this.paragraph(t.tokens ?? [{ type: 'text', raw: t.raw, text: t.text ?? t.raw }], t.raw, true))
          break
        case 'checkbox':
          this.box = t.raw
          break
        case 'heading': {
          const content = this.inlineOf(t.tokens ?? [], false)
          out.push({ type: 'heading', attrs: { level: Math.min(3, Math.max(1, Number(t.depth) || 1)) }, ...(content.length ? { content } : {}) })
          break
        }
        case 'code': {
          const lang = String(t.lang ?? '').trim().split(/\s+/)[0]
          const text = t.text ?? ''
          out.push({ type: 'codeBlock', attrs: { language: LANGUAGE.test(lang) ? lang : null }, ...(text ? { content: [{ type: 'text', text }] } : {}) })
          break
        }
        case 'blockquote': {
          const content = this.blocks(t.tokens ?? [])
          out.push({ type: 'blockquote', content: content.length ? content : [{ type: 'paragraph' }] })
          break
        }
        case 'list':
          out.push(this.list(t))
          break
        case 'hr':
          out.push({ type: 'horizontalRule' })
          break
        case 'table':
          out.push(this.table(t))
          break
        case 'html':
          out.push(/^<br\s*\/?>$/i.test((t.text ?? '').trim()) ? { type: 'paragraph', content: [{ type: 'hardBreak' }] } : lines(t.raw))
          break
        case 'def': // a link definition is in the links it defines; a footnote's stays as it was written
          if (String(t.tag).startsWith('^')) out.push(lines(t.raw))
          break
        default:
          if (t.raw.trim()) out.push(lines(t.raw))
      }
    }
    if (this.box) {
      out.push({ type: 'paragraph', content: [{ type: 'text', text: this.box }] })
      this.box = null
    }
    return out
  }

  private list(t: Tok): RichNode {
    const content = (t.items as Tok[]).map((it): RichNode => {
      let blocks = this.blocks(it.tokens ?? [])
      if (blocks[0]?.type !== 'paragraph') blocks = [{ type: 'paragraph' }, ...blocks]
      return { type: 'listItem', content: blocks }
    })
    if (!t.ordered) return { type: 'bulletList', content }
    const start = typeof t.start === 'number' ? Math.min(1_000_000, Math.max(0, t.start)) : 1
    return { type: 'orderedList', attrs: { start }, content }
  }

  private table(t: Tok): RichNode {
    const align = t.align as (string | null)[]
    const row = (cells: Tok[], header: boolean): RichNode => ({
      type: 'tableRow',
      content: cells.map((c, i) => {
        const blocks = this.paragraph(c.tokens ?? [], String(c.text ?? ''), true)
        return { type: header ? 'tableHeader' : 'tableCell', attrs: alignOf(align[i]) ? { align: align[i] } : {}, content: blocks }
      }),
    })
    return { type: 'table', content: [row(t.header as Tok[], true), ...(t.rows as Tok[][]).map((r) => row(r, false))] }
  }

  /** A paragraph's inline tokens: one paragraph, or paragraphs and the pictures between them. */
  private paragraph(tokens: Tok[], raw: string, pictures: boolean): RichNode[] {
    if (raw.trim() === EMPTY_PARAGRAPH) return [{ type: 'paragraph' }]
    this.tagged = new Map()
    const pieces: Piece[] = []
    if (this.box) {
      pieces.push({ type: 'text', text: this.box })
      this.box = null
    }
    this.inline(tokens, [], pieces, pictures)
    if (!pieces.some((p) => 'picture' in p)) {
      const content = merge(pieces as RichNode[])
      return [{ type: 'paragraph', ...(content.length ? { content } : {}) }]
    }
    const out: RichNode[] = []
    let run: RichNode[] = []
    const flush = () => {
      if (run.some((n) => n.type !== 'text' || (n.text ?? '').trim())) out.push({ type: 'paragraph', content: merge(run) })
      run = []
    }
    for (const p of pieces) {
      if ('picture' in p) {
        flush()
        out.push(p.picture)
      } else run.push(p)
    }
    flush()
    return out
  }

  private inlineOf(tokens: Tok[], pictures: boolean): RichNode[] {
    this.tagged = new Map()
    const pieces: Piece[] = []
    this.inline(tokens, [], pieces, pictures)
    return merge(pieces as RichNode[])
  }

  private inline(tokens: Tok[], marks: Mark[], out: Piece[], pictures: boolean): void {
    for (const t of tokens) {
      switch (t.type) {
        case 'text':
          if (t.tokens?.length) this.inline(t.tokens, marks, out, pictures)
          else this.text(decode(String(t.text ?? '')).replace(/[ \t]*\n[ \t]*/g, ' '), marks, out, true)
          break
        case 'escape':
          this.text(String(t.text ?? ''), marks, out, false)
          break
        case 'strong':
          this.inline(t.tokens ?? [], [...marks, { type: 'bold' }], out, pictures)
          break
        case 'em':
          this.inline(t.tokens ?? [], [...marks, { type: 'italic' }], out, pictures)
          break
        case 'del':
          this.inline(t.tokens ?? [], [...marks, { type: 'strike' }], out, pictures)
          break
        case 'codespan': {
          const text = String(t.text ?? '')
          if (text) out.push({ type: 'text', text, marks: [{ type: 'code' }] }) // code takes no other mark
          break
        }
        case 'br':
          out.push(withMarks({ type: 'hardBreak' }, this.marks(marks)))
          break
        case 'link':
          this.link(t, marks, out, pictures)
          break
        case 'image': {
          const id = pictures && typeof t.href === 'string' ? this.into.picture(t.href) : null
          if (id === null) this.text(t.raw, marks, out, false)
          else {
            const alt = merge(this.collect(t.tokens ?? [])).map((n) => n.text ?? '').join('')
            const title = typeof t.title === 'string' && t.title ? t.title : null
            out.push({ picture: { type: 'image', attrs: { src: attachmentSrc(id), alt, title } } })
          }
          break
        }
        case 'html':
          this.tag(String(t.text ?? t.raw), marks, out)
          break
        default:
          this.text(t.raw, marks, out, false)
      }
    }
  }

  /** The plain pieces of some tokens, for a picture's alt. */
  private collect(tokens: Tok[]): RichNode[] {
    const out: Piece[] = []
    this.inLink++
    this.inline(tokens, [], out, false)
    this.inLink--
    return out.filter((p): p is RichNode => !('picture' in p) && p.type === 'text').map((n) => ({ type: 'text', text: n.text }))
  }

  private link(t: Tok, marks: Mark[], out: Piece[], pictures: boolean) {
    const href = String(t.href ?? '')
    if (t.raw.startsWith('[^')) { // a footnote reference
      this.text(t.raw, marks, out, false)
      return
    }
    const id = this.into.itemOf(href)
    if (id !== null) {
      const text = merge(this.collect(t.tokens ?? [])).map((n) => n.text ?? '').join('')
      out.push(withMarks({ type: 'itemMention', attrs: { id, label: chipLabel(text.replace(/^#/, '')) } }, this.marks(marks)))
      return
    }
    const title = typeof t.title === 'string' && t.title ? t.title : undefined
    this.inLink++
    this.inline(t.tokens ?? [], allowedHref(href) ? [...marks, { type: 'link', attrs: { href, ...(title ? { title } : {}) } }] : marks, out, pictures)
    this.inLink--
  }

  /** An inline HTML tag: the marks the document holds, and a line break; anything else is its text. */
  private tag(html: string, marks: Mark[], out: Piece[]) {
    const m = /^<(\/?)([a-zA-Z][a-zA-Z0-9]*)\s*(\/?)>$/.exec(html.trim())
    const name = m?.[2].toLowerCase()
    if (m && name === 'br' && !m[1]) {
      out.push(withMarks({ type: 'hardBreak' }, this.marks(marks)))
      return
    }
    const mark = name ? TAG_MARKS[name] : undefined
    if (m && mark && !m[3]) {
      const n = this.tagged.get(mark) ?? 0
      this.tagged.set(mark, m[1] ? Math.max(0, n - 1) : n + 1)
      return
    }
    this.text(html, marks, out, false)
  }

  /** The marks a piece gets: those of the tokens around it and of the HTML tags open. */
  private marks(marks: Mark[]): Mark[] {
    const all = [...marks]
    for (const [type, n] of this.tagged) if (n > 0 && !all.some((m) => m.type === type)) all.push({ type })
    return all
  }

  /** Text, with `@이름` of exactly one person made a chip when `people` (not escaped, not in a link). */
  private text(text: string, marks: Mark[], out: Piece[], people: boolean) {
    if (!text) return
    const ms = this.marks(marks)
    if (!people || this.inLink > 0 || !text.includes('@')) {
      out.push(withMarks({ type: 'text', text }, ms))
      return
    }
    let from = 0
    for (let i = text.indexOf('@'); i >= 0; i = text.indexOf('@', i + 1)) {
      const before = i > 0 ? text[i - 1] : lastChar(out)
      if (before && WORD.test(before)) continue
      let name: string | null = null
      for (const n of this.names.keys()) if (text.startsWith(n, i + 1) && (!name || n.length > name.length)) name = n
      const ids = name ? this.names.get(name)! : []
      if (!name || ids.length !== 1) continue
      if (i > from) out.push(withMarks({ type: 'text', text: text.slice(from, i) }, ms))
      out.push(withMarks({ type: 'userMention', attrs: { id: ids[0], label: chipLabel(name) } }, ms.filter((m) => m.type !== 'code')))
      from = i + 1 + name.length
      i = from - 1
    }
    if (from < text.length) out.push(withMarks({ type: 'text', text: text.slice(from) }, ms))
  }
}

function withMarks(n: RichNode, marks: Mark[]): RichNode {
  return marks.length ? { ...n, marks: marks.map((m) => ({ ...m })) } : n
}

function lastChar(out: Piece[]): string {
  const last = out[out.length - 1]
  return last && !('picture' in last) && last.type === 'text' ? (last.text ?? '').slice(-1) : ''
}

/** Adjacent text with the same marks as one text node. */
function merge(nodes: RichNode[]): RichNode[] {
  const out: RichNode[] = []
  for (const n of nodes) {
    const prev = out[out.length - 1]
    if (prev && prev.type === 'text' && n.type === 'text' && JSON.stringify(markKey(prev)) === JSON.stringify(markKey(n))) {
      out[out.length - 1] = { ...prev, text: (prev.text ?? '') + (n.text ?? '') }
    } else out.push(n)
  }
  return out
}

const markKey = (n: RichNode) => (n.marks ?? []).map((m) => [m.type, m.attrs?.href ?? null, m.attrs?.title ?? null]).sort()

/** Source kept as text: a paragraph, its lines joined by breaks. */
function lines(raw: string): RichNode {
  const content: RichNode[] = []
  raw.replace(/\n+$/, '').split('\n').forEach((line, i) => {
    if (i > 0) content.push({ type: 'hardBreak' })
    if (line) content.push({ type: 'text', text: line })
  })
  return { type: 'paragraph', ...(content.length ? { content } : {}) }
}

const NAMED: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: '\u00a0' }

/** Character references as CommonMark reads them; a name it would not know stays as written. */
function decode(s: string): string {
  if (!s.includes('&')) return s
  return s.replace(/&(?:#([0-9]{1,7})|#[xX]([0-9a-fA-F]{1,6})|([A-Za-z][A-Za-z0-9]{0,31}));/g, (all, dec, hex, name) => {
    if (name !== undefined) return NAMED[name] ?? all
    const cp = dec !== undefined ? Number(dec) : parseInt(hex, 16)
    return cp > 0 && cp <= 0x10ffff && (cp < 0xd800 || cp > 0xdfff) ? String.fromCodePoint(cp) : '\ufffd'
  })
}

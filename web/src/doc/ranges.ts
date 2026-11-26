import type { Node as PMNode } from '@tiptap/pm/model'
import type { EditorState } from '@tiptap/pm/state'
import { absolutePositionToRelativePosition, relativePositionToAbsolutePosition, ySyncPluginKey } from '@tiptap/y-tiptap'
import { fromBase64, toBase64 } from 'lib0/buffer'
import * as Y from 'yjs'
import type { RangeAnchor } from '../comments/types'

/** The longest quote a range thread keeps (req.comment.RangeAnchor.MAX_QUOTE), the cut one's `…` included. */
export const QUOTE_MAX = 200

/** A range of the editor's document, as ProseMirror positions; `from` < `to`. */
export interface Span {
  from: number
  to: number
}

/**
 * Where an anchor's words are now: a span; `gone` when they were deleted; `pending` while this side has not yet
 * received the change that wrote them.
 */
export type Where = Span | 'gone' | 'pending'

/** Whether two anchors of one thread name the same place (the quote never changes). */
export const samePlace = (a: RangeAnchor, b: RangeAnchor) => a.start === b.start && a.end === b.end

/** The quote of the selected text: chips as their text, white space as one space, cut to {@link QUOTE_MAX}. */
export function quoteOf(doc: PMNode, from: number, to: number): string {
  const text = doc.textBetween(from, to, ' ', (leaf) => {
    const label = leaf.attrs.label
    if (typeof label !== 'string') return ' '
    return (leaf.type.name === 'userMention' ? '@' : '#') + label
  }).replace(/\s+/g, ' ').trim()
  const chars = [...text]
  return chars.length > QUOTE_MAX ? chars.slice(0, QUOTE_MAX - 1).join('') + '…' : text
}

function yState(state: EditorState) {
  const y = ySyncPluginKey.getState(state)
  return y?.binding ? { doc: y.doc, type: y.type, mapping: y.binding.mapping } : null
}

/**
 * The selection `from`..`to` of a document bound to Yjs, as an anchor: the start tied to the first selected character,
 * the end to the last one, so text typed right before or after the range stays out of it. Null when nothing but
 * pictures and views is selected.
 */
export function anchorOf(state: EditorState, from: number, to: number): RangeAnchor | null {
  const y = yState(state)
  if (!y || from >= to) return null
  const quote = quoteOf(state.doc, from, to)
  if (!quote) return null
  const tied = (pos: number, assoc: number) => {
    const rel = absolutePositionToRelativePosition(pos, y.type, y.mapping)
    const abs = Y.createAbsolutePositionFromRelativePosition(rel, y.doc)
    return Y.encodeRelativePosition(abs ? Y.createRelativePositionFromTypeIndex(abs.type, abs.index, assoc) : rel)
  }
  return { kind: 'range', start: toBase64(tied(from, 0)), end: toBase64(tied(to, -1)), quote }
}

const decoded = new WeakMap<RangeAnchor, [Y.RelativePosition, Y.RelativePosition] | null>()

function positions(a: RangeAnchor): [Y.RelativePosition, Y.RelativePosition] | null {
  let p = decoded.get(a)
  if (p === undefined) {
    try {
      p = [Y.decodeRelativePosition(fromBase64(a.start)), Y.decodeRelativePosition(fromBase64(a.end))]
    } catch {
      p = null
    }
    decoded.set(a, p)
  }
  return p
}

/** Whether the change that wrote what `rel` points at has not reached this `Y.Doc` yet. */
function unseen(doc: Y.Doc, rel: Y.RelativePosition): boolean {
  const id = rel.item ?? rel.type
  return id !== null && Y.getState(doc.store, id.client) <= id.clock
}

/**
 * Each document's answers, as one change asks for all threads several times (the change, the highlights, the panel)
 * and y-tiptap walks every paragraph before the words for each. A document stands for one state of the Y.Doc: y-sync
 * makes a new one for each change it writes or receives, and nothing asks about a change before y-sync writes it.
 */
const answers = new WeakMap<PMNode, WeakMap<RangeAnchor, Where>>()

/** Where the anchor's words are in the live document now, from its relative positions. */
export function whereOf(state: EditorState, anchor: RangeAnchor): Where {
  let known = answers.get(state.doc)
  const hit = known?.get(anchor)
  if (hit !== undefined) return hit
  const w = resolve(state, anchor)
  if (!known) answers.set(state.doc, (known = new WeakMap()))
  known.set(anchor, w)
  return w
}

function resolve(state: EditorState, anchor: RangeAnchor): Where {
  const y = yState(state)
  const p = positions(anchor)
  if (!y || !p) return 'gone'
  // before the editor's first render from the Y.Doc, positions have nothing to map to
  if (unseen(y.doc, p[0]) || unseen(y.doc, p[1]) || (y.mapping.size === 0 && y.type.length > 0)) return 'pending'
  const from = relativePositionToAbsolutePosition(y.doc, y.type, p[0], y.mapping)
  const to = relativePositionToAbsolutePosition(y.doc, y.type, p[1], y.mapping)
  return from !== null && to !== null && from < to && to <= state.doc.content.size ? { from, to } : 'gone'
}

/**
 * Whether the anchor finds its words only through a deletion this side undid: Yjs follows its own undo's `redone` links,
 * and no other side has them, so there the anchor says the words are gone.
 */
export function undone(state: EditorState, anchor: RangeAnchor): boolean {
  const y = yState(state)
  const p = positions(anchor)
  if (!y || !p) return false
  return p.some((rel) => {
    if (rel.item === null || unseen(y.doc, rel)) return false
    const item = Y.getItem(y.doc.store, rel.item)
    return item instanceof Y.Item && item.redone !== null
  })
}

/**
 * Where `words` stand when the document holds them exactly once, read as {@link quoteOf} reads a selection: chips as
 * their text, white space as one space. Null when they are not there, or there more than once. A quote cut at
 * {@link QUOTE_MAX} is never found: where it ends is not known.
 */
export function findOnce(doc: PMNode, words: string): Span | null {
  if (!words || ([...words].length >= QUOTE_MAX && words.endsWith('…'))) return null
  let text = ''
  const starts: number[] = []
  const ends: number[] = []
  const put = (s: string, at: (i: number) => number) => {
    for (let i = 0; i < s.length; i++) {
      const space = /\s/.test(s[i])
      if (space && (text === '' || text.endsWith(' '))) continue
      text += space ? ' ' : s[i]
      starts.push(at(i))
      ends.push(at(i) + 1)
    }
  }
  doc.descendants((node, pos) => {
    if (node.isText) put(node.text!, (i) => pos + i)
    else if (node.isTextblock) put(' ', () => pos)
    else if (node.isLeaf) {
      const label = node.attrs.label
      put(typeof label === 'string' ? (node.type.name === 'userMention' ? '@' : '#') + label : ' ', () => pos)
    }
  })
  const i = text.indexOf(words)
  if (i < 0 || text.indexOf(words, i + 1) >= 0) return null
  return { from: starts[i], to: ends[i + words.length - 1] }
}

/**
 * After this side's save of a thread's new place was refused because someone moved it first: the anchor to save over
 * the server's. Null when the server's anchor finds the words here (it stands), or when this side cannot find them
 * either (it stands too); `pending` until this side has the change the server's anchor names. The words are where this
 * side's refused anchor says, else where the thread is drawn, else its quote where it occurs once.
 */
export function refound(state: EditorState, server: RangeAnchor, tried: RangeAnchor, drawn?: Span): RangeAnchor | null | 'pending' {
  const w = whereOf(state, server)
  if (w === 'pending') return 'pending'
  if (typeof w === 'object' && !undone(state, server)) return null
  const t = whereOf(state, tried)
  const span = (typeof t === 'object' && !undone(state, tried) ? t : null) ?? drawn ?? findOnce(state.doc, server.quote)
  const fresh = span && anchorOf(state, span.from, span.to)
  return fresh ? { ...fresh, quote: server.quote } : null
}

/**
 * Where the words of `span` in `before` are in `after`, when each document holds them exactly once: words that occur
 * once before a change and once after it are the same words, moved or written again. Null when they were deleted, or
 * occur more than once on either side.
 */
export function movedWords(before: PMNode, span: Span, after: PMNode): Span | null {
  const words = quoteOf(before, span.from, span.to)
  const was = findOnce(before, words)
  return was && was.from >= span.from && was.to <= span.to ? findOnce(after, words) : null
}

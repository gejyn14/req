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

/** Where the anchor's words are in the live document now, from its relative positions. */
export function whereOf(state: EditorState, anchor: RangeAnchor): Where {
  const y = yState(state)
  const p = positions(anchor)
  if (!y || !p) return 'gone'
  // before the editor's first render from the Y.Doc, positions have nothing to map to
  if (unseen(y.doc, p[0]) || unseen(y.doc, p[1]) || (y.mapping.size === 0 && y.type.length > 0)) return 'pending'
  const from = relativePositionToAbsolutePosition(y.doc, y.type, p[0], y.mapping)
  const to = relativePositionToAbsolutePosition(y.doc, y.type, p[1], y.mapping)
  return from !== null && to !== null && from < to && to <= state.doc.content.size ? { from, to } : 'gone'
}

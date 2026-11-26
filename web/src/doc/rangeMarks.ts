import { Extension } from '@tiptap/core'
import { Plugin, PluginKey, type EditorState, type Transaction } from '@tiptap/pm/state'
import { Decoration, DecorationSet, type EditorView } from '@tiptap/pm/view'
import { ySyncPluginKey } from '@tiptap/y-tiptap'
import type { RangeAnchor } from '../comments/types'
import { keymap, matches } from '../keymap'
import { whereOf } from './ranges'

/** A thread to highlight: its id and where it is. */
export interface RangeMark {
  id: number
  anchor: RangeAnchor
}

interface MarksState {
  marks: readonly RangeMark[]
  /** The thread marked from the panel or by a click: drawn stronger. */
  active: number | null
  /** The range a new thread is being written on, while its composer is open. */
  draft: RangeAnchor | null
  decorations: DecorationSet
}

/** What the page tells the plugin; each part it gives replaces that part. */
export type MarksMeta = Partial<Pick<MarksState, 'marks' | 'active' | 'draft'>>

export const rangeMarksKey = new PluginKey<MarksState>('rangeMarks')

function decorate(state: EditorState, s: Omit<MarksState, 'decorations'>): DecorationSet {
  const out: Decoration[] = []
  for (const m of s.marks) {
    const w = whereOf(state, m.anchor)
    if (typeof w === 'object') {
      out.push(Decoration.inline(w.from, w.to, { class: m.id === s.active ? 'drange on' : 'drange', 'data-thread': String(m.id) }))
    }
  }
  if (s.draft) {
    const w = whereOf(state, s.draft)
    if (typeof w === 'object') out.push(Decoration.inline(w.from, w.to, { class: 'drange draft' }))
  }
  return DecorationSet.create(state.doc, out)
}

/** Sends what changed to the plugin of `view`. */
export function setMarks(view: EditorView, meta: MarksMeta): void {
  view.dispatch(view.state.tr.setMeta(rangeMarksKey, meta))
}

/**
 * Highlights of the threads on the document's text. They are decorations, never content, so nothing reaches Yjs.
 * They are drawn again from the relative positions when the page sends new threads and whenever y-sync changes the
 * document from the Y.Doc (others' typing, undo, the first render): the Y.Doc is current then. On this person's own
 * typing the Y.Doc has not had the keystroke yet, so the highlights are mapped through the change instead, as
 * y-prosemirror's carets are. A click on one calls `onOpen` with its thread; keymap.comment calls `onComment`.
 */
export const RangeMarks = Extension.create<{ onOpen: (threadId: number) => void; onComment: () => void }>({
  name: 'rangeMarks',
  addOptions() {
    return { onOpen: () => {}, onComment: () => {} }
  },
  addProseMirrorPlugins() {
    const options = this.options
    return [
      new Plugin<MarksState>({
        key: rangeMarksKey,
        state: {
          init: () => ({ marks: [], active: null, draft: null, decorations: DecorationSet.empty }),
          apply: (tr: Transaction, prev, _old, state) => {
            const meta = tr.getMeta(rangeMarksKey) as MarksMeta | undefined
            const next = meta ? { ...prev, ...meta } : prev
            if (meta || tr.getMeta(ySyncPluginKey) !== undefined) return { ...next, decorations: decorate(state, next) }
            if (tr.docChanged) return { ...next, decorations: next.decorations.map(tr.mapping, tr.doc) }
            return next
          },
        },
        props: {
          decorations: (state) => rangeMarksKey.getState(state)?.decorations,
          handleDOMEvents: {
            click: (_view, event) => {
              const el = event.target instanceof Element ? event.target.closest('[data-thread]') : null
              if (el) options.onOpen(Number(el.getAttribute('data-thread')))
              return false
            },
          },
          handleKeyDown: (_view, event) => {
            if (!matches(event, keymap.comment)) return false
            options.onComment()
            return true
          },
        },
      }),
    ]
  },
})

import { Extension } from '@tiptap/core'
import { Plugin, PluginKey, type EditorState, type Transaction } from '@tiptap/pm/state'
import { AddMarkStep, RemoveMarkStep, ReplaceStep, type Mapping } from '@tiptap/pm/transform'
import { Decoration, DecorationSet, type EditorView } from '@tiptap/pm/view'
import { ySyncPluginKey } from '@tiptap/y-tiptap'
import type { RangeAnchor } from '../comments/types'
import { keymap, matches } from '../keymap'
import { anchorOf, findOnce, quoteOf, undone, whereOf, type Span } from './ranges'

/** A thread on the text: its id and where it is. A `hidden` one is kept on its words but not drawn. */
export interface RangeMark {
  id: number
  anchor: RangeAnchor
  hidden?: boolean
}

/**
 * What a change of this person's own did to the threads' words, settled once Yjs has the change (the plugin view's
 * update). Typing and deleting inside one paragraph, and marks, make none: Yjs keeps those places on every side.
 * - `mapped`: the document's structure changed (a join, a heading, a list, a new paragraph), and y-prosemirror may have
 *   written the words again as new Yjs items. ProseMirror's mapping says where each thread's words went (null: deleted).
 * - `replaced`: one step over the whole document (a restored version, 가져오기 바꾸기): no mapping, only the words each
 *   thread had just before.
 * - `undone`: Ctrl+Z or Ctrl+Y, which y-sync applies from Yjs. This side's Yjs follows what its undo brought back.
 * `done`: settled (the plugin view sets it; a change made before that is carried into the same trace).
 */
type Trace = { done: boolean } & (
  | { kind: 'mapped'; spans: Map<number, Span | null> }
  | { kind: 'replaced'; words: Map<number, string | null> }
  | { kind: 'undone' }
)

interface MarksState {
  marks: readonly RangeMark[]
  /** The thread marked from the panel or by a click: drawn stronger. */
  active: number | null
  /** The range a new thread is being written on, while its composer is open. */
  draft: RangeAnchor | null
  decorations: DecorationSet
  trace: Trace | null
}

/** What the page tells the plugin; each part it gives replaces that part. */
export type MarksMeta = Partial<Pick<MarksState, 'marks' | 'active' | 'draft'>>

export const rangeMarksKey = new PluginKey<MarksState>('rangeMarks')

function decorate(state: EditorState, s: Omit<MarksState, 'decorations' | 'trace'>): DecorationSet {
  const out: Decoration[] = []
  for (const m of s.marks) {
    if (m.hidden) continue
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

/** Whether the change may write words again as new Yjs items: anything but typing or deleting inside one paragraph, and marks. */
function rewrites(tr: Transaction): boolean {
  return tr.steps.some((step, i) => {
    if (step instanceof AddMarkStep || step instanceof RemoveMarkStep) return false
    if (!(step instanceof ReplaceStep)) return true
    const $from = tr.docs[i].resolve(step.from)
    let inline = step.slice.openStart === 0 && step.slice.openEnd === 0
    step.slice.content.forEach((n) => {
      inline &&= n.isInline
    })
    return !(inline && $from.parent.isTextblock && $from.sameParent(tr.docs[i].resolve(step.to)))
  })
}

/** Text put right before or after the words stays out of them, as the anchor's ends are tied. */
function mapped(s: Span | null, mapping: Mapping): Span | null {
  if (!s) return null
  const from = mapping.map(s.from, 1)
  const to = mapping.map(s.to, -1)
  return from < to ? { from, to } : null
}

function traceOf(old: EditorState, tr: Transaction, marks: readonly RangeMark[]): Trace {
  const was = marks.map((m) => {
    const w = whereOf(old, m.anchor)
    return [m.id, typeof w === 'object' ? w : null] as const
  })
  if (tr.steps.some((s, i) => s instanceof ReplaceStep && s.from === 0 && s.to === tr.docs[i].content.size)) {
    return { kind: 'replaced', done: false, words: new Map(was.map(([id, w]) => [id, w && quoteOf(old.doc, w.from, w.to)])) }
  }
  return { kind: 'mapped', done: false, spans: new Map(was.map(([id, w]) => [id, mapped(w, tr.mapping)])) }
}

const samePlace = (a: RangeAnchor, b: RangeAnchor) => a.start === b.start && a.end === b.end

/**
 * Highlights of the threads on the document's text. They are decorations, never content, so nothing reaches Yjs.
 * They are drawn again from the relative positions when the page sends new threads and whenever y-sync changes the
 * document from the Y.Doc (others' typing, undo, the first render): the Y.Doc is current then. On this person's own
 * typing the Y.Doc has not had the keystroke yet, so the highlights are mapped through the change instead, as
 * y-prosemirror's carets are.
 *
 * Words written again as new Yjs items (a join, a heading, a list, undo, a restored version) leave a thread's anchor
 * pointing at deleted items. The side whose own change did it finds the words (see {@link Trace}), draws the thread on
 * them and calls `onMove` with a new anchor for the page to save; every other side draws what the saved anchor says. A
 * thread whose words cannot be found that way stays where its anchor says, gone. A click on a highlight calls `onOpen`
 * with its thread; keymap.comment calls `onComment`.
 */
export const RangeMarks = Extension.create<{
  onOpen: (threadId: number) => void
  onComment: () => void
  onMove: (threadId: number, from: RangeAnchor, to: RangeAnchor) => void
}>({
  name: 'rangeMarks',
  addOptions() {
    return { onOpen: () => {}, onComment: () => {}, onMove: () => {} }
  },
  addProseMirrorPlugins() {
    const options = this.options
    /** The anchors this side moved each thread from, oldest first: an undo brings back the items one of them names. */
    const former = new Map<number, RangeAnchor[]>()

    /** Where the thread's words are when its anchor no longer says so; null when it does, or they cannot be found. */
    const movedTo = (state: EditorState, trace: Trace, m: RangeMark): Span | null => {
      const w = whereOf(state, m.anchor)
      const fine = typeof w === 'object' && !undone(state, m.anchor)
      if (trace.kind === 'mapped') {
        const s = trace.spans.get(m.id) ?? null
        return s && !(fine && w.from === s.from && w.to === s.to) ? s : null
      }
      if (fine) return null
      if (trace.kind === 'replaced') {
        const words = trace.words.get(m.id)
        return (words ? findOnce(state.doc, words) : null) ?? findOnce(state.doc, m.anchor.quote)
      }
      if (typeof w === 'object') return w
      for (const a of [...(former.get(m.id) ?? [])].reverse()) {
        const f = whereOf(state, a)
        if (typeof f === 'object') return f
      }
      return null
    }

    const settle = (view: EditorView, trace: Trace, marks: readonly RangeMark[]) => {
      const moves: { id: number; from: RangeAnchor; to: RangeAnchor }[] = []
      for (const m of marks) {
        const span = movedTo(view.state, trace, m)
        const fresh = span && anchorOf(view.state, span.from, span.to)
        if (fresh) moves.push({ id: m.id, from: m.anchor, to: { ...fresh, quote: m.anchor.quote } })
      }
      // a whole-document step mapped every highlight away, those that kept their words too
      if (!moves.length && trace.kind !== 'replaced') return
      // after this update: y-sync may be inside a Yjs transaction now
      queueMicrotask(() => {
        if (view.isDestroyed) return
        const to = new Map(moves.map((x) => [x.id, x]))
        const marks = rangeMarksKey.getState(view.state)?.marks ?? []
        setMarks(view, { marks: marks.map((m) => {
          const x = to.get(m.id)
          return x && samePlace(m.anchor, x.from) ? { ...m, anchor: x.to } : m
        }) })
        for (const x of moves) {
          former.set(x.id, [...(former.get(x.id) ?? []), x.from])
          options.onMove(x.id, x.from, x.to)
        }
      })
    }

    return [
      new Plugin<MarksState>({
        key: rangeMarksKey,
        state: {
          init: () => ({ marks: [], active: null, draft: null, decorations: DecorationSet.empty, trace: null }),
          apply: (tr: Transaction, prev, old, state) => {
            const meta = tr.getMeta(rangeMarksKey) as MarksMeta | undefined
            const sync = tr.getMeta(ySyncPluginKey) as { isUndoRedoOperation?: boolean } | undefined
            if (!meta && sync === undefined && !tr.docChanged) return prev
            const next = meta ? { ...prev, ...meta } : prev
            let trace = prev.trace && !prev.trace.done ? prev.trace : null
            if (sync !== undefined) {
              if (sync.isUndoRedoOperation && tr.docChanged) trace = { kind: 'undone', done: false }
            } else if (tr.docChanged) {
              if (trace?.kind === 'mapped') trace = { ...trace, spans: new Map([...trace.spans].map(([id, s]) => [id, mapped(s, tr.mapping)])) }
              else if (!trace && rewrites(tr)) trace = traceOf(old, tr, next.marks)
            }
            const decorations = meta || sync !== undefined ? decorate(state, next) : next.decorations.map(tr.mapping, tr.doc)
            return { ...next, decorations, trace }
          },
        },
        view: () => ({
          update: (view) => {
            const s = rangeMarksKey.getState(view.state)
            if (!s?.trace || s.trace.done) return
            s.trace.done = true
            settle(view, s.trace, s.marks)
          },
        }),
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

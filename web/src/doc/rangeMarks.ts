import { Extension } from '@tiptap/core'
import type { Node as PMNode } from '@tiptap/pm/model'
import { Plugin, PluginKey, type EditorState, type Transaction } from '@tiptap/pm/state'
import { AddMarkStep, RemoveMarkStep, ReplaceStep, type Mapping } from '@tiptap/pm/transform'
import { Decoration, DecorationSet, type EditorView } from '@tiptap/pm/view'
import { ySyncPluginKey } from '@tiptap/y-tiptap'
import type { RangeAnchor } from '../comments/types'
import { keymap, matches } from '../keymap'
import { anchorOf, findOnce, movedWords, quoteOf, refound, samePlace, undone, whereOf, type Span } from './ranges'

/** A thread on the text: its id and where it is. A `hidden` one is kept on its words but not drawn. */
export interface RangeMark {
  id: number
  anchor: RangeAnchor
  hidden?: boolean
}

/**
 * What a change of this person's own did to the threads' words, settled once Yjs has the change (the plugin view's
 * update). Typing and deleting inside one paragraph, and marks, make none: Yjs keeps those places on every side.
 * - `mapped`: the document's structure changed (a join, a heading, a list, a new paragraph, words dragged), and
 *   y-prosemirror may have written the words again as new Yjs items. `before` is the document then, `was` each thread's
 *   span in it, `now` where ProseMirror's mapping put it (null: the mapping deleted it).
 * - `replaced`: one step over the whole document (a restored version, 가져오기 바꾸기): no mapping, only the words each
 *   thread had just before.
 * - `undone`: Ctrl+Z or Ctrl+Y, which y-sync applies from Yjs. This side's Yjs follows what its undo brought back.
 * `done`: settled (the plugin view sets it; a change made before that is carried into the same trace).
 */
type Trace = { done: boolean } & (
  | { kind: 'mapped'; before: PMNode; spans: Map<number, { was: Span; now: Span | null }> }
  | { kind: 'replaced'; words: Map<number, string> }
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

/** The state the highlights were drawn in before this change. */
interface Drawn {
  doc: PMNode
  marks: readonly RangeMark[]
  decorations: DecorationSet
}

/** Where the thread is highlighted, if it is. */
const drawnSpan = (decorations: DecorationSet, id: number): Span | undefined =>
  decorations.find(undefined, undefined, (spec) => spec.thread === id)[0]

/** Where the thread is highlighted now, if it is: also while another side's move of its anchor is on the way. */
export function drawnAt(state: EditorState, id: number): Span | undefined {
  const s = rangeMarksKey.getState(state)
  return s && drawnSpan(s.decorations, id)
}

/**
 * The highlights from the anchors. A thread drawn `before` whose anchor finds nothing now, and whose anchor the page has
 * not changed since, stays on the same words when they occurred once there and occur once now ({@link movedWords}):
 * another side wrote them again, and the anchor it moved is on the way. An anchor the page changes is drawn as it says.
 */
function decorate(state: EditorState, s: Omit<MarksState, 'decorations' | 'trace'>, before?: Drawn): DecorationSet {
  const out: Decoration[] = []
  for (const m of s.marks) {
    if (m.hidden) continue
    let w = whereOf(state, m.anchor)
    const kept = before && typeof w !== 'object' ? before.marks.find((x) => x.id === m.id) : undefined
    if (before && kept && samePlace(kept.anchor, m.anchor)) {
      const was = drawnSpan(before.decorations, m.id)
      w = (was && movedWords(before.doc, was, state.doc)) ?? w
    }
    if (typeof w === 'object') {
      out.push(Decoration.inline(w.from, w.to, { class: m.id === s.active ? 'drange on' : 'drange', 'data-thread': String(m.id) },
        { thread: m.id }))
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
 * Whether the change may write words again as new Yjs items: anything but one piece of typing or deleting inside one
 * paragraph, and marks. Words dragged elsewhere are two pieces.
 */
function rewrites(tr: Transaction): boolean {
  let replaces = 0
  return tr.steps.some((step, i) => {
    if (step instanceof AddMarkStep || step instanceof RemoveMarkStep) return false
    if (!(step instanceof ReplaceStep) || ++replaces > 1) return true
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

/**
 * A thread whose anchor finds nothing but is drawn (another side wrote its words again, and that side's new anchor is
 * on the way) is traced from where it is drawn: this change may write the words again once more.
 */
function traceOf(old: EditorState, tr: Transaction, marks: readonly RangeMark[], drawn: DecorationSet): Trace {
  const was: [number, Span][] = []
  for (const m of marks) {
    const w = whereOf(old, m.anchor)
    const at = typeof w === 'object' ? w : drawnSpan(drawn, m.id)
    if (at) was.push([m.id, at])
  }
  if (tr.steps.some((s, i) => s instanceof ReplaceStep && s.from === 0 && s.to === tr.docs[i].content.size)) {
    return { kind: 'replaced', done: false, words: new Map(was.map(([id, w]) => [id, quoteOf(old.doc, w.from, w.to)])) }
  }
  return { kind: 'mapped', done: false, before: old.doc, spans: new Map(was.map(([id, w]) => [id, { was: w, now: mapped(w, tr.mapping) }])) }
}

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
 * thread whose words cannot be found that way stays where its anchor says, gone.
 *
 * Two people who write the words again within moments both move the thread from the anchor they had; the server keeps
 * the first. The second save is refused with the server's anchor: where that finds nothing here (this side wrote the
 * words again after it), this side finds them again ({@link refound}) and saves once more, over the server's anchor.
 * A click on a highlight calls `onOpen` with its thread; keymap.comment calls `onComment`.
 */
export const RangeMarks = Extension.create<{
  onOpen: (threadId: number) => void
  onComment: () => void
  /** Saves the thread's new place; resolves to the server's anchor when it was refused because the thread had moved. */
  onMove: (threadId: number, from: RangeAnchor, to: RangeAnchor) => Promise<RangeAnchor | null> | void
}>({
  name: 'rangeMarks',
  addOptions() {
    return { onOpen: () => {}, onComment: () => {}, onMove: () => {} }
  },
  addProseMirrorPlugins() {
    const options = this.options
    /** The anchors this side moved each thread from, oldest first: an undo brings back the items one of them names. */
    const former = new Map<number, RangeAnchor[]>()
    /** Saves refused because the thread had moved: the server's anchor and what this side tried, until checked. */
    const refused = new Map<number, { server: RangeAnchor; tried: RangeAnchor }>()

    /** Each refused save once its server anchor can be read here: saved once more where this side finds the words. */
    const recheck = (view: EditorView) => {
      for (const [id, r] of refused) {
        const again = refound(view.state, r.server, r.tried, drawnAt(view.state, id))
        if (again === 'pending') continue
        refused.delete(id)
        if (!again) continue
        queueMicrotask(() => {
          if (view.isDestroyed) return
          const marks = rangeMarksKey.getState(view.state)?.marks ?? []
          const was = (a: RangeAnchor) => samePlace(a, r.tried) || samePlace(a, r.server)
          setMarks(view, { marks: marks.map((m) => (m.id === id && was(m.anchor) ? { ...m, anchor: again } : m)) })
          former.set(id, [...(former.get(id) ?? []), r.server])
          void options.onMove(id, r.server, again)
        })
      }
    }

    /** Where the thread's words are when its anchor no longer says so; null when it does, or they cannot be found. */
    const movedTo = (state: EditorState, trace: Trace, m: RangeMark): Span | null => {
      const w = whereOf(state, m.anchor)
      const fine = typeof w === 'object' && !undone(state, m.anchor)
      if (trace.kind === 'mapped') {
        const t = trace.spans.get(m.id)
        const s = t && (t.now ?? movedWords(trace.before, t.was, state.doc))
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
          void options.onMove(x.id, x.from, x.to)?.then((server) => {
            if (!server || view.isDestroyed) return
            refused.set(x.id, { server, tried: x.to })
            recheck(view)
          })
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
              if (trace?.kind === 'mapped') {
                trace = { ...trace, spans: new Map([...trace.spans].map(([id, s]) => [id, { was: s.was, now: mapped(s.now, tr.mapping) }])) }
              } else if (!trace && rewrites(tr)) trace = traceOf(old, tr, next.marks, prev.decorations)
            }
            const decorations = meta || sync !== undefined ? decorate(state, next, { doc: old.doc, marks: prev.marks, decorations: prev.decorations })
              : next.decorations.map(tr.mapping, tr.doc)
            return { ...next, decorations, trace }
          },
        },
        view: () => ({
          update: (view) => {
            if (refused.size) recheck(view)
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

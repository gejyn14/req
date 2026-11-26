import { act, cleanup, fireEvent, render, waitFor } from '@testing-library/react'
import type { Editor } from '@tiptap/react'
import { afterEach, beforeAll, describe, expect, it } from 'vitest'
import * as Y from 'yjs'
import type { RangeAnchor } from '../comments/types'
import { fromMarkdown } from '../richtext/markdown'
import { putImported } from './docMarkdown'
import { DocEditor } from './DocEditor'
import { DocProvider } from './DocProvider'
import { MemoryServer, PLAIN_OUT } from './memoryServer'
import { RangeMarks, setMarks } from './rangeMarks'
import { anchorOf, undone, whereOf } from './ranges'

beforeAll(() => {
  // ProseMirror measures the selection to scroll it into view; jsdom has no layout.
  const rect = { x: 0, y: 0, top: 0, left: 0, right: 0, bottom: 0, width: 0, height: 0, toJSON: () => ({}) }
  Range.prototype.getClientRects = () => ({ length: 0, item: () => null, [Symbol.iterator]: [][Symbol.iterator] }) as unknown as DOMRectList
  Range.prototype.getBoundingClientRect = () => rect as DOMRect
  document.elementFromPoint = () => null
})

const providers: DocProvider[] = []
const loads: ReturnType<typeof setTimeout>[] = []
afterEach(() => {
  loads.splice(0).forEach(clearTimeout)
  cleanup()
  providers.splice(0).forEach((p) => p.destroy())
})

/**
 * The server's side of the threads: each one's anchor, a compare-and-set move as PUT /api/threads/{id}/anchor makes
 * it, and the comments message after which every side loads the threads again. A refused move answers with the
 * thread's anchor as the server has it, and that side loads the threads again, as useRangeThreads does on a 409.
 */
class Threads {
  readonly anchors = new Map<number, RangeAnchor>()
  readonly moves: { id: number; by: string; to: RangeAnchor; refused: boolean }[] = []
  readonly sides: Side[] = []
  /** While true, a move is not stored: no side hears of it. */
  hold = false
  /** While true, a move is stored but nobody has loaded it yet: the comments message is still on its way. */
  quiet = false

  add(id: number, anchor: RangeAnchor) {
    this.anchors.set(id, anchor)
    this.load()
  }

  load() {
    const marks = [...this.anchors].map(([id, anchor]) => ({ id, anchor }))
    for (const s of this.sides) act(() => setMarks(s.editor.view, { marks }))
  }

  move = (by: string) => (id: number, from: RangeAnchor, to: RangeAnchor): Promise<RangeAnchor | null> => {
    const now = this.anchors.get(id)
    const refused = !!now && (now.start !== from.start || now.end !== from.end)
    this.moves.push({ id, by, to, refused })
    if (this.hold || !now) return Promise.resolve(null)
    if (refused) {
      loads.push(setTimeout(() => this.load(), 20))
      return Promise.resolve(now)
    }
    this.anchors.set(id, to)
    if (!this.quiet) loads.push(setTimeout(() => this.load(), 20))
    return Promise.resolve(null)
  }
}

/** One person's side: their socket to the in-memory relay and the editor on their Y.Doc with the highlights. */
interface Side {
  provider: DocProvider
  view: ReturnType<typeof render>
  readonly editor: Editor
}

function open(server: MemoryServer, threads: Threads, user: string): Side {
  const doc = new Y.Doc()
  let editor: Editor | null = null
  const provider = new DocProvider({
    url: 'ws://test/ws/doc/1', doc, connect: server.connector(user), backoffMs: [10], awarenessMs: 0, markdown: () => PLAIN_OUT,
  })
  providers.push(provider)
  const view = render(<DocEditor doc={doc} provider={provider} editable label={user}
    extensions={[RangeMarks.configure({ onMove: threads.move(user) })]} onEditor={(e) => {
      editor = e
    }} />)
  const side = {
    provider, view,
    get editor() {
      if (!editor) throw new Error('no editor yet')
      return editor
    },
  }
  threads.sides.push(side)
  return side
}

const text = (e: Editor) => e.state.doc.textBetween(0, e.state.doc.content.size, '\n')

/** The words a thread's highlight covers on screen. */
const marked = (s: Side, id = 1) => [...s.view.container.querySelectorAll(`[data-thread="${id}"]`)].map((e) => e.textContent).join('')

function rangeOf(e: Editor, words: string): { from: number; to: number } {
  let out: { from: number; to: number } | null = null
  e.state.doc.descendants((node, pos) => {
    const i = out || !node.isText ? -1 : node.text!.indexOf(words)
    if (i >= 0) out = { from: pos + i, to: pos + i + words.length }
  })
  if (!out) throw new Error(`no "${words}" in ${text(e)}`)
  return out
}

const para = (s: string) => ({ type: 'paragraph', content: [{ type: 'text', text: s }] })

function press(side: Side, key: string, at?: number) {
  act(() => {
    if (at !== undefined) side.editor.commands.setTextSelection(at)
    fireEvent.keyDown(side.editor.view.dom, { key })
  })
}

/** Types `s` at `at` one key at a time, as a person does. */
function type(side: Side, at: number, s: string) {
  for (const ch of s) {
    act(() => {
      const { view } = side.editor
      view.dispatch(view.state.tr.insertText(ch, at))
    })
    at += ch.length
  }
}

function run(side: Side, f: (e: Editor) => unknown) {
  act(() => {
    f(side.editor)
  })
}

const IN = { itemOf: () => null, users: [], picture: () => null }
const WORDS = '영업일 기준으로'
const CONTENT = [para('머리말입니다.'), para('주문일자는 영업일 기준으로 정합니다.'), para('끝.')]

/** ba1 and ba2 in one document; ba1 comments on `words` (thread 1), and both see it highlighted. */
async function setUp(content: object[] = CONTENT, words = WORDS) {
  const server = new MemoryServer(new Set(['ba1', 'ba2']))
  const threads = new Threads()
  const a = open(server, threads, 'ba1')
  const b = open(server, threads, 'ba2')
  await waitFor(() => expect(a.provider.getSnapshot().status).toBe('live'))
  await waitFor(() => expect(b.provider.getSnapshot().status).toBe('live'))
  run(a, (e) => e.commands.setContent({ type: 'doc', content }))
  await waitFor(() => expect(text(b.editor)).toBe(text(a.editor)))
  const r = rangeOf(a.editor, words)
  threads.add(1, anchorOf(a.editor.state, r.from, r.to)!)
  const drawn = (shown: string, body?: string) => {
    expect(text(a.editor)).toBe(text(b.editor))
    if (body !== undefined) expect(text(a.editor)).toBe(body)
    expect(marked(a)).toBe(shown)
    expect(marked(b)).toBe(shown)
  }
  /** Both draw `shown`, and the stored anchor finds it on both, as a side that undid nothing reads it. */
  const both = (shown: string, body?: string) => waitFor(() => {
    drawn(shown, body)
    for (const s of [a, b]) {
      const { state } = s.editor
      const w = whereOf(state, threads.anchors.get(1)!)
      expect(typeof w === 'object' && !undone(state, threads.anchors.get(1)!) ? state.doc.textBetween(w.from, w.to) : '').toBe(shown)
    }
  })
  await both(words)
  return { server, threads, a, b, both, seen: (shown: string, body?: string) => waitFor(() => drawn(shown, body)) }
}

describe('a comment on words keeps them when they are written again', () => {
  it('Backspace at the start of its paragraph joins it to the one above; both still see the same words', async () => {
    const { threads, b, both } = await setUp()
    press(b, 'Backspace', rangeOf(b.editor, '주문일자').from)
    await both(WORDS, '머리말입니다.주문일자는 영업일 기준으로 정합니다.\n끝.')
    expect(threads.moves.map((m) => m.by)).toEqual(['ba2'])
  })

  it('the other side keeps the highlight through the join before the new place reaches it, and while more changes come', async () => {
    const { threads, a, b, seen } = await setUp()
    threads.hold = true
    press(b, 'Backspace', rangeOf(b.editor, '주문일자').from)
    await seen(WORDS, '머리말입니다.주문일자는 영업일 기준으로 정합니다.\n끝.')
    type(b, rangeOf(b.editor, '끝.').to, ' 다음 장')
    type(a, rangeOf(a.editor, '머리말').from, '1. ')
    act(() => setMarks(a.editor.view, { active: 1 }))
    await seen(WORDS, '1. 머리말입니다.주문일자는 영업일 기준으로 정합니다.\n끝. 다음 장')
    expect(threads.moves.map((m) => m.by)).toEqual(['ba2'])
    // the server's word wins: an anchor it sends that finds nothing is drawn as gone
    act(() => setMarks(a.editor.view, { marks: [{ id: 1, anchor: { ...threads.moves[0].to, start: threads.moves[0].to.end } }] }))
    await waitFor(() => expect(marked(a)).toBe(''))
  })

  it('words dragged into another paragraph in one change take the thread with them, for both', async () => {
    const { threads, b, both } = await setUp()
    run(b, (e) => {
      const cut = rangeOf(e, '영업일 기준으로 ')
      const tr = e.state.tr.delete(cut.from, cut.to)
      e.view.dispatch(tr.insertText(WORDS, tr.mapping.map(rangeOf(e, '끝.').from)))
    })
    await both(WORDS, '머리말입니다.\n주문일자는 정합니다.\n영업일 기준으로끝.')
    expect(threads.moves.map((m) => m.by)).toEqual(['ba2'])
  })

  it('Delete at the end of the paragraph above joins it forward; both still see the same words', async () => {
    const { threads, b, both } = await setUp()
    press(b, 'Delete', rangeOf(b.editor, '머리말입니다.').to)
    await both(WORDS, '머리말입니다.주문일자는 영업일 기준으로 정합니다.\n끝.')
    expect(threads.moves.map((m) => m.by)).toEqual(['ba2'])
  })

  it('the joiner undoes and redoes the join; both still see the same words each time', async () => {
    const { b, both } = await setUp()
    press(b, 'Backspace', rangeOf(b.editor, '주문일자').from)
    await both(WORDS, '머리말입니다.주문일자는 영업일 기준으로 정합니다.\n끝.')
    run(b, (e) => e.commands.undo())
    await both(WORDS, '머리말입니다.\n주문일자는 영업일 기준으로 정합니다.\n끝.')
    run(b, (e) => e.commands.redo())
    await both(WORDS, '머리말입니다.주문일자는 영업일 기준으로 정합니다.\n끝.')
    run(b, (e) => e.commands.undo())
    await both(WORDS, '머리말입니다.\n주문일자는 영업일 기준으로 정합니다.\n끝.')
  })

  it('the person who deleted the words undoes it; both see them highlighted again', async () => {
    const { b, both } = await setUp()
    run(b, (e) => e.chain().deleteRange(rangeOf(e, '주문일자는 영업일 기준으로 정합니다.')).run())
    await both('', '머리말입니다.\n\n끝.')
    run(b, (e) => e.commands.undo())
    await both(WORDS, '머리말입니다.\n주문일자는 영업일 기준으로 정합니다.\n끝.')
  })

  it('its paragraph turned into a heading and back', async () => {
    const { a, b, both } = await setUp()
    run(b, (e) => e.chain().setTextSelection(rangeOf(e, '정합니다').from).setNode('heading', { level: 2 }).run())
    await waitFor(() => expect(a.editor.state.doc.child(1).type.name).toBe('heading'))
    await both(WORDS)
    run(b, (e) => e.chain().setTextSelection(rangeOf(e, '정합니다').from).setParagraph().run())
    await waitFor(() => expect(a.editor.state.doc.child(1).type.name).toBe('paragraph'))
    await both(WORDS)
  })

  it('its paragraph moved into a list item and out', async () => {
    const { a, b, both } = await setUp()
    run(b, (e) => e.chain().setTextSelection(rangeOf(e, '정합니다').from).toggleBulletList().run())
    await waitFor(() => expect(a.editor.state.doc.child(1).type.name).toBe('bulletList'))
    await both(WORDS)
    run(b, (e) => e.chain().setTextSelection(rangeOf(e, '정합니다').from).toggleBulletList().run())
    await waitFor(() => expect(a.editor.state.doc.child(1).type.name).toBe('paragraph'))
    await both(WORDS)
  })

  it('a version restored brings deleted words back, and the thread finds them when they occur once', async () => {
    const { a, b, both } = await setUp()
    const version = a.editor.getJSON()
    run(a, (e) => e.chain().deleteRange(rangeOf(e, '주문일자는 영업일 기준으로 정합니다.')).run())
    await both('', '머리말입니다.\n\n끝.')
    run(b, (e) => e.commands.setContent(version))
    await both(WORDS, '머리말입니다.\n주문일자는 영업일 기준으로 정합니다.\n끝.')
  })

  it('a version restored that leaves the words where they are keeps their highlight for the restorer too', async () => {
    const { threads, b, both } = await setUp()
    const version = b.editor.getJSON()
    run(b, (e) => e.chain().insertContentAt(rangeOf(e, '끝.').to, ' 이후는 다음 장에.').run())
    await both(WORDS, '머리말입니다.\n주문일자는 영업일 기준으로 정합니다.\n끝. 이후는 다음 장에.')
    run(b, (e) => e.commands.setContent(version))
    await both(WORDS, '머리말입니다.\n주문일자는 영업일 기준으로 정합니다.\n끝.')
    expect(threads.moves).toEqual([])
  })

  it('가져오기 바꾸기 writes the words again in a list; the thread finds them when they occur once', async () => {
    const { b, both } = await setUp()
    run(b, (e) => putImported(e, fromMarkdown('# 주문\n\n- 주문일자는 영업일 기준으로 정합니다.\n- 끝.\n', IN), 'replace'))
    await both(WORDS, '주문\n주문일자는 영업일 기준으로 정합니다.\n끝.')
  })

  it('가져오기 바꾸기 finds the words as they were just before, when someone had changed them since the comment', async () => {
    const { b, both } = await setUp()
    type(b, rangeOf(b.editor, '영업일').to, ' 토요일 빼고')
    await both('영업일 토요일 빼고 기준으로')
    run(b, (e) => putImported(e, fromMarkdown('- 주문일자는 영업일 토요일 빼고 기준으로 정합니다.\n', IN), 'replace'))
    await both('영업일 토요일 빼고 기준으로', '주문일자는 영업일 토요일 빼고 기준으로 정합니다.')
  })

  it('words that occur twice after a 바꾸기 stay 원문이 지워졌습니다: no guess between them', async () => {
    const { threads, b, both } = await setUp()
    run(b, (e) => putImported(e, fromMarkdown('- 주문일자는 영업일 기준으로 정합니다.\n- 출고일자도 영업일 기준으로 정합니다.\n', IN),
      'replace'))
    await both('', '주문일자는 영업일 기준으로 정합니다.\n출고일자도 영업일 기준으로 정합니다.')
    await new Promise((r) => setTimeout(r, 60))
    expect(threads.moves).toEqual([])
    expect(marked(b)).toBe('')
  })

  it('words deleted never move to the same words elsewhere', async () => {
    const content = [para('주문일자는 영업일 기준으로 정합니다.'), para('출고일자도 영업일 기준으로 정합니다.')]
    const { threads, b, both } = await setUp(content)
    run(b, (e) => e.chain().deleteRange({ from: 0, to: e.state.doc.child(0).nodeSize }).run())
    await both('', '출고일자도 영업일 기준으로 정합니다.')
    await new Promise((r) => setTimeout(r, 60))
    expect(threads.moves).toEqual([])
  })

  it('two people restructure the paragraph at the same moment: one place is saved, and both keep the same words', async () => {
    const { threads, a, b, both } = await setUp()
    act(() => {
      a.editor.chain().setTextSelection(rangeOf(a.editor, '정합니다').from).setNode('heading', { level: 2 }).run()
      b.editor.chain().setTextSelection(rangeOf(b.editor, '정합니다').from).toggleBulletList().run()
    })
    await waitFor(() => expect(text(a.editor)).toBe(text(b.editor)))
    await both(WORDS)
    expect(threads.moves.filter((m) => !m.refused)).toHaveLength(1)
  })

  it('a save refused because the other side moved the thread first finds the words again and saves once more', async () => {
    const { threads, a, b, both } = await setUp()
    // ba1's new place is stored, but ba2 restructures the words again before it has loaded it
    threads.quiet = true
    run(a, (e) => e.chain().setTextSelection(rangeOf(e, '정합니다').from).setNode('heading', { level: 2 }).run())
    await waitFor(() => expect(b.editor.state.doc.child(1).type.name).toBe('heading'))
    await waitFor(() => expect(threads.moves.map((m) => m.by)).toEqual(['ba1']))
    expect(marked(b)).toBe(WORDS)
    run(b, (e) => e.chain().setTextSelection(rangeOf(e, '정합니다').from).toggleBulletList().run())
    await waitFor(() => expect(a.editor.state.doc.child(1).type.name).toBe('bulletList'))
    threads.quiet = false
    await both(WORDS, '머리말입니다.\n주문일자는 영업일 기준으로 정합니다.\n끝.')
    expect(threads.moves.map((m) => [m.by, m.refused])).toEqual([['ba1', false], ['ba2', true], ['ba2', false]])
  })

  it('a refused save whose words this side cannot find either leaves the server\'s place alone', async () => {
    const { threads, a, b } = await setUp()
    threads.quiet = true
    run(a, (e) => e.chain().setTextSelection(rangeOf(e, '정합니다').from).setNode('heading', { level: 2 }).run())
    await waitFor(() => expect(b.editor.state.doc.child(1).type.name).toBe('heading'))
    await waitFor(() => expect(threads.moves).toHaveLength(1))
    const stored = threads.anchors.get(1)
    // ba2 restructures the words, and before its save is answered deletes them
    run(b, (e) => e.chain().setTextSelection(rangeOf(e, '정합니다').from).toggleBulletList().run())
    run(b, (e) => e.chain().deleteRange(rangeOf(e, '주문일자는 영업일 기준으로 정합니다.')).run())
    await waitFor(() => expect(threads.moves.filter((m) => m.by === 'ba2')).toHaveLength(1))
    await new Promise((r) => setTimeout(r, 60))
    expect(threads.moves.map((m) => [m.by, m.refused])).toEqual([['ba1', false], ['ba2', true]])
    expect(threads.anchors.get(1)).toBe(stored)
  })

  it('typing, deleting and new paragraphs around and inside the words save no new place', async () => {
    const { threads, a, b, both } = await setUp()
    type(b, rangeOf(b.editor, '영업일').from, '꼭 ')
    type(b, rangeOf(b.editor, '영업일').to, ' 토요일 빼고')
    run(b, (e) => e.chain().deleteRange({ from: rangeOf(e, '영업일').to - 1, to: rangeOf(e, '영업일').to }).run())
    press(b, 'Enter', rangeOf(b.editor, '끝.').to)
    type(b, b.editor.state.selection.from, '새 문단')
    press(a, 'Enter', rangeOf(a.editor, '머리말').to)
    await both('영업 토요일 빼고 기준으로', '머리말\n입니다.\n주문일자는 꼭 영업 토요일 빼고 기준으로 정합니다.\n끝.\n새 문단')
    await new Promise((r) => setTimeout(r, 60))
    expect(threads.moves).toEqual([])
  })
})

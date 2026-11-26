import { act, cleanup, fireEvent, render, waitFor, within } from '@testing-library/react'
import type { Editor } from '@tiptap/react'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import * as Y from 'yjs'
import { api, ApiError } from '../api/http'
import type { ItemDto, SessionUser } from '../api/types'
import type { CommentView, RangeAnchor, ThreadView } from '../comments/types'
import { TEST_META } from '../panels/testing'
import { DocEditor } from './DocEditor'
import { DocProvider } from './DocProvider'
import { DocTab } from './DocTab'
import { MemoryServer, PLAIN_OUT } from './memoryServer'
import { RangeMarks, setMarks } from './rangeMarks'
import { anchorOf } from './ranges'

beforeAll(() => {
  // ProseMirror measures the selection to scroll it into view; jsdom has no layout.
  const rect = { x: 0, y: 0, top: 0, left: 0, right: 0, bottom: 0, width: 0, height: 0, toJSON: () => ({}) }
  Range.prototype.getClientRects = () => ({ length: 0, item: () => null, [Symbol.iterator]: [][Symbol.iterator] }) as unknown as DOMRectList
  Range.prototype.getBoundingClientRect = () => rect as DOMRect
  document.elementFromPoint = () => null
})

const providers: DocProvider[] = []
afterEach(() => {
  cleanup()
  providers.splice(0).forEach((p) => p.destroy())
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

/** One person's side: a Y.Doc, its socket to the in-memory relay, and the editor on it with the highlights. */
function open(server: MemoryServer, user: string) {
  const doc = new Y.Doc()
  let editor: Editor | null = null
  const provider = new DocProvider({
    url: 'ws://test/ws/doc/1', doc, connect: server.connector(user), backoffMs: [10], awarenessMs: 0, markdown: () => PLAIN_OUT,
  })
  providers.push(provider)
  const view = render(<DocEditor doc={doc} provider={provider} editable label={user} extensions={[RangeMarks]} onEditor={(e) => {
    editor = e
  }} />)
  return {
    doc, provider, view,
    get editor() {
      if (!editor) throw new Error('no editor yet')
      return editor
    },
  }
}

type Side = ReturnType<typeof open>

const text = (e: Editor) => e.state.doc.textBetween(0, e.state.doc.content.size, '\n')

/** The words a thread's highlight covers on screen. */
const marked = (c: HTMLElement, id: number) => [...c.querySelectorAll(`[data-thread="${id}"]`)].map((e) => e.textContent).join('')

/** Where `words` stand in the editor's document. */
function rangeOf(e: Editor, words: string): { from: number; to: number } {
  let out: { from: number; to: number } | null = null
  e.state.doc.descendants((node, pos) => {
    const i = out || !node.isText ? -1 : node.text!.indexOf(words)
    if (i >= 0) out = { from: pos + i, to: pos + i + words.length }
  })
  if (!out) throw new Error(`no "${words}" in ${text(e)}`)
  return out
}

function insertAt(side: Side, pos: number, s: string) {
  act(() => {
    side.editor.commands.insertContentAt(pos, s)
  })
}

const para = (s: string) => ({ type: 'paragraph', content: [{ type: 'text', text: s }] })

describe('highlights of comments on the text', () => {
  it('stay on the same words while another person types before them, inside them, right beside them and adds a paragraph above', async () => {
    const server = new MemoryServer(new Set(['ba1', 'ba2']))
    const a = open(server, 'ba1')
    const b = open(server, 'ba2')
    await waitFor(() => expect(a.provider.getSnapshot().status).toBe('live'))
    await waitFor(() => expect(b.provider.getSnapshot().status).toBe('live'))
    act(() => {
      a.editor.commands.setContent({ type: 'doc', content: [para('머리말입니다.'), para('주문일자는 영업일 기준으로 정합니다.'), para('끝.')] })
    })
    await waitFor(() => expect(text(b.editor)).toBe(text(a.editor)))

    const r = rangeOf(a.editor, '영업일 기준으로')
    const anchor = anchorOf(a.editor.state, r.from, r.to)!
    expect(anchor.quote).toBe('영업일 기준으로')
    for (const s of [a, b]) act(() => setMarks(s.editor.view, { marks: [{ id: 1, anchor }] }))
    const both = async (words: string) => waitFor(() => {
      expect(text(a.editor)).toBe(text(b.editor))
      expect(marked(a.view.container, 1)).toBe(words)
      expect(marked(b.view.container, 1)).toBe(words)
    })
    await both('영업일 기준으로')

    insertAt(b, rangeOf(b.editor, '주문일자').from, '모든 ')
    await both('영업일 기준으로')
    insertAt(b, rangeOf(b.editor, '영업일').from, '꼭 ')
    await both('영업일 기준으로')
    insertAt(b, rangeOf(b.editor, '기준으로').from, '토요일 빼고 ')
    await both('영업일 토요일 빼고 기준으로')
    insertAt(b, rangeOf(b.editor, '기준으로').to, '만')
    await both('영업일 토요일 빼고 기준으로')
    insertAt(b, rangeOf(b.editor, '정합니다').to, ' 예외는 없습니다')
    await both('영업일 토요일 빼고 기준으로')
    act(() => {
      b.editor.commands.insertContentAt(0, para('위에 새로 쓴 문단입니다.'))
    })
    await both('영업일 토요일 빼고 기준으로')
    expect(text(a.editor)).toBe('위에 새로 쓴 문단입니다.\n머리말입니다.\n모든 주문일자는 꼭 영업일 토요일 빼고 기준으로만 정합니다 예외는 없습니다.\n끝.')

    insertAt(a, rangeOf(a.editor, '토요일').from, '공휴일과 ')
    await both('영업일 공휴일과 토요일 빼고 기준으로')

    const c = open(server, 'ba2')
    await waitFor(() => expect(text(c.editor)).toBe(text(a.editor)))
    act(() => setMarks(c.editor.view, { marks: [{ id: 1, anchor: { ...anchor } }] }))
    expect(marked(c.view.container, 1)).toBe('영업일 공휴일과 토요일 빼고 기준으로')
  })
})

// ---- the 문서 tab with its panel

const ME = { id: 9, login: 'ba1', displayName: '김민준', role: 'BA', roleLabel: 'BA', bizIds: [1], mustChangePassword: false } as SessionUser
const ITEM = { id: 1, type: 'SCREEN', code: 'SCR-1', name: '주문 화면', bizId: 1, createdBy: 9 } as ItemDto

function comment(id: number, threadId: number, body: string, mentions: number[] = []): CommentView {
  return { id, threadId, authorId: 9, body, mentions, createdAt: '2026-11-26T01:00:00Z', editedAt: null, deleted: false, attachments: [] }
}

function thread(id: number, anchor: RangeAnchor, body: string, over: Partial<ThreadView> = {}): ThreadView {
  return {
    id, item: { id: 1, type: 'SCREEN', code: 'SCR-1', name: '주문 화면' }, field: null, anchor, resolvedAt: null, resolvedBy: null,
    createdBy: 9, createdAt: '2026-11-26T01:00:00Z', lastActivityAt: '2026-11-26T01:00:00Z', comments: [comment(id * 10, id, body)], ...over,
  }
}

/** ListStore.watchComments over a fake socket: `fire()` is a comments message for item 1. */
function watcher() {
  const cbs = new Set<(id: number) => void>()
  return {
    watch: (cb: (id: number) => void) => {
      cbs.add(cb)
      return () => void cbs.delete(cb)
    },
    fire: () => act(() => cbs.forEach((cb) => cb(1))),
  }
}

/** The 문서 tab of item 1 on the in-memory relay, with the comments the test serves. */
async function docTab(content: object[], served: () => ThreadView[], focus: number | null = null) {
  const server = new MemoryServer(new Set(['ba1']))
  vi.stubGlobal('WebSocket', function socket() {
    return server.connector('ba1')('')
  })
  vi.spyOn(api, 'get').mockImplementation(async (path: string) => (path === '/api/items/1/comments' ? served() : []) as never)
  const w = watcher()
  const view = render(<DocTab item={ITEM} me={ME} meta={TEST_META} projectId={1} watch={w.watch} focus={focus} />)
  const tab = within(view.container)
  await waitFor(() => expect(tab.getByRole('status').textContent).toBe('저장됨'))
  const editor = (view.container.querySelector('.ProseMirror') as HTMLElement & { editor?: Editor }).editor!
  act(() => {
    editor.commands.setContent({ type: 'doc', content })
  })
  return { view, tab, editor, ...w }
}

const cards = (panel: HTMLElement) => [...panel.querySelectorAll('.docnote .cquote')].map((q) => q.textContent)

describe('문서 댓글', () => {
  it('lists threads in document order as 열림, 해결됨 and 나를 부른 댓글', async () => {
    let served: ThreadView[] = []
    const { tab, editor, fire } = await docTab([para('가나다 라마바 사아자')], () => served)
    const at = (w: string) => {
      const r = rangeOf(editor, w)
      return anchorOf(editor.state, r.from, r.to)!
    }
    served = [
      thread(1, at('사아자'), '나를 부름', { comments: [comment(10, 1, '@김민준 봐 주세요', [9])] }),
      thread(2, at('가나다'), '끝난 것', { resolvedAt: '2026-11-26T02:00:00Z', resolvedBy: 9 }),
      thread(3, at('라마바'), '열린 것'),
    ]
    fire()
    await waitFor(() => expect(tab.getByRole('button', { name: /^댓글\s*2$/ })).toBeTruthy())
    act(() => tab.getByRole('button', { name: /^댓글\s*2$/ }).click())
    const panel = tab.getByRole('complementary', { name: '문서 댓글' })
    await waitFor(() => expect(cards(panel)).toEqual(['라마바', '사아자']))
    act(() => within(panel).getByRole('tab', { name: '해결됨' }).click())
    await waitFor(() => expect(cards(panel)).toEqual(['가나다']))
    act(() => within(panel).getByRole('tab', { name: '나를 부른 댓글' }).click())
    await waitFor(() => expect(cards(panel)).toEqual(['사아자']))
  })

  it('a thread whose words were deleted shows its quote struck through, and the thread stays', async () => {
    let served: ThreadView[] = []
    const { tab, editor, fire } = await docTab([para('첫 문장입니다. 지울 문장입니다. 끝 문장입니다.')], () => served)
    const r = rangeOf(editor, '지울 문장입니다.')
    served = [thread(1, anchorOf(editor.state, r.from, r.to)!, '이 문장 확인')]
    fire()
    act(() => tab.getByRole('button', { name: /^댓글/ }).click())
    const panel = tab.getByRole('complementary', { name: '문서 댓글' })
    await waitFor(() => expect(within(panel).getByText('지울 문장입니다.').tagName).toBe('P'))
    expect(marked(tab.getByRole('textbox', { name: '문서' }), 1)).toBe('지울 문장입니다.')

    act(() => {
      editor.chain().deleteRange(rangeOf(editor, '지울 문장입니다. ')).run()
    })
    await waitFor(() => expect(within(panel).getByText('지울 문장입니다.').tagName).toBe('DEL'))
    expect(within(panel).getByText('원문이 지워졌습니다')).toBeTruthy()
    expect(within(panel).getByText('이 문장 확인')).toBeTruthy()
    expect(marked(tab.getByRole('textbox', { name: '문서' }), 1)).toBe('')
  })

  it('a click on a highlight opens its thread; a click on a thread marks its words', async () => {
    let served: ThreadView[] = []
    const { tab, editor, fire } = await docTab([para('하나 둘 셋')], () => served)
    const at = (w: string) => {
      const r = rangeOf(editor, w)
      return anchorOf(editor.state, r.from, r.to)!
    }
    served = [thread(1, at('하나'), '첫째'), thread(2, at('셋'), '셋째')]
    fire()
    const box = tab.getByRole('textbox', { name: '문서' })
    await waitFor(() => expect(marked(box, 2)).toBe('셋'))
    expect(tab.queryByRole('complementary', { name: '문서 댓글' })).toBeNull()

    fireEvent.click(box.querySelector('[data-thread="2"]')!)
    const panel = tab.getByRole('complementary', { name: '문서 댓글' })
    await waitFor(() => expect(panel.querySelector('[aria-current="true"] .cquote')?.textContent).toBe('셋'))
    expect(box.querySelector('[data-thread="2"]')!.className).toBe('drange on')
    expect(box.querySelector('[data-thread="1"]')!.className).toBe('drange')

    fireEvent.click(within(panel).getByText('하나'))
    await waitFor(() => expect(box.querySelector('[data-thread="1"]')!.className).toBe('drange on'))
    expect(panel.querySelector('[aria-current="true"] .cquote')?.textContent).toBe('하나')

    // resolved by someone, the picked thread leaves 열림 and its words are no longer marked; 해결됨 marks them again
    served = [{ ...served[0], resolvedAt: '2026-11-26T03:00:00Z', resolvedBy: 4 }, served[1]]
    fire()
    await waitFor(() => expect(box.querySelector('[data-thread="1"]')).toBeNull())
    expect(marked(box, 2)).toBe('셋')
    fireEvent.click(within(panel).getByRole('tab', { name: '해결됨' }))
    await waitFor(() => expect(box.querySelector('[data-thread="1"]')?.className).toBe('drange on'))
    fireEvent.click(within(panel).getByRole('button', { name: '닫기' }))
    await waitFor(() => expect(box.querySelector('[data-thread="1"]')).toBeNull())
  })

  it('a join of its paragraph saves the thread at its new place, shown at once; a refused save shows the place the refusal carries', async () => {
    let served: ThreadView[] = []
    const { tab, editor, fire } = await docTab([para('머리말입니다.'), para('주문일자는 영업일 기준으로 정합니다.'), para('끝 문단입니다.')], () => served)
    const r = rangeOf(editor, '영업일 기준으로')
    const first = anchorOf(editor.state, r.from, r.to)!
    served = [thread(1, first, '기준 확인')]
    fire()
    const box = tab.getByRole('textbox', { name: '문서' })
    await waitFor(() => expect(marked(box, 1)).toBe('영업일 기준으로'))
    const put = vi.spyOn(api, 'put').mockImplementation(async () => served[0] as never)
    const get = vi.mocked(api.get)

    act(() => {
      editor.commands.setTextSelection(rangeOf(editor, '주문일자').from)
    })
    fireEvent.keyDown(box, { key: 'Backspace' })
    await waitFor(() => expect(put).toHaveBeenCalledTimes(1))
    const [path, body] = put.mock.calls[0] as [string, { from: RangeAnchor; to: RangeAnchor }]
    expect(path).toBe('/api/threads/1/anchor')
    expect(body.from).toEqual(first)
    expect(body.to).toMatchObject({ kind: 'range', quote: '영업일 기준으로' })
    expect(body.to.start).not.toBe(first.start)
    expect(marked(box, 1)).toBe('영업일 기준으로')

    // a load that still has the anchor it was moved from (the save not yet in) keeps the new place
    fire()
    const loads = get.mock.calls.length
    await waitFor(() => expect(get.mock.calls.length).toBeGreaterThan(loads))
    await new Promise((done) => setTimeout(done, 50))
    expect(marked(box, 1)).toBe('영업일 기준으로')

    // a move refused because someone else moved it first shows the place the refusal says the server has, read from
    // nowhere else
    served = [thread(1, body.to, '기준 확인')]
    fire()
    await waitFor(() => expect(marked(box, 1)).toBe('영업일 기준으로'))
    await new Promise((done) => setTimeout(done, 50))
    const end = rangeOf(editor, '끝 문단')
    const server = { ...anchorOf(editor.state, end.from, end.to)!, quote: '영업일 기준으로' }
    put.mockRejectedValueOnce(new ApiError(409, 'STALE_ANCHOR', '그 사이에 다른 사람이 이 댓글의 위치를 고쳤습니다.', { anchor: server }))
    const before = get.mock.calls.length
    act(() => {
      editor.chain().setTextSelection(rangeOf(editor, '정합니다').from).setNode('heading', { level: 2 }).run()
    })
    await waitFor(() => expect(put).toHaveBeenCalledTimes(2))
    await waitFor(() => expect(marked(box, 1)).toBe('끝 문단'))
    await new Promise((done) => setTimeout(done, 50))
    expect(get.mock.calls.length).toBe(before)
  })

  it('selected words and keymap.comment open a composer for them; 등록 makes the thread on that range', async () => {
    const { tab, editor } = await docTab([para('주문일자는 영업일 기준으로 정합니다.')], () => [])
    const r = rangeOf(editor, '영업일 기준으로')
    act(() => {
      editor.chain().focus().setTextSelection(r).run()
    })
    const post = vi.spyOn(api, 'post').mockImplementation(async (_path: string, body?: unknown) =>
      thread(5, (body as { anchor: RangeAnchor }).anchor, '기준을 적어 주세요') as never)
    fireEvent.keyDown(tab.getByRole('textbox', { name: '문서' }), { key: 'F2', shiftKey: true })
    const panel = tab.getByRole('complementary', { name: '문서 댓글' })
    const composer = within(within(panel).getByRole('region', { name: '새 문서 댓글' }))
    expect(composer.getByText('영업일 기준으로')).toBeTruthy()
    expect(tab.getByRole('textbox', { name: '문서' }).querySelector('.drange.draft')?.textContent).toBe('영업일 기준으로')
    fireEvent.change(composer.getByRole('textbox', { name: '새 댓글' }), { target: { value: '기준을 적어 주세요' } })
    await act(async () => composer.getByRole('button', { name: '등록' }).click())
    await waitFor(() => expect(post).toHaveBeenCalled())
    const [path, body] = post.mock.calls[0] as [string, { field: null; body: string; anchor: RangeAnchor }]
    expect(path).toBe('/api/items/1/comments')
    expect(body.field).toBeNull()
    expect(body.body).toBe('기준을 적어 주세요')
    expect(body.anchor).toMatchObject({ kind: 'range', quote: '영업일 기준으로' })
    expect(body.anchor).toEqual(anchorOf(editor.state, r.from, r.to))
    await waitFor(() => expect(within(panel).queryByRole('region', { name: '새 문서 댓글' })).toBeNull())
  })
})

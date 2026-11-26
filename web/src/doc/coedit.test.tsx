import { act, cleanup, render, waitFor, within } from '@testing-library/react'
import type { Editor } from '@tiptap/react'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { Awareness, encodeAwarenessUpdate } from 'y-protocols/awareness'
import * as Y from 'yjs'
import { api } from '../api/http'
import type { ItemDto, SessionUser } from '../api/types'
import { DocEditor } from './DocEditor'
import { FIELD } from './readable'
import { DocProvider } from './DocProvider'
import { encode } from './protocol'
import { DocTab } from './DocTab'
import { TEST_META } from '../panels/testing'
import { MemoryServer, PLAIN_OUT } from './memoryServer'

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

/** One person's side: a Y.Doc, its socket to the server, and the editor on it. */
function open(server: MemoryServer, user: string) {
  const doc = new Y.Doc()
  let editor: Editor | null = null
  const provider = new DocProvider({
    url: 'ws://test/ws/doc/1', doc, connect: server.connector(user), backoffMs: [10], awarenessMs: 0,
    markdown: () => PLAIN_OUT,
  })
  providers.push(provider)
  render(<DocEditor doc={doc} provider={provider} editable label={user} user={{ name: user, color: '#1971c2' }}
    onEditor={(e) => {
      editor = e
    }} />)
  return {
    doc, provider,
    get editor() {
      if (!editor) throw new Error('no editor yet')
      return editor
    },
  }
}

const text = (e: Editor) => e.state.doc.textBetween(0, e.state.doc.content.size, '\n')

/** Where the text of the doc's `i`-th block ends. */
function endOf(e: Editor, i: number): number {
  let end = -1
  e.state.doc.forEach((node, offset, index) => {
    if (index === i) end = offset + node.nodeSize - 1
  })
  return end
}

const stored = (server: MemoryServer) => {
  const d = new Y.Doc()
  Y.applyUpdate(d, server.state())
  return d.getXmlFragment(FIELD).toString()
}

describe('co-edited document', () => {
  it('two people typing in different paragraphs at once both end with both texts, each seeing the other', async () => {
    const server = new MemoryServer(new Set(['ba1', 'ba2']))
    const a = open(server, 'ba1')
    const b = open(server, 'ba2')
    await waitFor(() => expect(b.provider.getSnapshot().status).toBe('live'))
    await waitFor(() => expect(a.provider.getSnapshot().status).toBe('live'))
    act(() => {
      a.editor.commands.setContent({ type: 'doc', content: [
        { type: 'paragraph', content: [{ type: 'text', text: '첫째' }] },
        { type: 'paragraph', content: [{ type: 'text', text: '둘째' }] },
      ] })
    })
    await waitFor(() => expect(text(b.editor)).toBe('첫째\n둘째'))

    act(() => {
      a.editor.commands.insertContentAt(endOf(a.editor, 0), ' 가나다')
      b.editor.commands.insertContentAt(endOf(b.editor, 1), ' 라마바')
    })
    await waitFor(() => {
      expect(text(a.editor)).toBe('첫째 가나다\n둘째 라마바')
      expect(text(b.editor)).toBe('첫째 가나다\n둘째 라마바')
    })
    await waitFor(() => expect(a.provider.getSnapshot().unsaved).toBe(0))
    expect(b.provider.getSnapshot().unsaved).toBe(0)
    expect(stored(server)).toContain('첫째 가나다')
    expect(stored(server)).toContain('둘째 라마바')

    const names = (p: DocProvider) => [...p.awareness.getStates().values()].map((s) => (s as { user?: { name: string } }).user?.name)
    await waitFor(() => expect(names(b.provider)).toContain('ba1'))
    expect(names(a.provider)).toContain('ba2')
  })

  it('a writer\'s own @chip is claimed just before the update that holds it; a chip that came from someone else is not', async () => {
    const server = new MemoryServer(new Set(['ba1', 'ba2']))
    const a = open(server, 'ba1')
    const b = open(server, 'ba2')
    await waitFor(() => expect(a.provider.getSnapshot().status).toBe('live'))
    await waitFor(() => expect(b.provider.getSnapshot().status).toBe('live'))
    act(() => {
      a.editor.commands.insertContent([{ type: 'userMention', attrs: { id: 7, label: '최유진' } }, { type: 'text', text: ' 확인' }])
    })
    await waitFor(() => expect(text(b.editor)).toContain('확인'))
    expect(server.mentions).toEqual([{ user: 'ba1', ids: [7], next: 1 }])
    expect(server.stored[0]).toMatchObject({ seq: 1, user: 'ba1' })

    act(() => {
      b.editor.commands.insertContentAt(endOf(b.editor, 0), ' 끝')
    })
    await waitFor(() => expect(server.head()).toBe(2))
    expect(server.mentions).toHaveLength(1)

    server.reachable = false
    server.drop('ba2')
    await waitFor(() => expect(b.provider.getSnapshot().status).toBe('offline'))
    act(() => {
      b.editor.commands.insertContentAt(endOf(b.editor, 0), [{ type: 'text', text: ' ' }, { type: 'userMention', attrs: { id: 3, label: '김민준' } }])
    })
    server.reachable = true
    await waitFor(() => expect(server.head()).toBe(3))
    expect(server.mentions).toEqual([{ user: 'ba1', ids: [7], next: 1 }, { user: 'ba2', ids: [3], next: 3 }])
  })

  it('edits made while the connection is down are kept and sent when it comes back; a late joiner gets everything', async () => {
    const server = new MemoryServer(new Set(['ba1', 'ba2']))
    const a = open(server, 'ba1')
    const b = open(server, 'ba2')
    await waitFor(() => expect(b.provider.getSnapshot().status).toBe('live'))
    act(() => {
      a.editor.commands.setContent({ type: 'doc', content: [
        { type: 'paragraph', content: [{ type: 'text', text: '하나' }] },
        { type: 'paragraph', content: [{ type: 'text', text: '둘' }] },
      ] })
    })
    await waitFor(() => expect(text(b.editor)).toBe('하나\n둘'))

    server.reachable = false
    server.drop('ba2')
    await waitFor(() => expect(b.provider.getSnapshot().status).toBe('offline'))
    act(() => {
      b.editor.commands.insertContentAt(endOf(b.editor, 1), ' 끊긴 사이')
      a.editor.commands.insertContentAt(endOf(a.editor, 0), ' 그동안')
    })
    await waitFor(() => expect(b.provider.getSnapshot().unsaved).toBeGreaterThan(0))
    expect(stored(server)).not.toContain('끊긴 사이')

    server.reachable = true
    await waitFor(() => {
      expect(text(a.editor)).toBe('하나 그동안\n둘 끊긴 사이')
      expect(text(b.editor)).toBe('하나 그동안\n둘 끊긴 사이')
    })
    await waitFor(() => expect(b.provider.getSnapshot()).toMatchObject({ status: 'live', unsaved: 0, reconnected: true }))
    expect(stored(server)).toContain('끊긴 사이')

    const c = open(server, 'ba1')
    await waitFor(() => expect(text(c.editor)).toBe('하나 그동안\n둘 끊긴 사이'))
  })

  it('a reader sees the document and others\' changes but cannot change it; a writer who lost the right is opened again read-only', async () => {
    const writers = new Set(['ba1', 'ba2'])
    const server = new MemoryServer(writers)
    const a = open(server, 'ba1')
    await waitFor(() => expect(a.provider.getSnapshot().status).toBe('live'))
    act(() => {
      a.editor.commands.setContent({ type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: '공지' }] }] })
    })
    await waitFor(() => expect(server.head()).toBeGreaterThan(0))

    const as = (user: string) => vi.stubGlobal('WebSocket', function socket() {
      return server.connector(user)('')
    })
    const item = { id: 1, type: 'SCREEN', code: 'SCR-1' } as ItemDto
    const me = (displayName: string) => ({ id: 9, displayName }) as SessionUser

    as('viewer')
    const reader = render(<DocTab item={item} me={me('조회')} meta={TEST_META} projectId={1} />)
    const tab = within(reader.container)
    await waitFor(() => expect(tab.getByRole('status').textContent).toBe('읽기 전용'))
    const box = tab.getByRole('textbox', { name: '문서' })
    expect(box.getAttribute('contenteditable')).toBe('false')
    expect(box.textContent).toBe('공지')
    expect(tab.queryByRole('toolbar')).toBeNull()
    act(() => {
      a.editor.commands.insertContentAt(endOf(a.editor, 0), ' 바뀜')
    })
    await waitFor(() => expect(tab.getByRole('textbox', { name: '문서' }).textContent).toBe('공지 바뀜'))
    const head = server.head()
    reader.unmount()

    as('ba2')
    const writer = render(<DocTab item={item} me={me('ba2')} meta={TEST_META} projectId={1} />)
    const tab2 = within(writer.container)
    await waitFor(() => expect(tab2.getByRole('status').textContent).toBe('저장됨'))
    expect(tab2.getByRole('textbox', { name: '문서' }).getAttribute('contenteditable')).toBe('true')
    writers.delete('ba2')
    const edit = writer.container.querySelector('.ProseMirror') as HTMLElement & { editor?: Editor }
    expect(edit.editor).toBeTruthy()
    act(() => {
      edit.editor!.commands.insertContentAt(1, '거절될 ')
    })
    await waitFor(() => expect(tab2.getByText('이 문서는 읽기만 할 수 있습니다. 저장된 내용으로 다시 열었습니다.')).toBeTruthy())
    await waitFor(() => expect(tab2.getByRole('textbox', { name: '문서' }).getAttribute('contenteditable')).toBe('false'))
    expect(tab2.getByRole('textbox', { name: '문서' }).textContent).toBe('공지 바뀜')
    expect(server.head()).toBe(head)
    expect(stored(server)).not.toContain('거절될')
  })

  it('a writer who opens an empty document has the cursor in it; one with text, or a reader, does not', async () => {
    const server = new MemoryServer(new Set(['ba1']))
    const as = (user: string) => vi.stubGlobal('WebSocket', function socket() {
      return server.connector(user)('')
    })
    const item = { id: 1, type: 'PROCESS', code: 'PRC-1' } as ItemDto
    const me = { id: 9, displayName: '김민준' } as SessionUser
    const box = (c: HTMLElement) => within(c).getByRole('textbox', { name: '문서' })

    as('viewer')
    const reader = render(<DocTab item={item} me={me} meta={TEST_META} projectId={1} />)
    await waitFor(() => expect(within(reader.container).getByRole('status').textContent).toBe('읽기 전용'))
    expect(document.activeElement).not.toBe(box(reader.container))
    reader.unmount()

    as('ba1')
    const writer = render(<DocTab item={item} me={me} meta={TEST_META} projectId={1} />)
    await waitFor(() => expect(document.activeElement).toBe(box(writer.container)))
    const edit = writer.container.querySelector('.ProseMirror') as HTMLElement & { editor?: Editor }
    act(() => {
      edit.editor!.commands.insertContent('주문을 받는다')
    })
    await waitFor(() => expect(within(writer.container).getByRole('status').textContent).toBe('저장됨'))
    await waitFor(() => expect(server.head()).toBeGreaterThan(0))
    writer.unmount()
    ;(document.activeElement as HTMLElement | null)?.blur()

    const again = render(<DocTab item={item} me={me} meta={TEST_META} projectId={1} />)
    await waitFor(() => expect(box(again.container).textContent).toBe('주문을 받는다'))
    await new Promise((r) => setTimeout(r, 50))
    expect(document.activeElement).not.toBe(box(again.container))
  })

  it('버전 기록 lists the kept versions with their people; one opens read-only, and 되돌리기 puts it back as one more change', async () => {
    const server = new MemoryServer(new Set(['ba1']))
    vi.stubGlobal('WebSocket', function socket() {
      return server.connector('ba1')('')
    })
    const old = new Y.Doc()
    const p = new Y.XmlElement('paragraph')
    p.insert(0, [new Y.XmlText('옛 내용')])
    old.getXmlFragment(FIELD).insert(0, [p])
    const bytes = Y.encodeStateAsUpdate(old)
    const version = {
      id: 7, seq: 3, madeAt: '2026-11-26T01:00:00Z', madeBy: { id: 1, name: '김민준' }, people: [{ id: 1, name: '김민준' }, { id: 2, name: '이서연' }],
      firstAt: '2026-11-26T00:50:00Z', lastAt: '2026-11-26T00:59:00Z', bytes: bytes.length,
    }
    const get = vi.spyOn(api, 'get').mockImplementation(async (path: string) => {
      if (path === '/api/items/1/document/versions') return [version] as never
      if (path === '/api/items/1/document/versions/7') return { arrayBuffer: async () => bytes.slice().buffer } as never
      throw new Error(`unexpected GET ${path}`)
    })
    const post = vi.spyOn(api, 'post').mockResolvedValue(undefined as never)

    const view = render(<DocTab item={{ id: 1, type: 'SCREEN', code: 'SCR-1' } as ItemDto} me={{ id: 1, displayName: '김민준' } as SessionUser}
      meta={TEST_META} projectId={1} />)
    const tab = within(view.container)
    await waitFor(() => expect(tab.getByRole('status').textContent).toBe('저장됨'))
    const live = view.container.querySelector('.ProseMirror') as HTMLElement & { editor?: Editor }
    act(() => {
      live.editor!.commands.setContent({ type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: '새 내용' }] }] })
    })
    await waitFor(() => expect(stored(server)).toContain('새 내용'))

    act(() => tab.getByRole('button', { name: '버전 기록' }).click())
    const versions = within(await tab.findByRole('complementary', { name: '버전 기록' }))
    const entry = await versions.findByRole('button', { name: /김민준, 이서연/ })
    act(() => entry.click())
    const shown = await versions.findByRole('textbox', { name: /버전$/ })
    await waitFor(() => expect(shown.textContent).toBe('옛 내용'))
    expect(shown.getAttribute('contenteditable')).toBe('false')
    expect(get).toHaveBeenCalledWith('/api/items/1/document/versions/7')

    const head = server.head()
    act(() => versions.getByRole('button', { name: '이 버전으로 되돌리기' }).click())
    await waitFor(() => expect(tab.getByRole('textbox', { name: '문서' }).textContent).toBe('옛 내용'))
    await waitFor(() => expect(server.head()).toBe(head + 1))
    expect(stored(server)).toContain('옛 내용')
    expect(stored(server)).not.toContain('새 내용')
    expect(versions.getByText('되돌렸습니다. 지금 내용은 Ctrl+Z로 다시 살릴 수 있습니다.')).toBeTruthy()
    expect(post).toHaveBeenCalledWith('/api/items/1/document/versions/7/restored') // so thinning keeps it a week
  })

  it('a peer\'s caret without its ends is dropped: the page keeps working and still shows the peer', async () => {
    const server = new MemoryServer(new Set(['ba1']))
    const a = open(server, 'ba1')
    await waitFor(() => expect(a.provider.getSnapshot().status).toBe('live'))
    act(() => {
      a.editor.commands.setContent({ type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: '첫째' }] }] })
    })
    const peer = new Awareness(new Y.Doc())
    peer.setLocalState({ user: { name: 'ba9', color: '#1971c2' }, cursor: { step: 3 } })
    const raw = server.connector('ba9')('ws://test/ws/doc/1')
    await new Promise<void>((resolve) => {
      raw.onopen = resolve
    })
    raw.send(encode.awareness(encodeAwarenessUpdate(peer, [peer.clientID])))
    await waitFor(() => expect(a.provider.awareness.getStates().get(peer.clientID)).toEqual({ user: { name: 'ba9', color: '#1971c2' } }))

    act(() => {
      a.editor.commands.insertContentAt(endOf(a.editor, 0), ' 둘째')
    })
    expect(text(a.editor)).toBe('첫째 둘째')
  })
})

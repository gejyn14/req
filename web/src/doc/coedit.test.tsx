import { act, cleanup, render, waitFor, within } from '@testing-library/react'
import type { Editor } from '@tiptap/react'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import * as Y from 'yjs'
import type { ItemDto, SessionUser } from '../api/types'
import { DocEditor, FIELD } from './DocEditor'
import { DocProvider } from './DocProvider'
import { DocTab } from './DocTab'
import { MemoryServer } from './memoryServer'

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
})

/** One person's side: a Y.Doc, its socket to the server, and the editor on it. */
function open(server: MemoryServer, user: string) {
  const doc = new Y.Doc()
  let editor: Editor | null = null
  const provider = new DocProvider({
    url: 'ws://test/ws/doc/1', doc, connect: server.connector(user), backoffMs: [10], awarenessMs: 0,
    readable: () => editor?.getJSON() ?? null,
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
    const reader = render(<DocTab item={item} me={me('조회')} />)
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
    const writer = render(<DocTab item={item} me={me('ba2')} />)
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
})

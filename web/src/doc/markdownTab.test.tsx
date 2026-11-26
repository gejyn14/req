import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import type { Editor } from '@tiptap/react'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import * as Y from 'yjs'
import { api, ApiError } from '../api/http'
import type { ItemDto, SessionUser } from '../api/types'
import { attachmentApi } from '../attachments/api'
import { TEST_META } from '../panels/testing'
import { platform } from '../platform'
import type { RichNode } from '../richtext/value'
import { FIELD } from './readable'
import { DocProvider } from './DocProvider'
import { DocTab } from './DocTab'
import { MemoryServer, PLAIN_OUT } from './memoryServer'
import { makeZip, readZip } from './zip'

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

const ITEM = { id: 1, type: 'SCREEN', code: 'SCR-0001', name: '주문 등록' } as ItemDto
const USERS = [{ id: 3, login: 'ba1', displayName: '김민준', department: 'BA' }, { id: 4, login: 'ba2', displayName: '이서연', department: 'BA' }]
const PNG = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10])

function serveGets() {
  return vi.spyOn(api, 'get').mockImplementation(async (path: string) => {
    if (path === '/api/users') return USERS as never
    if (path === '/api/attachments/21') return new Blob([PNG]) as never
    if (path === '/api/attachments/22') throw new ApiError(404, 'NOT_FOUND', '파일이 없습니다.')
    throw new Error(`unexpected GET ${path}`)
  })
}

/** ba1's 문서 tab over the server. */
async function tab(server: MemoryServer) {
  vi.stubGlobal('WebSocket', function socket() {
    return server.connector('ba1')('')
  })
  const view = render(<DocTab item={ITEM} me={{ id: 3, displayName: '김민준' } as SessionUser} meta={TEST_META} projectId={1} />)
  const t = within(view.container)
  await waitFor(() => expect(t.getByRole('status').textContent).toBe('저장됨'))
  const editor = () => (view.container.querySelector('.ProseMirror') as HTMLElement & { editor: Editor }).editor
  const input = view.container.querySelector('input[type=file][aria-label="가져올 파일"]') as HTMLInputElement
  return { view, t, editor, choose: (file: File) => fireEvent.change(input, { target: { files: [file] } }) }
}

/** ba2 in the same room, with no editor: what the room hands out. */
function other(server: MemoryServer) {
  const doc = new Y.Doc()
  providers.push(new DocProvider({ url: 'ws://test/ws/doc/1', doc, connect: server.connector('ba2'), backoffMs: [10], awarenessMs: 0, markdown: () => PLAIN_OUT }))
  return () => doc.getXmlFragment(FIELD).toString()
}

const text = (e: Editor) => e.state.doc.textBetween(0, e.state.doc.content.size, '\n')

describe('문서 tab: 가져오기 and 내보내기', () => {
  it('a .md fills an empty document at once; into one with text, the writer picks 끝에 붙이기, 바꾸기 or 취소; each is one change everyone gets, and Ctrl+Z takes it back', async () => {
    serveGets()
    const server = new MemoryServer(new Set(['ba1', 'ba2']))
    const a = await tab(server)
    const seen = other(server)
    const head = server.head()

    a.choose(new File(['# 가져온 제목\n\n- 하나\n- 둘\n'], '설계.md', { type: 'text/markdown' }))
    expect(await a.t.findByRole('heading', { level: 1, name: '가져온 제목' })).toBeTruthy()
    expect(screen.queryByRole('dialog')).toBeNull()
    await waitFor(() => expect(server.head()).toBe(head + 1))
    await waitFor(() => expect(seen()).toContain('가져온 제목'))

    a.choose(new File(['추가 **문단**'], '추가.md'))
    const ask = await screen.findByRole('dialog', { name: '가져오기' })
    expect(within(ask).getByText('문서에 이미 내용이 있습니다. 가져온 내용을 어디에 넣을까요?')).toBeTruthy()
    act(() => within(ask).getByRole('button', { name: '끝에 붙이기' }).click())
    await waitFor(() => expect(text(a.editor())).toBe('가져온 제목\n하나\n둘\n추가 문단'))
    await waitFor(() => expect(server.head()).toBe(head + 2))
    expect(screen.queryByRole('dialog')).toBeNull()

    a.choose(new File(['바뀐 내용'], '바꿈.md'))
    const replace = within(await screen.findByRole('dialog', { name: '가져오기' })).getByRole('button', { name: '바꾸기' })
    act(() => replace.click())
    await waitFor(() => expect(text(a.editor())).toBe('바뀐 내용'))
    await waitFor(() => expect(server.head()).toBe(head + 3))
    await waitFor(() => expect(seen()).not.toContain('가져온 제목'))
    expect(seen()).toContain('바뀐 내용')

    a.choose(new File(['버릴 내용'], '버림.md'))
    const cancel = within(await screen.findByRole('dialog', { name: '가져오기' })).getByRole('button', { name: '취소' })
    act(() => cancel.click())
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(text(a.editor())).toBe('바뀐 내용')

    act(() => {
      a.editor().commands.undo()
    })
    expect(text(a.editor())).toBe('가져온 제목\n하나\n둘\n추가 문단')
    await waitFor(() => expect(seen()).toContain('가져온 제목'))
  })

  it('내보내기 saves <코드> <이름>.zip with the markdown and its pictures; a missing picture is left out; that zip comes back in with new pictures and both chips', async () => {
    serveGets()
    const saved: { name: string; blob: Blob }[] = []
    vi.spyOn(platform, 'saveFile').mockImplementation(async (name, blob) => {
      saved.push({ name, blob })
    })
    const uploaded: File[] = []
    vi.spyOn(attachmentApi, 'toItem').mockImplementation(async (_item, file) => {
      uploaded.push(file)
      return { id: 40 + uploaded.length } as never
    })
    const server = new MemoryServer(new Set(['ba1']))
    const a = await tab(server)
    const body: RichNode = {
      type: 'doc', content: [
        { type: 'heading', attrs: { level: 1 }, content: [{ type: 'text', text: '주문 등록 화면설계서' }] },
        { type: 'paragraph', content: [
          { type: 'itemMention', attrs: { id: 2, label: 'SCR-0002 주문 조회' } }, { type: 'text', text: ' 담당 ' },
          { type: 'userMention', attrs: { id: 4, label: '이서연' } }, { type: 'text', text: ' 확인' },
        ] },
        { type: 'image', attrs: { src: 'attachment:21', alt: '주문등록.png', title: null } },
        { type: 'image', attrs: { src: 'attachment:22', alt: '지운그림.png', title: null } },
      ],
    }
    act(() => {
      a.editor().commands.setContent(body)
    })
    act(() => a.t.getByRole('button', { name: '내보내기' }).click())
    await waitFor(() => expect(saved).toHaveLength(1))
    expect(saved[0].name).toBe('SCR-0001 주문 등록.zip')
    const entries = await readZip(new Uint8Array(await saved[0].blob.arrayBuffer()))
    expect(entries.map((e) => e.name)).toEqual(['SCR-0001 주문 등록.md', 'images/21.png'])
    const md = new TextDecoder().decode(entries[0].data)
    expect(md).toBe([
      '# 주문 등록 화면설계서',
      '',
      `[#SCR-0002 주문 조회](${location.origin}/items/2) 담당 @이서연 확인`,
      '',
      '![주문등록.png](images/21.png)',
      '',
      '![지운그림.png](images/22.png)',
      '',
    ].join('\n'))
    expect(entries[1].data).toEqual(PNG)

    a.choose(new File([await saved[0].blob.arrayBuffer()], saved[0].name, { type: 'application/zip' }))
    const replace = within(await screen.findByRole('dialog', { name: '가져오기' })).getByRole('button', { name: '바꾸기' })
    act(() => replace.click())
    await waitFor(() => expect(uploaded.map((f) => [f.name, f.type])).toEqual([['21.png', 'image/png']]))
    await waitFor(() => expect(a.editor().getJSON().content).toEqual([
      body.content![0],
      body.content![1],
      { type: 'image', attrs: { src: 'attachment:41', alt: '주문등록.png', title: null, width: null, height: null } },
      { type: 'paragraph', content: [{ type: 'text', text: '![지운그림.png](images/22.png)' }] },
    ]))
  })

  it('a zip (known by its bytes, whatever its name) without exactly one .md is refused with why, and the document stays as it was', async () => {
    serveGets()
    const server = new MemoryServer(new Set(['ba1']))
    const a = await tab(server)
    const two = makeZip([{ name: 'a.md', data: new TextEncoder().encode('a') }, { name: 'b.md', data: new TextEncoder().encode('b') }])
    a.choose(new File([two], '받은 파일'))
    expect((await a.t.findByRole('alert')).textContent).toBe('.md 파일이 하나 든 zip만 가져올 수 있습니다.')
    expect(server.head()).toBe(0)
  })

  it('the readable copy carries the document\'s markdown; pasted markdown goes into the document converted', async () => {
    serveGets()
    const server = new MemoryServer(new Set(['ba1']))
    const a = await tab(server)
    const box = a.t.getByRole('textbox', { name: '문서' })
    const event = new Event('paste', { bubbles: true, cancelable: true })
    Object.defineProperty(event, 'clipboardData', {
      value: { getData: (k: string) => (k === 'text/plain' ? '## 기능\n\n- 저장\n- 취소' : ''), items: [], files: [], types: ['text/plain'] },
    })
    box.dispatchEvent(event)
    expect(await a.t.findByRole('heading', { level: 2, name: '기능' })).toBeTruthy()
    await waitFor(() => expect(server.head()).toBeGreaterThan(0))
    server.askReadable('ba1')
    await waitFor(() => expect(server.readables).toHaveLength(1))
    const copy = JSON.parse(server.readables[0].json) as { doc: RichNode; markdown: string }
    expect(copy.doc.content?.[0]).toEqual({ type: 'heading', attrs: { level: 2 }, content: [{ type: 'text', text: '기능' }] })
    expect(copy.markdown).toBe('## 기능\n\n- 저장\n- 취소\n')
  })
})

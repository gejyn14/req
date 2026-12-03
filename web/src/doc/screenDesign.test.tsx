import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import type { Editor } from '@tiptap/react'
import { MemoryRouter } from 'react-router'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import * as Y from 'yjs'
import { api } from '../api/http'
import type { DevSpec, ItemDto, ListPayload, ResolvedTemplate } from '../api/types'
import { resetLookups } from '../lookups'
import { resetMetaCache } from '../meta'
import { TEST_META } from '../panels/testing'
import { IoViewContext } from '../richtext/ioView'
import type { RichNode } from '../richtext/value'
import { DevSpecView } from '../spec/DevSpecView'
import type { ClientMsg, ListKeyMsg, MsgOf, OutboxEntry, ServerMsg, SocketLike, SocketState } from '../sync/SyncSocket'
import { DocEditor } from './DocEditor'
import { IoView } from './IoView'

beforeAll(() => {
  const rect = { x: 0, y: 0, top: 0, left: 0, right: 0, bottom: 0, width: 0, height: 0, toJSON: () => ({}) }
  Range.prototype.getClientRects = () => ({ length: 0, item: () => null, [Symbol.iterator]: [][Symbol.iterator] }) as unknown as DOMRectList
  Range.prototype.getBoundingClientRect = () => rect as DOMRect
  document.elementFromPoint = () => null
})

const SCREEN: ItemDto = {
  id: 5, type: 'SCREEN', code: 'SCR-0005', name: '주문 화면', bizId: 3, systemId: null, origin: 'NEW', ownerId: null, ownerIds: [], status: '작성중',
  parentId: null, sortKey: 'a', fields: {}, version: 1, createdBy: 1, updatedBy: 1, updatedAt: '2026-11-24T00:00:00Z',
}

const io = (id: number, code: string, name: string, fields: Record<string, unknown>): ItemDto => ({
  ...SCREEN, id, type: 'SCREEN_IO', code, name, status: null, parentId: SCREEN.id, sortKey: code, fields,
})

const TEMPLATE: ResolvedTemplate = {
  type: 'SCREEN_IO', version: 1, statuses: [], fields: [
    { key: 'io', label: '입출력', type: 'SELECT', options: { choices: ['입력', '출력'] }, required: true, bizId: null },
    { key: 'data_type', label: '데이터 타입', type: 'TEXT', options: {}, required: false, bizId: null },
  ],
}

const LIST: ListKeyMsg = { project: 1, type: 'SCREEN_IO', parent: SCREEN.id }

/** The sync socket as far as a list store uses it: always open, every barrier passed, server messages on demand. */
class Socket implements SocketLike {
  state: SocketState = 'open'
  sent: ClientMsg[] = []
  private handlers = new Map<string, Set<(m: ServerMsg) => void>>()
  send(msg: ClientMsg): boolean {
    this.sent.push(msg)
    return true
  }
  on<T extends ServerMsg['t']>(t: T, h: (m: MsgOf<T>) => void): () => void {
    const set = this.handlers.get(t) ?? new Set()
    set.add(h as (m: ServerMsg) => void)
    this.handlers.set(t, set)
    return () => set.delete(h as (m: ServerMsg) => void)
  }
  onState(): () => void {
    return () => {}
  }
  barrier(): Promise<void> {
    return Promise.resolve()
  }
  track(): void {}
  untrack(): void {}
  adopt(): void {}
  pendingFor(): OutboxEntry[] {
    return []
  }
  emit(m: ServerMsg): void {
    this.handlers.get(m.t)?.forEach((h) => h(m))
  }
}

let rows: ItemDto[]

beforeEach(() => {
  rows = [io(11, 'SIO-0011', '주문번호', { io: '입력', data_type: 'CHAR(10)' })]
  vi.spyOn(api, 'get').mockImplementation(async (path: string) => {
    const url = new URL(path, 'http://x')
    if (url.pathname === '/api/projects/1/templates/SCREEN_IO' && url.searchParams.get('biz') === '3') return structuredClone(TEMPLATE)
    if (url.pathname === '/api/projects/1/items' && url.searchParams.get('type') === 'SCREEN_IO' && url.searchParams.get('parent') === '5') {
      return { templateVersion: 1, items: structuredClone(rows), links: [], ends: [], commentCounts: {}, attachmentCounts: {}, impactCounts: {} } satisfies ListPayload
    }
    if (url.pathname === '/api/users') return []
    if (url.pathname === '/api/projects/1/systems') return []
    if (url.pathname === '/api/projects/1/search') return { items: [{ item: { ...SCREEN, id: 21, code: 'SCR-0021', name: '로그인 화면' }, parentCode: null, snippet: '' }], comments: [] }
    if (url.pathname === '/api/projects/1/items/refs') return []
    if (url.pathname === '/api/meta') return TEST_META
    throw new Error(`unexpected ${path}`)
  })
})

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  resetLookups()
  resetMetaCache()
})

function open(socket: Socket) {
  const doc = new Y.Doc()
  let editor: Editor | null = null
  render(
    <MemoryRouter>
      <IoViewContext.Provider value={(id) => <IoView screenId={id ?? SCREEN.id} own={SCREEN} socket={socket} projectId={1} meta={TEST_META} bizList={[]} />}>
        <DocEditor doc={doc} editable label="문서" projectId={1} onEditor={(e) => {
          editor = e
        }} />
      </IoViewContext.Provider>
    </MemoryRouter>,
  )
  return {
    get editor() {
      if (!editor) throw new Error('no editor yet')
      return editor
    },
  }
}

const nodes = (n: RichNode): RichNode[] => [n, ...(n.content ?? []).flatMap(nodes)]

describe('화면설계서', () => {
  it('a writer puts the IO view in from the toolbar; it shows the 화면\'s IO 항목 with the list\'s columns and redraws when a row changes', async () => {
    const socket = new Socket()
    const side = open(socket)
    fireEvent.click(screen.getByRole('button', { name: 'IO 항목 넣기' }))

    const view = await screen.findByRole('table', { name: '화면 IO 항목' })
    expect(nodes(side.editor.getJSON() as RichNode).filter((n) => n.type === 'screenIo')).toEqual([{ type: 'screenIo', attrs: { screen: null } }])
    await waitFor(() => expect(within(view).getAllByRole('row')).toHaveLength(2))
    expect(within(view).getAllByRole('columnheader').map((h) => h.textContent)).toEqual(['항목ID', '항목명', '구분', '입출력', '데이터 타입'])
    expect(within(view).getAllByRole('row')[1].textContent).toBe('SIO-0011주문번호신규입력CHAR(10)')
    expect(screen.getByRole('link', { name: '목록에서 보기' }).getAttribute('href')).toBe('/lists/SCREEN_IO?biz=3&parent=5')

    await waitFor(() => expect(socket.sent.some((m) => m.t === 'sub' && m.parent === SCREEN.id)).toBe(true))
    act(() => socket.emit({ t: 'items', ...LIST, by: 2, batchId: 'b1', items: [io(12, 'SIO-0012', '주문일자', { io: '출력', data_type: 'DATE' })], deleted: [] }))
    await waitFor(() => expect(within(view).getAllByRole('row')).toHaveLength(3))
    expect(within(view).getAllByRole('row')[2].textContent).toBe('SIO-0012주문일자신규출력DATE')
    act(() => socket.emit({ t: 'items', ...LIST, by: 2, batchId: 'b2', items: [io(11, 'SIO-0011', '주문 번호', { io: '입력', data_type: 'CHAR(12)' })], deleted: [] }))
    await waitFor(() => expect(within(view).getAllByRole('row')[1].textContent).toBe('SIO-0011주문 번호신규입력CHAR(12)'))
  })

  it('with a picture just put in (selected), IO 항목 넣기 goes after it rather than in its place', async () => {
    const side = open(new Socket())
    act(() => {
      side.editor.commands.setContent({ type: 'doc', content: [
        { type: 'paragraph', content: [{ type: 'text', text: '화면' }] },
        { type: 'image', attrs: { src: 'attachment:9' } },
      ] })
      side.editor.commands.setNodeSelection(side.editor.state.doc.child(0).nodeSize)
    })
    expect(side.editor.state.selection.toJSON().type).toBe('node')
    fireEvent.click(screen.getByRole('button', { name: 'IO 항목 넣기' }))
    await screen.findByRole('table', { name: '화면 IO 항목' })
    expect((side.editor.getJSON() as RichNode).content!.map((n) => n.type)).toEqual(['paragraph', 'image', 'screenIo'])
  })

  it("개발 명세 prints a document's IO view as the table of the 화면's IO 항목 the page read", async () => {
    const doc = {
      type: 'doc', content: [
        { type: 'paragraph', content: [{ type: 'text', text: '주문을 받는 화면' }] },
        { type: 'screenIo', attrs: { screen: null } },
      ],
    }
    const spec: DevSpec = {
      root: { item: SCREEN, via: [], children: rows }, sections: [],
      templates: [{ bizId: 3, template: TEMPLATE }, { bizId: 3, template: { type: 'SCREEN', version: 1, statuses: ['작성중'], fields: [] } }],
      impact: {}, openComments: {}, reqLinked: [], documents: { 5: { doc, text: '주문을 받는 화면' } },
    }
    render(
      <MemoryRouter>
        <DevSpecView spec={spec} meta={TEST_META} lookups={{ bizList: [], users: new Map(), systems: new Map(), refs: new Map() }} />
      </MemoryRouter>,
    )
    const body = await screen.findByRole('textbox', { name: '문서' })
    const table = await within(body).findByRole('table', { name: 'SCR-0005 화면 IO 항목' })
    expect(within(table).getAllByRole('row')[1].textContent).toContain('SIO-0011주문번호신규입력CHAR(10)')
    expect(body.textContent).toContain('주문을 받는 화면')
    expect(screen.getAllByRole('table', { name: 'SCR-0005 화면 IO 항목' })).toHaveLength(1) // not printed again under the 화면
  })

  it('# and @ open their pickers in a document and put chips in it', async () => {
    const side = open(new Socket())
    const box = screen.getByRole('textbox', { name: '문서' })
    act(() => {
      side.editor.commands.insertContent('관련 #로그인')
    })
    const picker = await screen.findByRole('listbox', { name: '항목 선택' })
    await waitFor(() => expect(within(picker).getAllByRole('option')[0].textContent).toContain('SCR-0021'))
    fireEvent.keyDown(box, { key: 'Enter' })
    await waitFor(() => expect(screen.queryByRole('listbox', { name: '항목 선택' })).toBeNull())
    expect(nodes(side.editor.getJSON() as RichNode).filter((n) => n.type === 'itemMention').map((n) => n.attrs?.id)).toEqual([21])
    expect(box.getAttribute('aria-label')).toBe('문서')
  })
})

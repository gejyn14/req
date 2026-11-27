import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { getSchema } from '@tiptap/core'
import { prosemirrorJSONToYXmlFragment } from '@tiptap/y-tiptap'
import { MemoryRouter } from 'react-router'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import * as Y from 'yjs'
import { api } from '../api/http'
import type { ItemDto, ListPayload, ResolvedTemplate, SessionUser } from '../api/types'
import { FakeBoardSocket, mockFlowDom } from '../canvas/testing'
import { DocProvider } from '../doc/DocProvider'
import { MemoryServer, PLAIN_OUT } from '../doc/memoryServer'
import { resetLookups } from '../lookups'
import { resetMetaCache } from '../meta'
import { TEST_META } from '../panels/testing'
import { richExtensions } from '../richtext/extensions'
import type { ClientMsg } from '../sync/SyncSocket'
import { DrawingTab } from './DrawingTab'
import { Drawing, newElement } from './model'

const SCREEN: ItemDto = {
  id: 5, type: 'SCREEN', code: 'SCR-0005', name: '주문 화면', bizId: 3, systemId: null, origin: 'NEW', ownerId: null, status: '작성중',
  parentId: null, sortKey: 'a', fields: {}, version: 1, createdBy: 1, updatedBy: 1, updatedAt: '2026-11-26T00:00:00Z',
}
const io = (id: number, name: string, fields: Record<string, unknown>): ItemDto => ({
  ...SCREEN, id, type: 'SCREEN_IO', code: `SIO-${id}`, name, status: null, parentId: SCREEN.id, sortKey: String(id), fields,
})
const TEMPLATE: ResolvedTemplate = {
  type: 'SCREEN_IO', version: 1, statuses: [], fields: [
    { key: 'io', label: '입출력', type: 'SELECT', options: { choices: ['입력', '출력', '입출력'] }, required: true, bizId: null },
    { key: 'mandatory', label: '필수', type: 'BOOLEAN', options: {}, required: false, bizId: null },
  ],
}
const ME: SessionUser = { id: 7, login: 'ba1', displayName: '김민준', role: 'BA', roleLabel: 'BA', bizIds: [3], mustChangePassword: false, capabilities: [] }
const LIST = { project: 1, type: 'SCREEN_IO', parent: SCREEN.id }

let rows: ItemDto[]
let server: MemoryServer
let socket: FakeBoardSocket
const providers: DocProvider[] = []

beforeAll(() => mockFlowDom())

beforeEach(() => {
  rows = [io(11, '주문번호', { io: '입력' }), io(12, '주문일자', { io: '입력' }), io(13, '합계', { io: '출력' })]
  server = new MemoryServer(new Set(['ba1', 'ba2']))
  socket = new FakeBoardSocket()
  vi.stubGlobal('WebSocket', function connect() {
    return server.connector('ba1')('')
  })
  vi.spyOn(api, 'get').mockImplementation(async (path: string) => {
    const url = new URL(path, 'http://x')
    if (url.pathname === '/api/projects/1/templates/SCREEN_IO') return structuredClone(TEMPLATE)
    if (url.pathname === '/api/projects/1/items' && url.searchParams.get('parent') === '5') {
      return { templateVersion: 1, items: structuredClone(rows), links: [], ends: [], commentCounts: {}, attachmentCounts: {}, impactCounts: {} } satisfies ListPayload
    }
    if (url.pathname === '/api/users' || url.pathname === '/api/projects/1/systems') return []
    if (url.pathname === '/api/meta') return TEST_META
    throw new Error(`unexpected GET ${path}`)
  })
})

afterEach(() => {
  cleanup()
  providers.splice(0).forEach((p) => p.destroy())
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  resetLookups()
  resetMetaCache()
})

/** What is stored for the 화면 so far, as another client reads it. */
function stored(): Drawing {
  const doc = new Y.Doc()
  Y.applyUpdate(doc, server.state())
  return new Drawing(doc)
}

/** The drawing as someone drew it before this user opens it. */
function seed(build: (d: Drawing) => void) {
  const doc = new Y.Doc()
  build(new Drawing(doc))
  server.stored.push({ seq: 1, update: Y.encodeStateAsUpdate(doc), user: 'ba2' })
}

/** The 화면설계서's text as someone wrote it in 문서 before this user opens the 그림 tab. */
function seedText(json: object) {
  const doc = new Y.Doc()
  prosemirrorJSONToYXmlFragment(getSchema(richExtensions({ shared: true, document: true })), json, doc.getXmlFragment('default'))
  server.stored.push({ seq: server.head() + 1, update: Y.encodeStateAsUpdate(doc), user: 'ba2' })
}

function open() {
  return render(
    <MemoryRouter>
      <DrawingTab item={SCREEN} me={ME} meta={TEST_META} projectId={1} bizList={[]} socket={socket} />
    </MemoryRouter>,
  )
}

const canvas = () => screen.findByRole('region', { name: '화면 그림' })
const widget = (name: string) => within(screen.getByRole('region', { name: '화면 그림' })).queryByText(name, { selector: '.dw-label' })
const node = (name: string) => widget(name)!.closest<HTMLElement>('.react-flow__node')!
const palette = () => within(screen.getByRole('complementary', { name: '그림 요소' }))
const batches = () => socket.of('batch').map((m) => (m as Extract<ClientMsg, { t: 'batch' }>))

async function ready() {
  await canvas()
  await waitFor(() => expect(screen.getByRole('status').textContent).toBe('저장됨'))
  await waitFor(() => expect(socket.of('sub')).toEqual([{ t: 'sub', ...LIST }]))
}

/** The server's answer to a batch: the rows it changed, to every list viewer, then the ack. */
function answer(op: string, changed: ItemDto[], createdIds: number[] = [], deleted: number[] = []) {
  act(() => {
    socket.emit({ t: 'items', by: ME.id, batchId: op, items: changed, deleted, ...LIST })
    socket.emit({ t: 'ack', op, batchId: op, rejected: [], createdIds })
  })
}

function listEdit(changed: ItemDto[], deleted: number[] = []) {
  act(() => socket.emit({ t: 'items', by: 8, batchId: 'b', items: changed, deleted, ...LIST }))
}

describe('DrawingTab', () => {
  it('draws each bound widget with its row’s name and the free elements, and lists the rows not on it', async () => {
    seed((d) => d.add([
      newElement('input', { x: 0, y: 0 }, { item: 11 }), newElement('date', { x: 0, y: 40 }, { item: 12 }),
      { ...newElement('text', { x: 0, y: 100 }), text: '주문 등록' } as ReturnType<typeof newElement>,
    ]))
    open()
    await ready()
    await waitFor(() => expect(widget('주문번호')).not.toBeNull())
    expect(widget('주문일자')!.closest('.dw')!.getAttribute('data-kind')).toBe('date')
    expect(screen.getByText('주문 등록')).toBeTruthy()
    expect(palette().getByRole('button', { name: /SIO-13 합계/ })).toBeTruthy()
    expect(palette().queryByRole('button', { name: /SIO-11/ })).toBeNull()
  })

  it('placing an input makes an IO row under the 화면 through the list, then binds the widget to it', async () => {
    open()
    await ready()
    fireEvent.click(palette().getByRole('button', { name: '입력칸' }))
    await waitFor(() => expect(batches()).toHaveLength(1))
    const [b] = batches()
    expect(b.batch).toEqual({ creates: [{ type: 'SCREEN_IO', parentId: 5, afterId: null, values: { name: '입력칸 1', 'fields.io': '입력' } }] })
    expect(stored().elements()).toEqual([])
    await waitFor(() => expect(stored().intents(), 'the widget is written down before its row is made').toMatchObject([{ kind: 'input', name: '입력칸 1' }]))

    answer(b.op, [io(31, '입력칸 1', { io: '입력' })], [31])
    await waitFor(() => expect(stored().elements()).toMatchObject([{ kind: 'input', item: 31 }]))
    expect(stored().intents()).toEqual([])
    await waitFor(() => expect(widget('입력칸 1')).not.toBeNull())
    expect(screen.getAllByText('입력칸 1', { selector: '.dw-label' })).toHaveLength(1)
  })

  it('the first element put on an empty drawing stays where it is put: the view does not jump to it', async () => {
    open()
    await ready()
    const viewport = () => document.querySelector<HTMLElement>('.react-flow__viewport')!.style.transform
    const was = viewport()
    fireEvent.click(palette().getByRole('button', { name: '버튼' }))
    await waitFor(() => expect(stored().elements()).toHaveLength(1))
    await waitFor(() => expect(document.querySelector('.dw[data-kind="button"]')).not.toBeNull())
    await new Promise((r) => setTimeout(r, 50))
    expect(viewport()).toBe(was)
  })

  it('an output makes a row whose 입출력 is 출력, and a row off the drawing is placed by its kind', async () => {
    open()
    await ready()
    fireEvent.click(palette().getByRole('button', { name: '출력' }))
    await waitFor(() => expect(batches()).toHaveLength(1))
    expect(batches()[0].batch.creates?.[0].values).toEqual({ name: '출력 1', 'fields.io': '출력' })

    fireEvent.click(palette().getByRole('button', { name: /SIO-13 합계/ }))
    await waitFor(() => expect(stored().elements()).toMatchObject([{ kind: 'output', item: 13 }]))
    expect(batches()).toHaveLength(1)
  })

  it('a list edit of the row redraws its widget: a new name, and the mark of a 필수 input', async () => {
    seed((d) => d.add([newElement('input', { x: 0, y: 0 }, { item: 11 })]))
    open()
    await ready()
    await waitFor(() => expect(widget('주문번호')).not.toBeNull())
    expect(node('주문번호').querySelector('.dw-must')).toBeNull()

    listEdit([io(11, '주문 번호', { io: '입력', mandatory: true })])
    await waitFor(() => expect(widget('주문 번호')).not.toBeNull())
    expect(node('주문 번호').querySelector('.dw-must')?.getAttribute('title')).toBe('필수')

    listEdit([io(11, '주문 번호', { io: '출력', mandatory: true })])
    await waitFor(() => expect(node('주문 번호').querySelector('.dw')!.classList.contains('out')).toBe(true))
  })

  it('a trashed row’s widget goes, and comes back where it was when the row is restored', async () => {
    seed((d) => d.add([newElement('input', { x: 40, y: 80 }, { item: 11 })]))
    open()
    await ready()
    await waitFor(() => expect(widget('주문번호')).not.toBeNull())
    const where = node('주문번호').style.transform

    listEdit([], [11])
    await waitFor(() => expect(widget('주문번호')).toBeNull())
    expect(stored().elements()).toHaveLength(1)

    listEdit([io(11, '주문번호', { io: '입력' })])
    await waitFor(() => expect(widget('주문번호')).not.toBeNull())
    expect(node('주문번호').style.transform).toBe(where)
  })

  it('a chosen widget’s row is edited in the side form through the list, and taking it off the drawing keeps the row', async () => {
    seed((d) => d.add([newElement('input', { x: 0, y: 0 }, { item: 11 })]))
    open()
    await ready()
    await waitFor(() => expect(widget('주문번호')).not.toBeNull())
    fireEvent.click(node('주문번호'))
    const side = within(await screen.findByRole('complementary', { name: '고른 요소' }))
    const name = side.getByLabelText('항목명') as HTMLInputElement
    expect(name.value).toBe('주문번호')
    fireEvent.change(name, { target: { value: '주문 번호' } })
    fireEvent.blur(name)
    await waitFor(() => expect(batches().at(-1)?.batch).toEqual({ edits: [{ itemId: 11, field: 'name', value: '주문 번호' }] }))

    fireEvent.keyDown(await canvas(), { key: 'Delete' })
    await waitFor(() => expect(stored().elements()).toEqual([]))
    expect(batches().some((b) => b.batch.deletes?.length)).toBe(false)
    expect(palette().getByRole('button', { name: /SIO-11/ })).toBeTruthy()
  })

  it('a pasted widget makes a new row with the copied row’s name and plain fields, and lands beside the copy', async () => {
    rows[0] = io(11, '주문번호', { io: '입력', mandatory: true, owner: { id: 7, name: '김민준' } })
    seed((d) => d.add([newElement('input', { x: 40, y: 40 }, { item: 11 })]))
    open()
    await ready()
    await waitFor(() => expect(widget('주문번호')).not.toBeNull())
    fireEvent.click(node('주문번호'))
    fireEvent.keyDown(await canvas(), { key: 'c', ctrlKey: true })
    fireEvent.keyDown(await canvas(), { key: 'v', ctrlKey: true })
    await waitFor(() => expect(batches()).toHaveLength(1))
    const [b] = batches()
    expect(b.batch.creates?.[0].values).toEqual({ name: '주문번호', 'fields.io': '입력', 'fields.mandatory': true })

    answer(b.op, [io(32, '주문번호', { io: '입력', mandatory: true })], [32])
    await waitFor(() => expect(stored().elements()).toHaveLength(2))
    expect(stored().elements().find((e) => 'item' in e && e.item === 32)).toMatchObject({ x: 60, y: 60 })
  })

  it('shows who else has a widget chosen, by name', async () => {
    seed((d) => d.add([newElement('input', { x: 0, y: 0 }, { item: 11 })]))
    open()
    await ready()
    await waitFor(() => expect(widget('주문번호')).not.toBeNull())
    const id = stored().elements()[0].id

    const doc = new Y.Doc()
    const other = new DocProvider({ url: 'ws://test/ws/doc/5', doc, connect: server.connector('ba2'), awarenessMs: 0, markdown: () => PLAIN_OUT })
    providers.push(other)
    await waitFor(() => expect(other.getSnapshot().status).toBe('live'))
    act(() => other.awareness.setLocalState({ user: { name: '이서연', color: '#7048e8' }, drawing: { sel: [id], drag: null } }))
    await waitFor(() => expect(within(node('주문번호')).getByText('이서연')).toBeTruthy())
  })

  it('answers the server\'s request for the readable copy: the 화면설계서\'s words, and its IO view as the 화면\'s rows', async () => {
    seedText({ type: 'doc', content: [
      { type: 'paragraph', content: [{ type: 'text', text: '주문을 등록하는 화면' }] },
      { type: 'screenIo', attrs: { screen: null } },
    ] })
    seed((d) => d.add([newElement('input', { x: 0, y: 0 }, { item: 11 })]))
    open()
    await ready()
    await waitFor(() => expect(widget('주문번호')).not.toBeNull())

    server.askReadable('ba1')
    await waitFor(() => expect(server.readables).toHaveLength(1))
    const copy = JSON.parse(server.readables[0].json) as { doc: { content: { type: string }[] }; markdown: string }
    expect(copy.doc.content.map((n) => n.type)).toEqual(['paragraph', 'screenIo'])
    expect(copy.markdown).toContain('주문을 등록하는 화면')
    expect(copy.markdown).toMatch(/\| SIO-11 \| 주문번호 \|.*\| 입력 \|/)
    expect(copy.markdown).toMatch(/\| SIO-13 \| 합계 \|.*\| 출력 \|/)
  })

  it('a widget placed just before the tab closed comes back on the next load: the row made without it takes its place', async () => {
    rows.push(io(31, '입력칸 1', { io: '입력' }))
    seed((d) => {
      d.add([newElement('input', { x: 0, y: 0 }, { item: 11 })])
      d.intend('input', { x: 40, y: 80 }, '입력칸 1')
      d.intend('output', { x: 40, y: 120 }, '출력 9') // its row was never made
    })
    open()
    await ready()
    await waitFor(() => expect(stored().intents()).toEqual([]))
    expect(stored().elements()).toMatchObject([{ item: 11 }, { kind: 'input', item: 31, x: 40, y: 80 }])
    await waitFor(() => expect(widget('입력칸 1')).not.toBeNull())
    expect(palette().queryByRole('button', { name: /SIO-31/ }), 'not left under 그림에 없는 IO 항목').toBeNull()
    expect(screen.getByRole('button', { name: '되돌리기' }), 'no one\'s undo takes the cleanup back').toHaveProperty('disabled', true)
  })

  it('a writer who opens the drawing removes a second widget of one row in one change, keeping the lowest', async () => {
    seed((d) => {
      d.add([newElement('input', { x: 0, y: 0 }, { item: 11 }), newElement('select', { x: 300, y: 0 }, { item: 11 })])
      d.add([newElement('date', { x: 0, y: 40 }, { item: 12 })])
    })
    const [a, b, c] = stored().elements().map((e) => e.id)
    const lowest = Math.min(a, b)
    open()
    await ready()
    await waitFor(() => expect(stored().elements().map((e) => e.id).sort()).toEqual([lowest, c].sort()))
    expect(server.stored.filter((u) => u.user === 'ba1')).toHaveLength(1)
    await waitFor(() => expect(widget('주문번호')).not.toBeNull())
  })
})


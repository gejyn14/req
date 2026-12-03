import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter, Route, Routes, useLocation } from 'react-router'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { api } from '../api/http'
import type { DiagramNode, ItemDto, ItemLabel, LinkView, SessionUser } from '../api/types'
import { AuthProvider } from '../auth/AuthContext'
import { BizProvider } from '../biz/BizContext'
import { FakeBoardSocket, mockFlowDom } from '../canvas/testing'
import type { Diagram, DiagramPayload } from './api'
import * as searchApi from '../search/api'
import { ErdPage } from './ErdPage'

const P = 1
const SI = 3
const ME = 7

const user: SessionUser = { id: ME, login: 'ba1', displayName: '나BA', role: 'BA', roleLabel: 'BA', bizIds: [SI], mustChangePassword: false, capabilities: [] }

function item(id: number, type: string, code: string, name: string, over: Partial<ItemDto> = {}): ItemDto {
  return {
    id, type, code, name, bizId: SI, systemId: null, origin: '신규', ownerId: null, ownerIds: [], status: '작성중', parentId: null,
    sortKey: String(id).padStart(4, '0'), fields: {}, version: 1, createdBy: ME, updatedBy: ME, updatedAt: '2026-11-26T00:00:00Z', ...over,
  }
}
const label = (i: ItemDto): ItemLabel => ({ id: i.id, type: i.type, code: i.code, name: i.name })
const node = (itemId: number, x: number, y: number, version = 1): DiagramNode => ({ itemId, x, y, hidden: false, version })

const customer = item(101, 'ENTITY', 'ENT-1', '고객')
const order = item(102, 'ENTITY', 'ENT-2', '주문')
const product = item(103, 'ENTITY', 'ENT-3', '상품')
const custNo = item(201, 'ENTITY_ATTR', 'ATT-1', '고객번호', { parentId: 101, fields: { identifier: true, domain: '번호' } })
const orderNo = item(202, 'ENTITY_ATTR', 'ATT-2', '주문번호', { parentId: 102, fields: { identifier: true } })
const orderCust = item(203, 'ENTITY_ATTR', 'ATT-3', '고객번호', { parentId: 102 })
const custTable = item(301, 'TABLE', 'TB_CUST', '고객')
const custTableId = item(401, 'TABLE_COLUMN', 'CUST_NO', '고객번호', { parentId: 301, fields: { pk: true, data_type: 'VARCHAR', length: '10' } })
const custTableName = item(402, 'TABLE_COLUMN', 'CUST_NM', '고객명', { parentId: 301, fields: { data_type: 'VARCHAR', length: '50' } })

const rel: LinkView = { id: 900, type: 'ERD_REL', fromId: 101, toId: 102, attrs: { cardinality: '1:N', label: '주문한다' } }
const maps: LinkView = { id: 901, type: 'MAPS', fromId: 101, toId: 301, attrs: {} }

const logical: Diagram = { id: 50, projectId: P, type: 'ENTITY', bizId: SI, name: null, version: 3 }
const physical: Diagram = { id: 60, projectId: P, type: 'TABLE', bizId: SI, name: null, version: 1 }

let payloads: Record<number, DiagramPayload>
/** The 업무 views as GET finds them: one nobody has arranged has no id. */
let views: Record<string, Diagram>
let me: SessionUser
let socket: FakeBoardSocket
let put: ReturnType<typeof vi.spyOn>
let post: ReturnType<typeof vi.spyOn>

function Where() {
  const l = useLocation()
  return <p data-testid="where">{l.pathname + l.search}</p>
}

function open(url = '/erd/logical') {
  render(
    <MemoryRouter initialEntries={[url]}>
      <AuthProvider>
        <BizProvider>
          <Routes>
            <Route path="/erd/:kind" element={<><ErdPage socket={socket} /><Where /></>} />
          </Routes>
        </BizProvider>
      </AuthProvider>
    </MemoryRouter>,
  )
}

const canvas = () => screen.findByRole('region', { name: /ERD/ })
const box = (name: string) => screen.getAllByText(name, { selector: '.erd-name' })[0].closest<HTMLElement>('.react-flow__node')!
/** d3-drag follows the pointer on the event's view, which jsdom's MouseEvent will not take from the test's window. */
function mouse(target: EventTarget, type: string, clientX: number, clientY: number) {
  const e = new MouseEvent(type, { bubbles: true, cancelable: true, clientX, clientY, button: 0 })
  Object.defineProperty(e, 'view', { value: window })
  target.dispatchEvent(e)
}
const at = (el: HTMLElement) => el.style.transform.replace(/\s/g, '')
const putNodes = () => put.mock.calls.filter((c: unknown[]) => c[0] === '/api/diagrams/50/nodes').map((c: unknown[]) => (c[1] as { nodes: unknown[] }).nodes)

describe('ErdPage', () => {
  beforeAll(() => mockFlowDom())

  beforeEach(() => {
    socket = new FakeBoardSocket()
    me = user
    views = { ENTITY: logical, TABLE: physical }
    payloads = {
      50: {
        diagram: logical,
        nodes: [node(101, 0, 0), node(102, 400, 0, 2), node(103, 0, 300, 3)],
        items: [customer, order, product],
        children: [custNo, orderNo, orderCust],
        links: [rel, maps],
        ends: [label(customer), label(order), label(custTable)],
      },
      60: {
        diagram: physical,
        nodes: [node(301, 0, 0)],
        items: [custTable],
        children: [custTableId, custTableName],
        links: [maps],
        ends: [label(customer), label(custTable)],
      },
    }
    vi.spyOn(api, 'get').mockImplementation(async (path: string) => {
      if (path === '/api/auth/me') return structuredClone(me)
      if (path === '/api/projects') return [{ id: P, code: 'P', name: '원장' }]
      if (path === `/api/projects/${P}/biz`) return [{ id: SI, code: 'SI', name: '증거금', active: true }]
      if (path === `/api/projects/${P}/diagrams/biz/${SI}?type=ENTITY`) return structuredClone(views.ENTITY)
      if (path === `/api/projects/${P}/diagrams/biz/${SI}?type=TABLE`) return structuredClone(views.TABLE)
      if (path === `/api/projects/${P}/diagrams/biz/${SI}/payload?type=ENTITY`) return { ...structuredClone(payloads[50]), diagram: views.ENTITY, nodes: [] }
      if (path.startsWith(`/api/projects/${P}/diagrams?type=`)) return []
      if (path === '/api/diagrams/50') return structuredClone(payloads[50])
      if (path === '/api/diagrams/60') return structuredClone(payloads[60])
      if (path === '/api/items/301') return structuredClone(custTable)
      throw new Error(`unexpected GET ${path}`)
    })
    let version = 10
    put = vi.spyOn(api, 'put').mockImplementation(async (_path: string, body?: unknown) => {
      const b = body as { nodes: { itemId: number; x: number; y: number; hidden: boolean }[] }
      version += 1
      return { nodes: b.nodes.map((n) => ({ ...n, version })) }
    })
    post = vi.spyOn(api, 'post').mockImplementation(async (path: string, body?: unknown) => {
      if (path === '/api/diagrams/50/items') {
        const b = body as { name: string; x: number; y: number }
        return { item: item(104, 'ENTITY', 'ENT-4', b.name), node: { itemId: 104, x: b.x, y: b.y, hidden: false, version: 20 } }
      }
      if (path === '/api/links') {
        const b = body as { type: string; fromId: number; toId: number; attrs: Record<string, unknown> }
        return { id: 902, ...b }
      }
      if (path === `/api/projects/${P}/diagrams/biz/${SI}?type=ENTITY`) {
        views.ENTITY = logical
        payloads[50].nodes = []
        return structuredClone(logical)
      }
      throw new Error(`unexpected POST ${path}`)
    })
  })

  afterEach(() => {
    cleanup()
    vi.restoreAllMocks()
  })

  it('draws a box per 엔터티 with its 속성, the identifier marked, and each 관계 with its ends drawn for its cardinality', async () => {
    open()
    const region = await canvas()
    await waitFor(() => expect(within(region).getAllByText('고객', { selector: '.erd-name' })).toHaveLength(1))
    const cust = box('고객')
    expect(within(cust).getByText('고객번호').closest('.erd-row')!.classList.contains('key')).toBe(true)
    expect(within(box('주문')).getAllByText(/번호/).map((e) => e.textContent)).toEqual(['주문번호', '고객번호'])
    const line = await within(region).findByLabelText('고객 1:N 주문 (주문한다)')
    expect(line.querySelector('.erd-end.one')).not.toBeNull()
    expect(line.querySelector('.erd-end.many')).not.toBeNull()
    expect(line.textContent).toContain('주문한다')
    // subscribed to its lists, the other ERD's for the names its jumps show, and the diagram before reading it
    expect(socket.sent.slice(0, 5)).toEqual([
      { t: 'sub', project: P, type: 'ENTITY', parent: null },
      { t: 'sub', project: P, type: 'ENTITY_ATTR', parent: null },
      { t: 'sub', project: P, type: 'TABLE', parent: null },
      { t: 'dsub', diagram: 50 },
      { t: 'ping' },
    ])
  })

  it('draws a 테이블 box per row of the 테이블 list with its 컬럼, the PK marked', async () => {
    open('/erd/physical')
    await canvas()
    await waitFor(() => expect(box('TB_CUST')).toBeTruthy())
    const t = box('TB_CUST')
    expect(within(t).getByText('CUST_NO').closest('.erd-row')!.classList.contains('key')).toBe(true)
    expect(within(t).getByText('CUST_NM').closest('.erd-row')!.classList.contains('key')).toBe(false)
    expect(within(t).getByText('VARCHAR(50)')).toBeTruthy()
  })

  it('dragging a box stores where it was let go, and tells the others while it moves', async () => {
    open()
    await canvas()
    await waitFor(() => expect(box('고객')).toBeTruthy())
    const el = box('고객')
    act(() => {
      mouse(el, 'mousedown', 10, 10)
      mouse(window, 'mousemove', 60, 40)
      mouse(window, 'mousemove', 110, 70)
      mouse(window, 'mouseup', 110, 70)
    })
    await waitFor(() => expect(putNodes()).toHaveLength(1))
    const [moved] = putNodes()[0] as { itemId: number; x: number; y: number; hidden: boolean }[]
    expect(moved.itemId).toBe(101)
    expect(moved.hidden).toBe(false)
    expect(moved.x).toBeGreaterThan(0)
    expect(moved.y).toBeGreaterThan(0)
    const drags = socket.of('drag')
    expect(drags.at(-1)).toMatchObject({ diagram: 50, end: true, nodes: [{ item: 101, x: moved.x, y: moved.y }] })
  })

  it('connecting two boxes asks for the cardinality and makes the 관계 through the link path', async () => {
    open()
    await canvas()
    await waitFor(() => expect(box('상품')).toBeTruthy())
    fireEvent.click(box('주문'))
    fireEvent.keyDown(document, { key: 'Control' })
    fireEvent.click(box('상품'))
    fireEvent.keyUp(document, { key: 'Control' })
    fireEvent.click(await screen.findByRole('button', { name: '관계 맺기' }))
    const dialog = await screen.findByRole('dialog', { name: '관계 맺기' })
    expect(within(dialog).getByText('주문')).toBeTruthy()
    fireEvent.click(within(dialog).getByRole('radio', { name: /1:N/ }))
    fireEvent.change(within(dialog).getByLabelText('관계 이름'), { target: { value: '담는다' } })
    fireEvent.click(within(dialog).getByRole('button', { name: '만들기' }))
    await waitFor(() => expect(post).toHaveBeenCalledWith('/api/links', { type: 'ERD_REL', fromId: 102, toId: 103, attrs: { cardinality: '1:N', label: '담는다' } }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  })

  it('adding a box adds a row to the 엔터티 list, placed on the diagram', async () => {
    open()
    await canvas()
    await waitFor(() => expect(box('고객')).toBeTruthy())
    fireEvent.click(screen.getByRole('button', { name: '엔터티 추가' }))
    const dialog = await screen.findByRole('dialog', { name: '엔터티 추가' })
    fireEvent.change(within(dialog).getByLabelText('엔터티명'), { target: { value: '결제' } })
    fireEvent.click(within(dialog).getByRole('button', { name: '추가' }))
    await waitFor(() => expect(post).toHaveBeenCalledWith('/api/diagrams/50/items', expect.objectContaining({ name: '결제' })))
    const added = item(104, 'ENTITY', 'ENT-4', '결제')
    act(() => {
      socket.emit({ t: 'items', project: P, type: 'ENTITY', parent: null, by: ME, batchId: 'b1', items: [added], deleted: [] })
      socket.emit({ t: 'diagram', diagram: 50, by: ME, nodes: [{ itemId: 104, x: 0, y: 600, hidden: false, version: 20 }] })
    })
    await waitFor(() => expect(box('결제')).toBeTruthy())
  })

  it('a change made in the 엔터티 list redraws the open diagram without reading it again', async () => {
    open()
    await canvas()
    await waitFor(() => expect(box('고객')).toBeTruthy())
    const reads = (api.get as unknown as { mock: { calls: unknown[][] } }).mock.calls.filter((c) => c[0] === '/api/diagrams/50').length
    act(() => {
      socket.emit({ t: 'items', project: P, type: 'ENTITY', parent: null, by: 8, batchId: 'b2', items: [{ ...customer, name: '고객사', version: 2 }], deleted: [] })
      socket.emit({ t: 'items', project: P, type: 'ENTITY_ATTR', parent: null, by: 8, batchId: 'b3', items: [item(204, 'ENTITY_ATTR', 'ATT-4', '고객등급', { parentId: 101, sortKey: '0999' })], deleted: [] })
      socket.emit({ t: 'links', added: [], removed: [900], ends: [] })
    })
    await waitFor(() => expect(box('고객사')).toBeTruthy())
    expect(within(box('고객사')).getByText('고객등급')).toBeTruthy()
    expect(screen.queryByLabelText('고객사 1:N 주문 (주문한다)')).toBeNull()
    act(() => socket.emit({ t: 'items', project: P, type: 'ENTITY', parent: null, by: 8, batchId: 'b4', items: [], deleted: [103] }))
    await waitFor(() => expect(screen.queryByText('상품', { selector: '.erd-name' })).toBeNull())
    expect((api.get as unknown as { mock: { calls: unknown[][] } }).mock.calls.filter((c) => c[0] === '/api/diagrams/50').length).toBe(reads)
  })

  it('a box someone else drags moves here with their name on it', async () => {
    open()
    await canvas()
    await waitFor(() => expect(box('주문')).toBeTruthy())
    act(() => socket.emit({ t: 'drag', diagram: 50, by: 8, name: '김BA', color: '#b0352a', nodes: [{ item: 102, x: 640, y: 120 }], end: false }))
    await waitFor(() => expect(within(box('주문')).getByText('김BA')).toBeTruthy())
    expect(at(box('주문'))).toBe('translate(640px,120px)')
    act(() => socket.emit({ t: 'diagram', diagram: 50, by: 8, nodes: [node(102, 650, 130, 9)] }))
    await waitFor(() => expect(at(box('주문'))).toBe('translate(650px,130px)'))
  })

  it('arrow keys move the chosen box, stored once the presses stop, and 되돌리기 takes the move back', async () => {
    open()
    const region = await canvas()
    await waitFor(() => expect(box('상품')).toBeTruthy())
    fireEvent.click(box('상품'))
    fireEvent.keyDown(region, { key: 'ArrowRight' })
    fireEvent.keyDown(region, { key: 'ArrowRight' })
    fireEvent.keyDown(region, { key: 'ArrowDown', shiftKey: true })
    expect(at(box('상품'))).toBe('translate(20px,301px)')
    await waitFor(() => expect(putNodes()).toEqual([[{ itemId: 103, x: 20, y: 301, hidden: false }]]))
    fireEvent.click(screen.getByRole('button', { name: '되돌리기' }))
    await waitFor(() => expect(putNodes().at(-1)).toEqual([{ itemId: 103, x: 0, y: 300, hidden: false }]))
  })

  it('자동 정렬 lays every box out and stores it as one step, which 되돌리기 takes back', async () => {
    open()
    await canvas()
    await waitFor(() => expect(box('상품')).toBeTruthy())
    fireEvent.click(screen.getByRole('button', { name: '자동 정렬' }))
    await waitFor(() => expect(putNodes()).toHaveLength(1))
    // 고객 stays at the top left; 고객 1:N 주문 puts 주문 a rank below it, and the lone 상품 beside them
    const laid = putNodes()[0] as { itemId: number; x: number; y: number }[]
    expect(laid.map((n) => n.itemId).sort()).toEqual([102, 103])
    expect(laid.find((n) => n.itemId === 102)!.y).toBeGreaterThan(0)
    expect(laid.find((n) => n.itemId === 103)!.y).toBe(0)
    fireEvent.click(screen.getByRole('button', { name: '되돌리기' }))
    await waitFor(() => expect(putNodes()).toHaveLength(2))
    expect([...(putNodes()[1] as { itemId: number }[])].sort((a, b) => a.itemId - b.itemId)).toEqual([
      { itemId: 102, x: 400, y: 0, hidden: false }, { itemId: 103, x: 0, y: 300, hidden: false },
    ])
  })

  it('taking a box off leaves the item in its list', async () => {
    const del = vi.spyOn(api, 'del')
    open()
    await canvas()
    await waitFor(() => expect(box('상품')).toBeTruthy())
    fireEvent.click(box('상품'))
    fireEvent.keyDown(await canvas(), { key: 'Delete' })
    await waitFor(() => expect(putNodes()).toEqual([[{ itemId: 103, x: 0, y: 300, hidden: true }]]))
    await waitFor(() => expect(screen.queryByText('상품', { selector: '.erd-name' })).toBeNull())
    expect(del).not.toHaveBeenCalled()
  })

  it('a reader opens a 업무 view nobody has arranged without storing it, and follows it once a writer stores its row', async () => {
    me = { ...user, role: 'VIEWER', roleLabel: '조회', bizIds: [] }
    views.ENTITY = { ...logical, id: null, version: 0 }
    open()
    await canvas()
    await waitFor(() => expect(box('고객')).toBeTruthy())
    expect(box('주문')).toBeTruthy()
    expect(socket.of('dsub')).toEqual([])
    expect(post.mock.calls.filter((c: unknown[]) => String(c[0]).includes('/diagrams'))).toEqual([])
    expect(put).not.toHaveBeenCalled()
    expect(screen.queryByRole('toolbar', { name: '다이어그램 도구' })).toBeNull()
    expect(at(box('상품')), 'laid out here only').not.toBe('translate(0px,300px)')

    act(() => socket.emit({ t: 'diagrams', project: P, type: 'ENTITY', parent: null, diagram: logical }))
    await waitFor(() => expect(socket.of('dsub')).toEqual([{ t: 'dsub', diagram: 50 }]))
    await waitFor(() => expect(at(box('상품'))).toBe('translate(0px,300px)'))
    expect(put).not.toHaveBeenCalled()
  })

  it('a writer who opens a 업무 view nobody has arranged stores its row first, then the places of its boxes', async () => {
    views.ENTITY = { ...logical, id: null, version: 0 }
    open()
    await canvas()
    await waitFor(() => expect(post).toHaveBeenCalledWith(`/api/projects/${P}/diagrams/biz/${SI}?type=ENTITY`, {}))
    await waitFor(() => expect(putNodes()).toHaveLength(1))
    expect((putNodes()[0] as { itemId: number }[]).map((n) => n.itemId).sort()).toEqual([101, 102, 103])
    expect(socket.of('dsub')).toEqual([{ t: 'dsub', diagram: 50 }])
  })

  it('the list of diagrams shows one another person makes, renames or deletes, with no reload', async () => {
    open()
    await canvas()
    await waitFor(() => expect(box('고객')).toBeTruthy())
    const picker = screen.getByRole('combobox', { name: '보기' })
    const named = (name: string): Diagram => ({ id: 70, projectId: P, type: 'ENTITY', bizId: SI, name, version: 0 })
    act(() => socket.emit({ t: 'diagrams', project: P, type: 'ENTITY', parent: null, diagram: named('고객 주제') }))
    await waitFor(() => expect(within(picker).getByRole('option', { name: '고객 주제' })).toBeTruthy())
    act(() => socket.emit({ t: 'diagrams', project: P, type: 'TABLE', parent: null, diagram: { ...named('테이블 주제'), id: 71, type: 'TABLE' } }))
    act(() => socket.emit({ t: 'diagrams', project: P, type: 'ENTITY', parent: null, diagram: named('고객 영역') }))
    await waitFor(() => expect(within(picker).getByRole('option', { name: '고객 영역' })).toBeTruthy())
    expect(within(picker).queryByRole('option', { name: '고객 주제' })).toBeNull()
    expect(within(picker).queryByRole('option', { name: '테이블 주제' })).toBeNull()
    act(() => socket.emit({ t: 'diagrams', project: P, type: 'ENTITY', parent: null, diagram: named('고객 영역'), deleted: true }))
    await waitFor(() => expect(within(picker).queryByRole('option', { name: '고객 영역' })).toBeNull())
  })

  it('a code typed in 코드로 찾기 chooses its box on this view, or opens the 업무 view that has it, or says it is not found', async () => {
    const search = vi.spyOn(searchApi, 'searchProject').mockImplementation(async (_p, q) => ({
      items: q === 'ENT-77' ? [{ item: { id: 177, type: 'ENTITY', code: 'ENT-77', name: '다른 업무 엔터티', origin: 'NEW', status: null, bizId: 99 }, parentCode: null, snippet: '' }] : [],
      comments: [],
    }))
    open()
    await canvas()
    await waitFor(() => expect(box('주문')).toBeTruthy())
    const find = screen.getByRole('searchbox', { name: '코드로 찾기' })
    fireEvent.change(find, { target: { value: 'ent-2' } })
    fireEvent.keyDown(find, { key: 'Enter' })
    await waitFor(() => expect(box('주문').classList.contains('selected')).toBe(true))
    expect(search).not.toHaveBeenCalled()

    fireEvent.change(find, { target: { value: 'ENT-77' } })
    fireEvent.keyDown(find, { key: 'Enter' })
    await waitFor(() => expect(screen.getByTestId('where').textContent).toBe('/erd/logical?focus=177'))
    expect(search).toHaveBeenCalledWith(P, 'ENT-77', { types: ['ENTITY'], limit: 5, comments: false })

    fireEvent.change(find, { target: { value: 'ENT-404' } })
    fireEvent.keyDown(find, { key: 'Enter' })
    expect(await screen.findByText('엔터티에 없는 코드입니다: ENT-404')).toBeTruthy()
  })

  it('코드로 찾기 takes a code without its zeros, as the search at the top does (W1 개발자 v2 finding 9)', async () => {
    const search = vi.spyOn(searchApi, 'searchProject').mockImplementation(async (_p, q) => ({
      items: q === 'ent-153'
        ? [{ item: { id: 253, type: 'ENTITY', code: 'ENT-0153', name: '다른 업무 엔터티', origin: 'NEW', status: null, bizId: 99 }, parentCode: null, snippet: '' },
          { item: { id: 254, type: 'ENTITY', code: 'ENT-1530', name: '비슷한 코드', origin: 'NEW', status: null, bizId: 99 }, parentCode: null, snippet: '' }]
        : [],
      comments: [],
    }))
    const get = api.get as unknown as { getMockImplementation: () => (path: string) => Promise<unknown> }
    const loaded = get.getMockImplementation()
    vi.spyOn(api, 'get').mockImplementation(async (path: string) => {
      const r = await loaded(path)
      if (path !== '/api/diagrams/50') return r
      const d = r as DiagramPayload
      return { ...d, items: d.items.map((i) => (i.code === 'ENT-3' ? { ...i, code: 'ENT-0003' } : i)) }
    })
    open()
    await canvas()
    await waitFor(() => expect(box('상품')).toBeTruthy())
    const find = screen.getByRole('searchbox', { name: '코드로 찾기' })
    fireEvent.change(find, { target: { value: 'ent-3' } })
    fireEvent.keyDown(find, { key: 'Enter' })
    await waitFor(() => expect(box('상품').classList.contains('selected')).toBe(true))
    expect(search).not.toHaveBeenCalled()

    fireEvent.change(find, { target: { value: 'ent-153' } })
    fireEvent.keyDown(find, { key: 'Enter' })
    await waitFor(() => expect(screen.getByTestId('where').textContent).toBe('/erd/logical?focus=253'))
  })

  it('a code typed in 코드로 찾기 before the view has loaded chooses its box once it loads', async () => {
    const search = vi.spyOn(searchApi, 'searchProject').mockResolvedValue({ items: [], comments: [] })
    let release = () => {}
    const held = new Promise<void>((done) => (release = done))
    const get = api.get as unknown as { getMockImplementation: () => (path: string) => Promise<unknown> }
    const loaded = get.getMockImplementation()
    vi.spyOn(api, 'get').mockImplementation(async (path: string) => {
      if (path === '/api/diagrams/50') await held
      return loaded(path)
    })
    open()
    const find = await screen.findByRole('searchbox', { name: '코드로 찾기' })
    fireEvent.change(find, { target: { value: 'ent-2' } })
    fireEvent.keyDown(find, { key: 'Enter' })
    release()
    await canvas()
    await waitFor(() => expect(box('주문').classList.contains('selected')).toBe(true))
    expect(search).not.toHaveBeenCalled()
    expect(screen.getByTestId('where').textContent).toBe('/erd/logical')
  })

  it('the 물리 테이블 button follows a rename made in the 테이블 list', async () => {
    open()
    await canvas()
    await waitFor(() => expect(within(box('고객')).getByRole('button', { name: '물리 테이블 TB_CUST' })).toBeTruthy())
    act(() => socket.emit({ t: 'items', project: P, type: 'TABLE', parent: null, by: 8, batchId: 'b5', items: [{ ...custTable, code: 'TB_CUSTOMER', version: 2 }], deleted: [] }))
    await waitFor(() => expect(within(box('고객')).getByRole('button', { name: '물리 테이블 TB_CUSTOMER' })).toBeTruthy())
  })

  it('a chosen 관계 opens its 차수 and name, saved through the link path; the line redraws when the change comes back', async () => {
    const patch = vi.spyOn(api, 'patch').mockImplementation(async (_path: string, body?: unknown) => ({ ...rel, ...(body as object) }))
    open()
    const region = await canvas()
    const line = await within(region).findByLabelText('고객 1:N 주문 (주문한다)')
    fireEvent.click(line)
    await waitFor(() => expect(line.querySelector('.erd-rel.sel')).not.toBeNull())
    fireEvent.keyDown(region, { key: 'Enter' })
    const dialog = await screen.findByRole('dialog', { name: '관계 고치기' })
    expect(within(dialog).getByRole('radio', { name: /1:N/ })).toHaveProperty('checked', true)
    expect(within(dialog).getByLabelText('관계 이름')).toHaveProperty('value', '주문한다')
    fireEvent.click(within(dialog).getByRole('radio', { name: /N:M/ }))
    fireEvent.change(within(dialog).getByLabelText('관계 이름'), { target: { value: '주문 내역' } })
    fireEvent.click(within(dialog).getByRole('button', { name: '저장' }))
    await waitFor(() => expect(patch).toHaveBeenCalledWith('/api/links/900', { attrs: { cardinality: 'N:M', label: '주문 내역' } }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())

    act(() => socket.emit({ t: 'links', added: [{ ...rel, attrs: { cardinality: 'N:M', label: '주문 내역' } }], removed: [], ends: [label(customer), label(order)] }))
    const redrawn = await within(region).findByLabelText('고객 N:M 주문 (주문 내역)')
    expect(redrawn.querySelectorAll('.erd-end.many')).toHaveLength(2)
    expect(put).not.toHaveBeenCalled()
  })

  it('[removeLine] on a chosen 관계 asks first, then deletes the link; the boxes stay', async () => {
    const del = vi.spyOn(api, 'del').mockResolvedValue({ ok: true })
    open()
    const region = await canvas()
    fireEvent.click(await within(region).findByLabelText('고객 1:N 주문 (주문한다)'))
    fireEvent.keyDown(region, { key: 'Delete' })
    const dialog = await screen.findByRole('alertdialog', { name: /관계를 삭제할까요/ })
    fireEvent.click(within(dialog).getByRole('button', { name: '삭제' }))
    await waitFor(() => expect(del).toHaveBeenCalledWith('/api/links/900'))
    act(() => socket.emit({ t: 'links', added: [], removed: [900], ends: [] }))
    await waitFor(() => expect(within(region).queryByLabelText('고객 1:N 주문 (주문한다)')).toBeNull())
    expect(box('고객')).toBeTruthy()
    expect(put).not.toHaveBeenCalled()
  })

  it('someone who may not change a 관계 cannot choose it', async () => {
    me = { ...user, role: 'VIEWER', roleLabel: '조회', bizIds: [] }
    open()
    const region = await canvas()
    const line = await within(region).findByLabelText('고객 1:N 주문 (주문한다)')
    fireEvent.click(line)
    fireEvent.keyDown(region, { key: 'Enter' })
    fireEvent.keyDown(region, { key: 'Delete' })
    await new Promise((r) => setTimeout(r, 50))
    expect(line.querySelector('.erd-rel.sel')).toBeNull()
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(screen.queryByRole('alertdialog')).toBeNull()
  })

  it('says 불러오는 중 from the first moment until the first boxes are drawn, not an empty canvas', async () => {
    me = { ...user, role: 'VIEWER', roleLabel: '조회', bizIds: [] }
    views.ENTITY = { ...logical, id: null, version: 0 }
    open()
    expect(screen.getByText('불러오는 중…'), 'before the view is found').toBeTruthy()
    await screen.findByText('엔터티 3개')
    expect(screen.getByText('불러오는 중…'), 'read, its boxes not laid out yet').toBeTruthy()
    await waitFor(() => expect(box('고객')).toBeTruthy())
    await waitFor(() => expect(screen.queryByText('불러오는 중…')).toBeNull())
  })

  /** A 주제 다이어그램 of TB_CUST, and five 테이블 of 12 컬럼 that PGM-1 uses besides TB_CUST. */
  function topic() {
    const diagram: Diagram = { id: 70, projectId: P, type: 'TABLE', bizId: SI, name: '주문 주제', version: 1 }
    const tables = [1, 2, 3, 4, 5].map((k) => item(310 + k, 'TABLE', `TB_ORD${k}`, `주문${k}`))
    const columns = tables.flatMap((t) => Array.from({ length: 12 }, (_, c) =>
      item(t.id * 100 + c, 'TABLE_COLUMN', `${t.code}_C${c}`, `컬럼${c}`, { parentId: t.id, sortKey: String(c).padStart(4, '0') })))
    const other = item(330, 'TABLE', 'TB_ETC', '기타')
    const program = item(501, 'PROGRAM', 'PGM-1', '주문 등록')
    const uses = [...tables, custTable].map((t, k): LinkView => ({ id: 950 + k, type: 'USES', fromId: 501, toId: t.id, attrs: {} }))
    type At = { itemId: number; x: number; y: number }
    const placedOn = () => new Map<number, At>(put.mock.calls.filter((c: unknown[]) => c[0] === '/api/diagrams/70/nodes')
      .flatMap((c: unknown[]) => (c[1] as { nodes: At[] }).nodes).map((n: At) => [n.itemId, n]))
    const before = (api.get as unknown as { getMockImplementation: () => (path: string) => Promise<unknown> }).getMockImplementation()
    vi.spyOn(api, 'get').mockImplementation(async (path: string) => {
      if (path === `/api/projects/${P}/diagrams?type=TABLE`) return [diagram]
      if (path === '/api/diagrams/70') {
        const on = placedOn()
        const added = tables.filter((t) => on.has(t.id))
        return {
          diagram, nodes: [node(301, 0, 0), ...added.map((t) => node(t.id, on.get(t.id)!.x, on.get(t.id)!.y, 30))],
          items: [custTable, ...added], children: [custTableId, custTableName, ...columns.filter((c) => on.has(c.parentId!))],
          links: [], ends: [],
        } satisfies DiagramPayload
      }
      if (path === `/api/projects/${P}/items?type=TABLE`) {
        return { templateVersion: 1, items: [custTable, ...tables, other], links: [], ends: [], commentCounts: {}, attachmentCounts: {}, impactCounts: {} }
      }
      if (path === '/api/items/501/links') return { links: uses, ends: [label(program), ...tables.map(label), label(custTable)] }
      return before(path)
    })
    vi.spyOn(searchApi, 'searchProject').mockImplementation(async (_p, q) => ({
      items: q.toUpperCase() === 'PGM-1' ? [{ item: { id: 501, type: 'PROGRAM', code: 'PGM-1', name: '주문 등록', origin: 'NEW', status: null, bizId: SI }, parentCode: null, snippet: '' }] : [],
      comments: [],
    }))
    return { tables, placedOn }
  }

  async function pickDialog() {
    open('/erd/physical?d=70')
    await canvas()
    await waitFor(() => expect(box('TB_CUST')).toBeTruthy())
    fireEvent.click(screen.getByRole('button', { name: '항목 넣기' }))
    const dialog = await screen.findByRole('dialog', { name: '항목 넣기' })
    await within(dialog).findByText('TB_ETC')
    return dialog
  }

  it('테이블 put in a 주제 다이어그램 come with their 컬럼, and their boxes are placed again for their size', async () => {
    const { tables, placedOn } = topic()
    const dialog = await pickDialog()
    for (const t of tables) fireEvent.click(within(dialog).getByRole('checkbox', { name: `${t.code} ${t.name}` }))
    fireEvent.click(within(dialog).getByRole('button', { name: '넣기' }))

    await waitFor(() => expect(within(box('TB_ORD5')).getByText('TB_ORD5_C11')).toBeTruthy(), { timeout: 3000 })
    const tall = 12 * 21 + 34 + 8
    await waitFor(() => {
      const at = [...placedOn().values()].filter((n) => n.itemId !== 301)
      expect(at).toHaveLength(5)
      const rect = (n: { x: number; y: number }, h: number) => ({ x: n.x, y: n.y, w: 240, h })
      const all = [rect({ x: 0, y: 0 }, 2 * 21 + 34 + 8), ...at.map((n) => rect(n, tall))]
      const overlap = (a: typeof all[0], b: typeof all[0]) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h
      expect(all.flatMap((a, i) => all.slice(i + 1).filter((b) => overlap(a, b))), 'no box on another, at their size').toEqual([])
    })
  })

  it('boxes put in are laid out again at the size they are drawn, taller than their 컬럼 count says (W1 개발자 v2 finding 8)', async () => {
    const { tables, placedOn } = topic()
    const drawnTall = 600
    const fresh = new Set(tables.map((t) => String(t.id)))
    const height = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetHeight')!
    Object.defineProperty(HTMLElement.prototype, 'offsetHeight', {
      configurable: true,
      get(this: HTMLElement) {
        // 컬럼 whose 데이터 타입 wraps: each box is drawn taller than its 12 rows
        return this.classList.contains('react-flow__node') && fresh.has(this.dataset.id ?? '')
          ? drawnTall : height.get!.call(this)
      },
    })
    try {
      const dialog = await pickDialog()
      for (const t of tables) fireEvent.click(within(dialog).getByRole('checkbox', { name: `${t.code} ${t.name}` }))
      fireEvent.click(within(dialog).getByRole('button', { name: '넣기' }))
      await waitFor(() => expect(within(box('TB_ORD5')).getByText('TB_ORD5_C11')).toBeTruthy(), { timeout: 3000 })
      await waitFor(() => {
        const at = [...placedOn().values()].filter((n) => n.itemId !== 301)
        expect(at).toHaveLength(5)
        const rect = (n: { x: number; y: number }, h: number) => ({ x: n.x, y: n.y, w: 240, h })
        const all = [rect({ x: 0, y: 0 }, 2 * 21 + 34 + 8), ...at.map((n) => rect(n, drawnTall))]
        const overlap = (a: typeof all[0], b: typeof all[0]) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h
        expect(all.flatMap((a, i) => all.slice(i + 1).filter((b) => overlap(a, b))), 'no box on another, as drawn').toEqual([])
      }, { timeout: 3000 })
    } finally {
      Object.defineProperty(HTMLElement.prototype, 'offsetHeight', height)
    }
  })

  it('항목 넣기 takes a 프로그램 code and chooses every 테이블 it uses', async () => {
    const { tables } = topic()
    const dialog = await pickDialog()
    const code = within(dialog).getByRole('textbox', { name: '프로그램 코드' })
    fireEvent.change(code, { target: { value: 'pgm-1' } })
    fireEvent.keyDown(code, { key: 'Enter' })
    expect((await within(dialog).findByRole('status')).textContent).toBe('PGM-1의 테이블 6개 중 5개를 골랐습니다. 1개는 이미 다이어그램에 있습니다.')
    expect(tables.every((t) => (within(dialog).getByRole('checkbox', { name: `${t.code} ${t.name}` }) as HTMLInputElement).checked)).toBe(true)
    expect((within(dialog).getByRole('checkbox', { name: 'TB_ETC 기타' }) as HTMLInputElement).checked).toBe(false)

    fireEvent.change(code, { target: { value: 'PGM-9' } })
    fireEvent.keyDown(code, { key: 'Enter' })
    await waitFor(() => expect(within(dialog).getByRole('status').textContent).toBe('프로그램에 없는 코드입니다: PGM-9'))
  })

  it('the 물리 테이블 a 엔터티 maps to opens in 물리 ERD, chosen', async () => {
    open()
    await canvas()
    await waitFor(() => expect(box('고객')).toBeTruthy())
    fireEvent.click(within(box('고객')).getByRole('button', { name: '물리 테이블 TB_CUST' }))
    await waitFor(() => expect(screen.getByTestId('where').textContent).toBe('/erd/physical?focus=301'))
    await waitFor(() => expect(box('TB_CUST')).toBeTruthy())
  })
})

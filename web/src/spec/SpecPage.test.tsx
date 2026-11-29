import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { api, ApiError } from '../api/http'
import { AuthProvider } from '../auth/AuthContext'
import type { DevSpec, FieldDef, ItemDto, ResolvedTemplate } from '../api/types'
import { BizProvider } from '../biz/BizContext'
import * as lookups from '../lookups'
import * as metaModule from '../meta'
import { TEST_META } from '../panels/testing'
import { platform } from '../platform'
import { SpecPage } from './SpecPage'

const MG = 3
const META: metaModule.Meta = {
  ...TEST_META,
  itemTypes: [
    ...TEST_META.itemTypes,
    { code: 'TABLE_COLUMN', label: '컬럼', autoPrefix: 'COL-', parent: 'TABLE', kind: 'CHILD', defaultStatuses: [], workflow: false, body: 'FIELDS' },
  ],
}

const item = (id: number, type: string, code: string, over: Partial<ItemDto> = {}): ItemDto => ({
  id, type, code, name: `${code} 이름`, bizId: MG, systemId: null, origin: 'CURRENT', ownerId: null, status: '작성중', parentId: null,
  sortKey: 'a', fields: {}, version: 1, createdBy: 1, updatedBy: 1, updatedAt: '2026-11-24T00:00:00Z', ...over,
})
const field = (key: string, label: string, type: FieldDef['type']): FieldDef => ({ key, label, type, options: {}, required: false, bizId: null })
const template = (type: string, fields: FieldDef[], statuses = ['작성중']): ResolvedTemplate => ({ type, version: 1, statuses, fields })
const rich = (text: string) => ({ doc: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text }] }] }, text })

const ba = item(1, 'BA_REQ', 'REQ-B-1', { name: '한도 조회', fields: { content: rich('등급별 한도를 화면에서 조회한다') } })
const program = item(7, 'PROGRAM', 'PGM-1', { name: '한도 조회 프로그램', ownerId: 40, fields: { source_path: 'src/limit/Query.java' } })
const table = item(8, 'TABLE', 'TB_LIMIT', { name: '한도' })
const grade = item(9, 'TABLE_COLUMN', 'GRADE', { name: '등급', status: '', parentId: 8, bizId: null, fields: { data_type: 'VARCHAR2', pk: true } })
const amount = item(10, 'TABLE_COLUMN', 'AMOUNT', { name: '한도액', status: '', parentId: 8, bizId: null, origin: 'NEW', fields: { data_type: 'NUMBER' } })
const screenItem = item(11, 'SCREEN', 'SCR-1', { name: '한도 화면', ownerId: 41 })

const SPEC: DevSpec = {
  root: { item: program, via: [], children: [] },
  sections: [
    { part: 'ABOVE', type: 'BA_REQ', items: [{ item: ba, via: [{ type: 'REQ_ITEM', up: true, attrs: {}, through: null }], children: [] }] },
    { part: 'BELOW', type: 'TABLE', items: [{ item: table, via: [{ type: 'USES', up: false, attrs: { crud: 'CR' }, through: null }], children: [grade, amount] }] },
    { part: 'USED_BY', type: 'SCREEN', items: [{ item: screenItem, via: [{ type: 'USES', up: true, attrs: {}, through: null }], children: [] }] },
  ],
  templates: [
    { bizId: MG, template: template('PROGRAM', [field('description', '설명', 'LONG_TEXT'), field('source_path', '소스 위치', 'TEXT')]) },
    { bizId: MG, template: template('BA_REQ', [field('content', '요구사항', 'RICH_TEXT'), field('acceptance', '완료 기준', 'LONG_TEXT')]) },
    { bizId: MG, template: template('TABLE', [field('description', '설명', 'LONG_TEXT')]) },
    { bizId: MG, template: template('TABLE_COLUMN', [field('data_type', '데이터 타입', 'TEXT'), field('pk', 'PK', 'BOOLEAN')], []) },
  ],
  impact: {
    8: [{ source: { id: 1, type: 'BA_REQ', code: 'REQ-B-1', name: '한도 조회', origin: 'CURRENT', status: '작성중', bizId: MG }, by: { id: 40, name: '김민준' },
      at: '2026-11-20T01:00:00Z', summary: '한도 기준: 월 → 일' }],
  },
  openComments: { 9: 2 },
  reqLinked: [7],
}

/** A 화면 whose 화면설계서 holds its drawing: an input bound to its one IO 항목, and a 조회 button. */
const io12 = item(12, 'SCREEN_IO', 'SIO-12', { name: '주문번호', status: '', parentId: 11, bizId: null, fields: { io: '입력' } })
const SCREEN_SPEC: DevSpec = {
  root: { item: screenItem, via: [], children: [io12] },
  sections: [],
  templates: [
    { bizId: MG, template: template('SCREEN', []) },
    { bizId: MG, template: template('SCREEN_IO', [field('io', '입출력', 'SELECT')], []) },
  ],
  impact: {},
  openComments: {},
  reqLinked: [],
  documents: {
    11: {
      doc: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: '주문을 조회한다' }] }, { type: 'screenDrawing' }] },
      text: '주문을 조회한다',
      drawing: [
        { id: 1, kind: 'input', item: 12, x: 0, y: 0, w: 160, h: 24, z: 0 },
        { id: 2, kind: 'button', text: '조회', picture: null, x: 180, y: 0, w: 60, h: 24, z: 1 },
      ],
    },
  },
}

function open(id = 7) {
  render(
    <MemoryRouter initialEntries={[`/items/${id}/spec`]}>
      <BizProvider>
        <Routes>
          <Route path="/items/:id/spec" element={<SpecPage />} />
        </Routes>
      </BizProvider>
    </MemoryRouter>,
  )
}

const DESIGN = {
  id: 5, name: '설계 확정 1차', stage: { id: 2, name: '설계 확정' }, biz: null, createdBy: { id: 1, name: '관리자' }, createdAt: '2026-11-20T00:00:00Z',
  itemCount: 10, linkCount: 5, documentCount: 0,
}
const SINCE: DevSpec['baseline'] = {
  baseline: DESIGN,
  items: {
    7: { mark: 'CHANGED', cells: ['fields.source_path'], before: { ...program, fields: { source_path: 'src/limit/Old.java' } }, document: false },
    9: { mark: 'CHANGED', cells: ['fields.data_type'], before: { ...grade, fields: { data_type: 'CHAR(2)', pk: true } }, document: false },
    10: { mark: 'ADDED', cells: [], before: null, document: false },
  },
  gone: { 8: [{ id: 13, type: 'TABLE_COLUMN', code: 'LIMIT_DT', name: '한도일자' }] },
}

describe('SpecPage', () => {
  beforeAll(() => {
    const rect = { x: 0, y: 0, top: 0, left: 0, right: 0, bottom: 0, width: 0, height: 0, toJSON: () => ({}) }
    Range.prototype.getClientRects = () => ({ length: 0, item: () => null, [Symbol.iterator]: [][Symbol.iterator] }) as unknown as DOMRectList
    Range.prototype.getBoundingClientRect = () => rect as DOMRect
  })
  beforeEach(() => {
    vi.spyOn(metaModule, 'loadMeta').mockResolvedValue(META)
    vi.spyOn(lookups, 'loadUsers').mockResolvedValue([{ id: 40, displayName: '김민준' }, { id: 41, displayName: '이서연' }] as never)
    vi.spyOn(lookups, 'loadSystems').mockResolvedValue([])
    vi.spyOn(api, 'get').mockImplementation(async (path: string) => {
      if (path === '/api/projects') return [{ id: 2, code: 'P', name: '프로젝트' }]
      if (path === '/api/projects/2/biz') return [{ id: MG, code: 'MG', name: '증거금', active: true }]
      if (path === '/api/items/7/spec') return structuredClone(SPEC)
      if (path === '/api/items/11/spec') return structuredClone(SCREEN_SPEC)
      throw new Error(`unexpected GET ${path}`)
    })
  })
  afterEach(() => {
    cleanup()
    vi.restoreAllMocks()
  })

  it('against a 기준선 picked in its header, marks each field, 컬럼 and row changed, added or gone since, with the value then', async () => {
    const get = vi.mocked(api.get)
    const base = get.getMockImplementation()!
    get.mockImplementation(async (path: string) => {
      if (path === '/api/projects/2/baselines') return [DESIGN]
      if (path === '/api/items/7/spec?baseline=5') return { ...structuredClone(SPEC), baseline: structuredClone(SINCE) }
      return base(path)
    })
    open()
    const picker = await screen.findByRole('combobox', { name: '비교할 기준선' })
    expect(screen.queryByRole('status')).toBeNull()
    fireEvent.change(picker, { target: { value: '5' } })

    expect((await screen.findByRole('status')).textContent).toBe('기준선 설계 확정 1차 이후: 변경 2 · 추가 1 · 삭제된 하위 항목 1')
    const root = screen.getByRole('region', { name: 'PGM-1 한도 조회 프로그램' })
    expect(within(root).getByText('기준선 이후 변경')).toBeTruthy()
    const source = within(root).getByText('소스 위치').parentElement!
    expect(source.className).toBe('changed')
    expect(source.querySelector('dd')?.textContent).toBe('src/limit/Query.java기준선: src/limit/Old.java')
    expect(within(screen.getByRole('region', { name: '테이블' })).getByText('컬럼 변경 3'), 'on the folded card\'s head').toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'TB_LIMIT 펼치기' }))
    const columns = screen.getByRole('table', { name: 'TB_LIMIT 컬럼' })
    const row = (code: string) => within(columns).getByRole('row', { name: new RegExp(code) })
    expect(within(row('GRADE')).getByText('VARCHAR2').closest('td')?.title).toBe('기준선: CHAR(2)')
    expect(row('AMOUNT').className).toBe('added')
    expect(within(row('AMOUNT')).getByText('기준선 이후 추가')).toBeTruthy()
    expect(row('LIMIT_DT').className).toBe('removed')
    expect(within(row('LIMIT_DT')).getByText('기준선 이후 삭제')).toBeTruthy()

    fireEvent.change(picker, { target: { value: '' } })
    await waitFor(() => expect(screen.queryByRole('status')).toBeNull())
    expect(get).toHaveBeenLastCalledWith('/api/items/7/spec')
  })

  it('reads as a document: the requirement above, the item, what it uses below and who uses it last', async () => {
    open()
    const root = await screen.findByRole('region', { name: 'PGM-1 한도 조회 프로그램' })
    const order = [...document.querySelectorAll('section[aria-label]')].map((s) => s.getAttribute('aria-label'))
    expect(order).toEqual(['BA 요구사항', 'PGM-1 한도 조회 프로그램', '테이블', '화면 · 사용처'])

    const above = screen.getByRole('region', { name: 'BA 요구사항' })
    expect(above.textContent).toContain('등급별 한도를 화면에서 조회한다')
    expect(above.textContent).toContain('관련 요구사항')

    expect(within(root).getByText('소스 위치').nextElementSibling?.textContent).toBe('src/limit/Query.java')
    expect(within(root).getByText('변경')).toBeTruthy()
    expect(root.textContent).toContain('김민준')
  })

  it('names the empty fields in one line with how many and a way to fill them, not a (빈 값) each; on paper each keeps its place', async () => {
    const nodeFs = 'node:fs'
    const fs = (await import(/* @vite-ignore */ nodeFs)) as { readFileSync(p: string, e: 'utf8'): string }
    open()
    const root = await screen.findByRole('region', { name: 'PGM-1 한도 조회 프로그램' })
    const missing = within(root).getByLabelText('PGM-1 빈 칸')
    expect(missing.textContent).toBe('빈 칸 1 · 설명 · 열어서 채우기')
    expect(within(missing).getByRole('link', { name: '열어서 채우기' }).getAttribute('href')).toBe('/items/7')
    expect(within(root).getByText('설명').closest('div')?.className, 'its field is drawn for print only').toBe('wide blank')
    expect(within(root).getByText('소스 위치').closest('div')?.className, 'a field with a value is as it was').toBe('')
    const above = screen.getByRole('region', { name: 'BA 요구사항' })
    expect(within(above).queryByLabelText('REQ-B-1 빈 칸'), 'a requirement with its text has no line').toBeNull()
    const css = fs.readFileSync('src/spec/spec.css', 'utf8')
    const print = css.slice(css.indexOf('@media print'))
    expect(css.slice(0, css.indexOf('@media print'))).toMatch(/\.specfields > div\.blank,\s*\.specreq \.blank \{\s*display: none;/)
    expect(print).toMatch(/\.specmissing,/)
    expect(print).toMatch(/\.specfields > div\.blank,\s*\.specreq \.spectext\.blank \{\s*display: block;/)
  })

  it('shows the 연결 메모 of a link next to the 산출물 or requirement it joins', async () => {
    const spec = structuredClone(SPEC)
    spec.sections[0].items[0].via = [{ type: 'REQ_ITEM', up: true, attrs: { note: '조회 조건을 바꾼다' }, through: null }]
    vi.mocked(api.get).mockImplementation(async (path: string) => {
      if (path === '/api/projects') return [{ id: 2, code: 'P', name: '프로젝트' }]
      if (path === '/api/projects/2/biz') return [{ id: MG, code: 'MG', name: '증거금', active: true }]
      if (path === '/api/items/7/spec') return spec
      throw new Error(`unexpected GET ${path}`)
    })
    open()
    const region = await screen.findByRole('region', { name: 'BA 요구사항' })
    expect(region.querySelector('.specnote')?.textContent).toBe('조회 조건을 바꾼다')
    expect(region.querySelector('.specvia')?.textContent).toBe('관련 요구사항')
  })

  it('lists the IT 요건 the item carries beside its BA 요구사항, above it, labelled by the IT 요건 template', async () => {
    const it1 = item(12, 'IT_REQ', 'REQ-IT-0001', { name: '조회 응답 2초 이내', status: '확정', fields: { category: '성능', content: rich('첫 화면이 2초 안에 뜬다') } })
    const spec = structuredClone(SPEC)
    spec.sections.splice(1, 0, { part: 'ABOVE', type: 'IT_REQ', items: [{ item: it1, via: [{ type: 'REQ_ITEM', up: true, attrs: {}, through: null }], children: [] }] })
    spec.templates.push({ bizId: MG, template: template('IT_REQ', [{ ...field('category', '분류', 'SELECT'), required: true }, field('content', '내용', 'RICH_TEXT')], ['작성중', '검토중', '확정']) })
    vi.mocked(api.get).mockImplementation(async (path: string) => {
      if (path === '/api/projects') return [{ id: 2, code: 'P', name: '프로젝트' }]
      if (path === '/api/projects/2/biz') return [{ id: MG, code: 'MG', name: '증거금', active: true }]
      if (path === '/api/items/7/spec') return spec
      throw new Error(`unexpected GET ${path}`)
    })
    open()
    await screen.findByRole('region', { name: 'PGM-1 한도 조회 프로그램' })
    const order = [...document.querySelectorAll('section[aria-label]')].map((s) => s.getAttribute('aria-label'))
    expect(order.slice(0, 3)).toEqual(['BA 요구사항', 'IT 요건', 'PGM-1 한도 조회 프로그램'])
    const it = screen.getByRole('region', { name: 'IT 요건' })
    expect(it.textContent).toContain('REQ-IT-0001')
    expect(it.textContent).toContain('첫 화면이 2초 안에 뜬다')
    expect(it.textContent).toContain('분류 성능')
    expect(it.textContent).toContain('관련 요구사항')
  })

  it('shows a used table with its columns as its own template labels them, and the state of each', async () => {
    open()
    const below = await screen.findByRole('region', { name: '테이블' })
    expect(below.textContent).toContain('사용 · CR')
    const flag = within(below).getByText('영향확인 1')
    expect(flag.getAttribute('title')).toBe('김민준님이 11-20 10:00에 REQ-B-1을 바꿨습니다. 한도 기준: 월 → 일')
    expect(within(within(below).getByRole('list', { name: '영향확인 필요' })).getByRole('listitem').textContent, 'what changed it, on the card')
      .toBe('김민준님이 11-20 10:00에 REQ-B-1을 바꿨습니다. 한도 기준: 월 → 일')

    expect(within(below).getByRole('link', { name: 'TB_LIMIT ERD에서 보기' }).getAttribute('href')).toBe('/erd/physical?focus=8')
    fireEvent.click(within(below).getByRole('button', { name: 'TB_LIMIT 펼치기' }))
    const columns = within(below).getByRole('table', { name: 'TB_LIMIT 컬럼' })
    expect(within(columns).getAllByRole('columnheader').map((h) => h.textContent)).toEqual(['컬럼 물리명', '컬럼 논리명', '구분', '데이터 타입', 'PK', '상태'])
    const [g, a] = within(columns).getAllByRole('row').slice(1)
    expect(within(g).getAllByRole('cell').map((c) => c.textContent)).toEqual(['GRADE', '등급', '현행', 'VARCHAR2', '예', '댓글 2'])
    expect(within(a).getAllByRole('cell').map((c) => c.textContent)).toEqual(['AMOUNT', '한도액', '신규', 'NUMBER', '', ''])
  })

  it('a 목차 kept in view counts each part and goes to it; a 테이블 card folds to one line until opened', async () => {
    const went: (string | null)[] = []
    Element.prototype.scrollIntoView = function (this: Element) {
      went.push(this.getAttribute('aria-label'))
    }
    open()
    const toc = await screen.findByRole('navigation', { name: '목차' })
    expect(within(toc).getAllByRole('link').map((a) => a.textContent)).toEqual(['BA 요구사항 1', 'PGM-1', '테이블 1', '화면 · 사용처 1'])
    fireEvent.click(within(toc).getByRole('link', { name: '테이블 1' }))
    expect(went).toEqual(['테이블'])

    const below = screen.getByRole('region', { name: '테이블' })
    const fold = within(below).getByRole('button', { name: 'TB_LIMIT 펼치기' })
    expect(fold.getAttribute('aria-expanded')).toBe('false')
    expect(within(below).getByText('컬럼 2'), 'what the fold holds').toBeTruthy()
    const body = document.getElementById(fold.getAttribute('aria-controls') ?? '')!
    expect(body.getAttribute('hidden'), 'Find in page still reaches it').toBe('until-found')
    body.dispatchEvent(new Event('beforematch', { bubbles: true }))
    await vi.waitFor(() => expect(within(below).getByRole('button', { name: 'TB_LIMIT 접기' }).getAttribute('aria-expanded')).toBe('true'))
    expect(body.hasAttribute('hidden')).toBe(false)
    fireEvent.click(within(below).getByRole('button', { name: 'TB_LIMIT 접기' }))
    expect(body.getAttribute('hidden')).toBe('until-found')
  })

  it('질문 on a card or a field line starts a thread on that item, or that field, from the page', async () => {
    const post = vi.spyOn(api, 'post').mockResolvedValue({ id: 70, comments: [{ id: 71 }] })
    open()
    const below = await screen.findByRole('region', { name: '테이블' })
    fireEvent.click(within(below).getByRole('button', { name: 'TB_LIMIT 질문' }))
    let dialog = await screen.findByRole('dialog', { name: 'TB_LIMIT 질문' })
    fireEvent.change(within(dialog).getByRole('textbox', { name: '질문' }), { target: { value: '한도액 단위가 원인가요?' } })
    fireEvent.click(within(dialog).getByRole('button', { name: '질문 남기기' }))
    await vi.waitFor(() => expect(post).toHaveBeenCalledWith('/api/items/8/comments', { field: null, body: '한도액 단위가 원인가요?' }))
    await vi.waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    const said = screen.getByRole('status')
    expect(said.textContent).toContain('TB_LIMIT에 질문을 남겼습니다')
    expect(within(said).getByRole('link', { name: '댓글 보기' }).getAttribute('href')).toBe('/items/8?tab=comments')

    const root = screen.getByRole('region', { name: 'PGM-1 한도 조회 프로그램' })
    fireEvent.click(within(root).getByRole('button', { name: 'PGM-1 소스 위치 질문' }))
    dialog = await screen.findByRole('dialog', { name: 'PGM-1 소스 위치 질문' })
    fireEvent.change(within(dialog).getByRole('textbox', { name: '질문' }), { target: { value: '경로가 바뀌나요?' } })
    fireEvent.click(within(dialog).getByRole('button', { name: '질문 남기기' }))
    await vi.waitFor(() => expect(post).toHaveBeenCalledWith('/api/items/7/comments', { field: 'fields.source_path', body: '경로가 바뀌나요?' }))
  })

  it('질문 where threads are open says how many and opens them, so nobody asks again (W1 finding 7)', async () => {
    vi.spyOn(api, 'get').mockImplementation(async (path: string) => {
      if (path === '/api/projects') return [{ id: 2, code: 'P', name: '프로젝트' }]
      if (path === '/api/projects/2/biz') return [{ id: MG, code: 'MG', name: '증거금', active: true }]
      if (path === '/api/items/7/spec') return { ...structuredClone(SPEC), openThreads: { 7: { 'fields.source_path': 1 }, 8: { _row: 2 } } }
      throw new Error(`unexpected GET ${path}`)
    })
    open()
    const root = await screen.findByRole('region', { name: 'PGM-1 한도 조회 프로그램' })
    const asked = within(root).getByRole('link', { name: 'PGM-1 소스 위치 질문 1' })
    expect(asked.textContent).toBe('질문 1')
    expect(asked.getAttribute('href'), 'its open threads there, not the whole 댓글 tab (D1 concern 4)').toBe('/items/7?tab=comments&open=fields.source_path')
    expect(within(root).getByRole('button', { name: 'PGM-1 설명 질문' }).textContent, 'a field without one asks').toBe('질문')
    const card = within(screen.getByRole('region', { name: '테이블' })).getByRole('link', { name: 'TB_LIMIT 질문 2' })
    expect(card.getAttribute('href')).toBe('/items/8?tab=comments&open=_row')
  })

  it('lists who uses the item without their fields, with the owner and the link', async () => {
    open()
    const used = await screen.findByRole('region', { name: '화면 · 사용처' })
    const [row] = within(used).getAllByRole('row').slice(1)
    expect(row.textContent).toContain('SCR-1')
    expect(row.textContent).toContain('사용처')
    expect(row.textContent).toContain('이서연')
  })

  it('links each code to its own 명세 and 열기 to the item, and prints the page', async () => {
    open()
    const below = await screen.findByRole('region', { name: '테이블' })
    expect(within(below).getByRole('link', { name: 'TB_LIMIT' }).getAttribute('href')).toBe('/items/8/spec')
    expect(within(below).getByRole('link', { name: 'TB_LIMIT 열기' }).getAttribute('href')).toBe('/items/8')

    const print = vi.spyOn(platform, 'print').mockImplementation(() => {})
    fireEvent.click(screen.getByRole('button', { name: '인쇄' }))
    expect(print).toHaveBeenCalledOnce()
  })

  it('질문 on an item the asker owns says to @ the BA, since only the asker would hear (W1 개발자 v2 finding 6)', async () => {
    const get = api.get as unknown as ReturnType<typeof vi.fn>
    const inner = get.getMockImplementation() as (path: string) => Promise<unknown>
    get.mockImplementation(async (path: string) => (path === '/api/auth/me'
      ? { id: 40, login: 'dev1', displayName: '김민준', role: 'DEV', roleLabel: '개발자', bizIds: [MG], mustChangePassword: false, capabilities: [] }
      : inner(path)))
    render(
      <MemoryRouter initialEntries={['/items/7/spec']}>
        <AuthProvider>
          <BizProvider>
            <Routes>
              <Route path="/items/:id/spec" element={<SpecPage />} />
            </Routes>
          </BizProvider>
        </AuthProvider>
      </MemoryRouter>,
    )
    const root = await screen.findByRole('region', { name: 'PGM-1 한도 조회 프로그램' })
    fireEvent.click(within(root).getByRole('button', { name: 'PGM-1 소스 위치 질문' }))
    const mine = await screen.findByRole('dialog', { name: 'PGM-1 소스 위치 질문' })
    expect(mine.textContent).toContain('BA에게 물으려면 @로 부르세요.')
    fireEvent.click(within(mine).getByRole('button', { name: '취소' }))
    fireEvent.click(within(screen.getByRole('region', { name: '테이블' })).getByRole('button', { name: 'TB_LIMIT 질문' }))
    const theirs = await screen.findByRole('dialog', { name: 'TB_LIMIT 질문' })
    expect(theirs.textContent).not.toContain('@로 부르세요')
  })

  it('새 단위테스트 makes a test of the 프로그램 in its 업무, linked, and opens it', async () => {
    const get = api.get as unknown as ReturnType<typeof vi.fn>
    const inner = get.getMockImplementation() as (path: string) => Promise<unknown>
    get.mockImplementation(async (path: string) => (path === '/api/auth/me'
      ? { id: 50, login: 'dev1', displayName: '박개발', role: 'DEV', roleLabel: '개발자', bizIds: [MG], mustChangePassword: false }
      : inner(path)))
    const made = item(43, 'UNIT_TEST', 'UT-43')
    const post = vi.spyOn(api, 'post').mockImplementation((async (path: string) =>
      path === '/api/projects/2/batch' ? { batchId: 'b', createdIds: [43], rejected: [], changed: [made] } : {}) as typeof api.post)
    render(
      <MemoryRouter initialEntries={['/items/7/spec']}>
        <AuthProvider>
          <BizProvider>
            <Routes>
              <Route path="/items/:id/spec" element={<SpecPage />} />
              <Route path="/items/:id" element={<p>열린 항목</p>} />
            </Routes>
          </BizProvider>
        </AuthProvider>
      </MemoryRouter>,
    )
    fireEvent.click(await screen.findByRole('button', { name: '새 단위테스트' }))
    expect(await screen.findByText('열린 항목')).toBeTruthy()
    expect(post.mock.calls[1]).toEqual(['/api/links', { type: 'TESTS', fromId: 7, toId: 43, attrs: {} }])
  })

  it('a 화면 명세 draws the 화면 그림 its 문서 tab keeps, read-only, with its IO 항목 as the page has them', async () => {
    open(11)
    const picture = await screen.findByText('SCR-1 화면 그림 · 요소 2개', {}, { timeout: 3000 })
    const stage = picture.closest('.drawpreview') as HTMLElement
    expect(within(stage).getByText('주문번호')).toBeTruthy()
    expect(within(stage).getByText('조회')).toBeTruthy()
    expect(within(stage).getByRole('link', { name: '그림 탭에서 열기' }).getAttribute('href')).toBe('/items/11?tab=drawing')
    expect(screen.queryByText('화면 그림은 화면의 그림 탭에서 봅니다.')).toBeNull()
  })

  it('a 화면 명세\'s 목차 lists its 문서 and its 그림 and goes to each (W1 finding 10)', async () => {
    const went: string[] = []
    Element.prototype.scrollIntoView = function (this: Element) {
      went.push(this.id)
    }
    open(11)
    const toc = await screen.findByRole('navigation', { name: '목차' })
    expect(within(toc).getAllByRole('link').map((a) => a.textContent)).toEqual(['SCR-1', '문서', '그림'])
    await screen.findByText('SCR-1 화면 그림 · 요소 2개', {}, { timeout: 3000 })
    fireEvent.click(within(toc).getByRole('link', { name: '문서' }))
    fireEvent.click(within(toc).getByRole('link', { name: '그림' }))
    expect(went).toEqual(['spec-root-doc', 'spec-root-drawing'])
    expect(document.getElementById('spec-root-drawing')!.textContent).toContain('SCR-1 화면 그림')
  })

  it('says so when the item is gone', async () => {
    vi.mocked(api.get).mockImplementation(async (path: string) => {
      if (path === '/api/projects') return [{ id: 2, code: 'P', name: '프로젝트' }]
      if (path === '/api/projects/2/biz') return []
      throw new ApiError(404, 'NOT_FOUND', '항목을 찾을 수 없습니다.')
    })
    open(99)
    expect((await screen.findByRole('alert')).textContent).toBe('항목을 찾을 수 없습니다.')
  })
})

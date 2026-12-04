import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter, Route, Routes, useLocation, useNavigate } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { api } from '../api/http'
import type { MatrixItem, MatrixRow, SessionUser, TraceMatrixView } from '../api/types'
import { AuthProvider } from '../auth/AuthContext'
import { BizProvider } from '../biz/BizContext'
import * as lookups from '../lookups'
import * as metaModule from '../meta'
import { platform } from '../platform'
import { seoulText } from '../time'
import { forgetAll } from './kept'
import { TraceMatrixPage } from './TraceMatrixPage'

const MG = 1
const AC = 2

const item = (id: number, type: string, code: string, over: Partial<MatrixItem> = {}): MatrixItem => ({
  id, type, code, name: `${code} 이름`, status: '', origin: '', bizId: MG, systemId: null, parentId: null, ...over,
})

const goal = item(1, 'GOAL', 'GOAL-1', { status: '진행중' })
const h1 = item(2, 'BIZ_REQ', 'REQ-H-1', { status: '제출' })
const b1 = item(3, 'BA_REQ', 'REQ-B-1', { status: '작성중' })
const s1 = item(4, 'SCREEN', 'SCR-1', { origin: '신규' })
const p1 = item(5, 'PROGRAM', 'PGM-1', { origin: '변경' })
const t1 = item(6, 'TABLE', 'TBL-1', { origin: '현행' })
const c1 = item(7, 'TABLE_COLUMN', 'COL-1', { origin: '변경', parentId: 6 })
const u1 = item(8, 'UNIT_TEST', 'UT-1', { origin: '신규' })
const h2 = item(9, 'BIZ_REQ', 'REQ-H-2', { bizId: AC, status: '제출' })
const lone = item(10, 'SCREEN', 'SCR-9', { bizId: AC, origin: '현행' })
const b2 = item(11, 'BA_REQ', 'REQ-B-2', { status: '작성중' })

function view(over: Partial<TraceMatrixView> = {}): TraceMatrixView {
  return {
    at: '2026-11-25T01:02:00Z',
    columns: [{ type: 'ENTITY', label: '엔터티' }, { type: 'SCREEN', label: '화면' }, { type: 'PROGRAM', label: '프로그램' },
      { type: 'INTERFACE', label: '인터페이스' }, { type: 'TABLE', label: '테이블' }],
    items: Object.fromEntries([goal, h1, b1, s1, p1, t1, c1, u1, h2, lone, b2].map((i) => [String(i.id), i])),
    rows: [
      { goal: goal.id, biz: h1.id, req: b1.id, cells: { SCREEN: [s1.id], PROGRAM: [p1.id], TABLE: [c1.id] }, tests: [u1.id] },
      { goal: null, biz: h2.id, req: null, cells: {}, tests: [] },
    ],
    gaps: [
      { gap: 'BIZ_WITHOUT_BA', label: 'BA 요구사항 없는 현업 요구사항', ids: [h2.id] },
      { gap: 'UNDOCUMENTED', label: '필수 칸 빈 항목', ids: [s1.id, p1.id, lone.id] },
    ],
    notApplicable: [],
    ...over,
  }
}

// 요구사항 없는 신규 항목: three 화면, a 신규 table with two 신규 columns, a 현행 table with one, a 화면 of 회계.
const n1 = item(21, 'SCREEN', 'SCR-N1', { origin: '신규' })
const n2 = item(22, 'SCREEN', 'SCR-N2', { origin: '신규' })
const n3 = item(23, 'SCREEN', 'SCR-N3', { origin: '신규' })
const tn = item(24, 'TABLE', 'TBL-N', { origin: '신규' })
const cn1 = item(25, 'TABLE_COLUMN', 'COL-N1', { origin: '신규', parentId: 24 })
const cn2 = item(26, 'TABLE_COLUMN', 'COL-N2', { origin: '신규', parentId: 24 })
const th = item(27, 'TABLE', 'TBL-H', { origin: '현행' })
const ch = item(28, 'TABLE_COLUMN', 'COL-H1', { origin: '신규', parentId: 27 })
const na = item(29, 'SCREEN', 'SCR-A', { origin: '신규', bizId: AC })
const NEW = [n1, n2, n3, tn, cn1, cn2, ch, na].map((i) => i.id)

function withNew(over: Partial<TraceMatrixView> = {}): TraceMatrixView {
  const v = view()
  return view({
    items: { ...v.items, ...Object.fromEntries([n1, n2, n3, tn, cn1, cn2, th, ch, na].map((i) => [String(i.id), i])) },
    gaps: [v.gaps[0], { gap: 'NEW_WITHOUT_REQ', label: '요구사항 없는 신규 항목', ids: NEW }, v.gaps[1]],
    ...over,
  })
}

const BA: SessionUser = { id: 3, login: 'ba', displayName: '박BA', role: 'BA', roleLabel: 'BA', bizIds: [MG], mustChangePassword: false, capabilities: [] }

function Where() {
  const l = useLocation()
  return <p data-testid="where">{l.search}</p>
}

function Item() {
  const back = useNavigate()
  return <button type="button" onClick={() => void back(-1)}>뒤로</button>
}

let matrix: TraceMatrixView
let me: SessionUser
let get: { mock: { calls: unknown[][] } }

function open(url = '/trace-matrix') {
  render(
    <MemoryRouter initialEntries={[url]}>
      <AuthProvider>
        <BizProvider>
          <Routes>
            <Route path="/trace-matrix" element={<><TraceMatrixPage /><Where /></>} />
            <Route path="/items/:id" element={<Item />} />
          </Routes>
        </BizProvider>
      </AuthProvider>
    </MemoryRouter>,
  )
}

const GAPS = '/trace-matrix?tab=gaps&gap=NEW_WITHOUT_REQ'
const box = (name: string) => screen.getByRole('checkbox', { name }) as HTMLInputElement
const chosen = () => screen.getByRole('toolbar', { name: '고른 항목' }).querySelector('[aria-live]')?.textContent

const where = () => new URLSearchParams(screen.getByTestId('where').textContent ?? '')
const bodyRows = (table: HTMLElement) => [...table.querySelectorAll<HTMLElement>('tbody tr')].filter((r) => !r.classList.contains('spacer'))

describe('TraceMatrixPage', () => {
  beforeEach(() => {
    matrix = view()
    me = BA
    forgetAll()
    // jsdom has no modal dialog; the browser's focus trap and Esc are checked in e2e (gap-actions.spec.ts).
    HTMLDialogElement.prototype.showModal = function (this: HTMLDialogElement) {
      this.setAttribute('open', '')
    }
    HTMLDialogElement.prototype.close = function (this: HTMLDialogElement) {
      this.removeAttribute('open')
      this.dispatchEvent(new Event('close'))
    }
    vi.spyOn(Element.prototype, 'clientHeight', 'get').mockImplementation(function (this: Element) {
      return this.classList.contains('matrixbox') ? 600 : 0
    })
    vi.spyOn(metaModule, 'loadMeta').mockResolvedValue({
      itemTypes: [{ code: 'SCREEN', label: '화면' }, { code: 'PROGRAM', label: '프로그램' }, { code: 'BIZ_REQ', label: '현업 요구사항' }],
    } as unknown as metaModule.Meta)
    vi.spyOn(lookups, 'loadSystems').mockResolvedValue([{ id: 30, name: 'WINGS+', sortKey: '1' }])
    get = vi.spyOn(api, 'get').mockImplementation(async (path: string) => {
      if (path === '/api/projects') return [{ id: 7, code: 'P', name: '프로젝트' }]
      if (path === '/api/projects/7/biz') return [{ id: MG, code: 'MG', name: '증거금', active: true }, { id: AC, code: 'AC', name: '회계', active: true }]
      if (path === '/api/projects/7/trace-matrix') return structuredClone(matrix)
      if (path === '/api/auth/me') return structuredClone(me)
      if (path.startsWith('/api/projects/7/search?')) {
        return { items: [{ item: { id: b2.id, type: 'BA_REQ', code: b2.code, name: b2.name }, parentCode: null, snippet: '' }], comments: [] }
      }
      throw new Error(`unexpected GET ${path}`)
    })
  })
  afterEach(() => {
    cleanup()
    vi.restoreAllMocks()
  })

  it('offers the 현행 시스템 filter only when the project has two or more, or the address already names one', async () => {
    open()
    await screen.findByRole('table', { name: '요구사항추적표' })
    await act(async () => {})
    expect(screen.queryByRole('combobox', { name: '현행 시스템' })).toBeNull()
    cleanup()

    open('/trace-matrix?system=30')
    const named = await screen.findByRole('combobox', { name: '현행 시스템' })
    await waitFor(() => expect(named).toHaveProperty('value', '30'))
    cleanup()

    vi.mocked(lookups.loadSystems).mockResolvedValue([{ id: 30, name: 'WINGS+', sortKey: '1' }, { id: 31, name: '신시스템', sortKey: '2' }])
    open()
    const pick = await screen.findByRole('combobox', { name: '현행 시스템' })
    expect([...pick.querySelectorAll('option')].map((o) => o.textContent)).toEqual(['전체', 'WINGS+', '신시스템'])
  })

  it('draws a row per pair: each code opens its item and offers 연결 보기, a child as parent › code, with when it was built', async () => {
    open()
    const table = await screen.findByRole('table', { name: '요구사항추적표' })
    const [first, second] = bodyRows(table)
    expect(within(first).getByRole('link', { name: 'REQ-H-1' }).getAttribute('href')).toBe('/items/2')
    expect(within(first).getByRole('link', { name: 'REQ-H-1 연결 보기' }).getAttribute('href')).toBe('/items/2/trace')
    expect(within(first).getByRole('link', { name: 'TBL-1 › COL-1' }).getAttribute('href')).toBe('/items/7')
    expect(within(first).getByRole('link', { name: 'UT-1' }).getAttribute('href')).toBe('/items/8')
    expect(first.textContent).toContain('REQ-B-1 이름')
    expect(first.textContent).toContain('작성중')
    expect(first.textContent).toContain('신규')
    expect(within(second).getByRole('link', { name: 'REQ-H-2' })).toBeTruthy()
    expect(within(second).queryByRole('link', { name: /REQ-B/ })).toBeNull()
    expect(screen.getByLabelText('기준 시각').textContent).toBe(`${seoulText(matrix.at)} 기준`)
  })

  it('shows each BA 요구사항\'s or IT 요건\'s 구현 진행 beside its status, a dash with no 산출물 linked', async () => {
    matrix = view({ builds: { [String(b1.id)]: { done: 2, total: 3 } } })
    open()
    const table = await screen.findByRole('table', { name: '요구사항추적표' })
    const head = within(table).getByRole('columnheader', { name: '구현 진행' })
    expect(head.getAttribute('title')).toContain('작성완료')
    const [first, second] = bodyRows(table)
    const at = [...head.parentElement!.children].indexOf(head) + 1 // the second header row starts after RFP 요구사항
    expect(first.children[at].textContent).toBe('2/3')
    expect(second.children[at].textContent).toBe('')
  })

  it('narrows rows and gaps by 업무 and keeps the filter in the URL', async () => {
    open()
    await screen.findByRole('table', { name: '요구사항추적표' })
    const filters = screen.getByRole('search', { name: '요구사항추적표 필터' })
    fireEvent.change(within(filters).getByLabelText('업무'), { target: { value: String(AC) } })

    expect(where().get('biz')).toBe(String(AC))
    const table = screen.getByRole('table', { name: '요구사항추적표' })
    expect(bodyRows(table).map((r) => within(r).getAllByRole('link')[0].textContent)).toEqual(['REQ-H-2'])
    fireEvent.click(screen.getByRole('tab', { name: /누락 점검/ }))
    expect(where().get('tab')).toBe('gaps')
    const kinds = screen.getByRole('tablist', { name: '누락 종류' })
    expect(within(kinds).getAllByRole('tab').map((t) => t.textContent)).toEqual(['BA 요구사항 없는 현업 요구사항 1', '필수 칸 빈 항목 1'])
  })

  it('keeps the 업무 picked when the tab is picked before the page has drawn that 업무', async () => {
    open()
    await screen.findByRole('table', { name: '요구사항추적표' })
    const filters = screen.getByRole('search', { name: '요구사항추적표 필터' })
    act(() => {
      fireEvent.change(within(filters).getByLabelText('업무'), { target: { value: String(AC) } })
      fireEvent.click(screen.getByRole('tab', { name: /누락 점검/ }))
    })
    expect(where().get('biz')).toBe(String(AC))
    expect(where().get('tab')).toBe('gaps')
  })

  it('opens on the filter and tab of its URL', async () => {
    open(`/trace-matrix?biz=${MG}&origin=${encodeURIComponent('변경')}&tab=gaps&gap=UNDOCUMENTED`)
    const gaps = await screen.findByRole('table', { name: '필수 칸 빈 항목' })
    expect(bodyRows(gaps).map((r) => within(r).getAllByRole('link')[0].textContent)).toEqual(['SCR-1', 'PGM-1'])
    expect(within(screen.getByRole('list', { name: '업무별 필수 칸 빈 항목' })).getByRole('listitem').textContent).toBe('증거금 2')
    fireEvent.click(screen.getByRole('tab', { name: /추적표/ }))
    expect(bodyRows(screen.getByRole('table', { name: '요구사항추적표' }))).toHaveLength(1)
  })

  it('counts each gap kind and the undocumented items per 업무', async () => {
    open('/trace-matrix?tab=gaps')
    const kinds = await screen.findByRole('tablist', { name: '누락 종류' })
    expect(within(kinds).getAllByRole('tab').map((t) => t.textContent)).toEqual(['BA 요구사항 없는 현업 요구사항 1', '필수 칸 빈 항목 3'])
    fireEvent.click(within(kinds).getByRole('tab', { name: /필수 칸 빈 항목/ }))
    expect(where().get('gap')).toBe('UNDOCUMENTED')
    const perBiz = screen.getByRole('list', { name: '업무별 필수 칸 빈 항목' })
    expect(within(perBiz).getAllByRole('listitem').map((li) => li.textContent)).toEqual(['증거금 2', '회계 1'])
    const table = screen.getByRole('table', { name: '필수 칸 빈 항목' })
    expect(within(bodyRows(table)[2]).getByRole('link', { name: 'SCR-9' }).getAttribute('href')).toBe('/items/10')
    expect(bodyRows(table)[2].textContent).toContain('회계')
  })

  it('draws only the rows in view of thousands', async () => {
    const rows: MatrixRow[] = Array.from({ length: 5000 }, () => ({ goal: null, biz: h1.id, req: null, cells: {}, tests: [] }))
    matrix = view({ rows })
    open()
    const table = await screen.findByRole('table', { name: '요구사항추적표' })
    expect(bodyRows(table).length).toBeGreaterThan(0)
    expect(bodyRows(table).length).toBeLessThan(100)
    expect(screen.getByLabelText('행 수').textContent).toBe('5,000')
  })

  it('sizes each column by its widest entry in every row, drawn or not, so scrolling never moves the columns', async () => {
    const long = item(12, 'SCREEN', 'SCR-WITH-A-MUCH-LONGER-CODE', { origin: '변경' })
    const longName = item(13, 'BA_REQ', 'REQ-B-9', { name: '아주 긴 BA 요구사항 이름' })
    const rows: MatrixRow[] = Array.from({ length: 5000 }, () => ({ goal: null, biz: h1.id, req: b1.id, cells: { SCREEN: [s1.id] }, tests: [] }))
    rows[4999] = { goal: null, biz: null, req: longName.id, cells: { SCREEN: [long.id] }, tests: [] }
    matrix = view({ rows, items: { ...view().items, [long.id]: long, [longName.id]: longName } })
    open()
    const table = await screen.findByRole('table', { name: '요구사항추적표' })
    expect(table.textContent).not.toContain('REQ-B-9')

    const sizing = table.querySelector<HTMLElement>('thead tr[aria-hidden="true"]')!
    const cells = [...sizing.querySelectorAll('td')].map((td) => td.textContent)
    expect(cells[5]).toBe('아주 긴 BA 요구사항 이름')
    expect(cells[9]).toContain('SCR-WITH-A-MUCH-LONGER-CODE')
  })

  it('엑셀 내보내기 posts exactly the rows and gap items the filters leave, in their order, with the filters', async () => {
    const post = vi.spyOn(api, 'postFile').mockResolvedValue({
      blob: new Blob(['xlsx']), disposition: "attachment; filename*=UTF-8''%EC%B6%94%EC%A0%81%ED%91%9C.xlsx",
    })
    const save = vi.spyOn(platform, 'saveFile').mockResolvedValue()
    // Each filter alone would keep one more row: REQ-H-2 of 회계 has a 신규 산출물, REQ-B-2 of 증거금 only a 변경 one.
    matrix = view({
      rows: [
        matrix.rows[0],
        { ...matrix.rows[1], cells: { SCREEN: [s1.id] } },
        { goal: null, biz: null, req: b2.id, cells: { PROGRAM: [p1.id] }, tests: [] },
      ],
    })
    open(`/trace-matrix?biz=${MG}&origin=${encodeURIComponent('신규')}`)
    await screen.findByRole('table', { name: '요구사항추적표' })

    fireEvent.click(screen.getByRole('button', { name: '엑셀 내보내기' }))

    await waitFor(() => expect(save).toHaveBeenCalledTimes(1))
    expect(post).toHaveBeenCalledWith('/api/projects/7/trace-matrix/export', {
      rows: [{ biz: h1.id, req: b1.id }],
      gaps: { BIZ_WITHOUT_BA: [], UNDOCUMENTED: [s1.id, p1.id] },
      filter: { bizId: MG, systemId: null, origin: '신규' },
      notApplicable: [],
    })
    expect(save.mock.calls[0][0]).toBe('추적표.xlsx')
  })

  it('엑셀 내보내기 also posts the 해당 없음 items the 업무 filter leaves', async () => {
    const post = vi.spyOn(api, 'postFile').mockResolvedValue({ blob: new Blob(['xlsx']), disposition: null })
    vi.spyOn(platform, 'saveFile').mockResolvedValue()
    const why = (id: number) => ({ id, gap: 'NEW_WITHOUT_REQ', reason: '공통 화면', by: '박BA', at: '2026-11-25T01:00:00Z' })
    matrix = withNew({ notApplicable: [why(lone.id), why(s1.id)] })
    open(`/trace-matrix?biz=${MG}`)
    await screen.findByRole('table', { name: '요구사항추적표' })
    fireEvent.click(screen.getByRole('button', { name: '엑셀 내보내기' }))
    await waitFor(() => expect(post).toHaveBeenCalledTimes(1))
    expect((post.mock.calls[0][1] as { notApplicable: number[] }).notApplicable).toEqual([s1.id])
  })

  it('새로고침 builds the matrix again', async () => {
    open()
    await screen.findByRole('table', { name: '요구사항추적표' })
    matrix = view({ at: '2026-11-25T03:04:00Z', rows: [matrix.rows[1]] })
    fireEvent.click(screen.getByRole('button', { name: '새로고침' }))
    await waitFor(() => expect(screen.getByLabelText('기준 시각').textContent).toBe(`${seoulText('2026-11-25T03:04:00Z')} 기준`))
    expect(get.mock.calls.filter((args) => args[0] === '/api/projects/7/trace-matrix')).toHaveLength(2)
    expect(bodyRows(screen.getByRole('table', { name: '요구사항추적표' }))).toHaveLength(1)
  })

  describe('IT 요건', () => {
    const it1 = item(41, 'IT_REQ', 'REQ-IT-0001', { status: '확정' })
    const it2 = item(42, 'IT_REQ', 'REQ-IT-0002', { status: '작성중' })
    const it3 = item(43, 'IT_REQ', 'REQ-IT-0003', { status: '검토중', bizId: AC })
    const p2 = item(44, 'PROGRAM', 'PGM-2', { origin: '변경' })
    const withIt = (over: Partial<TraceMatrixView> = {}): TraceMatrixView => {
      const v = view()
      return view({
        items: { ...v.items, ...Object.fromEntries([it1, it2, it3, p2].map((i) => [String(i.id), i])) },
        rows: [...v.rows, { goal: goal.id, biz: null, req: it1.id, cells: { PROGRAM: [p1.id, p2.id] }, tests: [] }],
        gaps: [v.gaps[0], { gap: 'IT_WITHOUT_DELIVERABLE', label: '산출물 없는 IT 요건', ids: [it2.id, it3.id] }, v.gaps[1]],
        ...over,
      })
    }

    it('gets a row of its own after the 현업 and BA rows, under its RFP 요구사항, in the column it shares with BA 요구사항', async () => {
      matrix = withIt()
      open()
      const table = await screen.findByRole('table', { name: '요구사항추적표' })
      expect(within(table).getAllByRole('columnheader').map((h) => h.textContent)).toContain('BA 요구사항 · IT 요건')
      const rows = bodyRows(table)
      expect(rows.map((r) => within(r).getAllByRole('link')[0].textContent)).toEqual(['GOAL-1', 'REQ-H-2', 'GOAL-1'])
      const it = rows[2]
      expect(within(it).getByRole('link', { name: 'REQ-IT-0001' }).getAttribute('href')).toBe('/items/41')
      expect(within(it).queryByRole('link', { name: /REQ-H/ })).toBeNull()
      expect(within(it).getByRole('link', { name: 'PGM-2' })).toBeTruthy()
      expect(it.textContent).toContain('확정')
    })

    it('the 업무 filter keeps an IT row by its own 업무, and the export names it by its requirement', async () => {
      const post = vi.spyOn(api, 'postFile').mockResolvedValue({ blob: new Blob(['xlsx']), disposition: null })
      vi.spyOn(platform, 'saveFile').mockResolvedValue()
      matrix = withIt()
      open(`/trace-matrix?biz=${MG}`)
      const table = await screen.findByRole('table', { name: '요구사항추적표' })
      expect(bodyRows(table).map((r) => within(r).getAllByRole('link')[0].textContent)).toEqual(['GOAL-1', 'GOAL-1'])
      fireEvent.click(screen.getByRole('button', { name: '엑셀 내보내기' }))
      await waitFor(() => expect(post).toHaveBeenCalledTimes(1))
      expect((post.mock.calls[0][1] as { rows: unknown[] }).rows).toEqual([{ biz: h1.id, req: b1.id }, { biz: null, req: it1.id }])
    })

    it('one without 산출물 is a 누락 of its own; a BA sets it aside, and its 해당 없음 is apart from the 신규 항목\'s', async () => {
      const shot = { id: na.id, gap: 'NEW_WITHOUT_REQ', reason: '공통 화면', by: '김BA', at: '2026-11-25T01:00:00Z' }
      matrix = withIt({ notApplicable: [shot] })
      matrix.items[String(na.id)] = na
      const post = vi.spyOn(api, 'post').mockResolvedValue({ changed: 1 })
      open('/trace-matrix?tab=gaps&gap=IT_WITHOUT_DELIVERABLE')
      const table = await screen.findByRole('table', { name: '산출물 없는 IT 요건' })
      expect(bodyRows(table).map((r) => within(r).getAllByRole('link')[0].textContent)).toEqual(['REQ-IT-0002', 'REQ-IT-0003'])
      expect(screen.queryByRole('button', { name: '요구사항에 연결' })).toBeNull()
      expect(screen.getByRole('button', { name: '해당 없음 0' })).toBeTruthy()

      fireEvent.click(box('REQ-IT-0002 고르기'))
      fireEvent.click(screen.getByRole('button', { name: '해당 없음' }))
      const dialog = screen.getByRole('dialog', { name: '해당 없음' })
      expect(dialog.textContent).toContain('산출물이 필요 없는 항목으로')
      fireEvent.change(within(dialog).getByLabelText('사유'), { target: { value: '인프라 구성으로 충족' } })
      const marked = { id: it2.id, gap: 'IT_WITHOUT_DELIVERABLE', reason: '인프라 구성으로 충족', by: '박BA', at: '2026-11-27T01:00:00Z' }
      matrix = withIt({ notApplicable: [shot, marked] })
      matrix.gaps[1].ids = [it3.id]
      matrix.items[String(na.id)] = na
      fireEvent.click(within(dialog).getByRole('button', { name: '1건 해당 없음' }))
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
      expect(post).toHaveBeenCalledWith('/api/projects/7/not-applicable', { itemIds: [it2.id], reason: '인프라 구성으로 충족' })

      const kinds = screen.getByRole('tablist', { name: '누락 종류' })
      expect(within(kinds).getByRole('tab', { name: /산출물 없는 IT 요건/ }).textContent).toBe('산출물 없는 IT 요건 1 해당 없음 1')
      fireEvent.click(screen.getByRole('button', { name: '해당 없음 1' }))
      const setAside = screen.getByRole('table', { name: '해당 없음' })
      expect(bodyRows(setAside).map((r) => within(r).getAllByRole('link')[0].textContent)).toEqual(['REQ-IT-0002'])
      expect(bodyRows(setAside)[0].textContent).toContain('인프라 구성으로 충족')
    })
  })

  describe('요구사항 없는 신규 항목', () => {
    it('folds each child under its parent with a count, the parent standing for its listed children', async () => {
      matrix = withNew()
      open(GAPS)
      const table = await screen.findByRole('table', { name: '요구사항 없는 신규 항목' })
      expect(bodyRows(table).map((r) => within(r).getAllByRole('link')[0].textContent)).toEqual(['SCR-N1', 'SCR-N2', 'SCR-N3', 'TBL-N', 'TBL-H', 'SCR-A'])
      expect(within(table).queryByRole('link', { name: 'TBL-N › COL-N1' })).toBeNull()
      // 현행 TBL-H is not 누락 itself: its row only heads its 신규 column.
      expect(bodyRows(table)[4].textContent).toContain('(아래만)')

      fireEvent.click(box('TBL-N 고르기'))
      expect(chosen()).toBe('3건 선택')
      fireEvent.click(box('TBL-H 고르기'))
      expect(chosen()).toBe('4건 선택')

      fireEvent.click(screen.getByRole('button', { name: 'TBL-N 아래 2건 펴기' }))
      expect(screen.getByRole('button', { name: 'TBL-N 아래 2건 접기' }).textContent).toContain('2')
      expect(within(table).getByRole('link', { name: 'TBL-N › COL-N1' }).getAttribute('href')).toBe('/items/25')
      expect(box('TBL-N › COL-N1 고르기').checked).toBe(true)
      fireEvent.click(box('TBL-N › COL-N1 고르기'))
      expect(chosen()).toBe('3건 선택')
      expect(box('TBL-N 고르기').checked).toBe(false)
      expect(box('TBL-N 고르기').indeterminate).toBe(true)
    })

    it('chooses a range with Shift, all of the list at once, and counts what is chosen', async () => {
      matrix = withNew()
      open(GAPS)
      await screen.findByRole('table', { name: '요구사항 없는 신규 항목' })
      expect(chosen()).toBe('0건 선택')
      fireEvent.click(box('SCR-N2 고르기'))
      fireEvent.click(box('TBL-N 고르기'), { shiftKey: true })
      expect(chosen()).toBe('5건 선택')
      expect(box('SCR-N1 고르기').checked).toBe(false)
      expect(box('SCR-N3 고르기').checked).toBe(true)
      // Shift onto a chosen row takes the range from the last one picked off; onto an open one, puts it on.
      fireEvent.click(box('SCR-N3 고르기'), { shiftKey: true })
      expect(chosen()).toBe('1건 선택')
      expect(box('SCR-N2 고르기').checked).toBe(true)
      fireEvent.click(box('SCR-N1 고르기'), { shiftKey: true })
      expect(chosen()).toBe('3건 선택')
      expect(box('TBL-N 고르기').checked).toBe(false)

      const all = box('전체 선택')
      expect(all.indeterminate).toBe(true)
      fireEvent.click(all)
      expect(chosen()).toBe('8건 선택')
      expect(all.checked).toBe(true)
      fireEvent.click(all)
      expect(chosen()).toBe('0건 선택')
    })

    it('selects all of what the filter leaves', async () => {
      matrix = withNew()
      open(`${GAPS}&biz=${AC}`)
      await screen.findByRole('table', { name: '요구사항 없는 신규 항목' })
      fireEvent.click(box('전체 선택'))
      expect(chosen()).toBe('1건 선택')
    })

    it('comes back from an item where it was left: the scroll, the rows chosen and the groups open', async () => {
      matrix = withNew()
      open(GAPS)
      await screen.findByRole('table', { name: '요구사항 없는 신규 항목' })
      fireEvent.click(box('SCR-N3 고르기'))
      fireEvent.click(screen.getByRole('button', { name: 'TBL-N 아래 2건 펴기' }))
      const scroller = document.querySelector<HTMLElement>('.matrixbox')!
      scroller.scrollTop = 120
      fireEvent.scroll(scroller)

      fireEvent.click(screen.getByRole('link', { name: 'SCR-N1' }))
      fireEvent.click(await screen.findByRole('button', { name: '뒤로' }))

      await screen.findByRole('table', { name: '요구사항 없는 신규 항목' })
      expect(document.querySelector<HTMLElement>('.matrixbox')!.scrollTop).toBe(120)
      expect(box('SCR-N3 고르기').checked).toBe(true)
      expect(chosen()).toBe('1건 선택')
      expect(screen.getByRole('link', { name: 'TBL-N › COL-N2' })).toBeTruthy()
    })

    it('links the chosen rows to one BA 요구사항 in one request, and the list drops them at once', async () => {
      matrix = withNew()
      let answer!: () => void
      const post = vi.spyOn(api, 'post').mockImplementation(async (path: string) => {
        if (path === '/api/projects/7/gaps/link') {
          await new Promise<void>((r) => (answer = r))
          return { linked: 4 }
        }
        throw new Error(`unexpected POST ${path}`)
      })
      open(GAPS)
      await screen.findByRole('table', { name: '요구사항 없는 신규 항목' })
      expect(screen.getByRole('button', { name: '요구사항에 연결' })).toHaveProperty('disabled', true)
      fireEvent.click(box('SCR-N1 고르기'))
      fireEvent.click(box('TBL-N 고르기'), { shiftKey: true })
      fireEvent.click(screen.getByRole('button', { name: '요구사항에 연결' }))

      const dialog = screen.getByRole('dialog', { name: '요구사항에 연결' })
      fireEvent.click(within(dialog).getByRole('button', { name: '6건 연결' }))
      expect((await within(dialog).findByRole('alert')).textContent).toBe('연결할 요구사항을 고르세요.')
      fireEvent.change(within(dialog).getByRole('combobox', { name: '요구사항' }), { target: { value: 'REQ-B' } })
      fireEvent.click(await within(dialog).findByRole('option', { name: /REQ-B-2/ }))
      expect(dialog.textContent).toContain('REQ-B-2 이름')

      matrix = withNew({ gaps: [view().gaps[0], { gap: 'NEW_WITHOUT_REQ', label: '요구사항 없는 신규 항목', ids: [ch.id, na.id] }, view().gaps[1]] })
      fireEvent.click(within(dialog).getByRole('button', { name: '6건 연결' }))
      await waitFor(() => expect(post).toHaveBeenCalledTimes(1))
      expect(post).toHaveBeenCalledWith('/api/projects/7/gaps/link', { reqId: b2.id, itemIds: [n1.id, n2.id, n3.id, tn.id, cn1.id, cn2.id] })
      await act(async () => answer())

      expect(screen.queryByRole('dialog')).toBeNull()
      const table = screen.getByRole('table', { name: '요구사항 없는 신규 항목' })
      expect(bodyRows(table).map((r) => within(r).getAllByRole('link')[0].textContent)).toEqual(['TBL-H', 'SCR-A'])
      expect(chosen()).toBe('0건 선택')
      expect(within(screen.getByRole('tablist', { name: '누락 종류' })).getByRole('tab', { name: /요구사항 없는 신규 항목/ }).textContent)
        .toBe('요구사항 없는 신규 항목 2')
      await waitFor(() => expect(get.mock.calls.filter((args) => args[0] === '/api/projects/7/trace-matrix')).toHaveLength(2))
    })

    it('sets the chosen rows aside as 해당 없음 with a one-line reason, lists them with why, who and when, and brings them back', async () => {
      matrix = withNew()
      const post = vi.spyOn(api, 'post').mockResolvedValue({ changed: 2 })
      open(GAPS)
      await screen.findByRole('table', { name: '요구사항 없는 신규 항목' })
      fireEvent.click(box('SCR-N1 고르기'))
      fireEvent.click(box('SCR-N2 고르기'))
      fireEvent.click(screen.getByRole('button', { name: '해당 없음' }))

      const dialog = screen.getByRole('dialog', { name: '해당 없음' })
      const reason = within(dialog).getByRole('textbox', { name: '사유' }) as HTMLInputElement
      expect(reason.maxLength).toBe(200)
      fireEvent.click(within(dialog).getByRole('button', { name: '2건 해당 없음' }))
      expect((await within(dialog).findByRole('alert')).textContent).toBe('사유를 적어 주세요.')
      expect(post).not.toHaveBeenCalled()

      fireEvent.change(reason, { target: { value: '  공통 팝업 화면  ' } })
      // The matrix built again after the action, as the server has it.
      const marked = (id: number) => ({ id, gap: 'NEW_WITHOUT_REQ', reason: '공통 팝업 화면', by: '박BA', at: '2026-11-27T01:00:00Z' })
      const rest = (ids: number[]) => [view().gaps[0], { gap: 'NEW_WITHOUT_REQ', label: '요구사항 없는 신규 항목', ids }, view().gaps[1]]
      matrix = withNew({ gaps: rest(NEW.slice(2)), notApplicable: [marked(n1.id), marked(n2.id)] })
      fireEvent.click(within(dialog).getByRole('button', { name: '2건 해당 없음' }))
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
      expect(post).toHaveBeenCalledWith('/api/projects/7/not-applicable', { itemIds: [n1.id, n2.id], reason: '공통 팝업 화면' })

      const kinds = screen.getByRole('tablist', { name: '누락 종류' })
      expect(within(kinds).getByRole('tab', { name: /요구사항 없는 신규 항목/ }).textContent).toBe('요구사항 없는 신규 항목 6 해당 없음 2')
      fireEvent.click(screen.getByRole('button', { name: '해당 없음 2' }))
      expect(where().get('na')).toBe('1')
      const setAside = screen.getByRole('table', { name: '해당 없음' })
      expect(within(setAside).getAllByRole('columnheader').map((h) => h.textContent).slice(-3)).toEqual(['해당 없음 사유', '처리한 사람', '처리 일시'])
      expect(bodyRows(setAside).map((r) => within(r).getAllByRole('link')[0].textContent)).toEqual(['SCR-N1', 'SCR-N2'])
      expect(bodyRows(setAside)[0].textContent).toContain('공통 팝업 화면')
      expect(bodyRows(setAside)[0].textContent).toContain('박BA')

      fireEvent.click(box('SCR-N2 고르기'))
      matrix = withNew({ gaps: rest([n2.id, ...NEW.slice(2)]), notApplicable: [marked(n1.id)] })
      fireEvent.click(screen.getByRole('button', { name: '누락으로 되돌리기' }))
      fireEvent.click(within(screen.getByRole('dialog', { name: '누락으로 되돌리기' })).getByRole('button', { name: '1건 되돌리기' }))
      await waitFor(() => expect(post).toHaveBeenLastCalledWith('/api/projects/7/not-applicable/undo', { itemIds: [n2.id] }))
      await waitFor(() => expect(bodyRows(screen.getByRole('table', { name: '해당 없음' }))).toHaveLength(1))
    })

    it('keeps 해당 없음 to the BA of each item’s 업무, while linking stays open', async () => {
      matrix = withNew()
      open(GAPS)
      await screen.findByRole('table', { name: '요구사항 없는 신규 항목' })
      fireEvent.click(box('SCR-N3 고르기'))
      fireEvent.click(box('SCR-A 고르기'))
      expect(screen.getByRole('button', { name: '해당 없음' })).toHaveProperty('disabled', true)
      expect(screen.getByRole('toolbar', { name: '고른 항목' }).textContent).toContain('고른 항목 중 1건은 내 업무가 아닙니다.')
      expect(screen.getByRole('button', { name: '요구사항에 연결' })).toHaveProperty('disabled', false)
    })

    it('gives a 현업 the list to read, with nothing to choose or act on', async () => {
      matrix = withNew()
      me = { ...BA, role: 'BUSINESS', roleLabel: '현업' }
      open(GAPS)
      const table = await screen.findByRole('table', { name: '요구사항 없는 신규 항목' })
      await act(async () => {})
      expect(bodyRows(table)).toHaveLength(6)
      expect(screen.queryByRole('checkbox')).toBeNull()
      expect(screen.queryByRole('button', { name: '요구사항에 연결' })).toBeNull()
      expect(screen.queryByRole('button', { name: '해당 없음' })).toBeNull()
    })
  })
})

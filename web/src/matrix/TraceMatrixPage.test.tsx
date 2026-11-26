import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter, Route, Routes, useLocation } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { api } from '../api/http'
import type { MatrixItem, MatrixRow, TraceMatrixView } from '../api/types'
import { BizProvider } from '../biz/BizContext'
import * as lookups from '../lookups'
import * as metaModule from '../meta'
import { platform } from '../platform'
import { seoulText } from '../time'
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
      { goal: goal.id, biz: h1.id, ba: b1.id, cells: { SCREEN: [s1.id], PROGRAM: [p1.id], TABLE: [c1.id] }, tests: [u1.id] },
      { goal: null, biz: h2.id, ba: null, cells: {}, tests: [] },
    ],
    gaps: [
      { gap: 'BIZ_WITHOUT_BA', label: 'BA 요구사항 없는 현업 요구사항', ids: [h2.id] },
      { gap: 'UNDOCUMENTED', label: '문서화 미완료', ids: [s1.id, p1.id, lone.id] },
    ],
    ...over,
  }
}

function Where() {
  const l = useLocation()
  return <p data-testid="where">{l.search}</p>
}

let matrix: TraceMatrixView
let get: { mock: { calls: unknown[][] } }

function open(url = '/trace-matrix') {
  render(
    <MemoryRouter initialEntries={[url]}>
      <BizProvider>
        <Routes>
          <Route path="/trace-matrix" element={<><TraceMatrixPage /><Where /></>} />
        </Routes>
      </BizProvider>
    </MemoryRouter>,
  )
}

const where = () => new URLSearchParams(screen.getByTestId('where').textContent ?? '')
const bodyRows = (table: HTMLElement) => [...table.querySelectorAll<HTMLElement>('tbody tr')].filter((r) => !r.classList.contains('spacer'))

describe('TraceMatrixPage', () => {
  beforeEach(() => {
    matrix = view()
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
      if (path === '/api/projects/7/trace-matrix') return matrix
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

  it('narrows rows and gaps by 업무 and keeps the filter in the URL', async () => {
    open()
    await screen.findByRole('table', { name: '요구사항추적표' })
    const filters = screen.getByRole('search', { name: '추적표 필터' })
    fireEvent.change(within(filters).getByLabelText('업무'), { target: { value: String(AC) } })

    expect(where().get('biz')).toBe(String(AC))
    const table = screen.getByRole('table', { name: '요구사항추적표' })
    expect(bodyRows(table).map((r) => within(r).getAllByRole('link')[0].textContent)).toEqual(['REQ-H-2'])
    fireEvent.click(screen.getByRole('tab', { name: /누락 점검/ }))
    expect(where().get('tab')).toBe('gaps')
    const kinds = screen.getByRole('tablist', { name: '누락 종류' })
    expect(within(kinds).getAllByRole('tab').map((t) => t.textContent)).toEqual(['BA 요구사항 없는 현업 요구사항 1', '문서화 미완료 1'])
  })

  it('opens on the filter and tab of its URL', async () => {
    open(`/trace-matrix?biz=${MG}&origin=${encodeURIComponent('변경')}&tab=gaps&gap=UNDOCUMENTED`)
    const gaps = await screen.findByRole('table', { name: '문서화 미완료' })
    expect(bodyRows(gaps).map((r) => within(r).getAllByRole('link')[0].textContent)).toEqual(['SCR-1', 'PGM-1'])
    expect(within(screen.getByRole('list', { name: '업무별 문서화 미완료' })).getByRole('listitem').textContent).toBe('증거금 2')
    fireEvent.click(screen.getByRole('tab', { name: /추적표/ }))
    expect(bodyRows(screen.getByRole('table', { name: '요구사항추적표' }))).toHaveLength(1)
  })

  it('counts each gap kind and the undocumented items per 업무', async () => {
    open('/trace-matrix?tab=gaps')
    const kinds = await screen.findByRole('tablist', { name: '누락 종류' })
    expect(within(kinds).getAllByRole('tab').map((t) => t.textContent)).toEqual(['BA 요구사항 없는 현업 요구사항 1', '문서화 미완료 3'])
    fireEvent.click(within(kinds).getByRole('tab', { name: /문서화 미완료/ }))
    expect(where().get('gap')).toBe('UNDOCUMENTED')
    const perBiz = screen.getByRole('list', { name: '업무별 문서화 미완료' })
    expect(within(perBiz).getAllByRole('listitem').map((li) => li.textContent)).toEqual(['증거금 2', '회계 1'])
    const table = screen.getByRole('table', { name: '문서화 미완료' })
    expect(within(bodyRows(table)[2]).getByRole('link', { name: 'SCR-9' }).getAttribute('href')).toBe('/items/10')
    expect(bodyRows(table)[2].textContent).toContain('회계')
  })

  it('draws only the rows in view of thousands', async () => {
    const rows: MatrixRow[] = Array.from({ length: 5000 }, () => ({ goal: null, biz: h1.id, ba: null, cells: {}, tests: [] }))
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
    const rows: MatrixRow[] = Array.from({ length: 5000 }, () => ({ goal: null, biz: h1.id, ba: b1.id, cells: { SCREEN: [s1.id] }, tests: [] }))
    rows[4999] = { goal: null, biz: null, ba: longName.id, cells: { SCREEN: [long.id] }, tests: [] }
    matrix = view({ rows, items: { ...view().items, [long.id]: long, [longName.id]: longName } })
    open()
    const table = await screen.findByRole('table', { name: '요구사항추적표' })
    expect(table.textContent).not.toContain('REQ-B-9')

    const sizing = table.querySelector<HTMLElement>('thead tr[aria-hidden="true"]')!
    const cells = [...sizing.querySelectorAll('td')].map((td) => td.textContent)
    expect(cells[5]).toBe('아주 긴 BA 요구사항 이름')
    expect(cells[8]).toContain('SCR-WITH-A-MUCH-LONGER-CODE')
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
        { goal: null, biz: null, ba: b2.id, cells: { PROGRAM: [p1.id] }, tests: [] },
      ],
    })
    open(`/trace-matrix?biz=${MG}&origin=${encodeURIComponent('신규')}`)
    await screen.findByRole('table', { name: '요구사항추적표' })

    fireEvent.click(screen.getByRole('button', { name: '엑셀 내보내기' }))

    await waitFor(() => expect(save).toHaveBeenCalledTimes(1))
    expect(post).toHaveBeenCalledWith('/api/projects/7/trace-matrix/export', {
      rows: [{ biz: h1.id, ba: b1.id }],
      gaps: { BIZ_WITHOUT_BA: [], UNDOCUMENTED: [s1.id, p1.id] },
      filter: { bizId: MG, systemId: null, origin: '신규' },
    })
    expect(save.mock.calls[0][0]).toBe('추적표.xlsx')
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
})

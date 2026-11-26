import { act, cleanup, render, screen, waitFor } from '@testing-library/react'
import { createRef, type RefObject } from 'react'
import { MemoryRouter, Route, Routes, useLocation, useNavigate } from 'react-router'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { api } from '../api/http'
import type { GridHandle, GridSpot } from '../grid/Grid'
import { useListSpot, useOpenDetail, type DetailTarget } from './openDetail'

const SPOT: GridSpot = { id: 41, key: 'status', top: 900, left: 40 }

/** A grid's handle as the list page holds it: where it is, and what it was told to go back to. */
function fakeGrid(spot: GridSpot | null) {
  const restored: GridSpot[] = []
  const handle: GridHandle = { insertRow: () => {}, focus: () => {}, goTo: () => {}, spot: () => spot, restore: (s) => restored.push(s) }
  return { handle, restored }
}

function Where() {
  const at = useLocation()
  return <p data-testid="where">{`${at.pathname}${at.search} ${JSON.stringify(at.state ?? null)}`}</p>
}

let open: (t: DetailTarget) => void
const drawn: DetailTarget[] = []

/** The 화면 list: SCREEN's template has a document, ENTITY's has none. */
function List({ grid, shown = true }: { grid: RefObject<GridHandle | null>; shown?: boolean }) {
  const keep = useListSpot(grid, shown)
  open = useOpenDetail({ projectId: 1, listType: 'SCREEN', listDocument: true, drawer: (t) => drawn.push(t), leaving: keep })
  return <p>화면 목록</p>
}

function Back() {
  const navigate = useNavigate()
  return <button type="button" onClick={() => navigate(-1)}>뒤로</button>
}

function setUp(grid: RefObject<GridHandle | null>, shown?: boolean) {
  return render(
    <MemoryRouter initialEntries={['/lists/SCREEN?biz=3']}>
      <Routes>
        <Route path="/lists/:type" element={<List grid={grid} shown={shown} />} />
        <Route path="/items/:id" element={<Back />} />
      </Routes>
      <Where />
    </MemoryRouter>,
  )
}

const target = (type: string, itemId: number, more: Partial<DetailTarget> = {}): DetailTarget => ({ type, itemId, tab: null, traceKey: 0, ...more })

describe('opening an item from a list', () => {
  afterEach(() => {
    cleanup()
    drawn.length = 0
    sessionStorage.clear()
    vi.restoreAllMocks()
  })

  it('an item whose type has a document opens on its own page, with what was asked of the drawer; others open the drawer', async () => {
    const get = vi.spyOn(api, 'get').mockImplementation(async (path: string) => {
      if (path.startsWith('/api/projects/1/templates/PROCESS?')) return { type: 'PROCESS', version: 1, statuses: [], fields: [], document: true }
      if (path.startsWith('/api/projects/1/templates/ENTITY?')) return { type: 'ENTITY', version: 1, statuses: [], fields: [], document: false }
      throw new Error(`not needed here: ${path}`)
    })
    const grid = createRef<GridHandle>() as RefObject<GridHandle | null>
    grid.current = fakeGrid(SPOT).handle
    setUp(grid)

    act(() => open(target('SCREEN', 5)))
    expect(screen.getByTestId('where').textContent).toBe('/items/5 {"tab":null,"traceKey":0}')
    expect(get).not.toHaveBeenCalled() // the list's own template says so
    act(() => screen.getByRole('button', { name: '뒤로' }).click())
    expect(screen.getByTestId('where').textContent).toBe('/lists/SCREEN?biz=3 null')

    // another type: its template says where
    act(() => open(target('ENTITY', 7, { tab: 'links', traceRoot: 5, traceKey: 3 })))
    await waitFor(() => expect(drawn).toEqual([target('ENTITY', 7, { tab: 'links', traceRoot: 5, traceKey: 3 })]))
    act(() => open(target('PROCESS', 9, { tab: 'links', traceRoot: 2, traceKey: 4 })))
    await waitFor(() => expect(screen.getByTestId('where').textContent).toBe('/items/9 {"tab":"links","traceRoot":2,"traceKey":4}'))
    expect(drawn).toHaveLength(1)
  })

  it('a comment stays in the list: 댓글 opens in the drawer even for an item whose type has a document', () => {
    const get = vi.spyOn(api, 'get').mockRejectedValue(new Error('no template is asked for a comment'))
    const grid = createRef<GridHandle>() as RefObject<GridHandle | null>
    grid.current = fakeGrid(SPOT).handle
    setUp(grid)

    // Shift+F2 on a cell, and a thread picked in the list's 댓글 panel
    const onCell = target('SCREEN', 5, { tab: 'comments', comment: { field: 'name', key: 1 } })
    act(() => open(onCell))
    const picked = target('SCREEN', 6, { tab: 'comments' })
    act(() => open(picked))
    // Shift+F2 in the drawer's 하위 항목, and a document type's item opened on 댓글 from the drawer
    const child = target('PROCESS', 9, { tab: 'comments', comment: { field: null, key: 2 } })
    act(() => open(child))
    expect(drawn).toEqual([onCell, picked, child])
    expect(screen.getByTestId('where').textContent).toBe('/lists/SCREEN?biz=3 null')
    expect(get).not.toHaveBeenCalled()

    // opening the item itself still goes to its page
    act(() => open(target('SCREEN', 5)))
    expect(screen.getByTestId('where').textContent).toBe('/items/5 {"tab":null,"traceKey":0}')
  })

  it('going back to the list returns to the row and scroll it was left at', () => {
    const grid = createRef<GridHandle>() as RefObject<GridHandle | null>
    const left = fakeGrid(SPOT)
    grid.current = left.handle
    const { unmount } = setUp(grid)
    act(() => open(target('SCREEN', 5)))
    unmount()

    // the list opened again for that history entry, as the browser's back does: once its rows show, they go back there
    const again = fakeGrid(null)
    grid.current = again.handle
    const back = render(
      <MemoryRouter initialEntries={[{ pathname: '/lists/SCREEN', search: '?biz=3', key: keyOf() }]}>
        <Routes><Route path="/lists/:type" element={<List grid={grid} shown={false} />} /></Routes>
      </MemoryRouter>,
    )
    expect(again.restored).toEqual([])
    back.rerender(
      <MemoryRouter initialEntries={[{ pathname: '/lists/SCREEN', search: '?biz=3', key: keyOf() }]}>
        <Routes><Route path="/lists/:type" element={<List grid={grid} />} /></Routes>
      </MemoryRouter>,
    )
    expect(again.restored).toEqual([SPOT])
  })
})

/** The history entry the first list was left from, as it was kept. */
function keyOf(): string {
  const kept = Object.keys(sessionStorage).find((k) => k.endsWith('|/lists/SCREEN?biz=3'))
  expect(kept).toBeDefined()
  return kept!.slice(kept!.indexOf(':') + 1, kept!.indexOf('|'))
}

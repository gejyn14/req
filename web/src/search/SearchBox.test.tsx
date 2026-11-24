import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter, Route, Routes, useLocation } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { api } from '../api/http'
import * as lookups from '../lookups'
import * as metaModule from '../meta'
import { SearchBox } from './SearchBox'

const ref = (id: number, type: string, code: string) => ({ id, type, code, name: `이름${id}`, origin: 'CURRENT', status: null, bizId: null })
const answer = {
  items: [
    { item: ref(1, 'SCREEN', 'TMP-SCR-0001'), parentCode: null, snippet: '통합 화면 조회' },
    { item: ref(2, 'SCREEN_IO', 'SIO-1'), parentCode: 'TMP-SCR-0001', snippet: 'SIO-1' },
  ],
  comments: [{ commentId: 9, threadId: 3, item: ref(1, 'SCREEN', 'TMP-SCR-0001'), parentCode: null, snippet: '확인 @[홍](user:5) 부탁 화면' }],
}

function Where() {
  const l = useLocation()
  return <p data-testid="where">{l.pathname}|{JSON.stringify(l.state)}</p>
}

function setup() {
  render(
    <MemoryRouter initialEntries={['/lists/SCREEN']}>
      <button type="button">앞선 곳</button>
      <SearchBox projectId={1} />
      <Routes><Route path="*" element={<Where />} /></Routes>
    </MemoryRouter>,
  )
  return screen.getByRole('combobox', { name: '검색' })
}

async function typeAndWait(box: HTMLElement, text: string) {
  fireEvent.change(box, { target: { value: text } })
  await screen.findAllByRole('option')
}

describe('SearchBox', () => {
  beforeEach(() => {
    vi.spyOn(metaModule, 'loadMeta').mockResolvedValue({
      itemTypes: [{ code: 'SCREEN', label: '화면' }, { code: 'SCREEN_IO', label: '화면 IO 항목' }],
    } as unknown as metaModule.Meta)
    vi.spyOn(lookups, 'loadUsers').mockResolvedValue([{ id: 5, login: 'u', displayName: '김현재', department: '', active: true }])
    vi.spyOn(lookups, 'loadSystems').mockResolvedValue([])
    vi.spyOn(api, 'get').mockResolvedValue(answer)
  })
  afterEach(() => {
    cleanup()
    vi.restoreAllMocks()
  })

  it('groups hits by type then 댓글, a child as PARENT › CODE, a comment through its mention chips', async () => {
    const box = setup()
    await typeAndWait(box, '화면')
    const groups = screen.getAllByRole('presentation').map((g) => g.textContent)
    expect(groups).toEqual(['화면', '화면 IO 항목', '댓글'])
    expect(screen.getByRole('option', { name: /TMP-SCR-0001 › SIO-1/ })).toBeTruthy()
    expect(screen.getByText('@김현재')).toBeTruthy() // the user's current name, not the one in the token
    expect(document.querySelector('mark')?.textContent).toBe('화면')
  })

  it('moves with the arrow keys and Enter opens /items/:id', async () => {
    const box = setup()
    await typeAndWait(box, '화면')
    fireEvent.keyDown(box, { key: 'ArrowDown' }) // on the second hit (SIO-1, id 2)
    fireEvent.keyDown(box, { key: 'Enter' })
    expect(screen.getByTestId('where').textContent).toBe('/items/2|null')
  })

  it('Shift+Enter and the 연결 보기 button open /items/:id/trace', async () => {
    const box = setup()
    await typeAndWait(box, '화면')
    fireEvent.keyDown(box, { key: 'Enter', shiftKey: true })
    expect(screen.getByTestId('where').textContent).toBe('/items/1/trace|null')
    await typeAndWait(box, '화면')
    fireEvent.click(screen.getByRole('button', { name: 'SIO-1 연결 보기' }))
    expect(screen.getByTestId('where').textContent).toBe('/items/2/trace|null')
  })

  it('a comment hit opens the item on its 댓글 tab', async () => {
    const box = setup()
    await typeAndWait(box, '화면')
    fireEvent.click(screen.getAllByRole('option').at(-1)!)
    expect(screen.getByTestId('where').textContent).toBe('/items/1|{"tab":"comments"}')
  })

  it('ignores keys while a Korean IME composition is open', async () => {
    const box = setup()
    await typeAndWait(box, '화면')
    fireEvent.keyDown(box, { key: 'Enter', isComposing: true })
    fireEvent.keyDown(box, { key: 'Escape', isComposing: true })
    expect(screen.getByTestId('where').textContent).toBe('/lists/SCREEN|null')
    expect(screen.queryAllByRole('option').length).toBeGreaterThan(0)
  })

  it('Enter and Shift+Enter do nothing while the next query is still on its way (the old hits are stale)', async () => {
    const box = setup()
    await typeAndWait(box, '화면')
    fireEvent.change(box, { target: { value: '화면조회' } }) // within the debounce
    fireEvent.keyDown(box, { key: 'Enter' })
    fireEvent.keyDown(box, { key: 'Enter', shiftKey: true })
    expect(screen.getByTestId('where').textContent).toBe('/lists/SCREEN|null')
    await waitFor(() => expect(api.get).toHaveBeenCalledTimes(2))
    await waitFor(() => fireEvent.keyDown(box, { key: 'Enter' }))
    await waitFor(() => expect(screen.getByTestId('where').textContent).toBe('/items/1|null'))
  })

  it('Enter with keyCode 229 (WebKit commits a Hangul composition so) does nothing', async () => {
    const box = setup()
    await typeAndWait(box, '화면')
    fireEvent.keyDown(box, { key: 'Enter', keyCode: 229 })
    expect(screen.getByTestId('where').textContent).toBe('/lists/SCREEN|null')
  })

  it('Esc closes the list and returns focus to where it was', async () => {
    const before = screen.queryByRole('button', { name: '앞선 곳' })
    expect(before).toBeNull()
    const box = setup()
    const other = screen.getByRole('button', { name: '앞선 곳' })
    other.focus()
    fireEvent.keyDown(window, { key: 'k', ctrlKey: true }) // keymap.search
    expect(document.activeElement).toBe(box)
    await typeAndWait(box, '화면')
    fireEvent.keyDown(box, { key: 'Escape' })
    expect(screen.queryAllByRole('option')).toHaveLength(0)
    expect(document.activeElement).toBe(other)
  })

  it('asks nothing for a blank box', async () => {
    const box = setup()
    fireEvent.change(box, { target: { value: '  ' } })
    await new Promise((r) => setTimeout(r, 300))
    expect(api.get).not.toHaveBeenCalled()
    await waitFor(() => expect(screen.queryAllByRole('option')).toHaveLength(0))
  })
})

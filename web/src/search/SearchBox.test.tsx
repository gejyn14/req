import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter, Route, Routes, useLocation } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { api } from '../api/http'
import { homeApi, type Marks } from '../home/api'
import * as lookups from '../lookups'
import * as metaModule from '../meta'
import { keyLabel, keymap } from '../keymap'
import { SearchBox } from './SearchBox'

const ref = (id: number, type: string, code: string) => ({ id, type, code, name: `이름${id}`, origin: 'CURRENT', status: null, bizId: null })
const answer = {
  items: [
    { item: ref(1, 'SCREEN', 'TMP-SCR-0001'), parentCode: null, snippet: '통합 화면 조회' },
    { item: ref(2, 'SCREEN_IO', 'SIO-1'), parentCode: 'TMP-SCR-0001', snippet: 'SIO-1' },
  ],
  comments: [{ commentId: 9, threadId: 3, item: ref(1, 'SCREEN', 'TMP-SCR-0001'), parentCode: null, snippet: '확인 @[홍](user:5) 부탁 화면' }],
}

/** What the search answers as its 문서 part. */
let docAnswer: unknown[] = []
const searches = () => vi.mocked(api.get).mock.calls.filter(([path]) => path.includes('/search?'))

function Where() {
  const l = useLocation()
  return <p data-testid="where">{l.pathname}|{JSON.stringify(l.state)}</p>
}

function setup() {
  render(
    <MemoryRouter initialEntries={['/lists/SCREEN']}>
      <button type="button">앞선 곳</button>
      <SearchBox projectId={1} />
      <main id="main" tabIndex={-1}><Routes><Route path="*" element={<Where />} /></Routes></main>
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
    docAnswer = []
    vi.spyOn(api, 'get').mockImplementation(async () => ({ ...answer, documents: docAnswer }) as never)
    vi.spyOn(homeApi, 'marks').mockResolvedValue({ pinned: [], recent: [] })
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

  it('a 요구사항 the 20 hits leave out still comes first, as the server puts it; the box names its shortcut', async () => {
    vi.mocked(metaModule.loadMeta).mockResolvedValue({
      itemTypes: [{ code: 'BIZ_REQ', label: '현업 요구사항' }, { code: 'SCREEN', label: '화면' }, { code: 'SCREEN_IO', label: '화면 IO 항목' }],
    } as unknown as metaModule.Meta)
    const req = { item: ref(7, 'BIZ_REQ', 'REQ-H-0001'), parentCode: null, snippet: '정산 내역 조회' }
    vi.mocked(api.get).mockImplementation(async () => ({ ...answer, items: [req, ...answer.items], documents: [] }) as never)
    const box = setup()
    expect(box.getAttribute('placeholder')).toContain(keyLabel(keymap.search as string))
    await typeAndWait(box, '정산 내역')
    await waitFor(() => expect(screen.getAllByRole('presentation').map((g) => g.textContent)).toEqual(['현업 요구사항', '화면', '화면 IO 항목', '댓글']))
  })

  it('a typed query asks the server once: its 요구사항 first, the rest and the documents in one answer', async () => {
    const box = setup()
    await typeAndWait(box, '화면')
    const asked = vi.mocked(api.get).mock.calls.map(([path]) => path).filter((path) => path.includes('search'))
    expect(asked).toHaveLength(1)
    expect(asked[0]).toContain('documents=true')
    expect(asked[0]).toContain(`lead=${encodeURIComponent('BIZ_REQ,BA_REQ,IT_REQ')}&first=5`)
  })

  it('moves with the arrow keys and Enter opens /items/:id', async () => {
    const box = setup()
    await typeAndWait(box, '화면')
    fireEvent.keyDown(box, { key: 'ArrowDown' }) // on the second hit (SIO-1, id 2)
    fireEvent.keyDown(box, { key: 'Enter' })
    expect(screen.getByTestId('where').textContent).toBe('/items/2|{"from":"search"}')
  })

  it('puts the focus on the page it opens, so the next Tab is in the item and not back in the top bar', async () => {
    const box = setup()
    box.focus()
    await typeAndWait(box, '화면')
    fireEvent.keyDown(box, { key: 'Enter' })
    expect(document.activeElement).toBe(screen.getByRole('main'))
  })

  it('Shift+Enter and the 연결 보기 button open /items/:id/trace', async () => {
    const box = setup()
    await typeAndWait(box, '화면')
    fireEvent.keyDown(box, { key: 'Enter', shiftKey: true })
    expect(screen.getByTestId('where').textContent).toBe('/items/1/trace|{"from":"search"}')
    await typeAndWait(box, '화면')
    fireEvent.click(screen.getByRole('button', { name: 'SIO-1 연결 보기' }))
    expect(screen.getByTestId('where').textContent).toBe('/items/2/trace|{"from":"search"}')
  })

  it('a comment hit opens the item on its 댓글 tab', async () => {
    const box = setup()
    await typeAndWait(box, '화면')
    fireEvent.click(screen.getAllByRole('option').at(-1)!)
    expect(screen.getByTestId('where').textContent).toBe('/items/1|{"tab":"comments","from":"search"}')
  })

  it('a document hit, under 문서 after the comments, opens the item on its 문서 tab', async () => {
    docAnswer = [{ item: ref(7, 'SCREEN', 'SCR-7'), parentCode: null, snippet: '로그인 화면의 오류 문구' }]
    const box = setup()
    fireEvent.change(box, { target: { value: '화면' } })
    await waitFor(() => expect(screen.getAllByRole('presentation').map((g) => g.textContent)).toEqual(['화면', '화면 IO 항목', '댓글', '문서']))
    fireEvent.click(screen.getByRole('option', { name: /SCR-7/ }))
    expect(screen.getByTestId('where').textContent).toBe('/items/7|{"tab":"document","from":"search"}')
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
    await waitFor(() => expect(searches()).toHaveLength(2))
    await waitFor(() => fireEvent.keyDown(box, { key: 'Enter' }))
    await waitFor(() => expect(screen.getByTestId('where').textContent).toBe('/items/1|{"from":"search"}'))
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

  it('Mod+K on a blank box lists the pinned items first, then the recent ones, and Enter opens one', async () => {
    const mark = (id: number, code: string, name: string) => ({ item: { id, type: 'SCREEN', code, name }, status: '작성중', at: '2026-11-25T01:00:00Z' })
    const marks: Marks = { pinned: [mark(4, 'SCR-4', '고정한 화면')], recent: [mark(5, 'SCR-5', '방금 본 화면'), mark(6, 'SCR-6', '어제 본 화면')] }
    vi.mocked(homeApi.marks).mockResolvedValue(marks)
    const box = setup()
    fireEvent.keyDown(window, { key: 'k', ctrlKey: true })
    expect(document.activeElement).toBe(box)
    const options = await screen.findAllByRole('option')
    expect(homeApi.marks).toHaveBeenCalledWith(1)
    expect(screen.getAllByRole('presentation').map((g) => g.textContent)).toEqual(['고정', '최근 본 항목'])
    expect(options.map((o) => o.textContent)).toEqual([
      expect.stringContaining('SCR-4'), expect.stringContaining('SCR-5'), expect.stringContaining('SCR-6'),
    ])
    expect(api.get).not.toHaveBeenCalled()
    fireEvent.keyDown(box, { key: 'ArrowDown' })
    fireEvent.keyDown(box, { key: 'Enter' })
    expect(screen.getByTestId('where').textContent).toBe('/items/5|{"from":"search"}')
  })

  it('a blank box with nothing pinned or seen says so', async () => {
    const box = setup()
    box.focus()
    expect(await screen.findByText('고정하거나 최근 본 항목이 없습니다')).toBeTruthy()
    expect(screen.queryAllByRole('option')).toHaveLength(0)
  })
})

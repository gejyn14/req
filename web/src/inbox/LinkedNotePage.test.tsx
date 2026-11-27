import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { MemoryRouter, Route, Routes, useLocation } from 'react-router'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { api, ApiError } from '../api/http'
import type { LinkedNote } from '../api/types'
import { LinkedNotePage } from './LinkedNotePage'

const NOTE: LinkedNote = {
  id: 41, summary: '관리자님이 연결 894건을 바꿨습니다', at: '2026-11-25T01:00:00Z', read: true, more: 891,
  groups: [
    {
      item: { id: 7, type: 'PROGRAM', code: 'PGM-7', name: '주문 등록' },
      lines: [
        { what: '사용 추가', code: 'TBL-2', other: { id: 2, type: 'TABLE', code: 'TBL-2', name: '고객' } },
        { what: '관련 요구사항 삭제', code: 'REQ-B-9', other: null },
      ],
    },
    { item: { id: 3, type: 'TABLE', code: 'TBL-3', name: '주문' }, lines: [{ what: 'C0 관련 요구사항 추가', code: 'REQ-B-1', other: { id: 1, type: 'BA_REQ', code: 'REQ-B-1', name: '한도' } }] },
  ],
}

function Where() {
  const l = useLocation()
  return <p data-testid="at">{l.pathname}</p>
}

function mount(answer: Promise<unknown>) {
  const get = vi.spyOn(api, 'get').mockReturnValue(answer as Promise<never>)
  render(
    <MemoryRouter initialEntries={['/notes/41']}>
      <Routes>
        <Route path="/notes/:id" element={<LinkedNotePage />} />
        <Route path="*" element={<Where />} />
      </Routes>
    </MemoryRouter>,
  )
  return get
}

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

describe('LinkedNotePage', () => {
  it('lists the links a note holds by the item each landed on, each end opening its item, then how many more', async () => {
    const get = mount(Promise.resolve(NOTE))
    expect(await screen.findByRole('heading', { level: 2, name: NOTE.summary })).toBeTruthy()
    expect(get).toHaveBeenCalledWith('/api/notifications/41/links')
    const groups = screen.getAllByRole('heading', { level: 3 }).map((h) => h.textContent)
    expect(groups).toEqual(['PGM-7 주문 등록', 'TBL-3 주문'])
    const first = screen.getAllByRole('list')[0]
    expect(within(first).getAllByRole('listitem').map((li) => li.textContent)).toEqual(['사용 추가: TBL-2 고객', '관련 요구사항 삭제: REQ-B-9 (삭제됨)'])
    expect(screen.getByText('외 891건은 각 항목의 변경 이력에 있습니다.')).toBeTruthy()

    fireEvent.click(within(first).getByRole('link', { name: 'TBL-2' }))
    expect(screen.getByTestId('at').textContent).toBe('/items/2')
  })

  it('opens the item a group names', async () => {
    mount(Promise.resolve(NOTE))
    fireEvent.click(await screen.findByRole('link', { name: 'TBL-3' }))
    expect(screen.getByTestId('at').textContent).toBe('/items/3')
  })

  it('says so when the note is not there', async () => {
    mount(Promise.reject(new ApiError(404, 'NOT_FOUND', '알림을 찾을 수 없습니다.')))
    expect((await screen.findByRole('alert')).textContent).toBe('알림을 찾을 수 없습니다.')
  })
})

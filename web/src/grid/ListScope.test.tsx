import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { MemoryRouter, useLocation } from 'react-router'
import { afterEach, describe, expect, it } from 'vitest'
import { ScopeButtons, useListScope } from './ListScope'

const NAMES = { biz: (id: number | null) => (id === null ? '업무 없음' : `업무${id}`), system: (id: number) => `시스템${id}`, gap: '필수 칸 빈 항목' }

function Bar() {
  const [scope, setScope] = useListScope()
  const at = useLocation()
  return (
    <>
      <ScopeButtons scope={scope} onScope={setScope} names={NAMES} />
      <button type="button" aria-pressed={scope.mine} onClick={() => setScope({ mine: !scope.mine })}>내 요청</button>
      <p data-testid="at">{at.pathname + at.search}</p>
    </>
  )
}

const at = () => decodeURIComponent(screen.getByTestId('at').textContent ?? '')

describe('ScopeButtons', () => {
  afterEach(cleanup)

  it('내 요청 toggles in the address, keeping a status a link set', () => {
    render(<MemoryRouter initialEntries={['/lists/BIZ_REQ?status=반려']}><Bar /></MemoryRouter>)
    const mine = screen.getByRole('button', { name: '내 요청' })
    expect(mine.getAttribute('aria-pressed')).toBe('false')
    fireEvent.click(mine)
    expect(at()).toBe('/lists/BIZ_REQ?status=반려&mine=1')
    expect(mine.getAttribute('aria-pressed')).toBe('true')
    fireEvent.click(mine)
    expect(at()).toBe('/lists/BIZ_REQ?status=반려')
  })

  it('two chips taken off before the list draws the first are both off', () => {
    render(<MemoryRouter initialEntries={['/lists/BIZ_REQ?mine=1&status=반려']}><Bar /></MemoryRouter>)
    act(() => {
      fireEvent.click(screen.getByRole('button', { name: '상태 반려 조건 지우기' }))
      fireEvent.click(screen.getByRole('button', { name: '내 요청' }))
    })
    expect(at()).toBe('/lists/BIZ_REQ')
  })

  it("a link's status shows while it holds, and a click takes it off", () => {
    render(<MemoryRouter initialEntries={['/lists/BIZ_REQ?mine=1&status=반려']}><Bar /></MemoryRouter>)
    expect(screen.getByRole('button', { name: '내 요청' }).getAttribute('aria-pressed')).toBe('true')
    fireEvent.click(screen.getByRole('button', { name: '상태 반려 조건 지우기' }))
    expect(at()).toBe('/lists/BIZ_REQ?mine=1')
    expect(screen.queryByRole('button', { name: /상태 반려/ })).toBeNull()
  })

  it("a 현황 count's 업무, 현행 시스템 and 누락 kind each show, and a click takes that one off", () => {
    render(<MemoryRouter initialEntries={['/lists/SCREEN?biz=3&biz=none&system=7&gap=UNDOCUMENTED']}><Bar /></MemoryRouter>)
    expect(screen.getByRole('button', { name: '업무 업무3, 업무 없음 조건 지우기' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '현행 시스템 시스템7 조건 지우기' }))
    expect(at()).toBe('/lists/SCREEN?biz=3&biz=none&gap=UNDOCUMENTED')
    fireEvent.click(screen.getByRole('button', { name: '필수 칸 빈 항목 조건 지우기' }))
    expect(at()).toBe('/lists/SCREEN?biz=3&biz=none')
    fireEvent.click(screen.getByRole('button', { name: '업무 업무3, 업무 없음 조건 지우기' }))
    expect(at()).toBe('/lists/SCREEN')
  })

  it("a 현황 문서화 count's 구분 shows, and a click takes it off", () => {
    render(<MemoryRouter initialEntries={['/lists/SCREEN?biz=3&origin=변경']}><Bar /></MemoryRouter>)
    fireEvent.click(screen.getByRole('button', { name: '구분 변경 조건 지우기' }))
    expect(at()).toBe('/lists/SCREEN?biz=3')
  })

  it('every 업무 shows as 전체', () => {
    render(<MemoryRouter initialEntries={['/lists/SCREEN?biz=all']}><Bar /></MemoryRouter>)
    expect(screen.getByRole('button', { name: '업무 전체 조건 지우기' })).toBeTruthy()
  })
})

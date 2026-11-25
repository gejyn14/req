import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { MemoryRouter, useLocation } from 'react-router'
import { afterEach, describe, expect, it } from 'vitest'
import { ScopeButtons, useListScope } from './ListScope'

function Bar() {
  const [scope, setScope] = useListScope()
  const at = useLocation()
  return (
    <>
      <ScopeButtons scope={scope} onScope={setScope} />
      <p data-testid="at">{at.pathname + at.search}</p>
    </>
  )
}

const at = () => decodeURIComponent(screen.getByTestId('at').textContent ?? '')

describe('ScopeButtons', () => {
  afterEach(cleanup)

  it('내 것만 toggles in the address, keeping a status a link set', () => {
    render(<MemoryRouter initialEntries={['/lists/BIZ_REQ?status=반려']}><Bar /></MemoryRouter>)
    const mine = screen.getByRole('button', { name: '내 것만' })
    expect(mine.getAttribute('aria-pressed')).toBe('false')
    fireEvent.click(mine)
    expect(at()).toBe('/lists/BIZ_REQ?status=반려&mine=1')
    expect(mine.getAttribute('aria-pressed')).toBe('true')
    fireEvent.click(mine)
    expect(at()).toBe('/lists/BIZ_REQ?status=반려')
  })

  it("a link's status shows while it holds, and a click takes it off", () => {
    render(<MemoryRouter initialEntries={['/lists/BIZ_REQ?mine=1&status=반려']}><Bar /></MemoryRouter>)
    expect(screen.getByRole('button', { name: '내 것만' }).getAttribute('aria-pressed')).toBe('true')
    fireEvent.click(screen.getByRole('button', { name: '상태 반려 조건 지우기' }))
    expect(at()).toBe('/lists/BIZ_REQ?mine=1')
    expect(screen.queryByRole('button', { name: /상태 반려/ })).toBeNull()
  })
})

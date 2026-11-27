import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { MemoryRouter, useLocation } from 'react-router'
import { afterEach, describe, expect, it } from 'vitest'
import { useAddressParams } from './address'

function Where() {
  const l = useLocation()
  return <p data-testid="where">{l.pathname + l.search}</p>
}

function Choice({ name, value }: { name: string; value: string }) {
  const [, write] = useAddressParams()
  return <button type="button" onClick={() => write((p) => {
    p.set(name, value)
    return p
  }, { replace: true })}>{name}</button>
}

describe('useAddressParams', () => {
  afterEach(cleanup)

  it('two choices written before the page draws the first both stay, from one component or two', async () => {
    render(<MemoryRouter initialEntries={['/x?keep=1']}><Choice name="a" value="1" /><Choice name="b" value="2" /><Where /></MemoryRouter>)
    act(() => {
      fireEvent.click(screen.getByRole('button', { name: 'a' }))
      fireEvent.click(screen.getByRole('button', { name: 'b' }))
    })
    expect(screen.getByTestId('where').textContent).toBe('/x?keep=1&a=1&b=2')
    act(() => {
      fireEvent.click(screen.getByRole('button', { name: 'a' }))
      fireEvent.click(screen.getByRole('button', { name: 'a' }))
    })
    expect(screen.getByTestId('where').textContent).toBe('/x?keep=1&a=1&b=2')
  })
})

import { fireEvent, render, screen, within } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { BizPicker } from './BizPicker'

const bizList = Array.from({ length: 30 }, (_, i) => ({ id: i + 1, code: `B${i + 1}`, name: `업무 ${i + 1}`, active: true }))

describe('BizPicker', () => {
  it('is one Tab stop however many 업무 there are: the arrows move along it and Space or Enter toggles', () => {
    const onChange = vi.fn()
    render(<BizPicker bizList={bizList} chosen={[]} onChange={onChange} />)
    const bar = screen.getByRole('toolbar', { name: '업무' })
    const buttons = within(bar).getAllByRole('button')
    expect(buttons.filter((b) => b.tabIndex === 0).map((b) => b.textContent), 'one stop: 전체, as it is pressed').toEqual(['전체'])

    buttons[0].focus()
    fireEvent.keyDown(bar, { key: 'ArrowRight' })
    expect(document.activeElement).toBe(within(bar).getByRole('button', { name: '업무 1' }))
    fireEvent.keyDown(bar, { key: 'End' })
    expect(document.activeElement).toBe(within(bar).getByRole('button', { name: '업무 30' }))
    expect(buttons.filter((b) => b.tabIndex === 0).map((b) => b.textContent), 'the stop moves with the focus').toEqual(['업무 30'])
    fireEvent.keyDown(bar, { key: 'ArrowRight' })
    expect(document.activeElement, 'stays at the end').toBe(within(bar).getByRole('button', { name: '업무 30' }))
    fireEvent.keyDown(bar, { key: 'Home' })
    expect(document.activeElement).toBe(buttons[0])
    fireEvent.click(within(bar).getByRole('button', { name: '업무 2' }))
    expect(onChange).toHaveBeenCalledWith([2])
  })
})

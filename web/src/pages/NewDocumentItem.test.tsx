import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { NewDocumentItem } from './NewDocumentItem'

describe('NewDocumentItem', () => {
  afterEach(cleanup)

  it('makes one named item on Enter or the button, and nothing without a name', () => {
    const onCreate = vi.fn()
    render(<NewDocumentItem label="프로세스명세서" onCreate={onCreate} />)
    const name = screen.getByRole('textbox', { name: '새 프로세스명세서 이름' })
    const button = screen.getByRole('button', { name: '새 프로세스명세서' })

    fireEvent.click(button)
    fireEvent.change(name, { target: { value: '   ' } })
    fireEvent.submit(name)
    expect(onCreate).not.toHaveBeenCalled()

    fireEvent.change(name, { target: { value: ' 주문 접수 처리 ' } })
    fireEvent.submit(name)
    expect(onCreate).toHaveBeenCalledWith('주문 접수 처리')
    expect((name as HTMLInputElement).value).toBe('')

    fireEvent.change(name, { target: { value: '주문 취소 처리' } })
    fireEvent.click(button)
    expect(onCreate).toHaveBeenLastCalledWith('주문 취소 처리')
    expect(onCreate).toHaveBeenCalledTimes(2)
  })
})

import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { FileStep } from './FileStep'

const xlsx = (name: string) => new File(['x'], name, { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' })

describe('엑셀 가져오기 파일', () => {
  afterEach(cleanup)

  it('uploads a file as soon as it is chosen, with no button far away to press', () => {
    const onUpload = vi.fn()
    render(<FileStep busy={false} onUpload={onUpload} />)
    expect(screen.queryByRole('button', { name: '올리기' })).toBeNull()
    expect(screen.getByRole('button', { name: '파일 선택' })).toBeTruthy()
    const file = xlsx('요구사항.xlsx')
    fireEvent.change(screen.getByLabelText('엑셀 파일'), { target: { files: [file] } })
    expect(onUpload).toHaveBeenCalledWith(file)
  })

  it('takes a dropped file the same way; another kind of file says what to pick', () => {
    const onUpload = vi.fn()
    const { container } = render(<FileStep busy={false} onUpload={onUpload} />)
    const step = container.querySelector('.istep')!
    fireEvent.drop(step, { dataTransfer: { files: [new File(['x'], '메모.txt')], items: [], types: ['Files'] } })
    expect(onUpload).not.toHaveBeenCalled()
    expect(screen.getByRole('alert').textContent).toBe('메모.txt는 엑셀 통합 문서(.xlsx)가 아닙니다. .xlsx 파일을 고르세요.')
    const file = xlsx('목록.xlsx')
    fireEvent.drop(step, { dataTransfer: { files: [file], items: [], types: ['Files'] } })
    expect(onUpload).toHaveBeenCalledWith(file)
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('while one goes up, says so and takes no other', () => {
    const onUpload = vi.fn()
    render(<FileStep busy onUpload={onUpload} />)
    expect(screen.getByRole('status').textContent).toBe('올리는 중…')
    fireEvent.change(screen.getByLabelText('엑셀 파일'), { target: { files: [xlsx('a.xlsx')] } })
    expect(onUpload).not.toHaveBeenCalled()
  })
})

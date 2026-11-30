import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ColumnEditor } from './ColumnEditor'
import type { ColumnDef } from './columns'

const KIND: ColumnDef = { key: 'fields.kind', label: '구분', kind: 'field', fieldType: 'SELECT', choices: ['조회', '등록'], readOnly: false, required: false, width: 100, bizId: 3 }

describe('ColumnEditor', () => {
  afterEach(cleanup)

  it('renames in place, adds and removes choices, and changes the type only where every value stays', async () => {
    const edit = { rename: vi.fn(async () => null), setChoices: vi.fn(async () => null), setType: vi.fn(async () => null) }
    render(<ColumnEditor col={KIND} edit={edit} />)

    const name = screen.getByRole('textbox', { name: '열 이름' })
    fireEvent.change(name, { target: { value: '기능 구분' } })
    fireEvent.keyDown(name, { key: 'Enter' })
    expect(edit.rename).toHaveBeenCalledWith('기능 구분')

    const add = screen.getByRole('textbox', { name: '선택지 추가' })
    await waitFor(() => expect((add as HTMLInputElement).disabled).toBe(false))
    fireEvent.change(add, { target: { value: '삭제' } })
    fireEvent.keyDown(add, { key: 'Enter' })
    expect(edit.setChoices).toHaveBeenLastCalledWith(['조회', '등록', '삭제'])
    await waitFor(() => expect((screen.getByRole('button', { name: '조회 빼기' }) as HTMLButtonElement).disabled).toBe(false))
    fireEvent.click(screen.getByRole('button', { name: '조회 빼기' }))
    expect(edit.setChoices).toHaveBeenLastCalledWith(['등록'])

    const type = screen.getByRole('combobox', { name: '형식' })
    await waitFor(() => expect((type as HTMLSelectElement).disabled).toBe(false))
    fireEvent.change(type, { target: { value: 'NUMBER' } })
    expect(edit.setType).not.toHaveBeenCalled()
    expect(screen.getByRole('status').textContent).toBe('짧은 글은 긴 글로, 선택은 다중 선택으로만 바꿀 수 있습니다.')
    fireEvent.change(type, { target: { value: 'MULTI_SELECT' } })
    expect(edit.setType).toHaveBeenCalledWith('MULTI_SELECT')
  })
})

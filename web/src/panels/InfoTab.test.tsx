import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import type { ItemDto, Role, SessionUser } from '../api/types'
import type { ColumnDef } from '../grid/columns'
import { GRID_COLS, gridContext, gridItem } from '../grid/testing'
import type { CellEdit } from '../sync/ListStore'
import { InfoTab } from './InfoTab'

const COLS: ColumnDef[] = [
  ...GRID_COLS,
  { key: 'fields.content', label: '요구사항 내용', kind: 'field', fieldType: 'LONG_TEXT', readOnly: false, required: false, width: 100 },
]

const user = (id: number, role: Role): SessionUser =>
  ({ id, login: 'u', displayName: '사용자', role, roleLabel: role, bizIds: [3], mustChangePassword: false })

/** A 현업 요구사항 in 업무 3 that user 8 wrote. */
const REQ: ItemDto = gridItem(5, {
  type: 'BIZ_REQ', bizId: 3, createdBy: 8, name: '증거금 요구', status: '작성중', fields: { content: '첫 줄\n둘째 줄', functions: ['조회'] },
})

function setup(me: SessionUser | null, item: ItemDto = REQ) {
  const edits: CellEdit[] = []
  render(<InfoTab item={item} columns={COLS} ctx={gridContext()} pending={new Map()} rejected={new Map()} me={me} onEdit={(e) => edits.push(e)} />)
  return { form: screen.getByRole('form', { name: '정보' }), edits }
}

/** The labels of the controls that take a change: inputs and text areas not read-only, selects, checkboxes (by their group). */
function changeable(form: HTMLElement): string[] {
  return [...form.querySelectorAll<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>('input, textarea, select')]
    .filter((el) => el instanceof HTMLSelectElement || !el.readOnly)
    .map((el) => el.getAttribute('aria-label') ?? el.closest('fieldset')?.getAttribute('aria-label') ?? '?')
}

describe('InfoTab', () => {
  afterEach(cleanup)

  it('a VIEWER reads every value and can change none', () => {
    const { form } = setup(user(20, 'VIEWER'))
    expect(changeable(form)).toEqual([])
    expect(screen.getByLabelText<HTMLInputElement>('화면명').value).toBe('증거금 요구')
    expect(screen.getByLabelText<HTMLInputElement>('상태').value).toBe('작성중')
    expect(screen.getByLabelText<HTMLInputElement>('기능 구분').value).toBe('조회')
    expect(screen.getByLabelText<HTMLTextAreaElement>('요구사항 내용').value).toBe('첫 줄\n둘째 줄')
  })

  it('a BA changes only the triage cells of a 현업 요구사항 someone else wrote', () => {
    const { form } = setup(user(3, 'BA'))
    expect(changeable(form)).toEqual(['업무', '현행 시스템', '담당자', '상태'])
    expect(screen.getByLabelText<HTMLInputElement>('화면명').value).toBe('증거금 요구')
  })

  it('the 현업 who wrote it changes every cell but the computed ones, and a change is sent', () => {
    const { form, edits } = setup(user(8, 'BUSINESS'))
    expect(changeable(form)).toEqual(['화면ID', '화면명', '업무', '현행 시스템', '담당자', '상태', '메뉴 경로', '기능 구분', '기능 구분', '요구사항 내용'])
    const name = screen.getByLabelText('화면명')
    fireEvent.change(name, { target: { value: '고친 요구' } })
    fireEvent.blur(name)
    expect(edits).toEqual([{ itemId: 5, field: 'name', value: '고친 요구', local: '고친 요구' }])
  })

  it('signed out (or not yet known), nothing can be changed', () => {
    const { form } = setup(null)
    expect(changeable(form)).toEqual([])
  })
})

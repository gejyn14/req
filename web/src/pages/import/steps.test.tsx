import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { platform } from '../../platform'
import type { ImportRequest, ImportResult } from './api'
import { ResultStep } from './ResultStep'
import { SheetStep } from './SheetStep'

const REQUEST: ImportRequest = {
  sheet: 0, headerRow: 1, dataStartRow: 2, type: 'SCREEN', mapping: [], matchOnCode: true, createMissing: true, defaults: {},
  skipIfContains: null, preset: null,
}

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

describe('SheetStep', () => {
  it('the data start follows the header row down, and back up', () => {
    const onChange = vi.fn()
    const sheets = [{ index: 0, name: '목록', rowCount: 5, colCount: 2, sample: [['제목'], ['화면ID', '화면명'], ['S1', '가']] }]
    const { rerender } = render(<SheetStep sheets={sheets} request={REQUEST} onChange={onChange} onBack={() => {}} onNext={() => {}} />)
    fireEvent.change(screen.getByRole('spinbutton', { name: '머리글 행' }), { target: { value: '2' } })
    expect(onChange).toHaveBeenLastCalledWith({ ...REQUEST, headerRow: 2, dataStartRow: 3 })
    rerender(<SheetStep sheets={sheets} request={{ ...REQUEST, headerRow: 2, dataStartRow: 5 }} onChange={onChange} onBack={() => {}} onNext={() => {}} />)
    fireEvent.change(screen.getByRole('spinbutton', { name: '머리글 행' }), { target: { value: '1' } })
    expect(onChange).toHaveBeenLastCalledWith({ ...REQUEST, headerRow: 1, dataStartRow: 2 })
  })
})

describe('ResultStep', () => {
  const result = (errorFile: string | null): ImportResult => ({
    summary: { create: 1, update: 0, skip: 0, error: 1 }, batchId: 'b', errorFile,
    errors: [{ sheet: 0, rowNum: 4, action: 'ERROR', code: 'S2', changes: {}, errors: [{ target: 'name', code: 'NAME_REQUIRED', message: '이름이 비어 있습니다.' }], note: null }],
  })
  const show = (r: ImportResult) => render(
    <MemoryRouter>
      <ResultStep result={r} fileName="회계 화면.xlsx" typeCode="SCREEN" typeLabel="화면" labels={new Map([['name', '화면명']])}
        place={(row) => `${row.rowNum}행`} onAgain={() => {}} />
    </MemoryRouter>,
  )

  it('오류 행만 엑셀로 받기 downloads the rows left out, with why', () => {
    const download = vi.spyOn(platform, 'download').mockImplementation(() => {})
    show(result('f1'))
    fireEvent.click(screen.getByRole('button', { name: '오류 행만 엑셀로 받기' }))
    expect(download).toHaveBeenCalledWith('/api/imports/f1/file', '회계 화면 오류 행.xlsx')
  })

  it('without rows left out there is nothing to download', () => {
    show({ ...result(null), errors: [], summary: { create: 1, update: 0, skip: 0, error: 0 } })
    expect(screen.queryByRole('button', { name: '오류 행만 엑셀로 받기' })).toBeNull()
  })
})

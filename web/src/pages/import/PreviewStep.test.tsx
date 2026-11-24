import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ImportPreview, PreviewRow } from './api'
import { PreviewStep } from './PreviewStep'

const sheets = [{ index: 0, name: '화면목록', rowCount: 5001, colCount: 2, sample: [] }]

function rows(n: number): PreviewRow[] {
  return Array.from({ length: n }, (_, i): PreviewRow => {
    const rowNum = i + 2
    if (i === n - 1) {
      return { sheet: 0, rowNum, action: 'ERROR', code: 'BAD', changes: {}, note: null,
        errors: [{ target: 'fields.screen_type', code: 'INVALID_CHOICE', message: '선택지에 없는 값입니다: 검색' }] }
    }
    if (i % 1000 === 7) return { sheet: 0, rowNum, action: 'SKIP', code: `S${i}`, changes: {}, errors: [], note: "'예시' 포함" }
    return { sheet: 0, rowNum, action: 'CREATE', code: `C${i}`, changes: { name: [null, `화면 ${i}`] }, errors: [], note: null }
  })
}

describe('PreviewStep', () => {
  afterEach(() => {
    cleanup()
    vi.restoreAllMocks()
  })

  it('draws only the rows in view of thousands, error rows first, and filters by action', () => {
    vi.spyOn(Element.prototype, 'clientHeight', 'get').mockImplementation(function (this: Element) {
      return this.classList.contains('ipreview') ? 400 : 0
    })
    const all = rows(5000)
    const preview: ImportPreview = { rows: all, summary: { create: 4994, update: 0, skip: 5, error: 1 } }
    const onCommit = vi.fn()
    render(<PreviewStep preview={preview} sheets={sheets} multiSheet={false} labels={new Map([['name', '화면명'],
      ['fields.screen_type', '화면유형']])} busy={false} onBack={() => {}} onCommit={onCommit} />)

    const table = screen.getByRole('table', { name: '미리보기' })
    const drawn = [...table.querySelectorAll('tbody tr')].filter((r) => r.textContent)
    expect(drawn.length).toBeGreaterThan(0)
    expect(drawn.length).toBeLessThan(100)
    expect(drawn[0].textContent).toContain('오류')
    expect(drawn[0].textContent).toContain('화면유형: 선택지에 없는 값입니다: 검색')
    expect(drawn[1].textContent).toContain('화면명: 화면 0')
    expect(screen.getByText('추가 4,994')).toBeTruthy()

    fireEvent.click(screen.getByRole('radio', { name: /건너뜀/ }))
    const skipped = [...table.querySelectorAll('tbody tr')].filter((r) => r.textContent)
    expect(skipped).toHaveLength(5)
    expect(within(skipped[0] as HTMLElement).getByText("'예시' 포함")).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: '반영' }))
    expect(onCommit).toHaveBeenCalledTimes(1)
  })

  it('has nothing to apply when every row is skipped or an error', () => {
    const preview: ImportPreview = { rows: rows(3).filter((r) => r.action !== 'CREATE'), summary: { create: 0, update: 0, skip: 0, error: 1 } }
    render(<PreviewStep preview={preview} sheets={sheets} multiSheet={false} labels={new Map()} busy={false} onBack={() => {}}
      onCommit={() => {}} />)
    expect((screen.getByRole('button', { name: '반영' }) as HTMLButtonElement).disabled).toBe(true)
  })
})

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
    const preview: ImportPreview = { rows: all, summary: { create: 4994, update: 0, skip: 5, error: 1 }, notListed: 0 }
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
    const preview: ImportPreview = { rows: rows(3).filter((r) => r.action !== 'CREATE'), summary: { create: 0, update: 0, skip: 0, error: 1 },
      notListed: 0 }
    render(<PreviewStep preview={preview} sheets={sheets} multiSheet={false} labels={new Map()} busy={false} onBack={() => {}}
      onCommit={() => {}} />)
    expect((screen.getByRole('button', { name: '반영' }) as HTMLButtonElement).disabled).toBe(true)
  })

  it('shows the rows a 화면설명 import read past as one line, under 전체 and 건너뜀', () => {
    vi.spyOn(Element.prototype, 'clientHeight', 'get').mockImplementation(function (this: Element) {
      return this.classList.contains('ipreview') ? 400 : 0
    })
    const real: PreviewRow = { sheet: 0, rowNum: 7, action: 'UPDATE', code: 'AC0110', changes: { name: ['가', '나'] }, errors: [], note: null }
    const preview: ImportPreview = { rows: [real], summary: { create: 0, update: 1, skip: 51000, error: 0 }, notListed: 51000 }
    render(<PreviewStep preview={preview} sheets={sheets} multiSheet={false} labels={new Map()} busy={false} onBack={() => {}}
      onCommit={() => {}} />)
    expect(screen.getByText(/목록에 없는 행 51,000개 건너뜀/)).toBeTruthy()
    expect(screen.getByText('건너뜀 51,000')).toBeTruthy()
    const table = screen.getByRole('table', { name: '미리보기' })
    expect([...table.querySelectorAll('tbody tr')].filter((r) => r.textContent)).toHaveLength(1)
    fireEvent.click(screen.getByRole('radio', { name: /갱신/ }))
    expect(screen.queryByText(/목록에 없는 행/)).toBeNull()
    fireEvent.click(screen.getByRole('radio', { name: /건너뜀/ }))
    expect(screen.getByText(/목록에 없는 행 51,000개 건너뜀/)).toBeTruthy()
  })
  it('counts the links each row adds and removes, and the whole file\'s', () => {
    vi.spyOn(Element.prototype, 'clientHeight', 'get').mockImplementation(function (this: Element) {
      return this.classList.contains('ipreview') ? 400 : 0
    })
    const row: PreviewRow = { sheet: 0, rowNum: 2, action: 'UPDATE', code: 'KL0110', note: null, errors: [], linksAdded: 3, linksRemoved: 1,
      changes: { 'link:REQ_ITEM:in': ['REQ-B-1', 'REQ-B-2, REQ-B-3, REQ-B-4'] } }
    const preview: ImportPreview = { rows: [row], notListed: 0,
      summary: { create: 0, update: 1, skip: 0, error: 0, linksAdded: 3, linksRemoved: 1 } }
    render(<PreviewStep preview={preview} sheets={sheets} multiSheet={false} labels={new Map([['link:REQ_ITEM:in', '관련 요구사항']])}
      busy={false} onBack={() => {}} onCommit={() => {}} />)
    expect(screen.getByText('연결 추가 3 · 연결 삭제 1 (빈 연결 칸은 그대로 둡니다)')).toBeTruthy()
    const table = screen.getByRole('table', { name: '미리보기' })
    const drawn = [...table.querySelectorAll('tbody tr')].filter((r) => r.textContent)
    expect(drawn[0].textContent).toContain('연결 추가 3, 연결 삭제 1')
    expect(drawn[0].textContent).toContain('관련 요구사항: REQ-B-1 → REQ-B-2, REQ-B-3, REQ-B-4')
  })
})

import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Trace, TraceNode } from '../api/types'
import { platform } from '../platform'
import { ref, TEST_META } from './testing'
import { TraceTree, type TraceTreeProps } from './TraceTree'
import { traceNav } from './useTrace'

const S1 = ref(1, 'SCREEN', 'S1', { name: '화면 하나' })
const R1 = ref(2, 'BA_REQ', 'R1', { name: '요구 하나', origin: 'CURRENT' })
const H1 = ref(3, 'BIZ_REQ', 'H1')
const P1 = ref(4, 'PROGRAM', 'P1', { name: '프로그램 하나' })
const P2 = ref(5, 'PROGRAM', 'P2', { origin: 'NEW', status: '검토중' })
const T1 = ref(6, 'TABLE', 'T1', { name: '테이블 하나' })
const U1 = ref(7, 'UNIT_TEST', 'U1')

const node = (item: TraceNode['item'], via: string, children: TraceNode[] = [], over: Partial<TraceNode> = {}): TraceNode =>
  ({ item, via, attrs: {}, children, seen: false, ...over })

/** S1, which R1 (refined from H1) links to; S1 uses P1 and P2, both of which use T1 (shown once, then seen). */
const TRACE: Trace = {
  root: S1,
  upstream: [node(R1, 'REQ_ITEM', [node(H1, 'REFINES')])],
  downstream: [
    node(P1, 'USES', [node(T1, 'USES', [], { attrs: { crud: 'CR' } }), node(U1, 'TESTS')]),
    node(P2, 'USES', [node(T1, 'USES', [], { seen: true })]),
  ],
  truncated: false,
  reqLinked: [1],
}

function renderTree(over: Partial<TraceTreeProps> = {}) {
  const props: TraceTreeProps = {
    trace: TRACE, meta: TEST_META, trail: [], depth: 0, onDepth: vi.fn(), onReroot: vi.fn(), onOpen: vi.fn(), onBack: vi.fn(), ...over,
  }
  render(<TraceTree {...props} />)
  return props
}

describe('TraceTree 연결 메모', () => {
  afterEach(cleanup)

  it('shows the note of a link beside its label, and keeps it out of the label itself', () => {
    const trace: Trace = { ...TRACE, upstream: [node(R1, 'REQ_ITEM', [], { attrs: { note: '조회 조건을 바꾼다' } })], downstream: [] }
    renderTree({ trace })
    const r1 = screen.getByRole('button', { name: 'R1 요구 하나' }).closest('.trow') as HTMLElement
    expect(r1.querySelector('.tvia')?.textContent).toBe('관련 요구사항')
    expect(r1.querySelector('.linknote')?.textContent).toBe('조회 조건을 바꾼다')
  })
})

describe('TraceTree 목록으로 보기', () => {
  afterEach(() => {
    cleanup()
    vi.restoreAllMocks()
  })

  it('lists every item once, by type with its count, and 복사 puts it on the clipboard as a table Excel pastes', async () => {
    const write = vi.spyOn(platform, 'writeClipboardText').mockResolvedValue()
    renderTree()
    fireEvent.click(screen.getByRole('button', { name: '목록으로 보기' }))
    const list = screen.getByRole('region', { name: '연결 목록' })
    expect(within(list).getAllByRole('heading').map((h) => h.textContent)).toEqual([
      'BA 요구사항 1건', '현업 요구사항 1건', '프로그램 2건', '테이블 1건', '단위테스트 케이스 1건'])
    expect(within(list).getAllByRole('row').map((r) => r.querySelector('.tcode')?.textContent ?? null).filter(Boolean))
      .toEqual(['R1', 'H1', 'P1', 'P2', 'T1', 'U1'])
    expect(screen.queryByRole('region', { name: '위로' })).toBeNull()

    fireEvent.click(within(list).getByRole('button', { name: '복사' }))
    expect((await within(list).findByRole('status')).textContent).toBe('6건을 복사했습니다. 엑셀에 붙여 넣으세요.')
    expect(write.mock.calls[0][0].split('\r\n')).toEqual([
      '유형\t코드\t이름\t상태\t방향',
      'BA 요구사항\tR1\t요구 하나\t작성중\t위',
      '현업 요구사항\tH1\tH1 이름\t작성중\t위',
      '프로그램\tP1\t프로그램 하나\t작성중\t아래',
      '프로그램\tP2\tP2 이름\t검토중\t아래',
      '테이블\tT1\t테이블 하나\t작성중\t아래',
      '단위테스트 케이스\tU1\tU1 이름\t작성중\t아래',
    ])
    fireEvent.click(screen.getByRole('button', { name: '나무로 보기' }))
    expect(screen.getByRole('region', { name: '위로' })).toBeTruthy()
  })
})

describe('TraceTree', () => {
  afterEach(cleanup)

  it('shows 위로 and 아래로, each grouped by item type label, every node with code, name, 구분, status and link label', () => {
    renderTree()
    const up = screen.getByRole('region', { name: '위로' })
    const down = screen.getByRole('region', { name: '아래로' })
    expect([...up.querySelectorAll(':scope > ul > li > .tglabel')].map((g) => g.textContent)).toEqual(['BA 요구사항1'])
    expect([...down.querySelectorAll(':scope > ul > li > .tglabel')].map((g) => g.textContent)).toEqual(['프로그램2'])
    const p1 = within(down).getByRole('button', { name: 'P1 프로그램 하나' }).closest('.tnode') as HTMLElement
    expect([...p1.querySelectorAll(':scope > ul > li > .tglabel')].map((g) => g.textContent)).toEqual(['테이블1', '단위테스트 케이스1'])
    const t1 = within(p1).getByRole('button', { name: 'T1 테이블 하나' }).closest('.trow') as HTMLElement
    expect(t1.querySelector('.tvia')?.textContent).toBe('사용 · CR')
    expect(t1.querySelector('.pill')?.textContent).toBe('현행')
    expect(t1.querySelector('.tstatus')?.textContent).toBe('작성중')
    const p2 = within(down).getByRole('button', { name: 'P2 P2 이름' }).closest('.trow') as HTMLElement
    expect(p2.querySelector('.pill')?.textContent).toBe('신규')
    expect(p2.querySelector('.tstatus')?.textContent).toBe('검토중')
    // Upstream links read in reverse: R1 is S1's 관련 요구사항; a requirement has no 구분.
    const r1 = within(up).getByRole('button', { name: 'R1 요구 하나' }).closest('.trow') as HTMLElement
    expect(r1.querySelector('.tvia')?.textContent).toBe('관련 요구사항')
    expect(r1.querySelector('.pill')).toBeNull()
    // The root: a 현행 화면 a requirement links to is 변경.
    const root = document.querySelector('.traceroot') as HTMLElement
    expect(root.textContent).toContain('S1')
    expect(root.querySelector('.pill')?.textContent).toBe('변경')
  })

  it('clicking a node re-roots on it; 열기 opens it instead', () => {
    const p = renderTree()
    fireEvent.click(screen.getAllByRole('button', { name: 'T1 테이블 하나' })[0])
    expect(p.onReroot).toHaveBeenCalledWith(6)
    fireEvent.click(screen.getByRole('button', { name: 'P1 열기' }))
    expect(p.onOpen).toHaveBeenCalledWith(P1)
    expect(p.onReroot).toHaveBeenCalledTimes(1)
  })

  it('a node already shown is greyed with 이미 표시됨, which points at the first one (above or below); it can still be re-rooted on', () => {
    const p = renderTree()
    const seen = document.querySelector('.tnode.seen') as HTMLElement
    expect(seen.dataset.id).toBe('6')
    expect(within(seen).queryByRole('list')).toBeNull()
    fireEvent.click(within(seen).getByRole('button', { name: '이미 표시됨' }))
    const first = document.querySelector('.tnode.flash') as HTMLElement
    expect(first).not.toBe(seen)
    expect(first.dataset.id).toBe('6')
    fireEvent.click(within(seen).getByRole('button', { name: 'T1 테이블 하나' }))
    expect(p.onReroot).toHaveBeenCalledWith(6)
  })

  it('shows the truncated notice', () => {
    renderTree({ trace: { ...TRACE, truncated: true } })
    expect(screen.getByRole('status').textContent).toBe('2,000개까지만 표시했습니다.')
  })

  it('the trail: ← 이전 goes back one root, a code in the breadcrumb straight to it; the depth selector offers 전체, 1, 2, 3', () => {
    const p = renderTree({ trail: [{ id: 9, code: 'X9' }, { id: 8, code: 'X8' }], depth: 2 })
    const crumbs = screen.getByRole('navigation', { name: '지나온 항목' })
    expect(crumbs.textContent).toBe('X9›X8›S1')
    fireEvent.click(screen.getByRole('button', { name: '← 이전' }))
    expect(p.onBack).toHaveBeenCalledWith(1)
    fireEvent.click(within(crumbs).getByRole('button', { name: 'X9' }))
    expect(p.onBack).toHaveBeenLastCalledWith(0)
    const depth = screen.getByRole('combobox', { name: '깊이' }) as HTMLSelectElement
    expect([...depth.options].map((o) => o.text)).toEqual(['전체', '1', '2', '3'])
    expect(depth.value).toBe('2')
    fireEvent.change(depth, { target: { value: '0' } })
    expect(p.onDepth).toHaveBeenCalledWith(0)
  })

  it('without a trail there is nothing to go back to', () => {
    renderTree()
    expect(screen.queryByRole('button', { name: '← 이전' })).toBeNull()
  })
})

describe('traceNav', () => {
  it('re-rooting keeps the trail; going back drops what came after', () => {
    let s = { root: 1, trail: [] as { id: number; code: string }[] }
    s = traceNav(s, { t: 'reroot', id: 4, from: 'S1' })
    s = traceNav(s, { t: 'reroot', id: 6, from: 'P1' })
    expect(s).toEqual({ root: 6, trail: [{ id: 1, code: 'S1' }, { id: 4, code: 'P1' }] })
    expect(traceNav(s, { t: 'reroot', id: 6, from: 'T1' })).toBe(s)
    expect(traceNav(s, { t: 'back', index: 1 })).toEqual({ root: 4, trail: [{ id: 1, code: 'S1' }] })
    expect(traceNav(s, { t: 'back', index: 0 })).toEqual({ root: 1, trail: [] })
    expect(traceNav(s, { t: 'back', index: 5 })).toBe(s)
  })
})

import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ResolvedLink } from '../api/links'
import type { ItemRef } from '../api/types'
import type { Meta } from '../meta'
import { platform } from '../platform'
import { CellContent, cellText, makeCellContext } from './cells'
import type { ColumnDef } from './columns'
import { gridItem } from './testing'

const META: Meta = {
  itemTypes: [], roles: [], fieldTypes: [], build: 'dev',
  linkTypes: [{ code: 'USES', pairs: [['SCREEN', 'PROGRAM']], forwardLabel: '사용', reverseLabel: '사용처', lateral: false, maxIncomingPerTarget: null, attrKeys: ['crud'] }],
}
const ref = (id: number, type: string, code: string): ItemRef => ({ id, type, code, name: `${code} 이름`, origin: 'CURRENT', status: null, bizId: null })
const S1 = ref(1, 'SCREEN', 'S1')
const P1 = ref(2, 'PROGRAM', 'P1')
const LINKS: ResolvedLink[] = [{ id: 9, type: 'USES', from: S1, to: P1, attrs: {} }]
const col = (key: string, over: Partial<ColumnDef> = {}): ColumnDef =>
  ({ key, label: key, kind: 'core', fieldType: 'TEXT', readOnly: true, required: false, width: 100, ...over })

describe('cells', () => {
  afterEach(cleanup)

  it('an ITEM_REF value and a child\'s parent show the item\'s code once it is known', () => {
    const refs = new Map([[40, { id: 40, type: 'TABLE', code: 'TB_ACCT', name: '계좌' }], [7, { id: 7, type: 'SCREEN', code: 'SCR-7', name: null }]])
    const ctx = makeCellContext({ kind: 'CHILD', meta: META, links: [], bizList: [], refs })
    const ir = col('fields.table', { kind: 'field', fieldType: 'ITEM_REF' })
    expect(cellText(ir, gridItem(1, { fields: { table: 40 } }), ctx)).toBe('TB_ACCT')
    expect(cellText(ir, gridItem(1, { fields: { table: 41 } }), ctx)).toBe('#41')
    expect(cellText(ir, gridItem(1, { fields: { table: 'TB_X' } }), ctx)).toBe('TB_X') // typed, until the echo
    expect(cellText(col('parent'), gridItem(1, { parentId: 7 }), ctx)).toBe('SCR-7')
    expect(cellText(col('parent'), gridItem(1, { parentId: null }), ctx)).toBe('')
  })

  it('a link chip is a button that tells the list which row and which item it shows', () => {
    const onChip = vi.fn()
    const ctx = makeCellContext({ kind: 'DELIVERABLE', meta: META, links: LINKS, bizList: [], onChip })
    render(<div><CellContent col={col('link:USES:out', { kind: 'link' })} item={gridItem(1)} ctx={ctx} /></div>)
    const chip = screen.getByRole('button', { name: 'P1' })
    expect(chip.title).toBe('P1 이름. 연결 보기를 엽니다.')
    expect(chip.tabIndex).toBe(-1)
    fireEvent.click(chip)
    expect(onChip).toHaveBeenCalledWith(1, P1)
  })

  it('a link end a 기준선 holds only by its label opens the item as it is now while it is live, and is plain text once gone', () => {
    const open = vi.spyOn(platform, 'openWindow').mockImplementation(() => {})
    const onChip = vi.fn()
    const gone = ref(3, 'PROGRAM', 'P2')
    const links: ResolvedLink[] = [...LINKS, { id: 10, type: 'USES', from: S1, to: gone, attrs: {} }]
    const ctx = makeCellContext({ kind: 'DELIVERABLE', meta: META, links, bizList: [], onChip, outside: new Map([[2, true], [3, false]]) })
    render(<div><CellContent col={col('link:USES:out', { kind: 'link' })} item={gridItem(1)} ctx={ctx} /></div>)
    const live = screen.getByRole('button', { name: 'P1' })
    expect(live.title).toBe('P1 이름. 이 기준선에 담지 않은 업무의 항목입니다. 누르면 지금 항목을 엽니다.')
    fireEvent.click(live)
    expect(open).toHaveBeenCalledWith('/items/2')
    expect(onChip).not.toHaveBeenCalled()
    expect(screen.queryByRole('button', { name: 'P2' })).toBeNull()
    expect(screen.getByText('P2').title).toBe('P2 이름. 이 기준선에 담지 않은 업무의 항목입니다. 지금은 없는 항목입니다.')
    open.mockRestore()
  })

  it('a one-line link cell too narrow for its codes shows those that fit and how many more, the rest on hover', () => {
    const onChip = vi.fn()
    const ends = [ref(11, 'PROGRAM', 'PGM-00947'), ref(12, 'PROGRAM', 'PGM-00951'), ref(13, 'PROGRAM', 'PGM-00960')]
    const links: ResolvedLink[] = ends.map((to, i) => ({ id: 20 + i, type: 'USES', from: S1, to, attrs: {} }))
    const ctx = makeCellContext({ kind: 'DELIVERABLE', meta: META, links, bizList: [], onChip })
    const link = col('link:USES:out', { kind: 'link', width: 160 })
    const { unmount } = render(<div><CellContent col={link} item={gridItem(1)} ctx={ctx} fit={144} /></div>)
    expect(screen.getAllByRole('button').map((b) => b.textContent)).toEqual(['PGM-00947', '외 2건'])
    const more = screen.getByRole('button', { name: '외 2건' })
    expect(more.title).toBe('PGM-00951, PGM-00960')
    fireEvent.click(more)
    expect(onChip).toHaveBeenCalledWith(1, ends[1])
    unmount()
    // wide enough, or three lines high: every code
    render(<div><CellContent col={link} item={gridItem(1)} ctx={ctx} fit={400} /></div>)
    expect(screen.getAllByRole('button').map((b) => b.textContent)).toEqual(['PGM-00947', 'PGM-00951', 'PGM-00960'])
    cleanup()
    render(<div><CellContent col={link} item={gridItem(1)} ctx={ctx} /></div>)
    expect(screen.getAllByRole('button')).toHaveLength(3)
  })

  it('a rich text cell shows the body\'s text, and pasted text until the echo', () => {
    const ctx = makeCellContext({ kind: 'REQUIREMENT', meta: META, links: [], bizList: [] })
    const rt = col('fields.content', { kind: 'field', fieldType: 'RICH_TEXT' })
    const doc = {
      type: 'doc', content: [
        { type: 'heading', attrs: { level: 2 }, content: [{ type: 'text', text: '증거금 한도' }] },
        { type: 'bulletList', content: [{ type: 'listItem', content: [{ type: 'paragraph', content: [{ type: 'text', text: '1회 1억' }] }] }] },
        { type: 'image', attrs: { src: 'attachment:9' } },
      ],
    }
    const item = gridItem(1, { fields: { content: { doc, text: '증거금 한도\n1회 1억' } } })
    expect(cellText(rt, item, ctx)).toBe('증거금 한도\n1회 1억')
    expect(cellText(rt, gridItem(2, { fields: { content: '붙여넣은 글' } }), ctx)).toBe('붙여넣은 글')
    render(<div data-testid="cell"><CellContent col={rt} item={item} ctx={ctx} /></div>)
    expect(screen.getByTestId('cell').textContent).toBe('증거금 한도\n1회 1억')
  })

  it('without onChip, chips are plain text', () => {
    const ctx = makeCellContext({ kind: 'DELIVERABLE', meta: META, links: LINKS, bizList: [] })
    render(<div><CellContent col={col('link:USES:out', { kind: 'link' })} item={gridItem(1)} ctx={ctx} /></div>)
    expect(screen.queryByRole('button')).toBeNull()
    expect(screen.getByText('P1').className).toBe('chip')
  })
})

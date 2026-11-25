import { describe, expect, it } from 'vitest'
import { listLink, ownView, scopedView, scopeOf, withScope } from './listLink'
import { DEFAULT_VIEW, setFilter, toggleSort, type ViewState } from './viewModel'

const VIEW: ViewState = {
  ...DEFAULT_VIEW, sort: [{ key: 'code', dir: 'asc' }],
  filters: [{ key: 'name', op: 'contains', value: '조회' }, { key: 'status', op: 'in', value: ['완료'] }],
}

describe('a list scope', () => {
  it('a link carries 내 것만 and a status in the address', () => {
    expect(listLink('BIZ_REQ', { status: '반려', mine: true })).toBe('/lists/BIZ_REQ?mine=1&status=%EB%B0%98%EB%A0%A4')
    expect(listLink('SCREEN', { mine: true })).toBe('/lists/SCREEN?mine=1')
    expect(listLink('BIZ_REQ', { status: '제출' })).toBe('/lists/BIZ_REQ?status=%EC%A0%9C%EC%B6%9C')
    expect(listLink('SCREEN', {})).toBe('/lists/SCREEN')
  })

  it('reads back from the address, and a change keeps the rest of it', () => {
    expect(scopeOf(new URLSearchParams('mine=1&status=반려'))).toEqual({ mine: true, status: '반려' })
    expect(scopeOf(new URLSearchParams('tab=comments'))).toEqual({ mine: false, status: null })
    expect(withScope(new URLSearchParams('status=반려&x=1'), { mine: true }).toString()).toBe('status=%EB%B0%98%EB%A0%A4&x=1&mine=1')
    expect(withScope(new URLSearchParams('mine=1&status=반려'), { mine: false, status: null }).toString()).toBe('')
  })

  it("shows its status in place of the view's own status filter, and leaves the view itself alone", () => {
    const shown = scopedView(VIEW, '반려')
    expect(shown.filters).toEqual([{ key: 'name', op: 'contains', value: '조회' }, { key: 'status', op: 'in', value: ['반려'] }])
    expect(shown.sort).toBe(VIEW.sort)
    expect(VIEW.filters[1]).toEqual({ key: 'status', op: 'in', value: ['완료'] })
    expect(scopedView(VIEW, null)).toBe(VIEW)
  })

  it("a change made on the shown view keeps the view's own status filter, unless the change was to the status filter", () => {
    const sorted = ownView(toggleSort(scopedView(VIEW, '반려'), 'name', false), VIEW, '반려')
    expect(sorted.keepStatus).toBe(true)
    expect(sorted.view.filters).toContainEqual({ key: 'status', op: 'in', value: ['완료'] })
    expect(sorted.view.sort).toEqual([{ key: 'name', dir: 'asc' }])

    const restatused = ownView(setFilter(scopedView(VIEW, '반려'), 'status', { key: 'status', op: 'in', value: ['작성중'] }), VIEW, '반려')
    expect(restatused).toEqual({ view: expect.objectContaining({ filters: expect.arrayContaining([{ key: 'status', op: 'in', value: ['작성중'] }]) }), keepStatus: false })
    const cleared = ownView(setFilter(scopedView(VIEW, '반려'), 'status', null), VIEW, '반려')
    expect(cleared.keepStatus).toBe(false)
    expect(cleared.view.filters.some((f) => f.key === 'status')).toBe(false)

    const noScope = setFilter(VIEW, 'name', null)
    expect(ownView(noScope, VIEW, null)).toEqual({ view: noScope, keepStatus: true })
  })
})

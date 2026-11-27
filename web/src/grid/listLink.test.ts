import { describe, expect, it } from 'vitest'
import { listBizId, listLink, ownView, scopedView, scopeOf, shareLink, withScope } from './listLink'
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
    expect(scopeOf(new URLSearchParams('mine=1&status=반려'))).toEqual({ mine: true, status: '반려', biz: null, system: null, gap: null, parent: null, origin: null })
    expect(scopeOf(new URLSearchParams('tab=comments'))).toEqual({ mine: false, status: null, biz: null, system: null, gap: null, parent: null, origin: null })
    expect(withScope(new URLSearchParams('status=반려&x=1'), { mine: true }).toString()).toBe('status=%EB%B0%98%EB%A0%A4&x=1&mine=1')
    expect(withScope(new URLSearchParams('mine=1&status=반려'), { mine: false, status: null }).toString()).toBe('')
  })

  it("shows its status in place of the view's own status filter, and leaves the view itself alone", () => {
    const shown = scopedView(VIEW, { status: '반려' })
    expect(shown.filters).toEqual([{ key: 'name', op: 'contains', value: '조회' }, { key: 'status', op: 'in', value: ['반려'] }])
    expect(shown.sort).toBe(VIEW.sort)
    expect(VIEW.filters[1]).toEqual({ key: 'status', op: 'in', value: ['완료'] })
    expect(scopedView(VIEW, { status: null })).toBe(VIEW)
    expect(scopedView(VIEW, { biz: [3], mine: true })).toBe(VIEW)
  })

  it("a change made on the shown view keeps the view's own status filter, unless the change was to the status filter", () => {
    const S = { status: '반려' }
    const sorted = ownView(toggleSort(scopedView(VIEW, S), 'name', false), VIEW, S)
    expect(sorted.drop).toEqual({})
    expect(sorted.view.filters).toContainEqual({ key: 'status', op: 'in', value: ['완료'] })
    expect(sorted.view.sort).toEqual([{ key: 'name', dir: 'asc' }])

    const restatused = ownView(setFilter(scopedView(VIEW, S), 'status', { key: 'status', op: 'in', value: ['작성중'] }), VIEW, S)
    expect(restatused).toEqual({ view: expect.objectContaining({ filters: expect.arrayContaining([{ key: 'status', op: 'in', value: ['작성중'] }]) }), drop: { status: null } })
    const cleared = ownView(setFilter(scopedView(VIEW, S), 'status', null), VIEW, S)
    expect(cleared.drop).toEqual({ status: null })
    expect(cleared.view.filters.some((f) => f.key === 'status')).toBe(false)

    const noScope = setFilter(VIEW, 'name', null)
    expect(ownView(noScope, VIEW, {})).toEqual({ view: noScope, drop: {} })
  })

  it('a 현황 count carries its 업무, 현행 시스템 and 누락 kind: several 업무 repeat, none is `none`, every one is `all`', () => {
    expect(listLink('BIZ_REQ', { biz: [3], status: '제출' })).toBe('/lists/BIZ_REQ?status=%EC%A0%9C%EC%B6%9C&biz=3')
    expect(listLink('SCREEN', { biz: [3, null], system: 7, gap: 'UNDOCUMENTED' })).toBe('/lists/SCREEN?biz=3&biz=none&system=7&gap=UNDOCUMENTED')
    expect(listLink('SCREEN', { biz: 'all' })).toBe('/lists/SCREEN?biz=all')
    expect(scopeOf(new URLSearchParams('biz=3&biz=none&system=7&gap=UNDOCUMENTED'))).toEqual({
      mine: false, status: null, biz: [3, null], system: 7, gap: 'UNDOCUMENTED', parent: null, origin: null,
    })
    expect(scopeOf(new URLSearchParams('biz=all&biz=3')).biz).toBe('all')
    expect(scopeOf(new URLSearchParams('biz=x&system=y')).biz).toBeNull()
    expect(scopeOf(new URLSearchParams('biz=x&system=y')).system).toBeNull()
    expect(withScope(new URLSearchParams('biz=3&biz=4&x=1'), { biz: null, system: null, gap: null }).toString()).toBe('x=1')
  })

  it("one 업무 stands in for the top bar's, several or none or every one leave it to the view's 업무 filter", () => {
    expect(listBizId(null, 5)).toBe(5)
    expect(listBizId([3], 5)).toBe(3)
    expect(listBizId([3, 4], 5)).toBeNull()
    expect(listBizId([null], 5)).toBeNull()
    expect(listBizId('all', 5)).toBeNull()

    expect(scopedView(VIEW, { biz: [3, null], system: 7 }).filters).toEqual([
      ...VIEW.filters, { key: 'biz', op: 'in', value: [3, null] }, { key: 'system', op: 'in', value: [7] },
    ])
    const S = { biz: [3, null] as (number | null)[], system: 7 }
    const changed = ownView(setFilter(scopedView(VIEW, S), 'system', null), VIEW, S)
    expect(changed.drop).toEqual({ system: null })
    expect(changed.view.filters).toEqual(VIEW.filters)
  })

  it("a document's IO view opens the flat list of one parent's rows, under that parent's 업무", () => {
    expect(listLink('SCREEN_IO', { biz: [3], parent: 5 })).toBe('/lists/SCREEN_IO?biz=3&parent=5')
    expect(scopeOf(new URLSearchParams('biz=3&parent=5'))).toEqual({ mine: false, status: null, biz: [3], system: null, gap: null, parent: 5, origin: null })
    expect(scopeOf(new URLSearchParams('parent=x')).parent).toBeNull()
    expect(withScope(new URLSearchParams('parent=5&x=1'), { parent: null }).toString()).toBe('x=1')
    expect(scopedView(VIEW, { parent: 5 })).toBe(VIEW) // rows are matched by their parent's id, not by a column
  })

  it("a copied link carries the list's scope, and the top bar's 업무 when no link named one", () => {
    expect(shareLink('/lists/SCREEN', '?gap=UNDOCUMENTED', 3)).toBe('/lists/SCREEN?gap=UNDOCUMENTED&biz=3')
    expect(shareLink('/lists/SCREEN', '?biz=all&status=작성중', 3)).toBe('/lists/SCREEN?biz=all&status=%EC%9E%91%EC%84%B1%EC%A4%91')
    expect(shareLink('/lists/SCREEN', '', null)).toBe('/lists/SCREEN')
  })

  it("a 현황 문서화 count opens the rows of one 구분, in place of the view's own filter on it", () => {
    expect(listLink('SCREEN', { biz: [3], origin: '변경' })).toBe('/lists/SCREEN?biz=3&origin=%EB%B3%80%EA%B2%BD')
    expect(scopeOf(new URLSearchParams('origin=현행')).origin).toBe('현행')
    const V = setFilter(VIEW, 'originLabel', { key: 'originLabel', op: 'in', value: ['신규'] })
    const S = { origin: '현행' }
    expect(scopedView(V, S).filters).toContainEqual({ key: 'originLabel', op: 'in', value: ['현행'] })
    expect(ownView(setFilter(scopedView(V, S), 'originLabel', null), V, S).drop).toEqual({ origin: null })
    expect(withScope(new URLSearchParams('origin=현행&x=1'), { origin: null }).toString()).toBe('x=1')
  })
})

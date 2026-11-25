import { describe, expect, it } from 'vitest'
import { listLink, viewFromLink } from './listLink'
import type { ViewState } from './viewModel'

const VIEW = {
  columns: [], sort: [{ key: 'code', dir: 'asc' }], groupBy: null, rowLines: 1,
  filters: [{ key: 'name', op: 'contains', value: '조회' }, { key: 'status', op: 'in', value: ['완료'] }],
} as unknown as ViewState

describe('listLink', () => {
  it('writes the status and owner a list should filter on', () => {
    expect(listLink('BIZ_REQ', { status: '반려' })).toBe('/lists/BIZ_REQ?status=%EB%B0%98%EB%A0%A4')
    expect(listLink('SCREEN', { owner: 'me' })).toBe('/lists/SCREEN?owner=me')
    expect(listLink('SCREEN', {})).toBe('/lists/SCREEN')
  })

  it('a link with filters replaces the view filters with exactly those, keeping sort and columns', () => {
    const v = viewFromLink(VIEW, new URLSearchParams('status=반려&owner=me'), 8)
    expect(v?.filters).toEqual([{ key: 'status', op: 'in', value: ['반려'] }, { key: 'owner', op: 'in', value: [8] }])
    expect(v?.sort).toBe(VIEW.sort)
    expect(viewFromLink(VIEW, new URLSearchParams('owner=me'), 8)?.filters).toEqual([{ key: 'owner', op: 'in', value: [8] }])
  })

  it('a link without them leaves the view alone', () => {
    expect(viewFromLink(VIEW, new URLSearchParams(''), 8)).toBeNull()
    expect(viewFromLink(VIEW, new URLSearchParams('tab=comments'), 8)).toBeNull()
  })
})

import { describe, expect, it } from 'vitest'
import type { Meta } from '../meta'
import { pageKind } from './pageViews'
import { relabel, typeLabel } from './variant'

const meta = {
  itemTypes: [{ code: 'BIZ_REQ', label: '현업 요구사항' }, { code: 'BA_REQ', label: 'BA 요구사항' }, { code: 'SCREEN', label: '화면' }],
  linkTypes: [{ code: 'REFINES', forwardLabel: 'BA 요구사항', reverseLabel: '현업 요구사항' }],
} as unknown as Meta

describe('the A/B labels', () => {
  it('A keeps the meta as it came; B calls the requirements 요청 and 명세', () => {
    expect(relabel(meta, 'A')).toBe(meta)
    const b = relabel(meta, 'B')
    expect(b.itemTypes.map((t) => t.label)).toEqual(['요청', '명세', '화면'])
    expect(b.linkTypes[0]).toMatchObject({ forwardLabel: '명세', reverseLabel: '요청' })
    expect(typeLabel('BA_REQ', 'BA 요구사항', 'A')).toBe('BA 요구사항')
    expect(typeLabel('BA_REQ', 'BA 요구사항', 'B')).toBe('명세')
  })
})

describe('pageKind', () => {
  it('names the page a path opens; an item tells its own', () => {
    expect(pageKind('/')).toBe('home')
    expect(pageKind('/items/12')).toBeNull()
    expect(pageKind('/items/12/trace')).toBe('item')
    expect(pageKind('/lists/BA_REQ')).toBe('list')
    expect(pageKind('/write')).toBe('write')
    expect(pageKind('/status/weekly')).toBe('status')
    expect(pageKind('/admin/users')).toBe('other')
  })
})

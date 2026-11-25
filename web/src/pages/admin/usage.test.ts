import { describe, expect, it } from 'vitest'
import { bizReqShare, byRole, windowDays, type Created, type DayCount } from './usage'

describe('windowDays', () => {
  it('lists every day of the window, newest first, across a month end', () => {
    const days = windowDays('2031-05-17', '2031-06-15')
    expect(days).toHaveLength(30)
    expect(days.slice(0, 2)).toEqual(['2031-06-15', '2031-06-14'])
    expect(days.slice(14, 17)).toEqual(['2031-06-01', '2031-05-31', '2031-05-30'])
    expect(days.at(-1)).toBe('2031-05-17')
  })
})

describe('byRole', () => {
  const days = ['2031-06-15', '2031-06-14', '2031-06-13']
  const active: DayCount[] = [
    { day: '2031-06-15', role: 'BUSINESS', count: 3 },
    { day: '2031-06-15', role: 'BA', count: 2 },
    { day: '2031-06-13', role: 'BUSINESS', count: 1 },
    { day: '2031-05-01', role: 'BA', count: 9 },
  ]

  it('gives each key a row in order, zero where nothing happened, and leaves out what is outside the keys', () => {
    const rows = byRole(days, active, (x) => x.day, (x) => x.count)
    expect(rows.map((r) => [r.key, r.byRole.BUSINESS, r.byRole.BA, r.byRole.ADMIN, r.total])).toEqual([
      ['2031-06-15', 3, 2, 0, 5],
      ['2031-06-14', 0, 0, 0, 0],
      ['2031-06-13', 1, 0, 0, 1],
    ])
  })

  it('keeps imported items apart from what each role wrote, and counts both in the total', () => {
    const created: Created[] = [
      { day: '2031-06-15', role: 'BUSINESS', type: 'BIZ_REQ', written: 2, imported: 0 },
      { day: '2031-06-15', role: 'ADMIN', type: 'BIZ_REQ', written: 0, imported: 30 },
      { day: '2031-06-15', role: 'DEV', type: 'SCREEN', written: 4, imported: 1 },
    ]
    const rows = byRole(['BIZ_REQ', 'SCREEN'], created, (x) => x.type, (x) => x.written, (x) => x.imported)
    expect(rows.map((r) => [r.key, r.byRole.BUSINESS, r.byRole.ADMIN, r.byRole.DEV, r.imported, r.total])).toEqual([
      ['BIZ_REQ', 2, 0, 0, 30, 32],
      ['SCREEN', 0, 0, 4, 1, 5],
    ])
  })
})

describe('bizReqShare', () => {
  it('sums the 현업 요구사항 written in req and imported, and nothing else', () => {
    expect(bizReqShare([
      { day: '2031-06-01', role: 'BUSINESS', type: 'BIZ_REQ', written: 2, imported: 0 },
      { day: '2031-06-01', role: 'ADMIN', type: 'BIZ_REQ', written: 1, imported: 3 },
      { day: '2031-06-02', role: 'BA', type: 'BA_REQ', written: 5, imported: 7 },
    ])).toEqual({ written: 3, imported: 3 })
  })
})

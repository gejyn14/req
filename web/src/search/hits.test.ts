import { describe, expect, it } from 'vitest'
import type { Meta } from '../meta'
import type { ItemHit } from './api'
import { groupHits, hitCode, splitMatch } from './hits'

const meta = {
  itemTypes: [
    { code: 'GOAL', label: 'RFP 요구사항' },
    { code: 'SCREEN', label: '화면' },
    { code: 'SCREEN_IO', label: '화면 IO 항목' },
  ],
} as unknown as Meta

const hit = (id: number, type: string, code: string, parentCode: string | null = null): ItemHit => ({
  item: { id, type, code, name: `이름${id}`, origin: 'CURRENT', status: null, bizId: null }, parentCode, snippet: code,
})

describe('search hits', () => {
  it('groups by type label in meta order, keeping the server order inside a group', () => {
    const groups = groupHits([hit(1, 'SCREEN_IO', 'A'), hit(2, 'SCREEN', 'S2'), hit(3, 'GOAL', 'G'), hit(4, 'SCREEN', 'S1')], meta)
    expect(groups.map((g) => g.label)).toEqual(['RFP 요구사항', '화면', '화면 IO 항목'])
    expect(groups[1].hits.map((h) => h.item.id)).toEqual([2, 4])
  })

  it('shows a child as PARENT › CODE, so equal child codes of two parents differ', () => {
    expect(hitCode(hit(1, 'SCREEN_IO', 'SIO-1', 'TMP-SCR-0001'))).toBe('TMP-SCR-0001 › SIO-1')
    expect(hitCode(hit(2, 'SCREEN', 'TMP-SCR-0001'))).toBe('TMP-SCR-0001')
  })

  it('splits a snippet around the match ignoring case, literally (no regex), for bold', () => {
    expect(splitMatch('통합 화면 조회', '화면')).toEqual([{ text: '통합 ', hit: false }, { text: '화면', hit: true }, { text: ' 조회', hit: false }])
    expect(splitMatch('Price (1+1) a.b', '(1+1)')).toEqual([{ text: 'Price ', hit: false }, { text: '(1+1)', hit: true }, { text: ' a.b', hit: false }])
    expect(splitMatch('ABC abc', 'abc').filter((p) => p.hit)).toHaveLength(2)
    expect(splitMatch('없음', '')).toEqual([{ text: '없음', hit: false }])
    expect(splitMatch('없음', 'zz')).toEqual([{ text: '없음', hit: false }])
  })
})

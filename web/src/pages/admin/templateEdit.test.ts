import { describe, expect, it } from 'vitest'
import { moveItem, parseChoices } from './templateEdit'

describe('moveItem', () => {
  it('swaps with the neighbour', () => {
    expect(moveItem(['a', 'b', 'c'], 1, -1)).toEqual(['b', 'a', 'c'])
    expect(moveItem(['a', 'b', 'c'], 1, 1)).toEqual(['a', 'c', 'b'])
  })
  it('ignores moves past the ends', () => {
    const l = ['a', 'b']
    expect(moveItem(l, 0, -1)).toBe(l)
    expect(moveItem(l, 1, 1)).toBe(l)
  })
})

describe('parseChoices', () => {
  it('splits on commas and lines, trims and dedupes', () => {
    expect(parseChoices('상, 중\n하,, 상 ')).toEqual(['상', '중', '하'])
  })
})

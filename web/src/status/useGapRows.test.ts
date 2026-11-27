import { describe, expect, it } from 'vitest'
import { gridItem } from '../grid/testing'
import { needed } from './useGapRows'

describe('the cells a 필수 칸 빈 항목 row must fill', () => {
  it("are its 업무's required field columns; the list moves every one of them left", () => {
    const n = needed([{ bizId: null, keys: ['screen_type', 'content'] }, { bizId: 3, keys: ['screen_type'] }])!
    expect([...n.keys]).toEqual(['fields.screen_type', 'fields.content'])
    expect([...n.of(gridItem(1, { bizId: 3 }))]).toEqual(['fields.screen_type'])
    expect([...n.of(gridItem(2))]).toEqual(['fields.screen_type', 'fields.content'])
    expect([...n.of(gridItem(3, { bizId: 9 }))]).toEqual([])
    expect(needed([])).toBeNull()
  })
})

import { describe, expect, it } from 'vitest'
import { FIT_LINES, fitHeight, linesOf, rowFitHeight } from './rowFit'
import { GRID_COLS, gridContext, gridItem } from './testing'

/** 10 px a letter, a space too. */
const tens = (t: string) => t.length * 10

describe('행 높이 맞춤', () => {
  it('a row is 32 px for a line and 20 more for each other, up to the most it grows to', () => {
    expect(fitHeight(1)).toBe(32)
    expect(fitHeight(3)).toBe(72)
    expect(fitHeight(99)).toBe(fitHeight(FIT_LINES))
  })

  it('text wraps at spaces, at its own line breaks, and inside a word too long for a line', () => {
    expect(linesOf('', 50, tens)).toBe(1)
    expect(linesOf('aaa bbb', 70, tens)).toBe(1)
    expect(linesOf('aaa bbb', 60, tens)).toBe(2)
    expect(linesOf('a\nb\n\nc', 100, tens)).toBe(4)
    expect(linesOf('aaaaaaaaaa', 30, tens)).toBe(4)
    expect(linesOf('aaaaaaaaaa bb', 30, tens)).toBe(5)
    expect(linesOf(Array(40).fill('word').join(' '), 50, tens)).toBe(FIT_LINES)
  })

  it("a row is as tall as its longest cell, by each column's width", () => {
    const ctx = gridContext()
    const cols = GRID_COLS.slice(0, 2).map((c) => ({ ...c, width: 116 }))
    expect(rowFitHeight(gridItem(1, { name: '짧은 이름' }), cols, ctx, tens)).toBe(32)
    expect(rowFitHeight(gridItem(1, { name: 'aaaa bbbb cccc dddd' }), cols, ctx, tens)).toBe(fitHeight(2))
    expect(rowFitHeight(gridItem(1, { name: '첫 줄\n둘째 줄\n셋째 줄' }), cols, ctx, tens)).toBe(fitHeight(3))
    expect(rowFitHeight(gridItem(1, { name: '첫 줄\n둘째 줄\n셋째 줄' }), cols.slice(0, 1), ctx, tens)).toBe(32)
  })
})

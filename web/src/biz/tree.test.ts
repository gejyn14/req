import { describe, expect, it } from 'vitest'
import { outlineDepth, outlineSize, parseOutline, pathLabel, tops, within } from './tree'

const TREE = [
  { id: 1, name: '증거금', parentId: null },
  { id: 2, name: '통합증거금', parentId: 1 },
  { id: 3, name: '증거금 산출', parentId: 2 },
  { id: 4, name: '자금', parentId: null },
  { id: 5, name: '위탁증거금', parentId: 1 },
]

describe('업무 tree', () => {
  it('pastes an indented list as a tree: tabs or two spaces a level, bullets dropped, a code in brackets kept', () => {
    const nodes = parseOutline('증거금 (MG)\n\t통합증거금\n\t\t- 증거금 산출\n  위탁증거금\n\n자금\n')
    expect(nodes).toEqual([
      { name: '증거금', code: 'MG', children: [
        { name: '통합증거금', children: [{ name: '증거금 산출', children: [] }] },
        { name: '위탁증거금', children: [] },
      ] },
      { name: '자금', children: [] },
    ])
    expect(outlineSize(nodes)).toBe(5)
    expect(outlineDepth(nodes)).toBe(3)
  })

  it('takes an 업무 with every one under it, and names it by its path', () => {
    expect(within(TREE, [1]).sort()).toEqual([1, 2, 3, 5])
    expect(within(TREE, [2])).toEqual([2, 3])
    expect(pathLabel(TREE, 3)).toBe('증거금 › 통합증거금 › 증거금 산출')
    expect(tops(TREE, [1, 2, 3, 5, 4]), 'the assigned 업무 out of those held').toEqual([1, 4])
  })
})

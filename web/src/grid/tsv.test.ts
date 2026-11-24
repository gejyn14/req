import { describe, expect, it } from 'vitest'
import { parseTsv, toTsv } from './tsv'

describe('tsv', () => {
  it('splits rows on \\n or \\r\\n and drops one trailing line break', () => {
    expect(parseTsv('a\tb\nc\td\n')).toEqual([['a', 'b'], ['c', 'd']])
    expect(parseTsv('a\tb\r\nc\td\r\n')).toEqual([['a', 'b'], ['c', 'd']])
    expect(parseTsv('a\tb\r\nc\td')).toEqual([['a', 'b'], ['c', 'd']])
    expect(parseTsv('a\n\n')).toEqual([['a'], ['']])
  })

  it('reads quoted cells with tabs, newlines and doubled quotes', () => {
    expect(parseTsv('"line1\nline2"\tx')).toEqual([['line1\nline2', 'x']])
    expect(parseTsv('"say ""hi"""')).toEqual([['say "hi"']])
    expect(parseTsv('"a\tb"\t"c"\r\n"d\r\ne"\tf\r\n')).toEqual([['a\tb', 'c'], ['d\r\ne', 'f']])
  })

  it('keeps empty cells and blank input', () => {
    expect(parseTsv('a\t\tb')).toEqual([['a', '', 'b']])
    expect(parseTsv('\r\n')).toEqual([['']])
    expect(parseTsv('')).toEqual([['']])
    expect(parseTsv('\t')).toEqual([['', '']])
  })

  it('a quote that does not close a whole cell is plain text', () => {
    expect(parseTsv('"abc"def\tx')).toEqual([['"abc"def', 'x']])
    expect(parseTsv('5" floppy\tx')).toEqual([['5" floppy', 'x']])
    expect(parseTsv('"open\tx')).toEqual([['"open', 'x']])
  })

  it('toTsv quotes only what needs it and round-trips', () => {
    expect(toTsv([['a', 'b'], ['c', 'd']])).toBe('a\tb\r\nc\td')
    expect(toTsv([['a\tb', 'c"d', 'e\nf']])).toBe('"a\tb"\t"c""d"\t"e\nf"')
    expect(parseTsv(toTsv([['a\tb', 'c"d', 'e\nf']]))).toEqual([['a\tb', 'c"d', 'e\nf']])
    expect(parseTsv(toTsv([['"quoted"', ''], ['', 'x\r\ny']]))).toEqual([['"quoted"', ''], ['', 'x\r\ny']])
  })
})

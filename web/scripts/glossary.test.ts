// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { hits, TERMS } from './glossary.ts'
import { uiStrings } from './ui-strings.ts'

const rows = uiStrings()

describe('the words people read', () => {
  it('reads strings from the web, the server and the help', () => {
    const where = (part: string) => rows.filter((r) => r.file.includes(part)).length
    expect(where('web/src/help/sections.ts')).toBeGreaterThan(100)
    expect(where('server/src/main/java/req/excel/')).toBeGreaterThan(100)
    expect(rows.some((r) => r.kind === 'attr' && r.slot === 'aria-label')).toBe(true)
    expect(rows.some((r) => r.kind === 'jsx')).toBe(true)
  })

  it('sees a banned variant where one is written', () => {
    const planted = [{ file: 'x.tsx', line: 1, kind: 'jsx' as const, slot: '', text: '확인 요청이 오면 반영 항목을 엽니다' }]
    expect(hits(planted).banned.map((h) => h.term.use)).toEqual(['확인요청', '산출물'])
  })

  it('uses one word per concept, with no banned variant anywhere', () => {
    const { banned } = hits()
    expect(banned.map((h) => `${h.row.file}:${h.row.line} ${h.term.use} ← ${h.row.text}`)).toEqual([])
  })

  it('keeps no allow entry that matches nothing', () => {
    expect(hits().staleAllows).toEqual([])
  })

  it('gives every term a reason', () => {
    for (const t of TERMS) expect(t.why.length).toBeGreaterThan(0)
  })
})

// @vitest-environment node
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import ts from 'typescript'
import { describe, expect, it } from 'vitest'
import { hits, TERMS } from './glossary.ts'
import { uiStrings } from './ui-strings.ts'

/** Each <button> in the web's .tsx (tests left out) whose words are exactly `word`, its text or its aria-label, as file:line. */
function buttonsSaying(word: string): string[] {
  const src = join(import.meta.dirname, '..', 'src')
  const files = (readdirSync(src, { recursive: true }) as string[]).filter((f) => f.endsWith('.tsx') && !f.endsWith('.test.tsx'))
  const out: string[] = []
  for (const f of files) {
    const text = readFileSync(join(src, f), 'utf8')
    if (!text.includes(word)) continue
    const sf = ts.createSourceFile(f, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX)
    const visit = (n: ts.Node) => {
      if (ts.isJsxElement(n) && n.openingElement.tagName.getText() === 'button') {
        const label = n.openingElement.attributes.properties.find((a) => ts.isJsxAttribute(a) && a.name.getText() === 'aria-label')
        const said = label && ts.isJsxAttribute(label) && label.initializer && ts.isStringLiteral(label.initializer) ? label.initializer.text
          : n.children.map((c) => (ts.isJsxText(c) ? c.text : '{}')).join('').trim()
        if (said === word) out.push(`${f}:${sf.getLineAndCharacterOfPosition(n.getStart()).line + 1}`)
      }
      ts.forEachChild(n, visit)
    }
    visit(sf)
  }
  return out
}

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

  it('says 확인 for one act only: a button that says just 확인 is the 현업\'s answer, in 진행 (flow/FlowStrip.tsx)', () => {
    expect(buttonsSaying('모두 읽음').length, 'the finder sees a button by its words').toBeGreaterThan(0)
    expect(buttonsSaying('확인').filter((at) => !at.startsWith('flow/FlowStrip.tsx'))).toEqual([])
  })

  it('gives every term a reason', () => {
    for (const t of TERMS) expect(t.why.length).toBeGreaterThan(0)
  })
})

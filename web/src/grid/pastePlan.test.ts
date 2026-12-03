import { describe, expect, it } from 'vitest'
import type { ColumnDef } from './columns'
import { domainOf, MAX_CELLS, PasteTooLarge, planPaste } from './pastePlan'

function col(key: string, over: Partial<ColumnDef> = {}): ColumnDef {
  return { key, label: key, kind: key.startsWith('fields.') ? 'field' : 'core', fieldType: 'TEXT', readOnly: false, required: false, width: 100, ...over }
}

// Data columns as the grid has them (no row number): 0 code, 1 name, 2 biz, 3 system, 4 구분, 5 owner, 6 status, 7, 8 text fields.
const COLS: ColumnDef[] = [
  col('code'), col('name'), col('biz', { fieldType: 'SELECT' }), col('system'), col('originLabel', { readOnly: true }),
  col('owner', { fieldType: 'USER' }), col('status', { fieldType: 'SELECT' }), col('fields.menu_path'), col('fields.job_no'),
]
const ROWS = [10, 20, 30]
const CTX = { type: 'SCREEN', bizId: 3 }

describe('planPaste', () => {
  it('1×1 clip fills a 3×2 selection', () => {
    const p = planPaste({ r1: 0, r2: 2, c1: 7, c2: 8 }, [['X']], COLS, ROWS, CTX)
    expect(p.creates).toEqual([])
    expect(p.edits).toEqual([
      { itemId: 10, field: 'fields.menu_path', value: 'X' }, { itemId: 10, field: 'fields.job_no', value: 'X' },
      { itemId: 20, field: 'fields.menu_path', value: 'X' }, { itemId: 20, field: 'fields.job_no', value: 'X' },
      { itemId: 30, field: 'fields.menu_path', value: 'X' }, { itemId: 30, field: 'fields.job_no', value: 'X' },
    ])
  })

  it('a larger clip starts at the top-left of the selection, whatever its size', () => {
    const p = planPaste({ r1: 1, r2: 2, c1: 1, c2: 3 }, [['a']], COLS, ROWS, CTX)
    expect(p.edits).toHaveLength(6)
    const q = planPaste({ r1: 0, r2: 2, c1: 1, c2: 3 }, [['a', 'b']], COLS, ROWS, CTX)
    expect(q.edits).toEqual([{ itemId: 10, field: 'name', value: 'a' }, { itemId: 10, field: 'biz', value: 'b' }])
  })

  it('skips read-only 구분 column', () => {
    const p = planPaste({ r1: 0, r2: 0, c1: 3, c2: 3 }, [['WINGS+', '현행', '김민준']], COLS, ROWS, CTX)
    expect(p.edits).toEqual([{ itemId: 10, field: 'system', value: 'WINGS+' }, { itemId: 10, field: 'owner', value: '김민준' }])
  })

  it('drops the columns past the last one', () => {
    const p = planPaste({ r1: 0, r2: 0, c1: 7, c2: 7 }, [['m', 'j', 'gone', 'gone too']], COLS, ROWS, CTX)
    expect(p.edits).toEqual([{ itemId: 10, field: 'fields.menu_path', value: 'm' }, { itemId: 10, field: 'fields.job_no', value: 'j' }])
  })

  it('an empty clip cell clears its target', () => {
    const p = planPaste({ r1: 0, r2: 0, c1: 1, c2: 1 }, [['', 'x']], COLS, ROWS, CTX)
    expect(p.edits).toEqual([{ itemId: 10, field: 'name', value: '' }, { itemId: 10, field: 'biz', value: 'x' }])
  })

  it('a pasted row shorter than the others leaves the cells it does not reach as they are, as Excel does', () => {
    const p = planPaste({ r1: 0, r2: 0, c1: 1, c2: 1 }, [['a', 'MG', 'S'], ['b'], ['', 'MG']], COLS, ROWS, CTX)
    expect(p.edits).toEqual([
      { itemId: 10, field: 'name', value: 'a' }, { itemId: 10, field: 'biz', value: 'MG' }, { itemId: 10, field: 'system', value: 'S' },
      { itemId: 20, field: 'name', value: 'b' },
      { itemId: 30, field: 'name', value: '' }, { itemId: 30, field: 'biz', value: 'MG' },
    ])
  })

  it('blank rows past the end create nothing; the others are created in clip order', () => {
    const p = planPaste({ r1: 2, r2: 2, c1: 1, c2: 1 }, [['a', ''], ['', ''], ['b', ''], [''], ['', '']], COLS, ROWS, CTX)
    expect(p.edits).toEqual([{ itemId: 30, field: 'name', value: 'a' }, { itemId: 30, field: 'biz', value: '' }])
    expect(p.creates).toEqual([{ type: 'SCREEN', afterId: 30, values: { name: 'b', biz: 3 } }])
    const copied = planPaste({ r1: 3, r2: 3, c1: 2, c2: 2 }, [[''], ['']], COLS, ROWS,
      { ...CTX, raw: [[{ domain: 'biz', value: null }], [null]] })
    expect(copied.creates).toEqual([])
  })

  it('creates rows beyond the end with selected biz', () => {
    const p = planPaste({ r1: 2, r2: 2, c1: 1, c2: 1 }, [['a', ''], ['b', 'MG'], ['c', '']], COLS, ROWS, CTX)
    expect(p.edits).toEqual([{ itemId: 30, field: 'name', value: 'a' }, { itemId: 30, field: 'biz', value: '' }])
    // Every create goes after the last row, so they land in clip order; empty cells are left out, the clip's 업무 wins.
    expect(p.creates).toEqual([
      { type: 'SCREEN', afterId: 30, values: { name: 'b', biz: 'MG' } },
      { type: 'SCREEN', afterId: 30, values: { name: 'c', biz: 3 } },
    ])
  })

  it('without a selected 업무 the server picks it; a child list names the parent instead', () => {
    expect(planPaste({ r1: 3, r2: 3, c1: 1, c2: 1 }, [['a']], COLS, ROWS, { type: 'SCREEN', bizId: null }).creates)
      .toEqual([{ type: 'SCREEN', afterId: 30, values: { name: 'a' } }])
    expect(planPaste({ r1: 0, r2: 0, c1: 1, c2: 1 }, [['a'], ['b']], COLS, [], { type: 'SCREEN_IO', parentId: 7, bizId: 3, child: true }).creates)
      .toEqual([
        { type: 'SCREEN_IO', parentId: 7, afterId: null, values: { name: 'a' } },
        { type: 'SCREEN_IO', parentId: 7, afterId: null, values: { name: 'b' } },
      ])
  })

  it('pastes into an empty list as creates after nothing', () => {
    const p = planPaste({ r1: 0, r2: 0, c1: 0, c2: 0 }, [['C-1', 'n1']], COLS, [], CTX)
    expect(p).toEqual({ edits: [], creates: [{ type: 'SCREEN', afterId: null, values: { code: 'C-1', name: 'n1', biz: 3 } }], readOnly: [], cells: 2 })
  })

  it('throws PasteTooLarge above 10,000 cells', () => {
    const clip = Array.from({ length: 5001 }, () => ['a', 'b'])
    expect(() => planPaste({ r1: 0, r2: 0, c1: 1, c2: 1 }, clip, COLS, ROWS, CTX)).toThrow(PasteTooLarge)
    expect(() => planPaste({ r1: 0, r2: 0, c1: 1, c2: 1 }, clip, COLS, ROWS, CTX)).toThrow('한 번에 10,000칸까지 붙여 넣을 수 있습니다.')
    expect(planPaste({ r1: 0, r2: 0, c1: 1, c2: 1 }, clip.slice(1), COLS, ROWS, CTX).creates).toHaveLength(4997)
    const many = Array.from({ length: 10_001 }, (_, i) => i)
    expect(() => planPaste({ r1: 0, r2: 10_000, c1: 1, c2: 1 }, [['x']], COLS, many, CTX)).toThrow(PasteTooLarge)
    expect(MAX_CELLS).toBe(10_000)
  })

  it('a copy from this app pastes ids into columns of the same kind and text elsewhere', () => {
    const raw = [[{ domain: 'owners', value: [5] }, { domain: 'system', value: 2 }]]
    const intoSame = planPaste({ r1: 0, r2: 0, c1: 5, c2: 5 }, [['김민준', 'WINGS+']], COLS, ROWS, { ...CTX, raw })
    expect(intoSame.edits).toEqual([{ itemId: 10, field: 'owner', value: [5] }, { itemId: 10, field: 'status', value: 'WINGS+' }])
    const intoText = planPaste({ r1: 0, r2: 0, c1: 7, c2: 7 }, [['김민준', 'WINGS+']], COLS, ROWS, { ...CTX, raw })
    expect(intoText.edits).toEqual([{ itemId: 10, field: 'fields.menu_path', value: '김민준' }, { itemId: 10, field: 'fields.job_no', value: 'WINGS+' }])
  })

  it('domainOf groups the columns whose values are ids or lists', () => {
    expect(COLS.map(domainOf)).toEqual([null, null, 'biz', 'system', null, 'owners', null, null, null])
    expect(domainOf(col('fields.who', { fieldType: 'USER' }))).toBe('user')
    expect(domainOf(col('fields.ref', { fieldType: 'ITEM_REF' }))).toBe('item')
    expect(domainOf(col('fields.fn', { fieldType: 'MULTI_SELECT' }))).toBe('multi')
  })

  it('a body copied in this app pastes as it is into a rich text column and as its text elsewhere', () => {
    const body = { doc: { type: 'doc', content: [{ type: 'heading', attrs: { level: 1 }, content: [{ type: 'text', text: '제목' }] }] }, text: '제목' }
    const cols = [col('fields.content', { fieldType: 'RICH_TEXT' }), col('fields.note', { fieldType: 'RICH_TEXT' }), col('fields.memo')]
    const raw = [[{ domain: 'rich', value: body }]]
    const intoBody = planPaste({ r1: 0, r2: 0, c1: 1, c2: 1 }, [['제목']], cols, ROWS, { ...CTX, raw })
    expect(intoBody.edits).toEqual([{ itemId: 10, field: 'fields.note', value: body }])
    const intoText = planPaste({ r1: 0, r2: 0, c1: 2, c2: 2 }, [['제목']], cols, ROWS, { ...CTX, raw })
    expect(intoText.edits).toEqual([{ itemId: 10, field: 'fields.memo', value: '제목' }])
    const fromOutside = planPaste({ r1: 0, r2: 0, c1: 0, c2: 0 }, [['붙여넣은\n두 줄']], cols, ROWS, CTX)
    expect(fromOutside.edits).toEqual([{ itemId: 10, field: 'fields.content', value: '붙여넣은\n두 줄' }])
  })
})

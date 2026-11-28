import { describe, expect, it } from 'vitest'
import type { ColumnDef } from '../grid/columns'
import { fillTemplate } from './api'
import { bodyColumn, fieldColumns, fieldRows, pageOf, pageSizeOf, shownText } from './model'

const col = (key: string, kind: ColumnDef['kind'], fieldType?: ColumnDef['fieldType']): ColumnDef =>
  ({ key, label: key, kind, fieldType, readOnly: false, required: false, width: 100 })

describe('문서로 보기 model', () => {
  const cols = [
    col('rowNum', 'core'), col('code', 'core'), col('name', 'core'), col('status', 'core', 'SELECT'), col('fields.note', 'field', 'LONG_TEXT'),
    col('fields.content', 'field', 'RICH_TEXT'), col('fields.pri', 'field', 'SELECT'), col('link:REQ_ITEM:out', 'link'), col('count:comments', 'count'),
  ]

  it('reads the first rich text as the body, else the first long text', () => {
    expect(bodyColumn(cols)?.key).toBe('fields.content')
    expect(bodyColumn(cols.filter((c) => c.fieldType !== 'RICH_TEXT'))?.key).toBe('fields.note')
    expect(bodyColumn([col('code', 'core')])).toBeNull()
  })

  it('tables the other shown fields in view order, without code, name, body, links and counts', () => {
    expect(fieldColumns(cols, bodyColumn(cols)).map((c) => c.key)).toEqual(['status', 'fields.note', 'fields.pri'])
  })

  it('puts two short fields to a row and a long text on a row of its own', () => {
    const rows = fieldRows([col('a', 'core'), col('b', 'field', 'LONG_TEXT'), col('c', 'core'), col('d', 'core'), col('e', 'core')])
    expect(rows.map((r) => r.map((c) => c.key))).toEqual([['a'], ['b'], ['c', 'd'], ['e']])
  })

  it('pages the sections and says which of how many it shows', () => {
    const all = Array.from({ length: 120 }, (_, i) => i)
    const second = pageOf(all, 2, 50)
    expect([second.first, second.last, second.pages, second.items[0]]).toEqual([51, 100, 3, 50])
    expect(shownText(second)).toBe('전체 120건 중 51~100번째')
    expect(pageOf(all, 9, 50).page).toBe(3)
    expect(shownText(pageOf(all.slice(0, 12), 1, 50))).toBe('12건')
    expect(shownText(pageOf([], 1, 50))).toBe('0건')
    expect([pageSizeOf('200'), pageSizeOf('7'), pageSizeOf(null)]).toEqual([200, 100, 100])
  })

  it('fills a title in, and leaves out the brackets of a 기준선 it has not', () => {
    const v = { project: '신원장', list: '화면', biz: '증거금', baseline: null, date: '2026-11-29' }
    expect(fillTemplate('{프로젝트} {목록} 정의서', v)).toBe('신원장 화면 정의서')
    expect(fillTemplate('{목록} 정의서 ({기준선})', v)).toBe('화면 정의서')
    expect(fillTemplate('{목록} 정의서 ({기준선})', { ...v, baseline: '설계 확정' })).toBe('화면 정의서 (설계 확정)')
    expect(fillTemplate('[{업무}] {날짜} {모름}', v)).toBe('[증거금] 2026-11-29 {모름}')
  })
})

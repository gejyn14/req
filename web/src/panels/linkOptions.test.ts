import { describe, expect, it } from 'vitest'
import { attrEditors, itemLinks, linkOptions, withCrud } from './linkOptions'
import { link, ref, TEST_META } from './testing'

describe('linkOptions', () => {
  it('offers the link types valid for the item in either direction, labelled as seen from it', () => {
    expect(linkOptions(TEST_META, 'SCREEN').map((o) => [o.label, o.type, o.dir, o.otherType])).toEqual([
      ['관련 요구사항 (BA 요구사항)', 'REQ_ITEM', 'in', 'BA_REQ'],
      ['관련 요구사항 (IT 요건)', 'REQ_ITEM', 'in', 'IT_REQ'],
      ['사용 (프로그램)', 'USES', 'out', 'PROGRAM'],
      ['단위테스트 (단위테스트 케이스)', 'TESTS', 'out', 'UNIT_TEST'],
    ])
    expect(linkOptions(TEST_META, 'PROGRAM').filter((o) => o.type === 'USES').map((o) => o.label)).toEqual([
      '사용처 (화면)', '사용 (프로그램)', '사용처 (프로그램)', '사용 (테이블)', '사용 (인터페이스)',
    ])
  })

  it('an IT 요건 links to 산출물, to one 원장 목표 and to BA 요구사항, never to a 현업 요구사항', () => {
    expect(linkOptions(TEST_META, 'IT_REQ').map((o) => [o.label, o.type, o.dir, o.otherType])).toEqual([
      ['반영 항목 (엔터티)', 'REQ_ITEM', 'out', 'ENTITY'],
      ['반영 항목 (화면)', 'REQ_ITEM', 'out', 'SCREEN'],
      ['반영 항목 (화면 IO 항목)', 'REQ_ITEM', 'out', 'SCREEN_IO'],
      ['반영 항목 (프로세스명세서)', 'REQ_ITEM', 'out', 'PROCESS'],
      ['반영 항목 (프로그램)', 'REQ_ITEM', 'out', 'PROGRAM'],
      ['반영 항목 (테이블)', 'REQ_ITEM', 'out', 'TABLE'],
      ['원장 목표 (원장 목표)', 'GOAL_IT', 'in', 'GOAL'],
      ['관련 BA 요구사항 (BA 요구사항)', 'IT_BA', 'out', 'BA_REQ'],
    ])
  })

  it('a lateral type (ERD 관계) is offered once', () => {
    expect(linkOptions(TEST_META, 'TABLE').filter((o) => o.type === 'ERD_REL')).toEqual([
      { key: 'ERD_REL:out:TABLE', type: 'ERD_REL', dir: 'out', otherType: 'TABLE', label: '관계 (테이블)' },
    ])
  })

  it('CRUD only on 프로그램 → 테이블 사용; cardinality and label only on ERD 관계', () => {
    expect(attrEditors('USES', 'PROGRAM', 'TABLE')).toEqual(['crud'])
    expect(attrEditors('USES', 'SCREEN', 'PROGRAM')).toEqual([])
    expect(attrEditors('USES', 'PROGRAM', 'PROGRAM')).toEqual([])
    expect(attrEditors('ERD_REL', 'TABLE', 'TABLE')).toEqual(['cardinality', 'label'])
    expect(attrEditors('TESTS', 'TABLE', 'UNIT_TEST')).toEqual([])
  })

  it('a CRUD change keeps the other attrs (PATCH replaces the whole map) and drops an empty set', () => {
    expect(withCrud({ crud: 'R', note: 1 }, 'C', true)).toEqual({ crud: 'CR', note: 1 })
    expect(withCrud({ crud: 'CR' }, 'C', false)).toEqual({ crud: 'R' })
    expect(withCrud({ crud: 'R', x: 2 }, 'R', false)).toEqual({ x: 2 })
    expect(withCrud({}, 'D', true)).toEqual({ crud: 'D' })
  })

  it('the item\'s links, each with the other end and the label as seen from the item', () => {
    const s = ref(1, 'SCREEN', 'S1')
    const p = ref(2, 'PROGRAM', 'P1')
    const b = ref(3, 'BA_REQ', 'R1')
    const t = ref(4, 'TABLE', 'T1')
    const links = [link(10, 'USES', s, p), link(11, 'REQ_ITEM', b, s), link(12, 'USES', p, t, { crud: 'R' })]
    expect(itemLinks(TEST_META, links, 1).map((l) => [l.link.id, l.label, l.other.code, l.dir])).toEqual([
      [11, '관련 요구사항', 'R1', 'in'],
      [10, '사용', 'P1', 'out'],
    ])
  })
})

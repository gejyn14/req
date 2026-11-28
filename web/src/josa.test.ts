import { describe, expect, it } from 'vitest'
import { josa } from './josa'

describe('josa', () => {
  it('reads a code by its last digit or letter, as the server does', () => {
    expect(josa('TBL-00139', '을/를')).toBe('를')
    expect(josa('REQ-B-0001', '은/는')).toBe('은')
    expect(josa('TB_COL', '이/가')).toBe('이')
    expect(josa('CUST_ID', '이/가')).toBe('가')
  })

  it('skips a closing quote, and ㄹ takes 로', () => {
    expect(josa("'설계 매핑'", '을/를')).toBe('을')
    expect(josa('기준선 ‘현행 기준선’', '을/를')).toBe('을')
    expect(josa('반려 사유', '을/를')).toBe('를')
    expect(josa('REQ-H-0007', '이/가')).toBe('이')
    expect(josa('테이블', '으로/로')).toBe('로')
    expect(josa('화면', '으로/로')).toBe('으로')
    expect(josa('엔터티', '과/와')).toBe('와')
  })
})

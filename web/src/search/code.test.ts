import { describe, expect, it } from 'vitest'
import { namesCode } from './code'

describe('namesCode', () => {
  it('takes the code in any case, or typed without its zeros, as the search at the top does', () => {
    expect(namesCode('tbl-153', 'TBL-0153')).toBe(true)
    expect(namesCode('TBL-153', 'TBL-00000153')).toBe(true)
    expect(namesCode('tb_cust', 'TB_CUST')).toBe(true)
    expect(namesCode('tmp-scr-1', 'TMP-SCR-0001')).toBe(true)
    expect(namesCode('tbl-153', 'TBL-1530'), 'another number').toBe(false)
    expect(namesCode('tbl-153', 'TBL-0154')).toBe(false)
    expect(namesCode('tbl-0153', 'TBL-153'), 'zeros are not taken away').toBe(false)
    expect(namesCode('tbl-153', 'TBX-0153')).toBe(false)
    expect(namesCode('tbl-1', 'TBL-000000001'), 'past the 8 digits a code is numbered in').toBe(false)
  })
})

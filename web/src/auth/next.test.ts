import { describe, expect, it } from 'vitest'
import { loginPath, safeNext } from './next'

const ORIGIN = 'https://req.example'

describe('loginPath', () => {
  it('carries the address, except for 내 할 일 and the login page itself', () => {
    expect(loginPath('/items/20?tab=links')).toBe('/login?next=%2Fitems%2F20%3Ftab%3Dlinks')
    expect(loginPath('/')).toBe('/login')
    expect(loginPath('/login?next=%2Fitems%2F20')).toBe('/login?next=%2Fitems%2F20')
  })
})

describe('safeNext', () => {
  it('takes a path on this site, with its query and hash', () => {
    expect(safeNext('/items/20?tab=links#c-3', ORIGIN)).toBe('/items/20?tab=links#c-3')
    expect(safeNext('/lists/SCREEN?mine=1', ORIGIN)).toBe('/lists/SCREEN?mine=1')
  })

  it('refuses another site, however it is written', () => {
    for (const raw of ['https://evil.example/x', '//evil.example/x', '/\\evil.example/x', '/\t/evil.example', 'javascript:alert(1)', 'items/20', '', null]) {
      expect(safeNext(raw, ORIGIN), String(raw)).toBeNull()
    }
  })

  it('refuses the login page, which would only ask again', () => {
    expect(safeNext('/login?next=%2F', ORIGIN)).toBeNull()
  })
})

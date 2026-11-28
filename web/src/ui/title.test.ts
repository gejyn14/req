import { describe, expect, it } from 'vitest'
import { routeTitle } from './title'

describe('routeTitle', () => {
  it('names the fixed pages and leaves lists and items to name themselves', () => {
    expect(routeTitle('/')).toBe('내 할 일')
    expect(routeTitle('/status/weekly')).toBe('주간 보고')
    expect(routeTitle('/write/12')).toBe('요구사항 쓰기')
    expect(routeTitle('/lists/SCREEN')).toBeNull()
    expect(routeTitle('/lists/SCREEN/document')).toBe('문서로 보기')
    expect(routeTitle('/items/7')).toBeNull()
    expect(routeTitle('/items/7/spec')).toBeNull()
  })
})

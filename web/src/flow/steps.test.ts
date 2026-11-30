import { describe, expect, it } from 'vitest'
import { statusSteps } from './steps'

describe('statusSteps', () => {
  it('lays a type\'s statuses out as the way forward, and where an action sends it back beside the end', () => {
    expect(statusSteps(['작성중', '확인요청', '확인완료', '보완요청'])).toEqual({ line: ['작성중', '확인요청', '확인완료'], back: ['보완요청'] })
    expect(statusSteps(['작성중', '제출', '분석중', '반영완료', '반려'])).toEqual({ line: ['작성중', '제출', '분석중', '반영완료'], back: ['반려'] })
  })

  it('a type without a way back is one line, and no statuses none', () => {
    expect(statusSteps(['작성중', '검토중', '확정'])).toEqual({ line: ['작성중', '검토중', '확정'], back: [] })
    expect(statusSteps([])).toEqual({ line: [], back: [] })
  })
})

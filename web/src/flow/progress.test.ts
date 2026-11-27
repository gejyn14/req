import { describe, expect, it } from 'vitest'
import { progressLine, type Part, type Progress } from './progress'

const kim = { id: 7, name: 'd1ba006' }
const lee = { id: 8, name: '이분석' }

function progress(over: Partial<Progress>): Progress {
  return {
    itemId: 1, status: '분석중', submittedAt: '2026-11-20T01:00:00Z', statusAt: null, analyst: { user: kim, since: '2026-11-21T02:00:00Z' },
    ba: [], rejection: null, changedAt: '2026-11-21T02:00:00Z', ...over,
  }
}

/** The line as it reads: a person by their name. */
const text = (parts: Part[]) => parts.map((p) => (typeof p === 'string' ? p : p.person.name)).join('')

describe('progressLine', () => {
  it.each<[string, Partial<Progress>, string]>([
    ['작성중', { status: '작성중', submittedAt: null, analyst: null }, '아직 제출하지 않았습니다.'],
    ['제출, nobody has it yet', { status: '제출', analyst: null }, '11/20 제출. BA가 분석을 시작하기를 기다립니다.'],
    ['제출 again, its BA known from before', { status: '제출', submittedAt: '2026-11-22T01:00:00Z', analyst: { user: kim, since: null } },
      '11/22 제출. d1ba006님이 분석을 시작하기를 기다립니다.'],
    ['분석중 with no BA 요구사항', {}, '11/20 제출. d1ba006님이 11/21에 분석을 시작했습니다. BA 요구사항은 아직 없습니다.'],
    ['분석중 with one', { ba: [{ status: '작성중', count: 1 }] }, '11/20 제출. d1ba006님이 11/21에 분석을 시작했습니다. BA 요구사항 1건 작성중.'],
    ['분석중 with several in two states', { ba: [{ status: '작성중', count: 1 }, { status: '확인요청', count: 1 }] },
      '11/20 제출. d1ba006님이 11/21에 분석을 시작했습니다. BA 요구사항 2건 중 1건 확인 대기, 1건 작성중.'],
    ['분석중 with several in one state', { ba: [{ status: '작성중', count: 3 }] },
      '11/20 제출. d1ba006님이 11/21에 분석을 시작했습니다. BA 요구사항 3건 모두 작성중.'],
    ['분석중 with all four states, 확인 대기 first', {
      ba: [{ status: '확인완료', count: 2 }, { status: '작성중', count: 1 }, { status: '보완요청', count: 1 }, { status: '확인요청', count: 3 }],
    }, '11/20 제출. d1ba006님이 11/21에 분석을 시작했습니다. BA 요구사항 7건 중 3건 확인 대기, 1건 보완요청, 1건 작성중, 2건 확인완료.'],
    ['분석중, its BA the 담당 of a linked BA 요구사항', { analyst: { user: lee, since: null }, ba: [{ status: '확인요청', count: 1 }] },
      '11/20 제출. 담당 BA는 이분석님입니다. BA 요구사항 1건 확인 대기.'],
    ['분석중 with no BA known and no 제출 recorded', { submittedAt: null, analyst: null }, '담당 BA는 아직 없습니다. BA 요구사항은 아직 없습니다.'],
    ['반려, with the reason', {
      status: '반려', analyst: null, rejection: { by: kim, at: '2026-11-22T03:00:00Z', reason: '근거 자료가 없습니다.' },
    }, '11/20 제출. d1ba006님이 11/22에 반려했습니다. 사유: 근거 자료가 없습니다.'],
    ['반려 with no 반려 recorded', { status: '반려', analyst: null }, '11/20 제출. 반려되었습니다.'],
    ['반영완료', { status: '반영완료', statusAt: '2026-11-25T05:00:00Z', ba: [{ status: '확인완료', count: 2 }] },
      '11/20 제출. d1ba006님이 11/21에 분석을 시작했습니다. BA 요구사항 2건 모두 확인완료. 11/25 반영완료.'],
  ])('%s', (_, over, line) => {
    expect(text(progressLine(progress(over)))).toBe(line)
  })

  it('names the 담당 BA and the one who rejected as people, to open, not as text', () => {
    expect(progressLine(progress({})).filter((p) => typeof p !== 'string')).toEqual([{ person: kim }])
    const rejected = progressLine(progress({ status: '반려', analyst: null, rejection: { by: lee, at: '2026-11-22T03:00:00Z', reason: '없음' } }))
    expect(rejected.filter((p) => typeof p !== 'string')).toEqual([{ person: lee }])
  })

  it('reads the dates in Seoul', () => {
    expect(text(progressLine(progress({ status: '제출', submittedAt: '2026-11-20T15:30:00Z', analyst: null })))).toMatch(/^11\/21 제출\./)
  })
})

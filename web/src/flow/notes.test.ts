import { describe, expect, it } from 'vitest'
import type { HistoryEntry } from '../api/types'
import { causeLabel, eventNote } from './notes'

const names = new Map([[7, '김현업'], [8, '이현업']])

function row(over: Partial<HistoryEntry>): HistoryEntry {
  return {
    id: 1, itemId: 10, batchId: 'b', changedBy: 3, changedByName: '박BA', changedAt: '2026-11-25T00:00:00Z',
    op: 'EVENT', field: null, oldValue: null, newValue: null, cause: null, ...over,
  }
}

describe('causeLabel', () => {
  it('names the action a person took', () => {
    expect(causeLabel('CONFIRM')).toBe('확인')
    expect(causeLabel('REQUEST_CONFIRM')).toBe('확인요청')
    expect(causeLabel('REJECT')).toBe('반려')
  })

  it('marks an automatic transition with its rule', () => {
    expect(causeLabel('AUTO:ALL_CONFIRMED')).toBe('자동 · 모두 확인')
    expect(causeLabel('AUTO:CONTENT_CHANGED')).toBe('자동 · 내용 변경')
    expect(causeLabel('AUTO:ROLLUP')).toBe('자동 · 연결된 요구사항 상태')
    expect(causeLabel('AUTO:SOMETHING_NEW')).toBe('자동 · SOMETHING_NEW')
  })

  it('names the 현행 분석 run that wrote a row, and a proposal a person applied', () => {
    expect(causeLabel('ANALYSIS:17:현행 분석 2026-12-01')).toBe('현행 분석 2026-12-01')
    expect(causeLabel('PROPOSAL:18:현행 분석 2026-12-08')).toBe('제안 적용 · 현행 분석 2026-12-08')
  })

  it('is null for a row the workflow did not write', () => {
    expect(causeLabel(null)).toBeNull()
    expect(causeLabel(undefined)).toBeNull()
    expect(causeLabel('')).toBeNull()
  })
})

describe('eventNote', () => {
  it('a roll-up says what held and the status it set', () => {
    expect(eventNote(row({ field: 'rollup', newValue: { rule: 'GOAL_DONE', to: '완료', why: '현업 요구사항이 모두 반영완료 또는 반려입니다.' }, cause: 'AUTO:ROLLUP' }), names))
      .toEqual({ op: '자동 · 상태', field: '상태', text: '현업 요구사항이 모두 반영완료 또는 반려입니다. 완료로 바꿨습니다.' })
    expect(eventNote(row({ field: 'rollup', newValue: { rule: 'GOAL_DONE', to: '진행중', why: '반영완료 또는 반려가 아닌 현업 요구사항이 있습니다.' } }), names)?.text)
      .toBe('반영완료 또는 반려가 아닌 현업 요구사항이 있습니다. 진행중으로 바꿨습니다.')
  })

  it('a review says which 현행 분석 was confirmed; a dismissed proposal its field and value', () => {
    expect(eventNote(row({ field: 'review', newValue: { run: '현행 분석 2026-12-01' } }), names))
      .toEqual({ op: '검토 완료', field: '현행 분석', text: '현행 분석 2026-12-01' })
    expect(eventNote(row({ field: 'proposal', oldValue: { field: 'link:USES:out', value: ['PGM-1', 'PGM-2'] } }), names))
      .toEqual({ op: '제안 무시', field: 'link:USES:out', text: 'PGM-1, PGM-2', address: 'link:USES:out' })
    expect(eventNote(row({ field: 'proposal', oldValue: { field: 'document', value: { version: 3, name: '현행 분석 2026-12-08' } } }), names)?.text)
      .toBe('문서 버전 현행 분석 2026-12-08')
  })

  it('a round says its number, why it opened and who was asked', () => {
    const n = eventNote(row({ field: 'round', newValue: { round: 2, reason: 'CONTENT_CHANGED', recipients: [7, 8] }, cause: 'AUTO:CONTENT_CHANGED' }), names)
    expect(n).toEqual({ op: '확인요청', field: '2차 확인', text: '내용 변경 · 확인할 사람: 김현업, 이현업' })
    expect(eventNote(row({ field: 'round', newValue: { round: 1, reason: 'REQUEST', recipients: [9] } }), names)?.text)
      .toBe('확인요청 · 확인할 사람: 사용자 9')
  })

  it('an answer says who answered what', () => {
    expect(eventNote(row({ field: 'answer', newValue: { round: 1, user: 7, answer: 'CONFIRMED' } }), names))
      .toEqual({ op: '답변', field: '1차 확인', text: '김현업 확인' })
    expect(eventNote(row({ field: 'answer', newValue: { round: 3, user: 8, answer: 'REVISION' } }), names)?.text).toBe('이현업 보완요청')
  })

  it('answers cleared by a content change say whose', () => {
    expect(eventNote(row({ field: 'answer', oldValue: { round: 1, users: [7, 8] }, newValue: null, cause: 'AUTO:CONTENT_CHANGED' }), names))
      .toEqual({ op: '답변 초기화', field: '1차 확인', text: '내용이 바뀌어 다시 확인할 사람: 김현업, 이현업' })
  })

  it('is null for a row that is not an event', () => {
    expect(eventNote(row({ op: 'UPDATE', field: 'status', newValue: '확인완료' }), names)).toBeNull()
  })

  it('영향확인 cleared says which changes the user looked at', () => {
    expect(eventNote(row({ field: 'impact', oldValue: { sources: ['SCR-0003', 'TBL-0012'] } }), names))
      .toEqual({ op: '영향확인', field: '영향', text: '확인: SCR-0003, TBL-0012' })
  })

  it('해당 없음 says why, a new reason the old one, and its undo the reason it had', () => {
    expect(eventNote(row({ field: 'not_applicable', newValue: { reason: '현행 화면 그대로' } }), names))
      .toEqual({ op: '해당 없음', field: '누락 점검', text: '현행 화면 그대로' })
    expect(eventNote(row({ field: 'not_applicable', oldValue: { reason: '기술 컬럼' }, newValue: { reason: '공통 화면' } }), names))
      .toEqual({ op: '해당 없음', field: '누락 점검', text: '공통 화면 (이전 사유: 기술 컬럼)' })
    expect(eventNote(row({ field: 'not_applicable', oldValue: { reason: '기술 컬럼' } }), names))
      .toEqual({ op: '누락으로 되돌리기', field: '누락 점검', text: '이전 사유: 기술 컬럼' })
  })

  it('an event it does not know still reads as one', () => {
    expect(eventNote(row({ field: 'later', newValue: { any: 1 } }), names)).toEqual({ op: '진행', field: 'later', text: '' })
  })
})

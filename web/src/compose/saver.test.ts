import { describe, expect, it, vi } from 'vitest'
import type { Batch, BatchResult } from '../api/types'
import { emptyDraft, missing } from './draft'
import { DraftSaver } from './saver'

const ok = (createdIds: (number | null)[] = []): BatchResult => ({ batchId: 'b', createdIds, rejected: [] })

describe('DraftSaver', () => {
  it('a save started while the first is on its way waits for it: one create, then the edit of what changed since', async () => {
    let answer: (r: BatchResult) => void = () => {}
    const post = vi.fn((_p: string, b: Batch) => (b.creates ? new Promise<BatchResult>((r) => (answer = r)) : Promise.resolve(ok())))
    const s = new DraftSaver(1, null, emptyDraft(null), post)
    const first = s.save({ ...emptyDraft(3), name: '한도 알림' })
    const second = s.save({ ...emptyDraft(3), name: '한도 초과 알림', dept: '운영팀' })
    await Promise.resolve()
    expect(post).toHaveBeenCalledOnce()
    answer(ok([12]))
    expect(await first).toMatchObject({ ok: true })
    expect(await second).toMatchObject({ ok: true })
    expect(post.mock.calls.map(([, b]) => b)).toEqual([
      { creates: [{ type: 'BIZ_REQ', values: { name: '한도 알림', biz: 3 } }] },
      { edits: [{ itemId: 12, field: 'name', value: '한도 초과 알림' }, { itemId: 12, field: 'fields.requester_dept', value: '운영팀' }] },
    ])
    expect(await s.save({ ...emptyDraft(3), name: '한도 초과 알림', dept: '운영팀' })).toEqual({ ok: true, errors: [], item: null })
    expect(post).toHaveBeenCalledTimes(2)
  })

  it('a part the server refuses is named and sent again next time; the others count as saved', async () => {
    const post = vi.fn(async (): Promise<BatchResult> => ({
      batchId: 'b', createdIds: [],
      rejected: [{ createIndex: null, itemId: 12, field: 'fields.desired_date', code: 'INVALID_DATE', message: '날짜가 아닙니다.' }],
    }))
    const s = new DraftSaver(1, 12, emptyDraft(3), post)
    const r = await s.save({ ...emptyDraft(3), name: '이름', date: '2026-13-40' })
    expect(r).toEqual({ ok: false, errors: ['희망 일자: 날짜가 아닙니다.'], item: null })
    await s.save({ ...emptyDraft(3), name: '이름', date: '2026-12-01' })
    expect(post.mock.calls[1]).toEqual(['/api/projects/1/batch', { edits: [{ itemId: 12, field: 'fields.desired_date', value: '2026-12-01' }] }])
  })

  it('a create the server refuses leaves nothing created and says why', async () => {
    const post = vi.fn(async (): Promise<BatchResult> => ({
      batchId: 'b', createdIds: [null], rejected: [{ createIndex: 0, itemId: null, field: null, code: 'FORBIDDEN', message: '권한이 없습니다.' }],
    }))
    const s = new DraftSaver(1, null, emptyDraft(null), post)
    expect(await s.save({ ...emptyDraft(3), name: '이름' })).toEqual({ ok: false, errors: ['권한이 없습니다.'], item: null })
    expect(s.itemId).toBeNull()
  })
})

describe('missing', () => {
  it('names a required field the 업무 adds that the composer does not show, from the saved values', () => {
    const template = {
      type: 'BIZ_REQ', version: 1, statuses: [],
      fields: [
        { key: 'content', label: '요구 내용', type: 'RICH_TEXT' as const, options: {}, required: false, bizId: null },
        { key: 'impact', label: '영향 범위', type: 'TEXT' as const, options: {}, required: true, bizId: 3 },
      ],
    }
    expect(missing(emptyDraft(3), template)).toEqual(['영향 범위'])
    expect(missing(emptyDraft(3), template, { impact: '전 업무' })).toEqual([])
    expect(missing(emptyDraft(null), null)).toEqual(['업무'])
  })
})

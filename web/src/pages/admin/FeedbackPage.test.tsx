import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { api } from '../../api/http'
import { seoulText } from '../../time'
import { FeedbackPage, type FeedbackView } from './FeedbackPage'

const fresh: FeedbackView = {
  id: 5, projectId: 1, at: '2026-11-25T01:02:00Z', login: 'biz1', displayName: '최현업', role: 'BUSINESS', page: '/lists/BIZ_REQ?item=3',
  buildId: 'b-123', body: '저장 버튼이 안 보여요\n두 번째 줄', status: 'NEW', doneBy: null, doneAt: null,
}
const handled: FeedbackView = {
  ...fresh, id: 4, at: '2026-11-24T01:00:00Z', body: '처리된 의견', status: 'DONE', doneBy: '관리자', doneAt: '2026-11-24T05:00:00Z',
}

let rows: FeedbackView[]

describe('FeedbackPage', () => {
  beforeEach(() => {
    rows = [fresh, handled]
    vi.spyOn(api, 'get').mockImplementation(async (path: string) => {
      const status = new URLSearchParams(path.split('?')[1] ?? '').get('status')
      if (!path.startsWith('/api/admin/feedback')) throw new Error(`unexpected GET ${path}`)
      return rows.filter((f) => status === null || f.status === status)
    })
  })
  afterEach(() => {
    cleanup()
    vi.restoreAllMocks()
  })

  const open = () => render(<MemoryRouter><FeedbackPage /></MemoryRouter>)

  it('lists the new ones first, each with its sender, text, a link to the page they were on and the build', async () => {
    open()
    const table = await screen.findByRole('table', { name: '의견' })
    const body = [...table.querySelectorAll('tbody tr')]
    expect(body).toHaveLength(1)
    const row = body[0] as HTMLElement
    expect(row.textContent).toContain(seoulText(fresh.at))
    expect(row.textContent).toContain('최현업')
    expect(row.textContent).toContain('현업')
    expect(row.textContent).toContain('저장 버튼이 안 보여요\n두 번째 줄')
    expect(within(row).getByRole('link', { name: '/lists/BIZ_REQ?item=3' }).getAttribute('href')).toBe('/lists/BIZ_REQ?item=3')
    expect(row.textContent).toContain('b-123')
  })

  it('marks one done, which takes it off the new list, and shows who handled it under 처리 완료', async () => {
    const post = vi.spyOn(api, 'post').mockImplementation(async () => {
      rows = [{ ...fresh, status: 'DONE', doneBy: '관리자', doneAt: '2026-11-25T02:00:00Z' }, handled]
      return rows[0]
    })
    open()
    const table = await screen.findByRole('table', { name: '의견' })
    fireEvent.click(within(table).getByRole('button', { name: '완료로 표시' }))
    expect(post).toHaveBeenCalledWith('/api/admin/feedback/5/done')
    await waitFor(() => expect(screen.getByText('의견이 없습니다.')).toBeTruthy())

    fireEvent.click(screen.getByRole('button', { name: '처리 완료' }))
    const done = await screen.findByRole('table', { name: '의견' })
    await waitFor(() => expect(done.querySelectorAll('tbody tr')).toHaveLength(2))
    expect(done.textContent).toContain(`관리자 · ${seoulText('2026-11-25T02:00:00Z')}`)
  })
})

import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { api } from '../../api/http'
import { resetMetaCache } from '../../meta'
import { TEST_META } from '../../panels/testing'
import { CopyFromBiz, type TemplateCopy, type TypeChange } from './TemplateCopy'

const BIZ = [{ id: 3, code: 'B3', name: '업무 3', active: true }, { id: 4, code: 'NEW', name: 'K5 신규팀', active: true }]

const field = (key: string, label: string, type = 'TEXT', required = false) => ({ key, label, type, options: {}, required, bizId: 3 })

const PREVIEW: TypeChange[] = [
  {
    type: 'SCREEN', hide: [{ key: 'job_no', label: '업무번호' }], show: [{ key: 'menu_path', label: '메뉴 경로' }],
    add: [field('f9', '관련 규정', 'TEXT', true)], own: ['신규팀 메모'],
  },
  { type: 'PROGRAM', hide: [{ key: 'source_path', label: '소스 위치' }], show: [], add: [], own: [] },
]

const COPY: TemplateCopy = {
  id: 7, from: { id: 3, name: '업무 3' }, to: { id: 4, name: 'K5 신규팀' }, by: { id: 9, name: '한피엠' }, at: '2026-11-28T01:02:00Z',
  undoneBy: null, undoneAt: null, changes: [PREVIEW[0]],
}

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  resetMetaCache()
})

function answer(history: TemplateCopy[]) {
  return vi.spyOn(api, 'get').mockImplementation((async (path: string) => {
    if (path === '/api/meta') return TEST_META
    if (path === '/api/admin/projects/1/template-copies/preview?from=3&to=4') return PREVIEW
    if (path === '/api/admin/projects/1/template-copies?biz=4') return history
    if (path === '/api/admin/projects/1/template-copies/7/undo') {
      return { filled: 3, fields: [{ type: 'SCREEN', key: 'f21', label: '관련 규정', filled: 2 }, { type: 'PROGRAM', key: 'f22', label: '배치 주기', filled: 1 }] }
    }
    throw new Error(path)
  }) as typeof api.get)
}

describe('CopyFromBiz', () => {
  it('picking a 업무 shows what changes per type; the chosen types are copied in one step', async () => {
    answer([])
    const post = vi.spyOn(api, 'post').mockResolvedValue(COPY)
    const onCopied = vi.fn()
    render(<CopyFromBiz projectId={1} target={4} bizList={BIZ} onCopied={onCopied} />)
    const from = screen.getByRole('combobox', { name: '복사해 올 업무' })
    expect(within(from).getAllByRole('option').map((o) => o.textContent)).toEqual(['고르기', '업무 3'])
    fireEvent.change(from, { target: { value: '3' } })

    const table = await screen.findByRole('table', { name: '복사하면 바뀌는 것' })
    const screenRow = await within(table).findByRole('row', { name: /화면/ })
    expect(screenRow.textContent).toContain('숨김업무번호')
    expect(screenRow.textContent).toContain('다시 보임메뉴 경로')
    expect(screenRow.textContent).toContain('추가관련 규정 (짧은 글, 필수)')
    expect(screenRow.textContent).toContain('그대로 둠신규팀 메모')
    expect(screen.getByText(/상태는 프로젝트 공통이라 복사하지 않습니다/)).toBeTruthy()

    fireEvent.click(within(table).getByRole('checkbox', { name: '프로그램 복사' }))
    fireEvent.click(screen.getByRole('button', { name: '고른 1종 복사' }))
    await waitFor(() => expect(post).toHaveBeenCalledWith('/api/admin/projects/1/template-copies', { from: 3, to: 4, types: ['SCREEN'] }))
    expect(onCopied).toHaveBeenCalled()
  })

  it('lists the copies into the 업무 with who and when, and undoes one', async () => {
    answer([COPY])
    const post = vi.spyOn(api, 'post').mockResolvedValue({ ...COPY, undoneBy: { id: 9, name: '한피엠' }, undoneAt: '2026-11-28T01:05:00Z' })
    const onCopied = vi.fn()
    render(<CopyFromBiz projectId={1} target={4} bizList={BIZ} onCopied={onCopied} />)
    const history = await screen.findByRole('list', { name: '복사 기록' })
    const row = await within(history).findByRole('listitem')
    expect(row.textContent).toContain('한피엠')
    expect(row.textContent).toContain('업무 3에서 복사')
    expect(row.textContent).toContain('화면: 숨김 1, 다시 보임 1, 추가 1')
    const undo = within(row).getByRole('button', { name: '되돌리기' })
    undo.focus()
    fireEvent.click(undo)
    const ask = await screen.findByRole('alertdialog', { name: '업무 3에서 복사한 것을 되돌릴까요?' })
    expect(ask.textContent, 'asks first, saying what leaves the lists and how many items hold a value there').toContain(
      '되돌리면 화면의 관련 규정, 프로그램의 배치 주기 칸이 이 업무의 목록에서 빠집니다. 값이 있는 항목 3개. 값은 지우지 않고 남겨 둡니다.')
    expect(document.activeElement).toBe(within(ask).getByRole('button', { name: '취소' }))
    fireEvent.click(within(ask).getByRole('button', { name: '취소' }))
    expect(screen.queryByRole('alertdialog')).toBeNull()
    await waitFor(() => expect(document.activeElement, 'back where it was').toBe(undo))
    expect(post).not.toHaveBeenCalled()

    fireEvent.click(undo)
    fireEvent.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: '되돌리기' }))
    await waitFor(() => expect(post).toHaveBeenCalledWith('/api/admin/projects/1/template-copies/7/undo'))
    expect(onCopied).toHaveBeenCalled()
  })
})

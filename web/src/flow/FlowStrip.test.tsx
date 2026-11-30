import { act, cleanup, fireEvent, render as rtlRender, screen, waitFor, within } from '@testing-library/react'
import type { ReactElement } from 'react'
import { MemoryRouter } from 'react-router'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { api, ApiError } from '../api/http'
import type { FlowView } from '../api/types'
import { gridItem } from '../grid/testing'
import { FlowStrip } from './FlowStrip'

// The strip's ? links into 도움말.
const render = (ui: ReactElement) => rtlRender(ui, { wrapper: MemoryRouter })

const NO_FLAGS = { reasons: [], canAck: false }

const requested: FlowView = {
  itemId: 1,
  status: '확인요청',
  actions: [
    { action: 'CONFIRM', label: '확인', needsText: false, refusal: null },
    { action: 'ASK_REVISION', label: '보완요청', needsText: true, refusal: null },
  ],
  round: {
    id: 4, seq: 2, requestedBy: { id: 3, name: '박BA' }, requestedAt: '2026-11-25T00:00:00Z', reason: 'CONTENT_CHANGED', reasonLabel: '내용 변경', open: true,
    outcomeLabel: null,
    recipients: [
      { user: { id: 7, name: '김현업' }, answer: 'CONFIRMED', answerLabel: '확인', answeredAt: '2026-11-25T00:01:00Z', active: true, left: null },
      { user: { id: 8, name: '이현업' }, answer: null, answerLabel: '대기', answeredAt: null, active: true, left: '조회 역할' },
      { user: { id: 9, name: '최현업' }, answer: null, answerLabel: '대기', answeredAt: null, active: false, left: '비활성' },
    ],
  },
  impact: NO_FLAGS,
}

const confirmed: FlowView = { ...requested, status: '확인완료', actions: [], round: { ...requested.round!, open: false, outcomeLabel: '확인완료' } }

const item = gridItem(1, { type: 'BA_REQ', status: '확인요청', version: 4 })

/** 확인, then 확인 again in the dialog that asks once. */
async function confirmOnce() {
  fireEvent.click(await screen.findByRole('button', { name: '확인' }))
  fireEvent.click(within(await screen.findByRole('dialog', { name: '확인할까요?' })).getByRole('button', { name: '확인' }))
}

describe('FlowStrip', () => {
  afterEach(() => {
    cleanup()
    vi.restoreAllMocks()
  })

  it('shows the status, the actions and the round with each recipient\'s answer', async () => {
    vi.spyOn(api, 'get').mockResolvedValue(requested)
    render(<FlowStrip item={item} workflow again="" />)
    const strip = await screen.findByRole('region', { name: '진행' })
    expect(await within(strip).findByRole('button', { name: '확인' })).toBeTruthy()
    expect(within(strip).getByLabelText('상태').textContent).toBe('확인요청')
    const round = within(strip).getByLabelText('확인 회차')
    expect(round.textContent).toContain('2차 확인요청입니다. 박BA님이 내용을 바꿔 다시 묻습니다. 답을 기다립니다.')
    expect(within(round).getAllByRole('listitem').map((li) => li.textContent)).toEqual(['김현업 확인', '이현업 대기 (조회 역할)', '최현업 대기 (비활성)'])
    expect(api.get).toHaveBeenCalledWith('/api/items/1/flow')
  })

  it('a 현업 asked to confirm reads the BA\'s text and the round first, then answers a question: 확인 primary, 40px, under them', async () => {
    vi.spyOn(api, 'get').mockResolvedValue({
      ...requested, origins: [{ id: 30, code: 'REQ-H-30', name: '이자 미리 보기', content: '만기 전에 이자를 알고 싶습니다.' }],
    } satisfies FlowView)
    const ba = { ...item, fields: { content: '해지일을 고르면 이자와 세금을 보여 준다.' } }
    render(<FlowStrip item={ba} workflow again="" />)
    const strip = await screen.findByRole('region', { name: '진행' })
    const ask = await within(strip).findByRole('group', { name: '원하신 내용과 맞나요?' })
    expect(within(ask).getAllByRole('button').map((b) => [b.textContent, b.className])).toEqual([['확인', 'btn primary'], ['보완요청', 'btn']])
    expect(ask.textContent).toContain('보완요청은 무엇이 다른지 적어 BA에게 돌려보냅니다.')
    const read = within(strip).getByRole('region', { name: 'BA가 정리한 내용' })
    expect(read.textContent).toContain('해지일을 고르면 이자와 세금을 보여 준다.')
    // Read top to bottom: what the 현업 wrote, what the BA made of it, the round, then the answer.
    const order = [within(strip).getByRole('region', { name: '원래 현업 요구사항' }), read, within(strip).getByLabelText('확인 회차'), ask]
    for (let i = 1; i < order.length; i++) expect(order[i - 1].compareDocumentPosition(order[i])).toBe(Node.DOCUMENT_POSITION_FOLLOWING)
    // The status is words beside its label, not one more chip beside the buttons.
    expect(within(strip).getByLabelText('상태').closest('.flowacts')).toBeNull()
  })

  it('another\'s action is not asked as a question: the forward one is primary, a step back is not', async () => {
    vi.spyOn(api, 'get').mockResolvedValue({
      itemId: 1, status: '제출', round: null, impact: NO_FLAGS, actions: [
        { action: 'START_ANALYSIS', label: '분석 시작', needsText: false, refusal: null },
        { action: 'REJECT', label: '반려', needsText: true, refusal: null },
      ],
    } satisfies FlowView)
    render(<FlowStrip item={gridItem(1, { type: 'BIZ_REQ', status: '제출' })} workflow again="" />)
    const todo = await screen.findByRole('group', { name: '할 일' })
    expect(within(todo).getAllByRole('button').map((b) => [b.textContent, b.className])).toEqual([['분석 시작', 'btn primary'], ['반려', 'btn']])
    cleanup()
    vi.mocked(api.get).mockResolvedValue({ ...confirmed, actions: [{ action: 'UNCONFIRM', label: '확인 취소', needsText: false, refusal: null }] })
    render(<FlowStrip item={item} workflow again="" />)
    expect((await screen.findByRole('button', { name: '확인 취소' })).className).toBe('btn')
  })

  it('a 현업 요구사항 at 반려 says in its 진행 줄 who rejected it, when and why, beside 재제출', async () => {
    vi.spyOn(api, 'get').mockResolvedValue({
      itemId: 1, status: '반려', actions: [{ action: 'RESUBMIT', label: '재제출', needsText: false, refusal: null }], round: null,
      impact: NO_FLAGS, progress: {
        itemId: 1, status: '반려', submittedAt: '2026-11-24T01:00:00Z', statusAt: '2026-11-25T01:00:00Z', analyst: null, ba: [],
        rejection: { by: { id: 3, name: '박BA' }, at: '2026-11-25T01:00:00Z', reason: '범위 밖입니다.\n다음 차수에 넣으세요.' },
        changedAt: '2026-11-25T01:00:00Z',
      },
    } satisfies FlowView)
    render(<FlowStrip item={gridItem(1, { type: 'BIZ_REQ', status: '반려' })} workflow again="" />)
    const line = await screen.findByRole('group', { name: '진행 줄' })
    expect(line.textContent).toBe('11/24 제출. 박BA님이 11/25에 반려했습니다. 사유: 범위 밖입니다.\n다음 차수에 넣으세요.')
    expect(screen.getByRole('button', { name: '재제출' })).toBeTruthy()
  })

  it('a 현업 요구사항 names its 담당 BA in its 진행 줄, who is asked in a comment, not by phone', async () => {
    vi.spyOn(api, 'get').mockResolvedValue({
      itemId: 1, status: '분석중', actions: [], round: null, impact: NO_FLAGS, progress: {
        itemId: 1, status: '분석중', submittedAt: '2026-11-20T01:00:00Z', statusAt: '2026-11-21T01:00:00Z',
        analyst: { user: { id: 3, name: 'd1ba006' }, since: '2026-11-21T01:00:00Z' },
        ba: [{ status: '작성중', count: 1 }, { status: '확인요청', count: 1 }], rejection: null, changedAt: '2026-11-21T01:00:00Z',
      },
    } satisfies FlowView)
    const onMention = vi.fn()
    render(<FlowStrip item={gridItem(1, { type: 'BIZ_REQ', status: '분석중' })} workflow again="" onMention={onMention} />)
    const line = await screen.findByRole('group', { name: '진행 줄' })
    expect(line.textContent).toBe('11/20 제출. d1ba006님이 11/21에 분석을 시작했습니다. BA 요구사항 2건 중 1건 확인 대기, 1건 작성중.')
    fireEvent.click(within(line).getByRole('button', { name: 'd1ba006' }))
    expect(onMention).toHaveBeenCalledWith({ id: 3, name: 'd1ba006' })
  })

  it('with nothing to press it is one line, 펼치기 for the rest; with a button it is open', async () => {
    const waiting: FlowView = { ...requested, actions: [], round: { ...requested.round!, recipients: [requested.round!.recipients[2]] },
      build: { done: 0, total: 3 } }
    vi.spyOn(api, 'get').mockResolvedValue(waiting)
    render(<FlowStrip item={item} workflow again="" />)
    const toggle = await screen.findByRole('button', { name: '펼치기' })
    const strip = screen.getByRole('region', { name: '진행' })
    expect(strip.querySelector('.flowrow')!.textContent).toBe('상태확인요청· 2차 최현업 대기 · 구현 0/3?펼치기')
    expect(toggle.getAttribute('aria-expanded')).toBe('false')
    expect(screen.queryByLabelText('확인 회차')).toBeNull()
    fireEvent.click(toggle)
    expect(screen.getByLabelText('확인 회차')).toBeTruthy()
    expect(screen.getByRole('group', { name: '구현 진행' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '접기' }))
    expect(screen.queryByLabelText('확인 회차')).toBeNull()
    cleanup()

    vi.spyOn(api, 'get').mockResolvedValue(requested)
    render(<FlowStrip item={item} workflow again="" />)
    expect(await screen.findByLabelText('확인 회차')).toBeTruthy()
    expect(screen.queryByRole('button', { name: '펼치기' })).toBeNull()
  })

  it('a BA 요구사항 has no 진행 줄', async () => {
    vi.spyOn(api, 'get').mockResolvedValue(requested)
    render(<FlowStrip item={item} workflow again="" />)
    await screen.findByRole('button', { name: '확인' })
    expect(screen.queryByRole('group', { name: '진행 줄' })).toBeNull()
  })

  it('a BA 요구사항 or IT 요건 shows its 구현 진행; one with no 산출물 linked says so', async () => {
    vi.spyOn(api, 'get').mockResolvedValue({ ...requested, build: { done: 3, total: 5 } })
    render(<FlowStrip item={item} workflow again="" />)
    const line = await screen.findByRole('group', { name: '구현 진행' })
    expect(line.textContent).toBe('구현 진행3/5연결된 산출물 5건 중 3건이 작성완료입니다.')
    cleanup()
    vi.spyOn(api, 'get').mockResolvedValue({ itemId: 2, status: '작성중', actions: [], round: null, impact: NO_FLAGS, build: { done: 0, total: 0 } })
    render(<FlowStrip item={gridItem(2, { type: 'IT_REQ', status: '작성중' })} workflow={false} again="" />)
    expect((await screen.findByRole('group', { name: '구현 진행' })).textContent).toBe('구현 진행연결된 산출물이 없습니다.')
  })

  it('확인 asks once, saying it can be taken back; 닫기 sends nothing', async () => {
    vi.spyOn(api, 'get').mockResolvedValue(requested)
    const post = vi.spyOn(api, 'post').mockResolvedValue(confirmed)
    render(<FlowStrip item={item} workflow again="" />)
    fireEvent.click(await screen.findByRole('button', { name: '확인' }))
    const ask = await screen.findByRole('dialog', { name: '확인할까요?' })
    expect(ask.textContent).toContain('확인 취소로 되돌릴 수 있습니다')
    fireEvent.click(within(ask).getByRole('button', { name: '취소' }))
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(post).not.toHaveBeenCalled()
  })

  it('one asked to confirm reads the 현업 요구사항 it refines above, and 확인 취소 takes the answer back at once', async () => {
    const origin = { id: 2, code: 'REQ-H-0002', name: '증거금 한도 알림', content: { doc: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: '한도를 넘으면 알려 주세요.' }] }] }, text: '한도를 넘으면 알려 주세요.' } }
    vi.spyOn(api, 'get').mockResolvedValue({ ...confirmed, actions: [{ action: 'UNCONFIRM', label: '확인 취소', needsText: false, refusal: null }], origins: [origin] })
    const post = vi.spyOn(api, 'post').mockResolvedValue(requested)
    render(<FlowStrip item={item} workflow again="" />)
    const box = await screen.findByRole('region', { name: '원래 현업 요구사항' })
    expect(within(box).getByRole('link', { name: 'REQ-H-0002' }).getAttribute('href')).toBe('/items/2')
    expect(box.textContent).toContain('증거금 한도 알림')
    expect(await within(box).findByText('한도를 넘으면 알려 주세요.')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '확인 취소' }))
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(post).toHaveBeenCalledWith('/api/items/1/flow', { action: 'UNCONFIRM', text: null, seenStatus: '확인완료', seenVersion: 4 })
  })

  it('확인요청 asks first: whom (to leave out or add to), what changed since round 1, and a 한마디', async () => {
    const asking: FlowView = {
      itemId: 1, status: '보완요청', actions: [{ action: 'REQUEST_CONFIRM', label: '확인요청', needsText: false, refusal: null }], round: null,
      impact: NO_FLAGS, ask: { recipients: [{ id: 7, name: '김현업' }, { id: 8, name: '이현업' }] }, changed: ['요구사항', '우선순위'],
    }
    vi.spyOn(api, 'get').mockImplementation(async (path: string) => {
      if (path === '/api/items/1/flow') return asking
      // the picker asks the server for whom a 확인요청 may ask, which leaves out a 조회 user
      if (path === `/api/users?q=${encodeURIComponent('최현')}&item=1&ask=true`) return [{ id: 9, login: 'biz9', displayName: '최현업', department: '', active: true }]
      throw new Error(`not needed here: ${path}`)
    })
    const post = vi.spyOn(api, 'post').mockResolvedValue(requested)
    render(<FlowStrip item={gridItem(1, { type: 'BA_REQ', status: '보완요청', version: 4 })} workflow again="" />)
    fireEvent.click(await screen.findByRole('button', { name: '확인요청' }))
    const dialog = await screen.findByRole('dialog', { name: '확인요청' })
    expect(within(dialog).getByLabelText('1차 뒤로 바뀐 칸').textContent).toBe('1차 뒤로 바뀐 칸: 요구사항, 우선순위')
    fireEvent.click(within(dialog).getByRole('button', { name: '이현업 빼기' }))
    fireEvent.change(within(dialog).getByRole('searchbox', { name: '받는 사람 찾기' }), { target: { value: '최현' } })
    fireEvent.click(await within(dialog).findByRole('button', { name: /최현업/ }))
    expect(within(dialog).getAllByRole('listitem').map((li) => li.textContent)).toEqual(['김현업×', '최현업×'])
    fireEvent.change(within(dialog).getByLabelText('한마디'), { target: { value: ' 한도 문구를 봐 주세요 ' } })
    fireEvent.click(within(dialog).getByRole('button', { name: '확인요청' }))
    await waitFor(() => expect(post).toHaveBeenCalledWith('/api/items/1/flow',
      { action: 'REQUEST_CONFIRM', text: '한도 문구를 봐 주세요', seenStatus: '보완요청', seenVersion: 4, recipients: [7, 9] }))
  })

  it('the round shows the BA\'s 한마디, and while open from round 2 on what changed since round 1', async () => {
    vi.spyOn(api, 'get').mockResolvedValue({ ...requested, round: { ...requested.round!, note: '한도 문구를 봐 주세요' }, changed: ['요구사항'] })
    render(<FlowStrip item={item} workflow again="" />)
    expect((await screen.findByLabelText('한마디')).textContent).toBe('한도 문구를 봐 주세요')
    expect(screen.getByLabelText('1차 뒤로 바뀐 칸').textContent).toBe('1차 뒤로 바뀐 칸: 요구사항')
  })

  it('a refused action is disabled with the reason written beside it, which describes the button', async () => {
    const why = '확인할 현업 요구사항 작성자가 없습니다.'
    vi.spyOn(api, 'get').mockResolvedValue({
      itemId: 1, status: '작성중', actions: [{ action: 'REQUEST_CONFIRM', label: '확인요청', needsText: false, refusal: why }], round: null, impact: NO_FLAGS,
    })
    render(<FlowStrip item={gridItem(1, { type: 'BA_REQ', status: '작성중' })} workflow again="" />)
    const b = await screen.findByRole('button', { name: '확인요청' }) as HTMLButtonElement
    expect(b.disabled).toBe(true)
    const said = document.getElementById(b.getAttribute('aria-describedby')!)!
    expect(said.textContent).toBe(why)
    expect(within(screen.getByRole('group', { name: '할 일' })).getByText(why)).toBe(said)
    cleanup()

    // two refused: each reason says which button it is for; one allowed has no reason
    vi.mocked(api.get).mockResolvedValue({
      itemId: 1, status: '확인요청', round: null, impact: NO_FLAGS, actions: [
        { action: 'REQUEST_CONFIRM', label: '확인요청', needsText: false, refusal: '필수 칸이 비어 있습니다: 요구사항' },
        { action: 'CANCEL_REQUEST', label: '요청 취소', needsText: false, refusal: null },
      ],
    })
    render(<FlowStrip item={gridItem(1, { type: 'BA_REQ', status: '확인요청' })} workflow again="" />)
    const todo = await screen.findByRole('group', { name: '할 일' })
    expect(within(todo).getByRole('button', { name: '요청 취소' }).getAttribute('aria-describedby')).toBeNull()
    expect(todo.querySelectorAll('.flowwhy')).toHaveLength(1)
    expect(todo.querySelector('.flowwhy')!.textContent).toBe('필수 칸이 비어 있습니다: 요구사항')
  })

  it('the status is one of its type\'s steps: the way forward, the way back after a slash, the step it is at named 상태', async () => {
    const ba = ['작성중', '확인요청', '확인완료', '보완요청']
    vi.spyOn(api, 'get').mockResolvedValue({
      itemId: 1, status: '작성중', actions: [{ action: 'REQUEST_CONFIRM', label: '확인요청', needsText: false, refusal: null }], round: null, impact: NO_FLAGS,
    })
    render(<FlowStrip item={gridItem(1, { type: 'BA_REQ', status: '작성중' })} workflow statuses={ba} again="" />)
    const steps = await screen.findByRole('list', { name: '단계' })
    expect(within(steps).getAllByRole('listitem').map((li) => li.textContent)).toEqual(['작성중', '→확인요청', '→확인완료', '/보완요청'])
    const here = screen.getByLabelText('상태')
    expect(here.textContent).toBe('작성중')
    expect(here.closest('li')!.getAttribute('aria-current')).toBe('step')
    expect(steps.querySelectorAll('[aria-current]')).toHaveLength(1)
    cleanup()

    // a 현업 요구사항 sent back: 반려 is marked, beside 반영완료
    vi.mocked(api.get).mockResolvedValue({ itemId: 1, status: '반려', actions: [], round: null, impact: NO_FLAGS })
    render(<FlowStrip item={gridItem(1, { type: 'BIZ_REQ', status: '반려' })} workflow statuses={['작성중', '제출', '분석중', '반영완료', '반려']} again="" />)
    const biz = await screen.findByRole('list', { name: '단계' })
    expect(within(biz).getAllByRole('listitem').map((li) => li.textContent)).toEqual(['작성중', '→제출', '→분석중', '→반영완료', '/반려'])
    expect(screen.getByLabelText('상태').closest('li')!.className).toBe('flowback')
    cleanup()

    // folded to one line, the steps stay on it
    vi.mocked(api.get).mockResolvedValue({ ...requested, actions: [], build: { done: 0, total: 3 } })
    render(<FlowStrip item={item} workflow statuses={ba} again="" />)
    await screen.findByRole('button', { name: '펼치기' })
    expect(screen.getByRole('region', { name: '진행' }).querySelector('.flowrow')!.textContent)
      .toBe('상태작성중→확인요청→확인완료/보완요청· 2차 김현업 확인, 이현업 대기, 최현업 대기 · 구현 0/3?펼치기')
    expect(screen.getByLabelText('상태').textContent).toBe('확인요청')
    cleanup()

    // a status the type does not list (one from before the workflow) shows alone
    vi.mocked(api.get).mockResolvedValue({ itemId: 1, status: '검토중', actions: [], round: null, impact: NO_FLAGS })
    render(<FlowStrip item={gridItem(1, { type: 'BA_REQ', status: '검토중' })} workflow statuses={ba} again="" />)
    expect((await screen.findByLabelText('상태')).textContent).toBe('검토중')
    expect(screen.queryByRole('list', { name: '단계' })).toBeNull()
  })

  it('an action sends the status it was offered on and shows the view that comes back', async () => {
    vi.spyOn(api, 'get').mockResolvedValue(requested)
    const post = vi.spyOn(api, 'post').mockResolvedValue(confirmed)
    render(<FlowStrip item={item} workflow again="" />)
    await confirmOnce()
    expect(await screen.findByText(/결과는 확인완료입니다\.$/, { selector: '.meta' })).toBeTruthy()
    expect(post).toHaveBeenCalledWith('/api/items/1/flow', { action: 'CONFIRM', text: null, seenStatus: '확인요청', seenVersion: 4 })
    expect(screen.queryByRole('button', { name: '확인' })).toBeNull()
  })

  it('a status that moved in between shows why and the actions now (409 STALE)', async () => {
    vi.spyOn(api, 'get').mockResolvedValue(requested)
    vi.spyOn(api, 'post').mockRejectedValue(new ApiError(409, 'STALE', '그 사이에 상태가 바뀌었습니다(확인완료).', { view: confirmed }))
    render(<FlowStrip item={item} workflow again="" />)
    await confirmOnce()
    expect((await screen.findByRole('alert')).textContent).toBe('그 사이에 상태가 바뀌었습니다(확인완료).')
    expect(screen.getByLabelText('상태').textContent).toBe('확인완료')
    expect(screen.queryByRole('button', { name: '확인' })).toBeNull()
  })

  it('an answer refers to the text shown: one changed in between shows why, and the next answer sends the new version', async () => {
    vi.spyOn(api, 'get').mockResolvedValue(requested)
    const why = '그 사이에 내용이 바뀌었습니다. 바뀐 내용을 읽고 다시 답해 주세요.'
    const post = vi.spyOn(api, 'post').mockRejectedValueOnce(new ApiError(409, 'STALE', why, { view: requested })).mockResolvedValue(confirmed)
    const { rerender } = render(<FlowStrip item={item} workflow again="" />)
    await confirmOnce()
    expect((await screen.findByRole('alert')).textContent).toBe(why)
    rerender(<FlowStrip item={{ ...item, name: '고친 BA 요구사항', version: 5 }} workflow again="" />)
    await confirmOnce()
    expect(await screen.findByText(/결과는 확인완료입니다\.$/, { selector: '.meta' })).toBeTruthy()
    expect(post.mock.calls.map((c) => (c[1] as { seenVersion: number }).seenVersion)).toEqual([4, 5])
  })

  it('보완요청 asks for the text first and sends it with the action', async () => {
    vi.spyOn(api, 'get').mockResolvedValue(requested)
    const post = vi.spyOn(api, 'post').mockResolvedValue({ ...requested, status: '보완요청', actions: [] })
    render(<FlowStrip item={item} workflow again="" />)
    fireEvent.click(await screen.findByRole('button', { name: '보완요청' }))
    const dialog = screen.getByRole('dialog', { name: '보완요청' })
    fireEvent.click(within(dialog).getByRole('button', { name: '보완요청' }))
    expect((await within(dialog).findByRole('alert')).textContent).toBe('보완할 내용을 적어 주세요.')
    expect(post).not.toHaveBeenCalled()

    fireEvent.change(within(dialog).getByLabelText('보완할 내용'), { target: { value: '  금액 단위를 적어 주세요 ' } })
    fireEvent.click(within(dialog).getByRole('button', { name: '보완요청' }))
    await vi.waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(post).toHaveBeenCalledWith('/api/items/1/flow', { action: 'ASK_REVISION', text: '금액 단위를 적어 주세요', seenStatus: '확인요청', seenVersion: 4 })
  })

  it('loads again on a flow message for the item, not for another', async () => {
    const get = vi.spyOn(api, 'get').mockResolvedValue(requested)
    let heard: ((id: number) => void) | null = null
    const watch = (cb: (id: number) => void) => {
      heard = cb
      return () => void (heard = null)
    }
    render(<FlowStrip item={item} workflow watch={watch} again="" />)
    await screen.findByRole('button', { name: '확인' })
    expect(get).toHaveBeenCalledTimes(1)
    get.mockResolvedValue(confirmed)
    act(() => heard!(2))
    act(() => heard!(1))
    expect(await screen.findByText(/결과는 확인완료입니다\.$/, { selector: '.meta' })).toBeTruthy()
    expect(get).toHaveBeenCalledTimes(2)
  })

  describe('영향확인', () => {
    const table = { id: 12, type: 'TABLE', code: 'TBL-0012', name: '고객', origin: 'NEW', status: '작성중', bizId: null }
    const screenRef = { id: 13, type: 'SCREEN', code: 'SCR-0003', name: '조회', origin: 'NEW', status: '작성중', bizId: null }
    const flagged: FlowView = {
      itemId: 5, status: '작성중', actions: [], round: null,
      impact: {
        reasons: [
          { source: table, by: { id: 3, name: '김민준' }, at: '2026-11-25T05:03:00Z', summary: 'C0 길이: 없음 → 20' },
          { source: screenRef, by: { id: 4, name: '이서연' }, at: '2026-11-24T23:30:00Z', summary: null },
        ],
        canAck: true,
      },
    }
    const program = gridItem(5, { type: 'PROGRAM', status: '작성중' })

    it('shows why the item is flagged and what the change did, for any type, and 영향확인 완료 clears every reason', async () => {
      vi.spyOn(api, 'get').mockResolvedValue(flagged)
      const post = vi.spyOn(api, 'post').mockResolvedValue({ reasons: [], canAck: true })
      render(<FlowStrip item={program} workflow={false} again="" />)
      const box = await screen.findByRole('group', { name: '영향확인 필요' })
      expect(within(box).getAllByRole('listitem').map((li) => li.textContent)).toEqual([
        '김민준님이 11-25 14:03에 TBL-0012를 바꿨습니다. C0 길이: 없음 → 20', '이서연님이 11-25 08:30에 SCR-0003을 바꿨습니다.',
      ])
      expect(within(box).getByRole('link', { name: /TBL-0012/ }).getAttribute('href'), 'the cause, on its 변경 이력').toBe(`/items/${table.id}?tab=history`)
      expect(screen.queryByLabelText('상태')).toBeNull() // a type without a workflow shows its status in the header
      fireEvent.click(within(box).getByRole('button', { name: '영향확인 완료' }))
      await vi.waitFor(() => expect(screen.queryByRole('group', { name: '영향확인 필요' })).toBeNull())
      expect(post).toHaveBeenCalledWith('/api/items/5/impact/ack', {})
    })

    it('같은 내용 모두 확인 on a reason names the items it will clear, then confirms my rows of that change and reads the reasons again', async () => {
      const kind = 'TABLE:9f3c'
      const codes = Array.from({ length: 10 }, (_, k) => `PGM-00${10 + k}`)
      let view: unknown = { ...flagged, impact: { ...flagged.impact,
        reasons: [{ ...flagged.impact.reasons[0], kind, same: { rows: 2, items: 12 } }, { ...flagged.impact.reasons[1], kind: 'SCREEN:77ab', same: { rows: 1, items: 1 } }] } }
      const get = vi.spyOn(api, 'get').mockImplementation(async (path: string) =>
        path === `/api/items/5/impact/same?kind=${encodeURIComponent(kind)}` ? { rows: 2, items: 12, codes } : view)
      const post = vi.spyOn(api, 'post').mockResolvedValue({ cleared: 12 })
      render(<FlowStrip item={program} workflow={false} again="" />)
      const box = await screen.findByRole('group', { name: '영향확인 필요' })
      expect(within(box).getAllByRole('button', { name: /같은 내용 모두 확인/ }).map((b) => b.getAttribute('aria-label'))).toEqual(['TBL-0012 같은 내용 모두 확인'])
      fireEvent.click(within(box).getByRole('button', { name: 'TBL-0012 같은 내용 모두 확인' }))
      const dialog = screen.getByRole('alertdialog', { name: '같은 내용 모두 확인' })
      expect(dialog.textContent).toContain('같은 내용의 변경 2건을 모두 확인합니다. 내 항목 12개의 영향확인이 사라집니다.')
      const named = await within(dialog).findByRole('list', { name: '영향확인이 사라질 내 항목' })
      expect(within(named).getAllByRole('listitem').map((li) => li.textContent)).toEqual([...codes, '외 2개'])
      expect(get).toHaveBeenCalledWith(`/api/items/5/impact/same?kind=${encodeURIComponent(kind)}`)
      view = { ...flagged, impact: { ...flagged.impact, reasons: [flagged.impact.reasons[1]] } }
      fireEvent.click(within(dialog).getByRole('button', { name: '모두 확인' }))
      expect(post).toHaveBeenCalledWith('/api/items/5/impact/same/ack', { kind })
      await vi.waitFor(() => expect(within(screen.getByRole('group', { name: '영향확인 필요' })).getAllByRole('listitem')).toHaveLength(1))
    })

    it('a user who may not clear them sees the reasons without 영향확인 완료; a refused one says why', async () => {
      vi.spyOn(api, 'get').mockResolvedValue({ ...flagged, impact: { ...flagged.impact, canAck: false } })
      render(<FlowStrip item={program} workflow={false} again="" />)
      const box = await screen.findByRole('group', { name: '영향확인 필요' })
      expect(within(box).getAllByRole('listitem')).toHaveLength(2)
      expect(within(box).queryByRole('button', { name: '영향확인 완료' })).toBeNull()
      cleanup()

      vi.spyOn(api, 'get').mockResolvedValue(flagged)
      vi.spyOn(api, 'post').mockRejectedValue(new ApiError(403, 'FORBIDDEN', '권한이 없습니다.'))
      render(<FlowStrip item={program} workflow={false} again="" />)
      fireEvent.click(within(await screen.findByRole('group', { name: '영향확인 필요' })).getByRole('button', { name: '영향확인 완료' }))
      expect((await screen.findByRole('alert')).textContent).toBe('권한이 없습니다.')
      expect(screen.getByRole('group', { name: '영향확인 필요' })).toBeTruthy()
    })

    it('a requirement shows its flags under its workflow', async () => {
      vi.spyOn(api, 'get').mockResolvedValue({ ...requested, impact: flagged.impact })
      render(<FlowStrip item={item} workflow again="" />)
      expect(await screen.findByRole('button', { name: '보완요청' })).toBeTruthy()
      expect(screen.getByLabelText('상태').textContent).toBe('확인요청')
      expect(within(screen.getByRole('group', { name: '영향확인 필요' })).getAllByRole('listitem')).toHaveLength(2)
    })
  })
})

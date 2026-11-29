import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ItemDto, SessionUser } from '../api/types'
import type { ColumnDef } from '../grid/columns'
import { GRID_COLS, gridContext, gridItem, testUser } from '../grid/testing'
import type { CellEdit } from '../sync/ListStore'
import { InfoTab } from './InfoTab'

const COLS: ColumnDef[] = [
  ...GRID_COLS,
  { key: 'fields.content', label: '요구사항 내용', kind: 'field', fieldType: 'LONG_TEXT', readOnly: false, required: false, width: 100 },
]

/** A 현업 요구사항 in 업무 3 that user 8 wrote. */
const REQ: ItemDto = gridItem(5, {
  type: 'BIZ_REQ', bizId: 3, createdBy: 8, name: '증거금 요구', status: '작성중', fields: { content: '첫 줄\n둘째 줄', functions: ['조회'] },
})

function setup(me: SessionUser | null, item: ItemDto = REQ) {
  const edits: CellEdit[] = []
  render(<InfoTab item={item} columns={COLS} ctx={gridContext()} pending={new Map()} rejected={new Map()} me={me} onEdit={(e) => edits.push(e)} />)
  return { form: screen.getByRole('form', { name: '정보' }), edits }
}

/** The labels of the controls that take a change: inputs and text areas not read-only, selects, checkboxes (by their group). */
function changeable(form: HTMLElement): string[] {
  return [...form.querySelectorAll<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>('input, textarea, select')]
    .filter((el) => el instanceof HTMLSelectElement || !el.readOnly)
    .map((el) => el.getAttribute('aria-label') ?? el.closest('fieldset')?.getAttribute('aria-label') ?? '?')
}

describe('InfoTab', () => {
  afterEach(cleanup)

  it('a field with a 칸 설명 shows it as a caption under its input, in read-only and in editable form; one without shows none', () => {
    const cols: ColumnDef[] = [...COLS.slice(0, -1), { ...COLS.at(-1)!, help: '무엇을 바꾸는지 한 줄로 씁니다.' }]
    for (const me of [testUser(20, 'VIEWER'), testUser(1, 'ADMIN')]) {
      render(<InfoTab item={REQ} columns={cols} ctx={gridContext()} pending={new Map()} rejected={new Map()} me={me} onEdit={() => {}} />)
      const caption = screen.getByText('무엇을 바꾸는지 한 줄로 씁니다.')
      expect(caption.className).toBe('fhelp')
      expect(screen.getByLabelText('요구사항 내용').getAttribute('aria-describedby')).toBe(caption.id)
      expect(screen.getByLabelText('화면명').getAttribute('aria-describedby')).toBeNull()
      expect(document.querySelectorAll('.fhelp')).toHaveLength(1)
      cleanup()
    }
  })

  it('to one who may not fill them, the empty fields are one line; whoever may fill them keeps their boxes', () => {
    const { form } = setup(testUser(20, 'VIEWER'))
    expect(within(form).getByLabelText('비어 있는 칸').textContent).toBe('비어 있음: 현행 시스템 · 담당자 · 메뉴 경로')
    expect(within(form).queryByRole('textbox', { name: '메뉴 경로' })).toBeNull()
    expect((within(form).getByRole('textbox', { name: '화면명' }) as HTMLInputElement).value).toBe('증거금 요구')
    cleanup()
    const writer = setup(testUser(8, 'BUSINESS'))
    expect(within(writer.form).queryByLabelText('비어 있는 칸')).toBeNull()
    expect(within(writer.form).getByRole('textbox', { name: '메뉴 경로' })).toBeTruthy()
  })

  it('a VIEWER reads every value and can change none', () => {
    const { form } = setup(testUser(20, 'VIEWER'))
    expect(changeable(form)).toEqual([])
    expect(screen.getByLabelText<HTMLInputElement>('화면명').value).toBe('증거금 요구')
    expect(screen.getByLabelText<HTMLInputElement>('상태').value).toBe('작성중')
    expect(screen.getByLabelText<HTMLInputElement>('기능 구분').value).toBe('조회')
    expect(screen.getByLabelText<HTMLTextAreaElement>('요구사항 내용').value).toBe('첫 줄\n둘째 줄')
  })

  it('a BA changes only the triage cells of a 현업 요구사항 someone else wrote', () => {
    const { form } = setup(testUser(3, 'BA'))
    expect(changeable(form)).toEqual(['업무', '현행 시스템', '담당자', '상태'])
    expect(screen.getByLabelText<HTMLInputElement>('화면명').value).toBe('증거금 요구')
  })

  it('the 현업 who wrote it changes every cell but the computed ones, and a change is sent', () => {
    const { form, edits } = setup(testUser(8, 'BUSINESS'))
    expect(changeable(form)).toEqual(['화면ID', '화면명', '업무', '현행 시스템', '담당자', '상태', '메뉴 경로', '기능 구분', '기능 구분', '요구사항 내용'])
    const name = screen.getByLabelText('화면명')
    fireEvent.change(name, { target: { value: '고친 요구' } })
    fireEvent.blur(name)
    expect(edits).toEqual([{ itemId: 5, field: 'name', value: '고친 요구', local: '고친 요구' }])
  })

  describe('typed text is kept however the user leaves (W1 개발자 v2 finding 2)', () => {
    const OWN: ItemDto = { ...REQ, type: 'UNIT_TEST', bizId: 3, createdBy: 8 }
    const dev = testUser(8, 'DEV')
    const render2 = (item: ItemDto, edits: CellEdit[], pending = new Map<string, unknown>()) =>
      <InfoTab item={item} columns={COLS} ctx={gridContext()} pending={pending} rejected={new Map()} me={dev} onEdit={(e) => edits.push(e)} />
    const statusOf = (label: string) => screen.getByLabelText(label).closest('.ifield')?.querySelector('[role="status"]')?.textContent ?? null
    afterEach(() => vi.useRealTimers())

    it('a second after typing stops, it is sent, and 저장됨 shows by the label', () => {
      vi.useFakeTimers()
      const edits: CellEdit[] = []
      const { rerender } = render(render2(OWN, edits))
      expect(statusOf('요구사항 내용')).toBeNull()
      fireEvent.change(screen.getByLabelText('요구사항 내용'), { target: { value: '첫 줄\n둘째 줄\n셋째 줄' } })
      expect(statusOf('요구사항 내용')).toBe('보내는 중…')
      act(() => vi.advanceTimersByTime(999))
      expect(edits).toEqual([])
      act(() => vi.advanceTimersByTime(1))
      expect(edits).toEqual([{ itemId: 5, field: 'fields.content', value: '첫 줄\n둘째 줄\n셋째 줄', local: '첫 줄\n둘째 줄\n셋째 줄' }])
      rerender(render2(OWN, edits, new Map([['5|fields.content', '첫 줄\n둘째 줄\n셋째 줄']])))
      expect(statusOf('요구사항 내용')).toBe('보내는 중…')
      rerender(render2({ ...OWN, fields: { ...OWN.fields, content: '첫 줄\n둘째 줄\n셋째 줄' } }, edits))
      expect(statusOf('요구사항 내용')).toBe('저장됨')
    })

    it('a closed or reloaded tab sends it as the page is hidden', () => {
      const edits: CellEdit[] = []
      render(render2(OWN, edits))
      fireEvent.change(screen.getByLabelText('화면명'), { target: { value: '예상대로 0원' } })
      window.dispatchEvent(new Event('pagehide'))
      expect(edits).toEqual([{ itemId: 5, field: 'name', value: '예상대로 0원', local: '예상대로 0원' }])
    })

    it('Back (the page goes away without a blur) sends it', () => {
      const edits: CellEdit[] = []
      const { unmount } = render(render2(OWN, edits))
      fireEvent.change(screen.getByLabelText('화면명'), { target: { value: '뒤로 가기 전' } })
      unmount()
      expect(edits).toEqual([{ itemId: 5, field: 'name', value: '뒤로 가기 전', local: '뒤로 가기 전' }])
    })

    it('another item in the same panel: the text goes to the item it was typed in, and the next shows its own', () => {
      const edits: CellEdit[] = []
      const { rerender } = render(render2(OWN, edits))
      fireEvent.change(screen.getByLabelText('화면명'), { target: { value: '첫 항목에 친 글' } })
      rerender(render2({ ...OWN, id: 6, name: '증거금 요구' }, edits))
      expect(edits).toEqual([{ itemId: 5, field: 'name', value: '첫 항목에 친 글', local: '첫 항목에 친 글' }])
      expect(screen.getByLabelText<HTMLInputElement>('화면명').value).toBe('증거금 요구')
      expect(statusOf('화면명')).toBeNull()
    })

    it('Esc puts the value back, and nothing is sent later', () => {
      vi.useFakeTimers()
      const edits: CellEdit[] = []
      const { unmount } = render(render2(OWN, edits))
      const name = screen.getByLabelText<HTMLInputElement>('화면명')
      fireEvent.change(name, { target: { value: '취소할 글' } })
      fireEvent.keyDown(name, { key: 'Escape' })
      act(() => vi.advanceTimersByTime(2000))
      unmount()
      expect(edits).toEqual([])
    })
  })

  it('a 확정 IT 요건 reads to a 개발자 with every field read-only and why, before they try; its BA changes it', () => {
    const signed: ItemDto = { ...REQ, type: 'IT_REQ', status: '확정', createdBy: 8 }
    const show = (me: SessionUser) => render(<InfoTab item={signed} columns={COLS} ctx={gridContext()} pending={new Map()} rejected={new Map()}
      me={me} onEdit={() => {}} signOff="확정" />)
    show(testUser(8, 'DEV'))
    const form = screen.getByRole('form', { name: '정보' })
    expect(changeable(form)).toEqual([])
    expect(screen.getByRole('note').textContent).toBe('확정된 IT 요건은 그 업무의 BA나 관리자만 고칩니다.')
    cleanup()
    show(testUser(3, 'BA'))
    expect(changeable(screen.getByRole('form', { name: '정보' }))).toContain('화면명')
    expect(screen.queryByRole('note')).toBeNull()
  })

  it('signed out (or not yet known), nothing can be changed', () => {
    const { form } = setup(null)
    expect(changeable(form)).toEqual([])
  })

  describe('a rich text body', () => {
    const RICH_COLS: ColumnDef[] = [...GRID_COLS, { ...COLS[COLS.length - 1], fieldType: 'RICH_TEXT' }]
    const doc = {
      type: 'doc', content: [
        { type: 'heading', attrs: { level: 2 }, content: [{ type: 'text', text: '증거금 한도' }] },
        { type: 'bulletList', content: [{ type: 'listItem', content: [{ type: 'paragraph', content: [{ type: 'text', text: '1회 1억 원' }] }] }] },
      ],
    }
    const RICH_REQ: ItemDto = { ...REQ, fields: { content: { doc, text: '증거금 한도\n1회 1억 원' } } }
    const show = (me: SessionUser) =>
      render(<InfoTab item={RICH_REQ} columns={RICH_COLS} ctx={gridContext()} pending={new Map()} rejected={new Map()} me={me} onEdit={() => {}} />)

    it('a VIEWER reads it rendered, with no toolbar and nothing to type into', async () => {
      show(testUser(20, 'VIEWER'))
      expect(await screen.findByRole('heading', { level: 2, name: '증거금 한도' })).toBeTruthy()
      expect(screen.getByRole('listitem').textContent).toBe('1회 1억 원')
      expect(screen.queryByRole('toolbar')).toBeNull()
      expect(screen.getByRole('textbox', { name: '요구사항 내용' }).getAttribute('contenteditable')).toBe('false')
    })

    it('the 현업 who wrote it gets the editor and its toolbar, the whole width of the form', async () => {
      show(testUser(8, 'BUSINESS'))
      expect(await screen.findByRole('toolbar', { name: '서식' })).toBeTruthy()
      const box = screen.getByRole('textbox', { name: '요구사항 내용' })
      expect(box.getAttribute('contenteditable')).toBe('true')
      expect(box.closest('.ifield')?.classList.contains('wide')).toBe(true)
      expect(screen.getByRole('button', { name: '그림 넣기' })).toBeTruthy()
    })

    const blanks: [string, unknown][] = [
      ['never written', undefined],
      ['emptied in the editor', { doc: { type: 'doc', content: [{ type: 'paragraph' }] }, text: '' }],
      ['blank lines only', { doc: { type: 'doc', content: [{ type: 'paragraph' }, { type: 'paragraph', content: [{ type: 'text', text: '  ' }] }] }, text: '  ' }],
    ]
    it.each(blanks)('empty (%s), it reads 내용 없음 to a VIEWER', (_, content) => {
      const item: ItemDto = { ...REQ, fields: content === undefined ? {} : { content } }
      render(<InfoTab item={item} columns={RICH_COLS} ctx={gridContext()} pending={new Map()} rejected={new Map()} me={testUser(20, 'VIEWER')}
        onEdit={() => {}} />)
      expect(screen.getByText('내용 없음').closest('.ifield')?.querySelector('.ilabel')?.textContent).toBe('요구사항 내용')
    })

    it('empty, the 현업 who wrote it gets the editor to fill it, not 내용 없음', async () => {
      const item: ItemDto = { ...REQ, fields: {} }
      render(<InfoTab item={item} columns={RICH_COLS} ctx={gridContext()} pending={new Map()} rejected={new Map()} me={testUser(8, 'BUSINESS')}
        onEdit={() => {}} />)
      expect(await screen.findByRole('toolbar', { name: '서식' })).toBeTruthy()
      expect(screen.queryByText('내용 없음')).toBeNull()
    })

    it('says 저장됨 by the body, and 보내는 중… while what was typed is on its way', async () => {
      const { rerender } = render(<InfoTab item={RICH_REQ} columns={RICH_COLS} ctx={gridContext()} pending={new Map()} rejected={new Map()}
        me={testUser(8, 'BUSINESS')} onEdit={() => {}} />)
      await screen.findByRole('toolbar', { name: '서식' })
      const field = screen.getByRole('textbox', { name: '요구사항 내용' }).closest('.ifield') as HTMLElement
      expect(field.querySelector('[role="status"]')?.textContent).toBe('저장됨')
      rerender(<InfoTab item={RICH_REQ} columns={RICH_COLS} ctx={gridContext()} pending={new Map([['5|fields.content', null]])}
        rejected={new Map()} me={testUser(8, 'BUSINESS')} onEdit={() => {}} />)
      expect(field.querySelector('[role="status"]')?.textContent).toBe('보내는 중…')
    })

    it('a VIEWER is told nothing about saving', async () => {
      show(testUser(20, 'VIEWER'))
      await screen.findByRole('heading', { level: 2, name: '증거금 한도' })
      expect(screen.queryByText('저장됨')).toBeNull()
    })

    it('a picture alone is not empty', async () => {
      const pic = { doc: { type: 'doc', content: [{ type: 'image', attrs: { src: 'attachment:4' } }] }, text: '' }
      render(<InfoTab item={{ ...REQ, fields: { content: pic } }} columns={RICH_COLS} ctx={gridContext()} pending={new Map()} rejected={new Map()}
        me={testUser(20, 'VIEWER')} onEdit={() => {}} />)
      expect(await screen.findByRole('textbox', { name: '요구사항 내용' })).toBeTruthy()
      expect(screen.queryByText('내용 없음')).toBeNull()
    })
  })

  describe('a 산출물 leaving 작성완료 (req.flow.Transitions)', () => {
    const DONE_COLS = COLS.map((c) => (c.key === 'status' ? { ...c, choices: ['작성중', '검토중', '작성완료'], done: '작성완료' } : c))
    const SCREEN: ItemDto = gridItem(6, { type: 'SCREEN', bizId: 3, status: '작성완료', name: '전표 입력' })
    const show = (item: ItemDto, edits: CellEdit[]) => render(<InfoTab item={item} columns={DONE_COLS} ctx={gridContext()} pending={new Map()}
      rejected={new Map()} me={testUser(3, 'BA')} onEdit={(e) => edits.push(e)} />)

    it('asks why first and sends the reason with the status; closed, it sends nothing', async () => {
      const edits: CellEdit[] = []
      show(SCREEN, edits)
      fireEvent.change(screen.getByLabelText('상태'), { target: { value: '검토중' } })
      let dialog = await screen.findByRole('dialog', { name: '작성완료에서 검토중으로 바꾸기' })
      expect(dialog.textContent).toContain('사유가 이 항목의 댓글로 남습니다')
      fireEvent.click(within(dialog).getByRole('button', { name: '취소' }))
      expect(screen.queryByRole('dialog')).toBeNull()
      expect(edits).toEqual([])

      fireEvent.change(screen.getByLabelText('상태'), { target: { value: '작성중' } })
      dialog = await screen.findByRole('dialog', { name: '작성완료에서 작성중으로 바꾸기' })
      fireEvent.click(within(dialog).getByRole('button', { name: '바꾸기' }))
      expect(await within(dialog).findByText('사유를 적어 주세요.')).toBeTruthy()
      fireEvent.change(within(dialog).getByLabelText('사유'), { target: { value: ' 화면유형이 바뀝니다 ' } })
      fireEvent.click(within(dialog).getByRole('button', { name: '바꾸기' }))
      await waitFor(() => expect(edits).toEqual([{ itemId: 6, field: 'status', value: '작성중', local: '작성중', reason: '화면유형이 바뀝니다' }]))
    })

    it('a move into 작성완료 or between other statuses asks nothing: the server checks the 필수 칸', () => {
      const edits: CellEdit[] = []
      show({ ...SCREEN, status: '검토중' }, edits)
      fireEvent.change(screen.getByLabelText('상태'), { target: { value: '작성완료' } })
      expect(screen.queryByRole('dialog')).toBeNull()
      expect(edits).toEqual([expect.objectContaining({ field: 'status', value: '작성완료' })])
      expect(edits[0].reason).toBeUndefined()
    })
  })
})

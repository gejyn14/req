import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { createRef, useEffect, useReducer, useRef, type RefObject } from 'react'
import { afterEach, beforeAll, describe, expect, it, onTestFinished, vi } from 'vitest'
import { ApiError } from '../api/http'
import type { ItemDto } from '../api/types'
import type { ListRights } from '../permissions'
import { attachmentApi } from '../attachments/api'
import type { AttachmentView } from '../attachments/types'
import { platform } from '../platform'
import type { Meta } from '../meta'
import { forgetCopy } from './actions'
import { makeCellContext, withNeed } from './cells'
import type { CommentCounts } from './commentMarks'
import { ROW_NUM, type ColumnDef } from './columns'
import { Grid, type GridHandle, type GridProps } from './Grid'
import { usePins } from './pins'
import { FakeGridStore, GRID_COLS, gridContext, gridItem } from './testing'
import { computeRows, DEFAULT_VIEW, splitRows, type ViewState } from './viewModel'

const COLUMNS: ColumnDef[] = [{ key: ROW_NUM, label: '#', kind: 'core', fieldType: 'TEXT', readOnly: true, required: false, width: 56 }, ...GRID_COLS]
const LIST = { type: 'SCREEN', parent: null, child: false, bizId: 3 }

function renderGrid(rows: ItemDto[], store = new FakeGridStore(rows), notify = vi.fn()) {
  const ref = createRef<GridHandle>()
  const ctx = gridContext()
  const el = (rs: ItemDto[]) => (
    <Grid ref={ref} label="화면" columns={COLUMNS} rows={rs} pending={new Map()} rejected={new Map()} ctx={ctx} store={store} list={LIST} notify={notify} />
  )
  const r = render(el(rows))
  const sink = screen.getByLabelText('셀 입력') as HTMLTextAreaElement
  const key = (k: string, mods: Partial<KeyboardEventInit> = {}) => fireEvent.keyDown(sink, { key: k, ...mods })
  return { store, ref, sink, key, notify, rerender: (rs: ItemDto[]) => r.rerender(el(rs)) }
}

/** jsdom has no layout: the grid's scroll box reports this size, so the virtualizers draw rows and columns. */
function sizeGrids(width: number, height: number) {
  vi.spyOn(Element.prototype, 'clientWidth', 'get').mockImplementation(function (this: Element) {
    return this.classList.contains('grid') ? width : 0
  })
  vi.spyOn(Element.prototype, 'clientHeight', 'get').mockImplementation(function (this: Element) {
    return this.classList.contains('grid') ? height : 0
  })
}

function renderWith(rows: ItemDto[], props: Partial<GridProps> = {}) {
  const store = new FakeGridStore(rows)
  const ref = createRef<GridHandle>()
  render(<Grid ref={ref} label="화면" columns={COLUMNS} rows={rows} pending={new Map()} rejected={new Map()} ctx={gridContext()}
    store={store} list={LIST} notify={vi.fn()} {...props} />)
  const sink = screen.getByLabelText('셀 입력') as HTMLTextAreaElement
  const key = (k: string, mods: Partial<KeyboardEventInit> = {}) => fireEvent.keyDown(sink, { key: k, ...mods })
  return { store, ref, sink, key, grid: screen.getByRole('grid') }
}

const LIST_CTX = gridContext()

/**
 * The list page's part in this: the store's rows under a view, with the rows this client created pinned, and the
 * active row held where it is.
 */
function ViewedList({ store, view, gridRef }: { store: FakeGridStore; view: ViewState; gridRef: RefObject<GridHandle | null> }) {
  const [, rendered] = useReducer((n: number) => n + 1, 0)
  useEffect(() => store.subscribe(rendered), [store])
  const active = useRef<number | null>(null)
  const { pins, pin, hold } = usePins(store, [view.sort, view.filters, view.groupBy])
  const { items, groups } = splitRows(computeRows(store.items, view, GRID_COLS, { cells: LIST_CTX, bizId: null, pinned: pins }))
  const ids = new Set(store.items.map((i) => i.id))
  hold(items, { active: active.current, editing: [], live: (id) => ids.has(id), reorders: view.sort.length > 0 || view.groupBy !== null })
  return (
    <Grid ref={gridRef} label="화면" columns={COLUMNS} rows={items} groups={groups} pending={new Map()} rejected={new Map()} ctx={LIST_CTX}
      store={store} list={{ ...LIST, bizId: null }} sorted={view.sort.length > 0} onCreated={pin} notify={vi.fn()}
      onCursor={(c) => (active.current = c?.id ?? null)} />
  )
}

function renderViewed(rows: ItemDto[], view: ViewState) {
  sizeGrids(1200, 400)
  const store = new FakeGridStore(rows)
  const ref = createRef<GridHandle>()
  render(<ViewedList store={store} view={view} gridRef={ref} />)
  const grid = screen.getByRole('grid')
  const sink = screen.getByLabelText('셀 입력') as HTMLTextAreaElement
  const key = (k: string, mods: Partial<KeyboardEventInit> = {}) => fireEvent.keyDown(sink, { key: k, ...mods })
  const cellOf = (r: number, col: string) => grid.querySelector(`[data-r="${r}"][data-col="${col}"]`)?.textContent
  return { store, grid, sink, key, cellOf }
}

const 전표만: ViewState = { ...DEFAULT_VIEW, filters: [{ key: 'name', op: 'contains', value: '전표' }] }

describe('Grid', () => {
  afterEach(() => {
    cleanup()
    vi.restoreAllMocks()
    forgetCopy()
  })

  it('takes the focus once it opens, but not from a menu opened while the list loaded', () => {
    const { sink } = renderGrid([gridItem(1)])
    expect(document.activeElement).toBe(sink)
    cleanup()
    const menu = document.body.appendChild(document.createElement('div'))
    menu.className = 'popup'
    const item = menu.appendChild(document.createElement('button'))
    item.focus()
    onTestFinished(() => menu.remove())
    renderGrid([gridItem(1)])
    expect(document.activeElement).toBe(item)
  })

  it('an edit typed into a created row survives its temp id turning into the real id', () => {
    const { store, sink, key, rerender } = renderGrid([gridItem(-5, { code: '' })])
    key('ArrowRight')
    fireEvent.input(sink, { target: { value: 'typed' } })
    expect(sink.className).toContain('on')
    // The ack maps the temp row to 50, and the sender's echo is already there: the temp row is gone.
    store.mapTemp(-5, 50)
    rerender([gridItem(50)])
    key('Enter')
    expect(store.applied).toEqual([{ edits: [{ itemId: 50, field: 'name', value: 'typed', local: 'typed' }] }])
  })

  it('a row added with 행 추가 becomes active, and stays so under its real id', () => {
    const { store, sink, key, rerender, ref } = renderGrid([gridItem(1), gridItem(2)])
    act(() => ref.current!.insertRow())
    expect(store.applied).toEqual([{ creates: [{ type: 'SCREEN', afterId: 1, values: { biz: 3 } }] }])
    rerender([gridItem(1), gridItem(-100), gridItem(2)])
    expect(screen.getByRole('grid').dataset.active).toBe('1:code')
    // Acked as 50 while someone else's row arrived on top.
    store.mapTemp(-100, 50)
    rerender([gridItem(7), gridItem(1), gridItem(50), gridItem(2)])
    expect(screen.getByRole('grid').dataset.active).toBe('2:code')
    fireEvent.input(sink, { target: { value: 'N-1' } })
    key('Enter')
    expect(store.applied[1]).toEqual({ edits: [{ itemId: 50, field: 'code', value: 'N-1', local: 'N-1' }] })
  })

  it("a 문서화 미완료 list marks each row's empty cells to fill, by its 업무, also where the user cannot edit", () => {
    sizeGrids(1200, 400)
    const need = (item: ItemDto) => new Set(item.bizId === 3 ? ['fields.menu_path', 'fields.functions'] : ['fields.menu_path'])
    const viewer: ListRights = { cell: () => false, create: () => false, remove: () => false, restore: () => false }
    const rows = [gridItem(1, { bizId: 3 }), gridItem(2, { bizId: 4, fields: { menu_path: '/한도' } }), gridItem(3, { bizId: 4 })]
    const { grid } = renderWith(rows, { rights: viewer, ctx: withNeed(gridContext(), need) })
    const marked = (r: number) => GRID_COLS.map((c) => c.key).filter((k) => grid.querySelector(`[data-r="${r}"][data-col="${k}"]`)?.classList.contains('missing'))
    expect(marked(0)).toEqual(['fields.menu_path', 'fields.functions'])
    expect(marked(1)).toEqual([])
    expect(marked(2)).toEqual(['fields.menu_path'])
    expect(grid.querySelector('[data-r="0"][data-col="fields.menu_path"]')?.classList.contains('ro')).toBe(true)
  })

  it("a value a 선택 cell lacks is offered as '값' 추가: it is added, then set", async () => {
    sizeGrids(1200, 400)
    const scroll = Element.prototype.scrollIntoView
    Element.prototype.scrollIntoView = () => {}
    onTestFinished(() => {
      Element.prototype.scrollIntoView = scroll
    })
    const kind: ColumnDef = { key: 'fields.kind', label: '구분', kind: 'field', fieldType: 'SELECT', choices: ['조회', '등록'], readOnly: false, required: false, width: 100 }
    const run = vi.fn(async () => ({ choice: '삭제', value: '삭제', local: '삭제' }))
    const addChoice = vi.fn((col: ColumnDef, _item: ItemDto, text: string) => (col.key === 'fields.kind' ? { label: `'${text}' 추가`, run } : null))
    const { store, sink, key, ref } = renderWith([gridItem(1)], { columns: [...COLUMNS, kind], addChoice })
    act(() => ref.current!.goTo(1, 'fields.kind'))
    fireEvent.input(sink, { target: { value: '등록' } })
    expect(screen.queryByRole('option', { name: /추가/ }), 'a choice typed in full adds nothing').toBeNull()
    fireEvent.input(sink, { target: { value: '삭제' } })
    expect(screen.getByRole('option', { name: "'삭제' 추가" })).toBeTruthy()
    key('Enter')
    await waitFor(() => expect(store.applied).toEqual([{ edits: [{ itemId: 1, field: 'fields.kind', value: '삭제', local: '삭제' }] }]))
    expect(run).toHaveBeenCalledOnce()
  })

  it('a 산출물\'s 상태 moved out of 작성완료 asks why first, and the status goes with the reason', async () => {
    sizeGrids(1200, 400)
    const scroll = Element.prototype.scrollIntoView
    Element.prototype.scrollIntoView = () => {} // jsdom has none; the choice list scrolls its highlighted choice into view
    onTestFinished(() => {
      Element.prototype.scrollIntoView = scroll
    })
    const columns = COLUMNS.map((c) => (c.key === 'status' ? { ...c, choices: ['작성중', '검토중', '작성완료'], done: '작성완료' } : c))
    const { store, sink, key, ref } = renderWith([gridItem(1, { status: '작성완료' }), gridItem(2, { status: '작성중' })], { columns })
    act(() => ref.current!.goTo(1, 'status'))
    fireEvent.input(sink, { target: { value: '검토' } })
    key('Enter')
    const dialog = await screen.findByRole('dialog', { name: '작성완료에서 검토중으로 바꾸기' })
    expect(store.applied).toEqual([])
    fireEvent.change(within(dialog).getByLabelText('사유'), { target: { value: '다시 봅니다' } })
    fireEvent.click(within(dialog).getByRole('button', { name: '바꾸기' }))
    await waitFor(() => expect(store.applied).toEqual([{ edits: [{ itemId: 1, field: 'status', value: '검토중', local: '검토중', reason: '다시 봅니다' }] }]))
    expect(screen.queryByRole('dialog')).toBeNull()

    act(() => ref.current!.goTo(2, 'status'))
    fireEvent.input(sink, { target: { value: '작성완' } })
    key('Enter')
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(store.applied[1]).toEqual({ edits: [{ itemId: 2, field: 'status', value: '작성완료', local: '작성완료' }] })
  })

  describe('what the user may do', () => {
    const rights: ListRights = {
      cell: (item, field) => item.id !== 2 || field === 'status', create: () => false, remove: () => true, restore: () => true,
    }

    it('a cell the user may not change looks read-only and opens no editor; the cells they may change edit as before', () => {
      sizeGrids(1200, 400)
      const { store, sink, key, grid } = renderWith([gridItem(1, { name: 'a' }), gridItem(2, { name: 'b' })], { rights })
      const at = (r: number, col: string) => grid.querySelector(`[data-r="${r}"][data-col="${col}"]`)!
      expect(at(1, 'name').classList.contains('ro')).toBe(true)
      expect(at(1, 'name').getAttribute('aria-readonly')).toBe('true')
      expect(at(1, 'status').classList.contains('ro')).toBe(false)
      expect(at(0, 'name').classList.contains('ro')).toBe(false)

      key('ArrowDown')
      key('ArrowRight')
      fireEvent.input(sink, { target: { value: 'x' } })
      expect(sink.className).not.toContain('on')
      expect(sink.value).toBe('')
      key('F2')
      fireEvent.doubleClick(at(1, 'name'))
      expect(sink.className).not.toContain('on')

      key('ArrowUp')
      fireEvent.input(sink, { target: { value: 'typed' } })
      key('Enter')
      expect(store.applied).toEqual([{ edits: [{ itemId: 1, field: 'name', value: 'typed', local: 'typed' }] }])
    })

    it('a row closed as a whole (a 확정 IT 요건) says why on its cells and when the user types into one', () => {
      sizeGrids(1200, 400)
      const notify = vi.fn()
      const closed: ListRights = { ...rights, why: (item) => item.id === 2 ? '확정된 IT 요건은 그 업무의 BA나 관리자만 고칩니다.' : null }
      const { sink, key, grid } = renderWith([gridItem(1, { name: 'a' }), gridItem(2, { name: 'b' })], { rights: closed, notify })
      expect(grid.querySelector('[data-r="1"][data-col="name"]')?.getAttribute('title')).toBe('확정된 IT 요건은 그 업무의 BA나 관리자만 고칩니다.')
      expect(grid.querySelector('[data-r="0"][data-col="name"]')?.getAttribute('title')).toBeNull()
      key('ArrowDown')
      key('ArrowRight')
      fireEvent.input(sink, { target: { value: 'x' } })
      expect(notify).toHaveBeenCalledWith('확정된 IT 요건은 그 업무의 BA나 관리자만 고칩니다.')
    })

    it('행 추가 adds no row where the user may not add one', () => {
      const notify = vi.fn()
      const { store, key } = renderWith([gridItem(1)], { rights, notify })
      key('+', { ctrlKey: true, shiftKey: true })
      expect(store.applied).toEqual([])
      expect(notify).toHaveBeenCalledWith('이 목록에 행을 추가할 권한이 없습니다.')
    })
  })

  it('Delete and Backspace clear the selection but not the code', () => {
    const { store, key } = renderGrid([gridItem(1, { name: 'a' }), gridItem(2, { name: 'b' })])
    key('ArrowRight', { shiftKey: true })
    key('Delete')
    key('ArrowDown')
    key('Backspace')
    expect(store.applied).toEqual([
      { edits: [{ itemId: 1, field: 'name', value: null }] },
      { edits: [{ itemId: 2, field: 'name', value: null }] },
    ])
  })

  it('paste reads text/plain into the selection', () => {
    const { store, sink, key } = renderGrid([gridItem(1)])
    key('ArrowRight')
    fireEvent.paste(sink, { clipboardData: { getData: (t: string) => (t === 'text/plain' ? 'p\tMG' : '') } })
    expect(store.applied).toEqual([{ edits: [{ itemId: 1, field: 'name', value: 'p' }, { itemId: 1, field: 'biz', value: 'MG' }] }])
    expect(sink.className).not.toContain('on')
  })

  it('a paste without text/plain (a screenshot) sends nothing', () => {
    const { store, sink, key } = renderGrid([gridItem(1, { name: 'a' })])
    key('ArrowRight', { shiftKey: true })
    fireEvent.paste(sink, { clipboardData: { getData: () => '' } })
    expect(store.applied).toEqual([])
  })

  describe('a pasted screenshot', () => {
    /** A paste of what a screenshot tool puts on the clipboard: an image file, and text only when given. */
    const shot = (file: File, text = '') => ({
      clipboardData: {
        getData: (t: string) => (t === 'text/plain' ? text : ''),
        items: [{ kind: 'file', type: file.type, getAsFile: () => file }],
        files: [file],
      },
    })
    const png = () => new File([new Uint8Array([137, 80, 78, 71])], 'image.png', { type: 'image/png' })
    const view = (id: number, fileName: string) => ({ id, itemId: 2, commentId: null, fileName } as AttachmentView)
    afterEach(() => vi.useRealTimers())

    it('goes to the active row\'s item as 스크린샷 yyyy-MM-dd HHmmss.png (local time), saying so', async () => {
      vi.useFakeTimers({ toFake: ['Date'] })
      vi.setSystemTime(new Date(2026, 10, 25, 9, 30, 15))
      const upload = vi.spyOn(attachmentApi, 'toItem').mockResolvedValue(view(1, '스크린샷 2026-11-25 093015.png'))
      const { store, sink, key, notify } = renderGrid([gridItem(1), gridItem(2)])
      key('ArrowDown')
      key('ArrowRight')
      fireEvent.paste(sink, shot(png()))
      expect(upload).toHaveBeenCalledTimes(1)
      const [itemId, file] = upload.mock.calls[0]
      expect(itemId).toBe(2)
      expect(file.name).toBe('스크린샷 2026-11-25 093015.png')
      expect(file.type).toBe('image/png')
      expect(store.applied).toEqual([])
      await act(async () => {})
      expect(notify).toHaveBeenLastCalledWith('스크린샷 2026-11-25 093015.png 파일을 첨부했습니다.')
    })

    it('text and an image together paste the text into the cells, attaching nothing', () => {
      const upload = vi.spyOn(attachmentApi, 'toItem')
      const { store, sink, key } = renderGrid([gridItem(1)])
      key('ArrowRight')
      fireEvent.paste(sink, shot(png(), '붙여'))
      expect(upload).not.toHaveBeenCalled()
      expect(store.applied).toEqual([{ edits: [{ itemId: 1, field: 'name', value: '붙여' }] }])
    })

    it('a row not saved yet takes none; a refused upload tells why', async () => {
      const upload = vi.spyOn(attachmentApi, 'toItem').mockRejectedValue(new ApiError(413, 'FILE_TOO_LARGE', '파일이 너무 큽니다. 200MB까지 올릴 수 있습니다.'))
      const { sink, key, notify } = renderGrid([gridItem(-5), gridItem(1)])
      fireEvent.paste(sink, shot(png()))
      expect(upload).not.toHaveBeenCalled()
      expect(notify).toHaveBeenLastCalledWith('저장된 행에만 첨부할 수 있습니다.')
      key('ArrowDown')
      fireEvent.paste(sink, shot(png()))
      await act(async () => {})
      expect(upload).toHaveBeenCalledTimes(1)
      expect(notify).toHaveBeenLastCalledWith('파일이 너무 큽니다. 200MB까지 올릴 수 있습니다.')
    })

    it('a created row answered meanwhile takes it under its real id', () => {
      const upload = vi.spyOn(attachmentApi, 'toItem').mockResolvedValue(view(1, 'x.png'))
      const { store, sink } = renderGrid([gridItem(-5)])
      store.mapTemp(-5, 50)
      fireEvent.paste(sink, shot(png()))
      expect(upload.mock.calls[0][0]).toBe(50)
    })
  })

  it('copy sets text/plain on the event and writes through the platform', () => {
    const write = vi.spyOn(platform, 'writeClipboardText').mockResolvedValue()
    const { sink, key } = renderGrid([gridItem(1, { name: 'a' }), gridItem(2, { name: 'b\tc' })])
    key('ArrowRight')
    key('ArrowDown', { shiftKey: true })
    const setData = vi.fn()
    fireEvent.copy(sink, { clipboardData: { setData } })
    expect(setData).toHaveBeenCalledWith('text/plain', 'a\r\n"b\tc"')
    expect(write).toHaveBeenCalledWith('a\r\n"b\tc"')
  })

  it('Mod+Z undoes and Mod+Y redoes, telling how many cells someone else changed', () => {
    const { store, key, notify } = renderGrid([gridItem(1, { name: 'a' })])
    key('ArrowRight')
    key('Delete')
    key('z', { ctrlKey: true })
    expect(store.applied[1]).toEqual({ edits: [{ itemId: 1, field: 'name', value: 'a' }] })
    store.set(1, { name: 'someone' })
    key('y', { ctrlKey: true })
    expect(store.applied).toHaveLength(2)
    expect(notify).toHaveBeenCalledWith('다른 사람이 바꾼 1칸은 되돌리지 않았습니다.')
  })

  it('Mod+D fills down and Mod+Shift+= inserts a row; Mod+- on cells is left to the browser', () => {
    const { store, key } = renderGrid([gridItem(1, { name: 'a' }), gridItem(2)])
    key('ArrowRight')
    key('ArrowDown', { shiftKey: true })
    key('d', { ctrlKey: true })
    expect(key('-', { ctrlKey: true })).toBe(true) // not prevented: the page zooms out
    key('+', { ctrlKey: true, shiftKey: true })
    expect(store.applied).toEqual([
      { edits: [{ itemId: 2, field: 'name', value: 'a' }] },
      { creates: [{ type: 'SCREEN', afterId: 2, values: { biz: 3 } }] },
    ])
  })

  it('Mod+- on whole rows asks first, and 휴지통으로 sends them; 취소 sends nothing', async () => {
    const { store, key } = renderGrid([gridItem(1, { name: 'a' }), gridItem(2)])
    key('a', { ctrlKey: true })
    expect(key('-', { ctrlKey: true })).toBe(false)
    const ask = await screen.findByRole('alertdialog', { name: '2건을 휴지통으로 옮길까요?' })
    fireEvent.click(within(ask).getByRole('button', { name: '취소' }))
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull())
    expect(store.applied).toEqual([])

    key('-', { ctrlKey: true })
    fireEvent.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: '휴지통으로' }))
    await waitFor(() => expect(store.applied).toEqual([{ deletes: [1, 2] }]))
  })

  it('a column with a 칸 설명 has a small ? in its header, whose accessible description is the text', () => {
    sizeGrids(900, 400)
    const cols: ColumnDef[] = [...COLUMNS, { key: 'fields.menu', label: '메뉴 경로', kind: 'field', fieldType: 'TEXT', readOnly: false, required: false, width: 100,
      help: '메뉴를 > 로 이어 씁니다.' }]
    const { grid } = renderWith([gridItem(1, { name: 'a' })], { columns: cols })
    const head = grid.querySelector('[role=columnheader][data-col="fields.menu"]') as HTMLElement
    const mark = within(head).getByRole('button', { name: '메뉴 경로 설명' })
    expect(mark.textContent).toBe('?')
    expect(mark.getAttribute('title')).toBe('메뉴를 > 로 이어 씁니다.')
    expect(document.getElementById(mark.getAttribute('aria-describedby')!)?.textContent).toBe('메뉴를 > 로 이어 씁니다.')
    expect(within(grid.querySelector('[role=columnheader][data-col=name]') as HTMLElement).queryByRole('button', { name: /설명$/ })).toBeNull()
  })

  it('scrolled right, the header draws only labelled column headers: nothing stands in for the columns not drawn', () => {
    sizeGrids(600, 400)
    const wide: ColumnDef[] = [...COLUMNS, ...Array.from({ length: 30 }, (_, i): ColumnDef =>
      ({ key: `fields.x${i}`, label: `추가 ${i}`, kind: 'field', fieldType: 'TEXT', readOnly: false, required: false, width: 100 }))]
    const { grid } = renderWith([gridItem(1, { name: 'a' })], { columns: wide })
    act(() => {
      grid.scrollLeft = 1500
      fireEvent.scroll(grid)
    })
    const head = [...grid.querySelector('.ghead')!.children] as HTMLElement[]
    expect(head.map((h) => h.dataset.col).slice(0, 3)).toEqual([ROW_NUM, 'code', 'name'])
    expect(head.length).toBeGreaterThan(5)
    for (const h of head) {
      expect(h.getAttribute('role')).toBe('columnheader')
      expect(h.textContent?.trim()).toBeTruthy()
    }
    const offsets = [0]
    for (const c of wide) offsets.push(offsets.at(-1)! + c.width)
    for (const h of head.slice(3)) expect(h.style.left).toBe(`${offsets[wide.findIndex((c) => c.key === h.dataset.col)]}px`)
    expect(head.slice(3).some((h) => h.dataset.col === 'fields.x10')).toBe(true) // what is in view at 1500px
    const row = grid.querySelector('.grw')!
    expect([...row.children].every((c) => c.getAttribute('role') === 'gridcell' || c.getAttribute('role') === 'rowheader')).toBe(true)
  })

  it('Mod+↓/↑ go to the last and first row, Mod+End/Home to the last and first cell, Shift selects the rows between, and N행 선택 says how many', () => {
    sizeGrids(1200, 400)
    vi.spyOn(platform, 'isMac').mockReturnValue(false)
    const rows = Array.from({ length: 300 }, (_, i) => gridItem(i + 1, { name: `행 ${i + 1}` }))
    const { grid, key } = renderWith(rows)
    const count = () => screen.queryByRole('status', { name: '선택한 행' })?.textContent ?? null
    key('ArrowRight')
    key('ArrowDown', { ctrlKey: true })
    expect(grid.dataset.active).toBe(`299:${COLUMNS[2].key}`)
    expect(count()).toBeNull()
    key('ArrowUp', { ctrlKey: true, shiftKey: true })
    expect(grid.dataset.active).toBe(`0:${COLUMNS[2].key}`)
    expect(count()).toBe('300행 선택')
    key('ArrowDown')
    key('ArrowDown', { ctrlKey: true, shiftKey: true })
    expect(count()).toBe('299행 선택')
    key('End', { ctrlKey: true })
    expect(grid.dataset.active).toBe(`299:${COLUMNS.at(-1)!.key}`)
    key('Home', { ctrlKey: true, shiftKey: true })
    expect(grid.dataset.active).toBe(`0:${COLUMNS[1].key}`)
    expect(count()).toBe('300행 선택')
    key('ArrowDown', { metaKey: true })
    expect(grid.dataset.active).toBe(`0:${COLUMNS[1].key}`) // ⌘ is not Mod off a Mac
  })

  it('End scrolls the last column in whole, with a column starting right at the frozen edge', () => {
    sizeGrids(600, 400)
    const wide: ColumnDef[] = [...COLUMNS, ...Array.from({ length: 30 }, (_, i): ColumnDef =>
      ({ key: `fields.x${i}`, label: `추가 ${i}`, kind: 'field', fieldType: 'TEXT', readOnly: false, required: false, width: 100 }))]
    const { grid, key } = renderWith([gridItem(1, { name: 'a' })], { columns: wide })
    key('End')
    // Frozen: 56 + 100 + 100. The last column ends at 3956; from the column at 3656 the rest fits in 600 - 256.
    expect(grid.scrollLeft).toBe(3656 - 256)
    expect(grid.dataset.active).toBe('0:fields.x29')
  })

  it('group headers sit between rows, but keys, selection and copy pass them by', () => {
    sizeGrids(1200, 400)
    const rows = [gridItem(1, { name: 'a' }), gridItem(2, { name: 'b' }), gridItem(3, { name: 'c' })]
    const groups = [{ key: 'status:작성중', label: '작성중', count: 2, at: 0 }, { key: 'status:검토중', label: '검토중', count: 1, at: 2 }]
    const { grid, key, sink, store } = renderWith(rows, { groups, sorted: true })
    const drawn = [...grid.querySelectorAll('[role=row]')].slice(1) as HTMLElement[]
    expect(drawn.map((r) => (r.classList.contains('ggroup') ? r.textContent : r.querySelector('[data-col=name]')?.textContent)))
      .toEqual(['작성중2건', 'a', 'b', '검토중1건', 'c'])
    expect(drawn.map((r) => r.getAttribute('aria-rowindex'))).toEqual(['2', '3', '4', '5', '6'])
    expect(drawn[4].style.top).toBe(`${32 + 4 * 32}px`)
    expect(grid.querySelector('.ggroup [data-r]')).toBeNull()
    key('ArrowRight')
    key('ArrowDown')
    key('ArrowDown')
    expect(grid.dataset.active).toBe('2:name')
    key('ArrowUp', { shiftKey: true })
    key('ArrowUp', { shiftKey: true })
    const setData = vi.fn()
    fireEvent.copy(sink, { clipboardData: { setData } })
    expect(setData).toHaveBeenCalledWith('text/plain', 'a\r\nb\r\nc')
    // Pasted at the group's last row, the second line goes to the next item row, past the header.
    key('ArrowDown')
    expect(grid.dataset.active).toBe('1:name')
    fireEvent.paste(sink, { clipboardData: { getData: (t: string) => (t === 'text/plain' ? 'x\ny' : '') } })
    expect(store.applied.at(-1)?.edits).toEqual([{ itemId: 2, field: 'name', value: 'x' }, { itemId: 3, field: 'name', value: 'y' }])
  })

  it("a 화면's 명세 and 요청 sit under its row: keys pass them by, and a code opens the item", () => {
    sizeGrids(1200, 400)
    const rows = [gridItem(1, { name: 'a' }), gridItem(2, { name: 'b' })]
    const sub = (at: number, id: number, tag: string) => ({ key: `${at}:${id}`, at, id, type: tag === '명세' ? 'BA_REQ' : 'BIZ_REQ', tag, code: `S-${id}`, name: `이름${id}`, status: '작성중', who: '김민준' })
    const onOpenSub = vi.fn()
    const { grid, key } = renderWith(rows, { subRows: [sub(1, 7, '명세'), sub(1, 8, '요청')], onOpenSub })
    const drawn = [...grid.querySelectorAll('[role=row]')].slice(1) as HTMLElement[]
    expect(drawn.map((r) => (r.classList.contains('gsub') ? r.textContent : r.querySelector('[data-col=name]')?.textContent)))
      .toEqual(['a', '명세S-7이름7작성중김민준', '요청S-8이름8작성중김민준', 'b'])
    key('ArrowRight')
    key('ArrowDown')
    expect(grid.dataset.active).toBe('1:name')
    fireEvent.click(screen.getByRole('link', { name: 'S-8' }))
    expect(onOpenSub).toHaveBeenCalledWith(8, 'BIZ_REQ')
  })

  it('Alt+ArrowDown opens the active column\'s menu; a header click sorts, Shift+click adds a key', () => {
    sizeGrids(1200, 400)
    const header = { sort: [], filters: [], groupBy: null, onResize: vi.fn(), onReorder: vi.fn(), onSort: vi.fn(), onMenu: vi.fn() }
    const { key, grid } = renderWith([gridItem(1, { name: 'a' })], { header })
    key('ArrowRight')
    key('ArrowDown', { altKey: true })
    expect(header.onMenu).toHaveBeenCalledWith('name', expect.any(DOMRect))
    const name = grid.querySelector('[role=columnheader][data-col=name]')!
    fireEvent.mouseDown(name, { button: 0, clientX: 100 })
    fireEvent.mouseUp(window, { clientX: 100 })
    fireEvent.mouseDown(name, { button: 0, clientX: 100, shiftKey: true })
    fireEvent.mouseUp(window, { clientX: 101 })
    expect(header.onSort.mock.calls).toEqual([['name', false], ['name', true]])
    expect(screen.getByRole('columnheader', { name: '화면명' })).toBe(name)
  })

  it('행 높이 맞춤 makes a row as tall as its longest cell and draws the next row under it', () => {
    sizeGrids(1200, 400)
    const long = '아주 긴 화면 이름이 여러 줄에 걸쳐 나온다'
    const { grid } = renderWith([gridItem(1, { name: long }), gridItem(2, { name: '짧음' })], { rowLines: 'fit' })
    expect(grid.dataset.lines).toBe('fit')
    const [first, second] = [...grid.querySelectorAll<HTMLElement>('.grw')]
    const tall = parseFloat(first.style.height)
    expect(tall).toBeGreaterThan(32)
    expect(second.style.height).toBe('32px')
    expect(parseFloat(second.style.top) - parseFloat(first.style.top)).toBe(tall)
    expect(first.querySelector('[data-col=name] .gtx')?.textContent).toBe(long)
  })

  it('Mod+F searches the selection; Enter goes to the next match; Mod+H and 모두 바꾸기 send one batch', async () => {
    sizeGrids(1200, 400)
    const rows = [gridItem(1, { name: '전표 a' }), gridItem(2, { name: '전표 b' }), gridItem(3, { name: '기타' }), gridItem(4, { name: '전표 d' })]
    const notify = vi.fn()
    const { grid, key, store, sink } = renderWith(rows, { notify })
    key('ArrowRight')
    key('ArrowDown', { shiftKey: true }) // 화면명 of rows 1 and 2: the scope
    key('f', { ctrlKey: true })
    const query = screen.getByRole('textbox', { name: '찾기' })
    expect(document.activeElement).toBe(query)
    await act(async () => {
      fireEvent.change(query, { target: { value: '전표' } })
    })
    expect([...grid.querySelectorAll('.gcell.found')].map((c) => (c as HTMLElement).dataset.r)).toEqual(['0', '1'])
    expect(screen.getByRole('status', { name: '찾은 칸' }).textContent).toBe('2/2')
    fireEvent.keyDown(query, { key: 'Enter' })
    expect(grid.dataset.active).toBe('0:name')
    expect(screen.getByRole('status', { name: '찾은 칸' }).textContent).toBe('1/2')
    fireEvent.keyDown(query, { key: 'h', ctrlKey: true })
    const replacement = screen.getByRole('textbox', { name: '바꿀 내용' })
    fireEvent.change(replacement, { target: { value: '회계전표' } })
    fireEvent.click(screen.getByRole('button', { name: '모두 바꾸기' }))
    expect(store.applied).toEqual([{ edits: [{ itemId: 1, field: 'name', value: '회계전표 a' }, { itemId: 2, field: 'name', value: '회계전표 b' }] }])
    store.settle('op1', 0)
    expect(notify).toHaveBeenCalledWith('2칸을 바꿨습니다.')
    fireEvent.keyDown(replacement, { key: 'Escape' })
    expect(screen.queryByRole('search')).toBeNull()
    expect(document.activeElement).toBe(sink)
  })

  it('행 추가 under a filter makes the new row active, and what is typed goes into it, not into the row after', () => {
    sizeGrids(1200, 400)
    const store = new FakeGridStore([gridItem(1, { name: '전표 a' }), gridItem(2, { name: '전표 b' }), gridItem(3, { name: '기타' })])
    const ref = createRef<GridHandle>()
    const view: ViewState = { ...DEFAULT_VIEW, filters: [{ key: 'name', op: 'contains', value: '전표' }], sort: [{ key: 'name', dir: 'desc' }] }
    render(<ViewedList store={store} view={view} gridRef={ref} />)
    const grid = screen.getByRole('grid')
    const sink = screen.getByLabelText('셀 입력') as HTMLTextAreaElement
    const cellOf = (r: number, col: string) => grid.querySelector(`[data-r="${r}"][data-col="${col}"]`)?.textContent
    expect([cellOf(0, 'name'), cellOf(1, 'name')]).toEqual(['전표 b', '전표 a'])
    fireEvent.keyDown(sink, { key: 'ArrowRight' })
    act(() => ref.current!.insertRow())
    // Empty, it fails the filter and would sort last: pinned, it stays right after the row it was added after.
    expect(grid.dataset.active).toBe('1:name')
    expect(cellOf(1, 'code')).toBe('C-100')
    expect(cellOf(2, 'name')).toBe('전표 a')
    fireEvent.input(sink, { target: { value: '새 화면' } })
    fireEvent.keyDown(sink, { key: 'Enter' })
    expect(store.applied.at(-1)).toEqual({ edits: [{ itemId: -100, field: 'name', value: '새 화면', local: '새 화면' }] })
    // The ack gives it its real id: still pinned, still where it was.
    act(() => store.mapTemp(-100, 50))
    expect([cellOf(1, 'code'), cellOf(1, 'name'), cellOf(2, 'name')]).toEqual(['C-100', '새 화면', '전표 a'])
  })

  it('the find scope is the cells selected when the bar opened: rows that left the view are not replaced by others', async () => {
    sizeGrids(1200, 400)
    const rows = ['a', 'b', 'c', 'd'].map((x, i) => gridItem(i + 1, { name: `전표 ${x}` }))
    const { key, store, notify, rerender } = renderGrid(rows)
    key('ArrowRight')
    key('ArrowDown', { shiftKey: true }) // 화면명 of items 1 and 2
    key('h', { ctrlKey: true })
    await act(async () => {
      fireEvent.change(screen.getByRole('textbox', { name: '찾기' }), { target: { value: '전표' } })
    })
    fireEvent.change(screen.getByRole('textbox', { name: '바꿀 내용' }), { target: { value: '장부' } })
    fireEvent.click(screen.getByRole('button', { name: '모두 바꾸기' }))
    expect(store.applied).toEqual([{ edits: [{ itemId: 1, field: 'name', value: '장부 a' }, { itemId: 2, field: 'name', value: '장부 b' }] }])
    // A filter on 전표 drops the replaced rows: 3 and 4 now sit where the scope's rows were.
    await act(async () => rerender([rows[2], rows[3]]))
    fireEvent.click(screen.getByRole('button', { name: '모두 바꾸기' }))
    expect(store.applied).toHaveLength(1)
    expect(notify).toHaveBeenCalledWith('바꿀 칸이 없습니다.')
  })

  describe('the cursor never moves to another row on its own', () => {
    it('a filter column edited, then Tab: the row stays, and the cursor with it', () => {
      const { store, grid, sink, key, cellOf } = renderViewed(
        [gridItem(1, { name: '전표 a' }), gridItem(2, { name: '전표 b' }), gridItem(3, { name: '전표 c' })], 전표만)
      key('ArrowRight')
      fireEvent.input(sink, { target: { value: '기타' } })
      key('Tab')
      expect(store.applied).toEqual([{ edits: [{ itemId: 1, field: 'name', value: '기타', local: '기타' }] }])
      expect([cellOf(0, 'code'), cellOf(0, 'name'), cellOf(1, 'name')]).toEqual(['C1', '기타', '전표 b'])
      expect(grid.dataset.active).toBe('0:biz')
      key('ArrowLeft')
      fireEvent.input(sink, { target: { value: '다시' } })
      key('Enter')
      expect(store.applied[1]).toEqual({ edits: [{ itemId: 1, field: 'name', value: '다시', local: '다시' }] })
    })

    it('someone else\'s edit that makes the active row fail the filter, or sort elsewhere, leaves it where it is', () => {
      const view: ViewState = { ...전표만, sort: [{ key: 'name', dir: 'asc' }] }
      const { store, grid, key, cellOf } = renderViewed(
        [gridItem(1, { name: '전표 a' }), gridItem(2, { name: '전표 b' }), gridItem(3, { name: '전표 c' })], view)
      key('ArrowDown')
      key('ArrowRight')
      act(() => store.set(2, { name: '기타' }))
      expect([cellOf(0, 'code'), cellOf(1, 'code'), cellOf(2, 'code')]).toEqual(['C1', 'C2', 'C3'])
      expect(grid.dataset.active).toBe('1:name')
      act(() => store.set(2, { name: '전표 z' })) // would sort last
      expect([cellOf(1, 'code'), cellOf(1, 'name')]).toEqual(['C2', '전표 z'])
      expect(grid.dataset.active).toBe('1:name')
      // Rows the user is not on still follow the view.
      act(() => store.set(1, { name: '기타' }))
      expect([cellOf(0, 'code'), cellOf(1, 'code')]).toEqual(['C2', 'C3'])
      expect(grid.dataset.active).toBe('0:name')
    })

    it('the row being edited deleted by someone else: nothing goes to another row, and the typed text is kept', () => {
      const write = vi.spyOn(platform, 'writeClipboardText').mockResolvedValue()
      const { store, grid, sink, key } = renderViewed([gridItem(1, { name: '하나' }), gridItem(2), gridItem(3, { name: '셋' })], DEFAULT_VIEW)
      key('ArrowRight')
      key('Delete') // a change of this user's that Mod+Z would undo
      key('ArrowDown')
      fireEvent.input(sink, { target: { value: '쓰던 글' } })
      act(() => store.remove(2))
      const before = structuredClone(store.applied)
      expect(before).toHaveLength(1)
      expect(sink.className).not.toContain('on')
      const note = screen.getByRole('status', { name: '삭제된 행' })
      expect(note.textContent).toContain('편집하던 행이 삭제되었습니다')
      expect(note.textContent).toContain('쓰던 글')
      expect(grid.dataset.active).toBe('1:name') // on the row now in its place, not editing it
      key('Enter')
      key('Backspace')
      key('Tab')
      fireEvent.input(sink, { target: { value: 'x' } })
      expect(sink.className).not.toContain('on')
      key('Enter')
      // A paste, an undo or a fill meant for the deleted row's editor would land on the row now here, or elsewhere.
      fireEvent.paste(sink, { clipboardData: { getData: (t: string) => (t === 'text/plain' ? '붙여\n넣기' : '') } })
      const upload = vi.spyOn(attachmentApi, 'toItem')
      const image = new File(['x'], 'image.png', { type: 'image/png' })
      fireEvent.paste(sink, { clipboardData: { getData: () => '', items: [{ kind: 'file', type: 'image/png', getAsFile: () => image }], files: [image] } })
      expect(upload).not.toHaveBeenCalled()
      key('z', { ctrlKey: true })
      key('y', { ctrlKey: true })
      key('d', { ctrlKey: true })
      key('-', { ctrlKey: true })
      expect(store.applied).toEqual(before)
      fireEvent.click(screen.getByRole('button', { name: '복사' }))
      expect(write).toHaveBeenCalledWith('쓰던 글')
      fireEvent.click(screen.getByRole('button', { name: '닫기' }))
      expect(screen.queryByRole('status', { name: '삭제된 행' })).toBeNull()
      key('Tab', { shiftKey: true })
      fireEvent.input(sink, { target: { value: 'y' } })
      expect(sink.className).toContain('on')
      key('Enter')
      expect(store.applied).toEqual([...before, { edits: [{ itemId: 3, field: 'name', value: 'y', local: 'y' }] }])
    })
  })

  it('a key typed on 구분 enters nothing and says why; on a link column it starts the codes, sent as one link request', () => {
    const link: ColumnDef = { key: 'link:REFINES:in', label: '현업 요구사항', kind: 'link', readOnly: false, required: false, width: 160 }
    const notify = vi.fn()
    const { store, key } = renderWith([gridItem(1)], { columns: [...COLUMNS, link], notify })
    const sink = screen.getByLabelText('셀 입력') as HTMLTextAreaElement
    for (let i = 0; i < 4; i++) fireEvent.keyDown(sink, { key: 'ArrowRight' })
    fireEvent.input(sink, { target: { value: '신' } })
    expect(sink.value).toBe('')
    expect(notify).toHaveBeenLastCalledWith('구분은 BA 요구사항과 이으면 변경이 됩니다. 신규는 엑셀 가져오기에서 정합니다.')
    for (let i = 0; i < GRID_COLS.length - 4; i++) fireEvent.keyDown(sink, { key: 'ArrowRight' })
    fireEvent.input(sink, { target: { value: 'REQ-H-1, REQ-H-2' } })
    expect(sink.className).toContain('on')
    key('Enter')
    expect(store.linkCalls).toEqual([[{ itemId: 1, column: 'link:REFINES:in', text: 'REQ-H-1, REQ-H-2' }]])
    expect(store.applied).toEqual([])
    expect(notify).toHaveBeenCalledTimes(1)
  })

  describe('a rich text body', () => {
    const RICH: ColumnDef = { key: 'fields.content', label: '요구 내용', kind: 'field', fieldType: 'RICH_TEXT', readOnly: false, required: false, width: 260 }
    const heading = { type: 'heading', attrs: { level: 2 }, content: [{ type: 'text', text: '증거금 한도' }] }
    const body = { doc: { type: 'doc', content: [heading] }, text: '증거금 한도' }
    const toBody = (key: (k: string) => void) => {
      for (let i = 0; i < GRID_COLS.length; i++) key('ArrowRight')
    }
    beforeAll(() => {
      Range.prototype.getClientRects = () => ({ length: 0, item: () => null, [Symbol.iterator]: [][Symbol.iterator] }) as unknown as DOMRectList
      Range.prototype.getBoundingClientRect = () => ({ x: 0, y: 0, top: 0, left: 0, right: 0, bottom: 0, width: 0, height: 0 }) as DOMRect
      document.elementFromPoint = () => null
    })

    it('Enter opens it in a dialog; Esc closes it and sends nothing', async () => {
      const { store, key } = renderWith([gridItem(1, { fields: { content: body } })], { columns: [...COLUMNS, RICH] })
      toBody(key)
      key('Enter')
      const dialog = await screen.findByRole('dialog', { name: '요구 내용' })
      expect(await within(dialog).findByRole('heading', { level: 2, name: '증거금 한도' })).toBeTruthy()
      expect(within(dialog).getByRole('toolbar', { name: '서식' })).toBeTruthy()
      fireEvent.keyDown(within(dialog).getByRole('textbox', { name: '요구 내용' }), { key: 'Escape' })
      expect(screen.queryByRole('dialog')).toBeNull()
      expect(store.applied).toEqual([])
    })

    it('what is typed on an empty body opens the dialog and is its first text, keys typed while it opens too', async () => {
      const { store, sink, key } = renderWith([gridItem(1, { fields: {} })], { columns: [...COLUMNS, RICH] })
      toBody(key)
      fireEvent.input(sink, { target: { value: '월' } })
      fireEvent.input(sink, { target: { value: '월말' } })
      const dialog = await screen.findByRole('dialog', { name: '요구 내용' })
      const box = await within(dialog).findByRole('textbox', { name: '요구 내용' })
      await vi.waitFor(() => expect(box.textContent).toBe('월말'))
      expect(sink.className).not.toContain('on')
      fireEvent.click(within(dialog).getByRole('button', { name: '닫기' }))
      expect(store.applied[0].edits![0].value).toEqual({ doc: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: '월말' }] }] },
        text: '월말' })
      expect(sink.value).toBe('')
    })

    it('what is typed on a written body goes at its end, and Esc keeps it: closing saves, there is no 취소', async () => {
      const { store, sink, key } = renderWith([gridItem(1, { fields: { content: body } })], { columns: [...COLUMNS, RICH] })
      toBody(key)
      fireEvent.input(sink, { target: { value: 'x' } })
      const dialog = await screen.findByRole('dialog', { name: '요구 내용' })
      await within(dialog).findByRole('heading', { level: 2, name: '증거금 한도x' })
      expect(within(dialog).queryByRole('button', { name: '취소' })).toBeNull()
      fireEvent.keyDown(within(dialog).getByRole('textbox', { name: '요구 내용' }), { key: 'Escape' })
      expect(screen.queryByRole('dialog')).toBeNull()
      expect(store.applied).toHaveLength(1)
      expect(store.applied[0].edits![0].value).toEqual({ doc: { type: 'doc', content: [{ ...heading, content: [{ type: 'text', text: '증거금 한도x' }] }] },
        text: '증거금 한도x' })
      expect(sink.value).toBe('')
    })

    it('닫기 sends what was written as {doc, text}; unchanged, it sends nothing', async () => {
      const { store, key } = renderWith([gridItem(1, { fields: { content: body } })], { columns: [...COLUMNS, RICH] })
      toBody(key)
      key('F2')
      const dialog = await screen.findByRole('dialog', { name: '요구 내용' })
      await within(dialog).findByRole('heading', { name: '증거금 한도' })
      fireEvent.click(within(dialog).getByRole('button', { name: '닫기' }))
      expect(store.applied).toEqual([])

      key('F2')
      const again = await screen.findByRole('dialog', { name: '요구 내용' })
      const box = await within(again).findByRole('textbox', { name: '요구 내용' })
      const paste = new Event('paste', { bubbles: true, cancelable: true })
      Object.defineProperty(paste, 'clipboardData', {
        value: { getData: (t: string) => (t === 'text/html' ? '<p>1회 1억 원</p>' : t === 'text/plain' ? '1회 1억 원' : ''), items: [], files: [], types: ['text/html', 'text/plain'] },
      })
      act(() => {
        box.dispatchEvent(paste)
      })
      fireEvent.click(within(again).getByRole('button', { name: '닫기' }))
      expect(screen.queryByRole('dialog')).toBeNull()
      expect(store.applied).toHaveLength(1)
      const [edit] = store.applied[0].edits!
      expect(edit.itemId).toBe(1)
      expect(edit.field).toBe('fields.content')
      // pasted at the end of the heading, the paragraph's text joins it
      expect(edit.value).toEqual({ doc: { type: 'doc', content: [{ ...heading, content: [{ type: 'text', text: '증거금 한도1회 1억 원' }] }] },
        text: '증거금 한도1회 1억 원' })
    })

    it('a cell the user may not change opens no dialog', () => {
      const rights: ListRights = { cell: () => false, create: () => false, remove: () => false, restore: () => false }
      const { key } = renderWith([gridItem(1, { fields: { content: body } })], { columns: [...COLUMNS, RICH], rights })
      toBody(key)
      key('Enter')
      expect(screen.queryByRole('dialog')).toBeNull()
    })
  })

  it('a link cell is picked by its first click, chips and all, to type codes; a chip of the picked cell opens 연결 보기', () => {
    sizeGrids(600, 400)
    const onChip = vi.fn()
    const p1 = { id: 2, type: 'PROGRAM', code: 'P1', name: 'P1 이름', origin: 'CURRENT' as const, status: null, bizId: null }
    const meta = {
      itemTypes: [], roles: [], fieldTypes: [], build: 'dev',
      linkTypes: [{ code: 'USES', pairs: [['SCREEN', 'PROGRAM']], forwardLabel: '사용', reverseLabel: '사용처', lateral: false, maxIncomingPerTarget: null, attrKeys: [] }],
    } satisfies Meta
    const links = [{ id: 9, type: 'USES', from: { ...p1, id: 1, type: 'SCREEN', code: 'S1', name: null }, to: p1, attrs: {} }]
    const ctx = makeCellContext({ kind: 'DELIVERABLE', meta, links, bizList: [], onChip })
    const uses: ColumnDef = { key: 'link:USES:out', label: '사용', kind: 'link', readOnly: false, required: false, width: 100 }
    const { grid } = renderWith([gridItem(1, { code: 'S1' })], { columns: [...COLUMNS.slice(0, 2), uses], ctx })
    const chip = within(grid).getByRole('button', { name: 'P1' })

    fireEvent.mouseDown(chip, { button: 0 })
    fireEvent.mouseUp(chip, { button: 0 })
    fireEvent.click(chip)
    expect(onChip).not.toHaveBeenCalled()
    expect(grid.dataset.active).toBe('0:link:USES:out')

    fireEvent.mouseDown(chip, { button: 0 })
    fireEvent.mouseUp(chip, { button: 0 })
    fireEvent.click(chip)
    expect(onChip).toHaveBeenCalledWith(1, p1)
  })

  it('a chip in a partly hidden cell opens on the press after the one that picks it: nothing moves under the pointer until a press ends', () => {
    sizeGrids(600, 400)
    const onChip = vi.fn()
    const p1 = { id: 2, type: 'PROGRAM', code: 'P1', name: 'P1 이름', origin: 'CURRENT' as const, status: null, bizId: null }
    const meta = {
      itemTypes: [], roles: [], fieldTypes: [], build: 'dev',
      linkTypes: [{ code: 'USES', pairs: [['SCREEN', 'PROGRAM']], forwardLabel: '사용', reverseLabel: '사용처', lateral: false, maxIncomingPerTarget: null, attrKeys: [] }],
    } satisfies Meta
    const links = [{ id: 9, type: 'USES', from: { ...p1, id: 1, type: 'SCREEN', code: 'S1', name: null }, to: p1, attrs: {} }]
    const ctx = makeCellContext({ kind: 'DELIVERABLE', meta, links, bizList: [], onChip })
    // 56 + 100 × 5 to the 사용 column's left edge at 556; the grid is 600 wide, so 사용 shows its first 44 px
    const uses: ColumnDef = { key: 'link:USES:out', label: '사용', kind: 'link', fieldType: 'TEXT', readOnly: true, required: false, width: 100 }
    const columns = [...COLUMNS.slice(0, 6), uses, ...COLUMNS.slice(6)]
    const { grid } = renderWith([gridItem(1, { code: 'S1' })], { columns, ctx })
    const chip = within(grid).getByRole('button', { name: 'P1' })
    expect(grid.scrollLeft).toBe(0)

    fireEvent.mouseDown(chip, { button: 0 })
    expect(grid.scrollLeft).toBe(0)
    fireEvent.mouseUp(chip, { button: 0 })
    fireEvent.click(chip)
    expect(onChip).not.toHaveBeenCalled()
    expect(grid.dataset.active).toBe('0:link:USES:out')
    // once the press is over, the cell comes whole into view, as a key would bring it
    expect(grid.scrollLeft).toBe(100)

    fireEvent.mouseDown(chip, { button: 0 })
    fireEvent.mouseUp(chip, { button: 0 })
    fireEvent.click(chip)
    expect(onChip).toHaveBeenCalledWith(1, p1)
    expect(grid.scrollLeft).toBe(100)
  })

  it('Mod+Enter opens the active row\'s detail, Mod+Shift+Enter in its own window', () => {
    const onOpenDetail = vi.fn()
    const { key } = renderWith([gridItem(1), gridItem(2)], { onOpenDetail })
    key('ArrowDown')
    key('Enter', { ctrlKey: true })
    key('Enter', { ctrlKey: true, shiftKey: true })
    expect(onOpenDetail.mock.calls).toEqual([[2, false], [2, true]])
  })

  it('opens a row\'s detail with the mouse: its row number\'s ↗, or a double-click on the row number', () => {
    sizeGrids(1200, 400)
    const onOpenDetail = vi.fn()
    const { grid } = renderWith([gridItem(1), gridItem(2)], { onOpenDetail })
    fireEvent.mouseDown(grid.querySelector('[data-rh="1"] .grnopen')!, { button: 0 })
    fireEvent.doubleClick(grid.querySelector('[data-rh="0"]')!)
    expect(onOpenDetail.mock.calls).toEqual([[2, false], [1, false]])
  })

  it('with codeLinks the code is a link to the item: a click opens its detail, Ctrl+click is the browser\'s; without, a click picks the cell', () => {
    sizeGrids(1200, 400)
    const onOpenDetail = vi.fn()
    const plain = renderWith([gridItem(1)], { onOpenDetail })
    expect(within(plain.grid).queryAllByRole('link')).toHaveLength(0)
    cleanup()
    const { grid } = renderWith([gridItem(1), gridItem(2)], { onOpenDetail, codeLinks: true })
    const code = (r: number) => grid.querySelector(`[role=gridcell][data-r="${r}"][data-col=code]`)!
    const link = within(code(1) as HTMLElement).getByRole('link', { name: 'C2' })
    expect(link.getAttribute('href')).toBe('/items/2')
    expect(fireEvent.click(link)).toBe(false)
    expect(onOpenDetail.mock.calls).toEqual([[2, false]])
    expect(fireEvent.click(link, { ctrlKey: true })).toBe(true)
    expect(onOpenDetail.mock.calls).toHaveLength(1)
  })

  it('with codeLinks every row\'s code is a link; without onOpenDetail none is', () => {
    sizeGrids(1200, 400)
    const { grid } = renderWith([gridItem(1), gridItem(2)], { onOpenDetail: vi.fn(), codeLinks: true })
    expect(within(grid).getAllByRole('link').map((a) => a.textContent)).toEqual(['C1', 'C2'])
    cleanup()
    const none = renderWith([gridItem(1)], { codeLinks: true })
    expect(within(none.grid).queryAllByRole('link')).toHaveLength(0)
  })

  it('tells where the cursor is, and when the grid has the keyboard', () => {
    const onCursor = vi.fn()
    const { key, sink } = renderWith([gridItem(1), gridItem(2)], { onCursor })
    expect(onCursor).toHaveBeenLastCalledWith({ id: 1, key: 'code' }, true)
    key('ArrowRight')
    expect(onCursor).toHaveBeenLastCalledWith({ id: 1, key: 'name' }, true)
    const n = onCursor.mock.calls.length
    key('ArrowRight', { shiftKey: true }) // extending the range moves the active end
    expect(onCursor.mock.calls.length).toBe(n + 1)
    expect(onCursor).toHaveBeenLastCalledWith({ id: 1, key: 'biz' }, true)
    fireEvent.blur(sink)
    expect(onCursor).toHaveBeenLastCalledWith({ id: 1, key: 'biz' }, false)
  })

  describe('comments', () => {
    const counted = () => ({ ...gridContext(), commentCounts: new Map([[2, { name: 2, _row: 1 }]]) })

    it('a cell with an open thread gets the corner mark; the row number shows the row\'s total', () => {
      sizeGrids(1200, 400)
      const { grid } = renderWith([gridItem(1), gridItem(2)], { commentCounts: counted().commentCounts })
      const name2 = grid.querySelector('[data-r="1"][data-col="name"]') as HTMLElement
      expect(name2.classList.contains('hascmt')).toBe(true)
      expect(name2.dataset.cmt).toBe('2')
      expect(grid.querySelector('[data-r="1"][data-col="code"]')!.classList.contains('hascmt')).toBe(false)
      expect(grid.querySelector('[data-r="0"][data-col="name"]')!.classList.contains('hascmt')).toBe(false)
      expect(grid.querySelector('[data-rh="1"] .grncmt')?.textContent).toBe('3')
      expect(grid.querySelector('[data-rh="0"] .grncmt')).toBeNull()
    })

    it('the row number widens to show its number beside the badges the rows have, and only then', () => {
      sizeGrids(1200, 400)
      const rows = [gridItem(1), gridItem(2), gridItem(3)]
      const store = new FakeGridStore(rows)
      const draw = (rs = rows, comments: CommentCounts = new Map(), impact: ReadonlyMap<number, number> = new Map()) => (
        <Grid label="화면" columns={COLUMNS} rows={rs} pending={new Map()} rejected={new Map()} ctx={gridContext()} commentCounts={comments}
          impactCounts={impact} store={store} list={LIST} notify={vi.fn()} />
      )
      const { rerender } = render(draw())
      const grid = screen.getByRole('grid')
      const width = () => {
        const all = [grid.querySelector('[role=columnheader][data-col=rowNum]'), ...grid.querySelectorAll('[role=rowheader]')] as HTMLElement[]
        expect(new Set(all.map((e) => e.style.width)).size).toBe(1)
        return parseFloat(all[0].style.width)
      }
      const plain = width()
      expect(plain).toBe(56)

      rerender(draw(rows, new Map([[2, { name: 1 }]])))
      const commented = width()
      expect(commented).toBeGreaterThan(plain)
      rerender(draw(rows, new Map([[2, { name: 12 }]])))
      expect(width()).toBeGreaterThan(commented)
      rerender(draw(rows, new Map([[2, { name: 1 }]]), new Map([[3, 1]])))
      expect(width()).toBeGreaterThan(commented)

      // a flag or a thread on an item the grid does not show takes no room
      rerender(draw(rows, new Map([[9, { name: 1 }]]), new Map([[9, 1]])))
      expect(width()).toBe(plain)
      // five digits need room of their own, badges or not
      const many = Array.from({ length: 10_000 }, (_, i) => gridItem(i + 1))
      rerender(draw(many))
      expect(width()).toBeGreaterThan(plain)
    })

    it('counts are their own prop: new counts redraw the marks and 댓글 while ctx stays the same', () => {
      sizeGrids(1200, 400)
      const ctx = gridContext()
      const columns = [...COLUMNS, { key: 'count:comments', label: '댓글', kind: 'count', readOnly: true, required: false, width: 56 } as const]
      const rows = [gridItem(1), gridItem(2)]
      const store = new FakeGridStore(rows)
      const draw = (counts: CommentCounts) => (
        <Grid label="화면" columns={columns} rows={rows} pending={new Map()} rejected={new Map()} ctx={ctx} commentCounts={counts}
          store={store} list={LIST} notify={vi.fn()} />
      )
      const { rerender } = render(draw(new Map([[2, { name: 2, _row: 1 }]])))
      const grid = screen.getByRole('grid')
      const at = (r: number, col: string) => grid.querySelector(`[data-r="${r}"][data-col="${col}"]`) as HTMLElement
      expect(at(1, 'name').classList.contains('hascmt')).toBe(true)
      expect(at(1, 'count:comments').textContent).toBe('3')
      expect(at(0, 'count:comments').textContent).toBe('')
      rerender(draw(new Map([[1, { code: 1 }]])))
      expect(at(1, 'name').classList.contains('hascmt')).toBe(false)
      expect(at(1, 'count:comments').textContent).toBe('')
      expect(at(0, 'code').classList.contains('hascmt')).toBe(true)
      expect(at(0, 'count:comments').textContent).toBe('1')
      expect(grid.querySelector('[data-rh="0"] .grncmt')?.textContent).toBe('1')
      expect(grid.querySelector('[data-rh="1"] .grncmt')).toBeNull()
    })

    it('attachment counts are their own prop too: 첨부 shows the number, new counts redraw it while ctx stays the same', () => {
      sizeGrids(1200, 400)
      const ctx = gridContext()
      const columns = [...COLUMNS, { key: 'count:attachments', label: '첨부', kind: 'count', readOnly: true, required: false, width: 56 } as const]
      const rows = [gridItem(1), gridItem(2)]
      const store = new FakeGridStore(rows)
      const draw = (files: ReadonlyMap<number, number>) => (
        <Grid label="화면" columns={columns} rows={rows} pending={new Map()} rejected={new Map()} ctx={ctx} attachmentCounts={files}
          store={store} list={LIST} notify={vi.fn()} />
      )
      const { rerender } = render(draw(new Map([[2, 3]])))
      const grid = screen.getByRole('grid')
      const at = (r: number) => grid.querySelector(`[data-r="${r}"][data-col="count:attachments"]`) as HTMLElement
      expect(at(1).textContent).toBe('3')
      expect(at(0).textContent).toBe('')
      rerender(draw(new Map([[1, 1]])))
      expect(at(0).textContent).toBe('1')
      expect(at(1).textContent).toBe('')
    })

    it('영향확인 counts are their own prop: 영향 shows the number and the row number a mark, redrawn as they change', () => {
      sizeGrids(1200, 400)
      const ctx = gridContext()
      const columns = [...COLUMNS, { key: 'count:impact', label: '영향', kind: 'count', readOnly: true, required: false, width: 56 } as const]
      const rows = [gridItem(1), gridItem(2)]
      const store = new FakeGridStore(rows)
      const draw = (flags: ReadonlyMap<number, number>) => (
        <Grid label="프로그램" columns={columns} rows={rows} pending={new Map()} rejected={new Map()} ctx={ctx} impactCounts={flags}
          store={store} list={LIST} notify={vi.fn()} />
      )
      const { rerender } = render(draw(new Map([[2, 2]])))
      const grid = screen.getByRole('grid')
      const at = (r: number) => grid.querySelector(`[data-r="${r}"][data-col="count:impact"]`) as HTMLElement
      expect(at(1).textContent).toBe('2')
      expect(at(0).textContent).toBe('')
      expect(grid.querySelector('[data-rh="1"] .grnimp')?.getAttribute('title')).toBe('영향확인 필요 2건')
      expect(grid.querySelector('[data-rh="0"] .grnimp')).toBeNull()
      rerender(draw(new Map([[1, 1]])))
      expect(at(0).textContent).toBe('1')
      expect(at(1).textContent).toBe('')
      expect(grid.querySelector('[data-rh="0"] .grnimp')).not.toBeNull()
      expect(grid.querySelector('[data-rh="1"] .grnimp')).toBeNull()
    })

    it('현행 분석 marks are their own prop: AI on the row number of a row not reviewed, a corner on each cell with a proposal', () => {
      sizeGrids(1200, 400)
      const rows = [gridItem(1), gridItem(2), gridItem(3)]
      const marks = new Map([[1, { unreviewed: true, proposals: {} }], [2, { unreviewed: false, proposals: { name: '새 이름' } }]])
      const { ref, key, grid } = renderWith(rows, { analysis: marks })
      expect(grid.querySelector('[data-rh="0"] .grnai')?.getAttribute('title')).toBe('AI 작성 · 검토 전')
      expect(grid.querySelector('[data-rh="1"] .grnai')).toBeNull()
      const cell = grid.querySelector('[data-r="1"][data-col="name"]') as HTMLElement
      expect(cell.classList.contains('prop')).toBe(true)
      expect(cell.title).toBe('현행 분석 제안: 새 이름')
      expect(grid.querySelector('[data-r="0"][data-col="name"]')?.classList.contains('prop')).toBe(false)
      // 검토 완료 takes the selected rows: the active one alone, then as many as Shift+arrows reach.
      expect(ref.current?.selectedIds()).toEqual([1])
      key('ArrowDown', { shiftKey: true })
      key('ArrowDown', { shiftKey: true })
      expect(ref.current?.selectedIds()).toEqual([1, 2, 3])
    })

    it('Shift+F2 comments on the active cell, on the row from the row number or a derived column', () => {
      sizeGrids(1200, 400)
      const onComment = vi.fn()
      const notify = vi.fn()
      const { key, grid } = renderWith([gridItem(1), gridItem(-3)], { onComment, notify })
      key('ArrowRight')
      key('F2', { shiftKey: true })
      expect(onComment).toHaveBeenLastCalledWith(1, 'name')
      key('ArrowRight')
      key('ArrowRight')
      key('ArrowRight') // 구분: derived
      key('F2', { shiftKey: true })
      expect(onComment).toHaveBeenLastCalledWith(1, null)
      fireEvent.mouseDown(grid.querySelector('[data-rh="0"]')!, { button: 0 })
      key('F2', { shiftKey: true })
      expect(onComment).toHaveBeenLastCalledWith(1, null)
      expect(onComment).toHaveBeenCalledTimes(3)
      key('ArrowDown') // a row whose create is not answered yet
      key('F2', { shiftKey: true })
      expect(onComment).toHaveBeenCalledTimes(3)
      expect(notify).toHaveBeenCalledWith('저장된 행에만 댓글을 달 수 있습니다.')
    })

    it('spot gives the active cell and the scroll; restore brings both back on a grid opened again', () => {
      sizeGrids(1200, 400)
      const rows = Array.from({ length: 80 }, (_, i) => gridItem(i + 1))
      const first = renderWith(rows)
      act(() => first.ref.current!.goTo(41, 'status'))
      first.grid.scrollTop = 900
      first.grid.scrollLeft = 40
      const spot = first.ref.current!.spot()
      expect(spot).toEqual({ id: 41, key: 'status', top: 900, left: 40 })
      cleanup()
      const again = renderWith(rows)
      expect(again.grid.dataset.active).toBe('0:code')
      act(() => again.ref.current!.restore(spot!))
      expect(again.grid.dataset.active).toBe('40:status')
      expect([again.grid.scrollTop, again.grid.scrollLeft]).toEqual([900, 40])
      cleanup()
      const fewer = renderWith(rows.slice(0, 10)) // its row is gone: only the scroll comes back
      act(() => fewer.ref.current!.restore(spot!))
      expect(fewer.grid.dataset.active).toBe('0:code')
    })

    it('goTo selects a row\'s cell (the first one for a row thread)', () => {
      sizeGrids(1200, 400)
      const { ref, grid } = renderWith([gridItem(1), gridItem(2)])
      act(() => ref.current!.goTo(2, 'status'))
      expect(grid.dataset.active).toBe('1:status')
      act(() => ref.current!.goTo(1, null))
      expect(grid.dataset.active).toBe('0:code')
      act(() => ref.current!.goTo(9, 'name')) // not shown: stays
      expect(grid.dataset.active).toBe('0:code')
    })
  })

  it('draws where others are: a 2px outline in their color with their name', () => {
    sizeGrids(1200, 400)
    const { grid } = renderWith([gridItem(1), gridItem(2)], { presence: [{ userId: 7, name: '김민준', color: '#e5484d', id: 2, key: 'name' }] })
    const mark = grid.querySelector('.pmark') as HTMLElement
    expect(mark.dataset.cell).toBe('2|name')
    expect(mark.style.borderColor).toBe('rgb(229, 72, 77)')
    expect(mark.className).toBe('pmark') // not the first row: the tag sits above the cell
    expect(mark.querySelector('.ptag')?.textContent).toBe('김민준')
  })
})

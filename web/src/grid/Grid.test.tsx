import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { createRef } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ItemDto } from '../api/types'
import { platform } from '../platform'
import { forgetCopy } from './actions'
import { ROW_NUM, type ColumnDef } from './columns'
import { Grid, type GridHandle } from './Grid'
import { FakeGridStore, GRID_COLS, gridContext, gridItem } from './testing'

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

describe('Grid', () => {
  afterEach(() => {
    cleanup()
    vi.restoreAllMocks()
    forgetCopy()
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
    expect(notify).toHaveBeenCalledWith('다른 사람이 바꾼 1칸은 되돌리지 않았습니다')
  })

  it('Mod+D fills down and Mod+Shift+= inserts a row, Mod+- deletes the selected rows', () => {
    const { store, key } = renderGrid([gridItem(1, { name: 'a' }), gridItem(2)])
    key('ArrowRight')
    key('ArrowDown', { shiftKey: true })
    key('d', { ctrlKey: true })
    key('-', { ctrlKey: true })
    key('+', { ctrlKey: true, shiftKey: true })
    expect(store.applied).toEqual([
      { edits: [{ itemId: 2, field: 'name', value: 'a' }] },
      { deletes: [1, 2] },
      { creates: [{ type: 'SCREEN', afterId: 2, values: { biz: 3 } }] },
    ])
  })
})

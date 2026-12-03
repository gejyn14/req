import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { ItemDto } from '../api/types'
import { listRights, type ListRights } from '../permissions'
import { forgetCopy, GridActions, type GridList } from './actions'
import type { SelAnchor } from './anchor'
import type { CreatedRow } from './pins'
import type { ColumnDef } from './columns'
import { single, type Sel } from './selection'
import { makeCellContext } from './cells'
import { baLabel, FakeGridStore, GRID_COLS, gridContext, gridItem, testUser } from './testing'
import type { NoticeAction } from '../sync/SyncContext'

function setup(items: ItemDto[], o: { sel?: Sel; sorted?: boolean; list?: Partial<GridList>; rights?: ListRights; confirmDelete?: (n: number) => Promise<boolean> } = {}) {
  const store = new FakeGridStore(items)
  const notices: string[] = []
  const noticeActions: NoticeAction[] = []
  const anchors: SelAnchor[] = []
  const created: CreatedRow[][] = []
  const view = { rows: items, cols: GRID_COLS, ctx: gridContext(), sel: o.sel ?? single(0, 0), sorted: o.sorted ?? false, rights: o.rights }
  const actions = new GridActions({
    store,
    list: () => ({ type: 'SCREEN', parent: null, child: false, bizId: 3, ...o.list }),
    view: () => view,
    notify: (t, a) => {
      notices.push(t)
      if (a) noticeActions.push(a)
    },
    setAnchor: (s) => anchors.push(s),
    created: (rows) => created.push(rows),
    confirmDelete: o.confirmDelete,
  })
  actions.attach()
  return { store, actions, notices, noticeActions, anchors, view, created }
}

const rows = (r1: number, r2: number, c1: number, c2: number): Sel => ({ anchor: { r: r1, c: c1 }, focus: { r: r2, c: c2 } })

describe('GridActions', () => {
  beforeEach(() => forgetCopy())

  it('a batch the store refuses whole (too big to send) leaves the rows and the undo stack as they were', () => {
    const { store, actions } = setup([gridItem(1), gridItem(2)], { sel: rows(0, 0, 1, 1) })
    actions.paste('a\r\n')
    store.refuse = true
    actions.paste('b\r\nc\r\nd\r\n')
    expect(store.items.map((i) => i.name)).toEqual(['a', null])
    expect(actions.undoStack.canUndo).toBe(true)
    store.refuse = false
    actions.undo()
    expect(store.applied.at(-1)).toEqual({ edits: [{ itemId: 1, field: 'name', value: null }] })
    expect(actions.undoStack.canUndo).toBe(false)
  })

  describe('with what the user may do', () => {
    /** Everything but the cells `refused` names; rows only when `create`. */
    const rights = (refused: (id: number, field: string) => boolean, create = true): ListRights =>
      ({ cell: (item, field) => !refused(item.id, field), create: () => create, remove: () => true, restore: () => true })

    it('a paste leaves out the cells the user may not change, and says how many', () => {
      const { store, actions, notices } = setup([gridItem(1), gridItem(2)], { sel: rows(0, 0, 1, 1), rights: rights((id, f) => id === 2 && f === 'name') })
      actions.paste('a\tx\r\nb\ty\r\n')
      expect(store.applied).toEqual([{
        edits: [{ itemId: 1, field: 'name', value: 'a' }, { itemId: 1, field: 'biz', value: 'x' }, { itemId: 2, field: 'biz', value: 'y' }],
      }])
      expect(notices).toEqual(['권한이 없는 1칸은 건너뛰었습니다.'])
    })

    it('a paste past the end adds no rows when the user may not add any', () => {
      const { store, actions, notices, created } = setup([gridItem(1)], { sel: rows(0, 0, 1, 1), rights: rights((id) => id === 1, false) })
      actions.paste('a\r\nb\r\nc\r\n')
      expect(store.applied).toEqual([])
      expect(created).toEqual([])
      expect(notices).toEqual(['권한이 없는 1칸은 건너뛰었습니다. 행을 추가할 권한이 없어 2행은 붙여 넣지 않았습니다.'])
    })

    it('fill, Mod+D and Delete leave out the cells the user may not change', () => {
      const items = [gridItem(1, { name: 'a' }), gridItem(2, { name: 'b' }), gridItem(3, { name: 'c' })]
      const { store, actions, notices } = setup(items, { sel: rows(0, 2, 1, 1), rights: rights((id) => id === 2) })
      actions.fill({ r1: 0, r2: 0, c1: 1, c2: 1 }, { r1: 1, r2: 2, c1: 1, c2: 1 }, true)
      actions.fillDown()
      actions.clear()
      expect(store.applied).toEqual([
        { edits: [{ itemId: 3, field: 'name', value: 'a' }] },
        { edits: [{ itemId: 3, field: 'name', value: 'a' }] },
        { edits: [{ itemId: 1, field: 'name', value: null }, { itemId: 3, field: 'name', value: null }] },
      ])
      expect(notices).toEqual(Array(3).fill('권한이 없는 1칸은 건너뛰었습니다.'))
    })

    it('모두 바꾸기 counts the cells it left out with those the server refused', () => {
      const { store, actions, notices } = setup([gridItem(1, { name: 'a' }), gridItem(2, { name: 'a' })], { rights: rights((id) => id === 2) })
      actions.replace([{ itemId: 1, field: 'name', value: 'b' }, { itemId: 2, field: 'name', value: 'b' }])
      expect(store.applied).toEqual([{ edits: [{ itemId: 1, field: 'name', value: 'b' }] }])
      store.settle('op1')
      expect(notices).toEqual(['1칸을 바꿨습니다. 1칸은 바꾸지 못했습니다.'])
      actions.replace([{ itemId: 2, field: 'name', value: 'b' }])
      expect(store.applied).toHaveLength(1)
      expect(notices.at(-1)).toBe('1칸은 바꾸지 못했습니다.')
    })

    it('행 추가 adds no row where the user may not add one, and says so', () => {
      const { store, actions, notices } = setup([gridItem(1)], { rights: rights(() => false, false) })
      actions.insertRow()
      expect(store.applied).toEqual([])
      expect(notices).toEqual(['이 목록에 행을 추가할 권한이 없습니다.'])
    })

    /** 현업 요구사항 in 업무 3: 1 and 3 by the 현업 (8), 2 by the BA (5). */
    const reqs = () => [1, 2, 3].map((id) => gridItem(id, { type: 'BIZ_REQ', bizId: 3, createdBy: id === 2 ? 5 : 8 }))

    /** IT 요건 in 업무 3: 1 at 검토중, 2 at 확정. */
    const its = () => [gridItem(1, { type: 'IT_REQ', bizId: 3, status: '검토중' }), gridItem(2, { type: 'IT_REQ', bizId: 3, status: '확정' })]

    it('a 개발자 moves an IT 요건 between 작성중 and 검토중, never into or out of 확정, and is told why', () => {
      const { store, actions, notices } = setup(its(), { rights: listRights(testUser(9, 'DEV'), 'IT_REQ', '확정') })
      actions.commit([{ itemId: 1, field: 'status', value: '확정' }])
      actions.commit([{ itemId: 2, field: 'status', value: '검토중' }])
      actions.commit([{ itemId: 1, field: 'status', value: '작성중' }])
      expect(store.applied).toEqual([{ edits: [{ itemId: 1, field: 'status', value: '작성중' }] }])
      expect(notices).toEqual(['확정은 그 업무의 BA나 관리자가 정합니다.', '확정은 그 업무의 BA나 관리자가 정합니다.'])
    })

    it('a BA of the 업무 sets 확정 and takes it back', () => {
      const { store, actions, notices } = setup(its(), { rights: listRights(testUser(5, 'BA'), 'IT_REQ', '확정') })
      actions.commit([{ itemId: 1, field: 'status', value: '확정' }])
      actions.commit([{ itemId: 2, field: 'status', value: '작성중' }])
      expect(store.applied).toEqual([{ edits: [{ itemId: 1, field: 'status', value: '확정' }] }, { edits: [{ itemId: 2, field: 'status', value: '작성중' }] }])
      expect(notices).toEqual([])
    })

    it('Mod+- deletes only the rows the user may delete, and says how many it left', () => {
      const { store, actions, notices } = setup(reqs(), { sel: rows(0, 2, 1, 1), rights: listRights(testUser(5, 'BA'), 'BIZ_REQ') })
      actions.deleteRows()
      expect(store.applied).toEqual([{ deletes: [2] }])
      expect(notices).toEqual(['삭제할 권한이 없는 2행은 건너뛰었습니다.', 'C2를 휴지통으로 옮겼습니다.'])
      actions.undo()
      expect(store.applied.at(-1)).toEqual({ restores: [2] })
    })

    it('Mod+- sends nothing when the user may delete none of the rows', () => {
      const { store, actions, notices } = setup(reqs(), { sel: rows(0, 2, 1, 1), rights: listRights(testUser(20, 'VIEWER'), 'BIZ_REQ') })
      actions.deleteRows()
      expect(store.applied).toEqual([])
      expect(notices).toEqual(['삭제할 권한이 없는 3행은 건너뛰었습니다.'])
      expect(actions.undoStack.canUndo).toBe(false)
    })
  })

  it('clear sends null for each editable cell but code, skipping empty ones, as one undo group', () => {
    const items = [gridItem(1, { name: 'a', ownerId: 5, bizId: 3, fields: { menu_path: 'm' } }), gridItem(2)]
    const { store, actions } = setup(items, { sel: rows(0, 1, 0, 8) })
    actions.clear()
    expect(store.applied).toEqual([{
      edits: [
        { itemId: 1, field: 'name', value: null }, { itemId: 1, field: 'biz', value: null },
        { itemId: 1, field: 'owner', value: null }, { itemId: 1, field: 'fields.menu_path', value: null },
      ],
    }])
    store.set(1, { name: null, ownerId: null, ownerIds: [], bizId: null, fields: {} })
    actions.undo()
    expect(store.applied[1]).toEqual({
      edits: [
        { itemId: 1, field: 'name', value: 'a' }, { itemId: 1, field: 'biz', value: 3 },
        { itemId: 1, field: 'owner', value: [5] }, { itemId: 1, field: 'fields.menu_path', value: 'm' },
      ],
    })
  })

  it('a paste of more than 10,000 cells only says so', () => {
    const { store, actions, notices } = setup([gridItem(1)], { sel: rows(0, 0, 1, 1) })
    actions.paste(Array.from({ length: 5001 }, () => 'a\tb').join('\r\n'))
    expect(store.applied).toEqual([])
    expect(notices).toEqual(['한 번에 10,000칸까지 붙여 넣을 수 있습니다.'])
  })

  it('a paste with no text (only an image on the clipboard) changes nothing; an Excel blank cell still clears', () => {
    const { store, actions, view } = setup([gridItem(1, { name: 'a' })], { sel: rows(0, 0, 0, 1) })
    actions.paste('')
    expect(store.applied).toEqual([])
    view.sel = single(0, 1)
    actions.paste('\r\n')
    expect(store.applied).toEqual([{ edits: [{ itemId: 1, field: 'name', value: '' }] }])
  })

  it('a paste past the end creates rows and selects what it pasted, created rows included', () => {
    const { store, actions, anchors } = setup([gridItem(1), gridItem(2)], { sel: rows(1, 1, 1, 1) })
    actions.paste('n2\tMG\r\nn3\t\r\nn4\t\r\n')
    expect(store.applied).toEqual([{
      edits: [{ itemId: 2, field: 'name', value: 'n2' }, { itemId: 2, field: 'biz', value: 'MG' }],
      creates: [{ type: 'SCREEN', afterId: 2, values: { name: 'n3', biz: 3 } }, { type: 'SCREEN', afterId: 2, values: { name: 'n4', biz: 3 } }],
    }])
    expect(anchors.at(-1)).toEqual({ anchor: { id: 2, key: 'name', r: 1, c: 1 }, focus: { id: -101, key: 'biz', r: 3, c: 2 } })
    actions.undo()
    expect(store.applied[1]).toEqual({ edits: [{ itemId: 2, field: 'name', value: null }, { itemId: 2, field: 'biz', value: null }], deletes: [-100, -101] })
  })

  it('copy gives the shown text, and pasting that copy back sends the ids for lookup columns', () => {
    const items = [gridItem(1, { systemId: 2, ownerId: 5, fields: { functions: ['조회', '등록'] } }), gridItem(2), gridItem(3)]
    const { store, actions, view } = setup(items, { sel: rows(0, 0, 3, 8) })
    const text = actions.copy()
    expect(text).toBe('WINGS+\t현행\t김민준\t\t\t조회, 등록')
    view.sel = single(1, 3)
    actions.paste(`${text}\r\n`) // Windows may hand it back with a line break
    // Cells that would not change (blank onto blank) are left out.
    expect(store.applied[0].edits).toEqual([
      { itemId: 2, field: 'system', value: 2 }, { itemId: 2, field: 'owner', value: [5] }, { itemId: 2, field: 'fields.functions', value: ['조회', '등록'] },
    ])
    view.sel = single(2, 3)
    actions.paste('WINGS+\t현행\t김민준') // the same text from elsewhere is just text
    expect(store.applied[1].edits).toEqual([{ itemId: 3, field: 'system', value: 'WINGS+' }, { itemId: 3, field: 'owner', value: '김민준' }])
    view.rows = store.items
    view.sel = single(1, 3)
    actions.paste('WINGS+\t현행\t김민준') // what row 2 shows already: nothing to send
    expect(store.applied).toHaveLength(2)
  })

  it('insertRow creates after the active row with the selected 업무 and makes the new row active', () => {
    const { store, actions, anchors } = setup([gridItem(1), gridItem(2)], { sel: single(0, 1) })
    actions.insertRow()
    expect(store.applied).toEqual([{ creates: [{ type: 'SCREEN', afterId: 1, values: { biz: 3 } }] }])
    expect(anchors.at(-1)).toEqual({ anchor: { id: -100, key: 'name', r: 1, c: 1 }, focus: { id: -100, key: 'name', r: 1, c: 1 } })
    store.mapTemp(-100, 50)
    actions.undo()
    expect(store.applied[1]).toEqual({ deletes: [50] })
    actions.redo()
    expect(store.applied[2]).toEqual({ restores: [50] })
  })

  it('the rows 행 추가 and a paste past the end create are reported by temp id, with the row each went after', () => {
    const { actions, created, view } = setup([gridItem(1), gridItem(2)], { sel: single(0, 1) })
    actions.insertRow()
    view.sel = single(1, 1)
    actions.paste('a\nb\nc') // row 2, then two new rows after the last one
    expect(created).toEqual([[{ id: -100, afterId: 1 }], [{ id: -101, afterId: 2 }, { id: -102, afterId: 2 }]])
  })

  it('insertRow in an empty list goes after nothing; a child row takes the active row’s parent', () => {
    const empty = setup([], { list: { bizId: null } })
    empty.actions.insertRow()
    expect(empty.store.applied).toEqual([{ creates: [{ type: 'SCREEN', afterId: null }] }])
    const child = setup([gridItem(1, { type: 'SCREEN_IO', parentId: 7 })], { list: { type: 'SCREEN_IO', child: true } })
    child.actions.insertRow()
    expect(child.store.applied).toEqual([{ creates: [{ type: 'SCREEN_IO', parentId: 7, afterId: 1 }] }])
  })

  describe('Mod+- (행 삭제)', () => {
    const key = (o: KeyboardEventInit) => new KeyboardEvent('keydown', { key: '-', ctrlKey: true, ...o })
    const items = () => [gridItem(1, { code: 'SUU2RT704', name: '예금 잔액 조회' }), gridItem(2), gridItem(3)]

    it('from a cell is left to the browser (its zoom-out key): nothing is deleted', () => {
      const { store, actions } = setup(items(), { sel: rows(0, 0, 1, 1) })
      expect(actions.runKey(key({}))).toBe(false)
      expect(store.applied).toEqual([])
    })

    it('one whole row goes to the 휴지통 at once and says so, with 되돌리기 that brings it back', () => {
      const { store, actions, notices, noticeActions } = setup(items(), { sel: rows(0, 0, 0, GRID_COLS.length - 1) })
      expect(actions.runKey(key({}))).toBe(true)
      expect(store.applied).toEqual([{ deletes: [1] }])
      expect(notices).toEqual(['SUU2RT704 예금 잔액 조회를 휴지통으로 옮겼습니다.'])
      expect(noticeActions.map((a) => a.label)).toEqual(['되돌리기'])
      noticeActions[0].run()
      expect(store.applied.at(-1)).toEqual({ restores: [1] })
    })

    it('되돌리기 after something else was done brings back the rows, not the last thing done', () => {
      const { store, actions, noticeActions, view } = setup(items(), { sel: rows(0, 0, 0, GRID_COLS.length - 1) })
      actions.deleteRows()
      view.sel = rows(1, 1, 1, 1)
      actions.paste('새 이름')
      noticeActions[0].run()
      expect(store.applied).toEqual([{ deletes: [1] }, { edits: [{ itemId: 2, field: 'name', value: '새 이름' }] }, { restores: [1] }])
    })

    it('several rows are asked about first, and go only on 휴지통으로', async () => {
      let answer: (yes: boolean) => void = () => {}
      const asked: number[] = []
      const confirmDelete = (n: number) => {
        asked.push(n)
        return new Promise<boolean>((r) => (answer = r))
      }
      const all = rows(0, 2, 0, GRID_COLS.length - 1)
      const { store, actions, notices } = setup(items(), { sel: all, confirmDelete })
      actions.runKey(key({}))
      expect(asked).toEqual([3])
      expect(store.applied).toEqual([])
      answer(false)
      await Promise.resolve()
      expect(store.applied).toEqual([])

      actions.runKey(key({}))
      answer(true)
      await vi.waitFor(() => expect(store.applied).toEqual([{ deletes: [1, 2, 3] }]))
      expect(notices).toEqual(['3건을 휴지통으로 옮겼습니다.'])
    })
  })

  it('deleteRow deletes the selected rows and undo restores them', () => {
    const { store, actions } = setup([gridItem(1), gridItem(2), gridItem(3)], { sel: rows(0, 1, 2, 2) })
    actions.deleteRows()
    actions.undo()
    expect(store.applied).toEqual([{ deletes: [1, 2] }, { restores: [1, 2] }])
  })

  it('moving rows chains them after the new anchor and undo puts them back after their old ones', () => {
    const items = [gridItem(1), gridItem(2), gridItem(3), gridItem(4)]
    const { store, actions } = setup(items)
    actions.moveRows(2, 2, 0) // the third row to the top
    actions.undo()
    actions.moveRows(0, 1, 4) // the first two to the bottom
    actions.undo()
    actions.moveRows(1, 2, 2) // onto itself: nothing
    expect(store.applied).toEqual([
      { moves: [{ itemId: 3, afterId: null }] }, { moves: [{ itemId: 3, afterId: 2 }] },
      { moves: [{ itemId: 1, afterId: 4 }, { itemId: 2, afterId: 1 }] }, { moves: [{ itemId: 1, afterId: null }, { itemId: 2, afterId: 1 }] },
    ])
  })

  it('rows move only among their own parent’s rows, and never while the view is sorted', () => {
    const items = [gridItem(1, { parentId: 7 }), gridItem(2, { parentId: 8 }), gridItem(3, { parentId: 7 }), gridItem(4, { parentId: 7 })]
    const { store, actions } = setup(items, { list: { child: true } })
    actions.moveRows(3, 3, 2) // between rows of another parent: after its nearest sibling above
    actions.moveRows(2, 2, 1) // already right after that sibling: nothing to send
    expect(store.applied).toEqual([{ moves: [{ itemId: 4, afterId: 1 }] }])
    const sorted = setup(items, { sorted: true })
    sorted.actions.moveRows(2, 2, 0)
    expect(sorted.store.applied).toEqual([])
  })

  it('undo leaves cells someone else changed and says how many', () => {
    const { store, actions, notices } = setup([gridItem(1, { name: 'a' }), gridItem(2, { name: 'b' })], { sel: rows(0, 1, 1, 1) })
    actions.paste('x')
    store.set(1, { name: 'x' })
    store.set(2, { name: 'someone' })
    actions.undo()
    expect(store.applied[1]).toEqual({ edits: [{ itemId: 1, field: 'name', value: 'a' }] })
    expect(notices).toEqual(['다른 사람이 바꾼 1칸은 되돌리지 않았습니다.'])
    store.set(1, { name: 'again' })
    actions.redo()
    expect(store.applied).toHaveLength(2) // nothing left to redo: no empty batch
    expect(notices.at(-1)).toBe('다른 사람이 바꾼 1칸은 되돌리지 않았습니다.')
  })

  it('an ack settles the undo values to what the server stored', () => {
    const { store, actions } = setup([gridItem(1)], { sel: single(0, 7) })
    actions.paste('2026. 11. 24.')
    store.set(1, { fields: { menu_path: '2026-11-24' } })
    store.settle('op1')
    actions.undo()
    expect(store.applied[1]).toEqual({ edits: [{ itemId: 1, field: 'fields.menu_path', value: null }] })
  })

  it('fillDown copies the top row into the rest; a single row copies the row above', () => {
    const items = [gridItem(1, { name: 'a', ownerId: 5 }), gridItem(2), gridItem(3)]
    const { store, actions } = setup(items, { sel: rows(0, 2, 1, 5) })
    actions.fillDown()
    expect(store.applied[0].edits).toEqual([
      { itemId: 2, field: 'name', value: 'a' }, { itemId: 3, field: 'name', value: 'a' },
      { itemId: 2, field: 'owner', value: [5] }, { itemId: 3, field: 'owner', value: [5] },
    ])
    const one = setup([gridItem(1, { name: 'a' }), gridItem(2)], { sel: single(1, 1) })
    one.actions.fillDown()
    expect(one.store.applied).toEqual([{ edits: [{ itemId: 2, field: 'name', value: 'a' }] }])
  })

  it('the fill handle applies a series as one undo group and selects the filled range', () => {
    const items = [gridItem(1, { code: 'AC0110' }), gridItem(2), gridItem(3), gridItem(4)]
    const { store, actions, anchors } = setup(items)
    actions.fill({ r1: 0, r2: 0, c1: 0, c2: 0 }, { r1: 1, r2: 3, c1: 0, c2: 0 }, false)
    expect(store.applied[0].edits?.map((e) => e.value)).toEqual(['AC0111', 'AC0112', 'AC0113'])
    expect(anchors.at(-1)).toEqual({ anchor: { id: 1, key: 'code', r: 0, c: 0 }, focus: { id: 4, key: 'code', r: 3, c: 0 } })
    actions.undo()
    expect(store.applied[1].edits?.map((e) => e.value)).toEqual(['C2', 'C3', 'C4'])
  })

  it('a double-click on the fill handle fills down as far as the column to the left goes', () => {
    const items = [gridItem(1, { name: 'x' }), gridItem(2), gridItem(3), gridItem(4, { code: '' })]
    const { store, actions } = setup(items, { sel: single(0, 1) })
    actions.autoFill()
    expect(store.applied[0].edits).toEqual([{ itemId: 2, field: 'name', value: 'x' }, { itemId: 3, field: 'name', value: 'x' }])
  })

  it('모두 바꾸기 is one batch and one undo group, and says how many cells changed once the server answered', () => {
    const items = [gridItem(1, { name: '전표 a' }), gridItem(2, { name: '전표 b' }), gridItem(3, { name: '전표 c' })]
    const { store, actions, notices } = setup(items)
    const edits = items.map((i) => ({ itemId: i.id, field: 'name', value: `회계${i.name}` }))
    actions.replace(edits)
    expect(store.applied).toEqual([{ edits }])
    expect(notices).toEqual([])
    store.set(1, { name: '회계전표 a' })
    store.set(3, { name: '회계전표 c' })
    store.settle('op1', 1) // the server refused item 2's cell
    expect(notices).toEqual(['2칸을 바꿨습니다. 1칸은 바꾸지 못했습니다.'])
    actions.undo()
    expect(store.applied[1]).toEqual({ edits: [{ itemId: 1, field: 'name', value: '전표 a' }, { itemId: 3, field: 'name', value: '전표 c' }] })
    store.settle('op2', 0)
    expect(notices).toHaveLength(1)
    actions.replace([{ itemId: 1, field: 'name', value: 'x' }])
    store.settle('op3')
    expect(notices.at(-1)).toBe('1칸을 바꿨습니다.')
  })

  it('모두 바꾸기 of more than 10,000 cells only says so', () => {
    const { store, actions, notices } = setup([gridItem(1)])
    actions.replace(Array.from({ length: 10_001 }, (_, i) => ({ itemId: 1, field: `fields.f${i}`, value: 'x' })))
    expect(store.applied).toEqual([])
    expect(notices).toEqual(['한 번에 10,000칸까지 바꿀 수 있습니다.'])
    actions.replace([])
    expect(store.applied).toEqual([])
    expect(notices.at(-1)).toBe('바꿀 칸이 없습니다.')
  })
  describe('says once why what was put in did not go in', () => {
    const LINK: ColumnDef = { key: 'link:REFINES:in', label: '현업 요구사항', kind: 'link', readOnly: true, required: false, width: 160 }
    const ORIGIN = '구분은 BA 요구사항과 이으면 변경이 됩니다. 신규는 엑셀 가져오기에서 정합니다.'

    it('a paste onto 구분 enters nothing and says why', () => {
      const { store, actions, notices } = setup([gridItem(1), gridItem(2)], { sel: rows(0, 1, 4, 4) })
      actions.paste('신규\r\n변경\r\n')
      expect(store.applied).toEqual([])
      expect(notices).toEqual([ORIGIN])
    })

    it('a paste over names, 구분 and a read-only link column enters the names, and counts what it left out', () => {
      const { store, actions, notices, view } = setup([gridItem(1), gridItem(2)], { sel: rows(0, 0, 1, 1) })
      view.cols = [...GRID_COLS.slice(0, 2), GRID_COLS[4], LINK]
      actions.paste('가\t신규\tREQ-H-1\r\n나\t현행\t\r\n')
      expect(store.applied).toEqual([{ edits: [{ itemId: 1, field: 'name', value: '가' }, { itemId: 2, field: 'name', value: '나' }] }])
      expect(notices).toEqual([`6칸 중 2칸은 넣지 않았습니다. ${ORIGIN}`])
    })

    it('a 구분 pasted as it already reads is no refusal', () => {
      const { actions, notices } = setup([gridItem(1)], { sel: rows(0, 0, 4, 4) })
      actions.paste('현행')
      expect(notices).toEqual([])
    })

    it('once the server answers a paste, it says how many cells it refused and, for choices, why', () => {
      const items = Array.from({ length: 200 }, (_, i) => gridItem(i + 1))
      const { store, actions, notices } = setup(items, { sel: rows(0, 199, 6, 6) })
      actions.paste(items.map((_, i) => (i < 7 ? '완료' : '검토중')).join('\r\n'))
      expect(notices).toEqual([])
      store.settle('op1', 7, Array(7).fill('INVALID_CHOICE'))
      expect(notices).toEqual(['200칸 중 7칸은 선택지에 없어 넣지 않았습니다.'])
    })

    it('a fill the server refuses in part says so too, a reason it has no words for pointing at the red cells', () => {
      const items = [gridItem(1, { name: 'a' }), gridItem(2), gridItem(3)]
      const { store, actions, notices } = setup(items, { sel: rows(0, 0, 1, 1) })
      actions.fill({ r1: 0, r2: 0, c1: 1, c2: 1 }, { r1: 1, r2: 2, c1: 1, c2: 1 }, true)
      store.settle('op1', 1, ['DUPLICATE_CODE'])
      expect(notices).toEqual(['2칸 중 1칸은 넣지 않았습니다. 빨간 칸에 마우스를 올리면 까닭이 보입니다.'])
      actions.fill({ r1: 0, r2: 0, c1: 1, c2: 1 }, { r1: 1, r2: 2, c1: 1, c2: 1 }, true)
      store.settle('op2', 0, [])
      expect(notices).toHaveLength(1)
    })

    it('a paste the server refuses for 작성완료 says why and what to do next', () => {
      const items = [gridItem(1), gridItem(2), gridItem(3)]
      const { store, actions, notices } = setup(items, { sel: rows(0, 2, 6, 6) })
      actions.paste('작성완료')
      store.settle('op1', 2, ['BLANK_REQUIRED', 'BLANK_REQUIRED'], ['필수 칸이 비어 있습니다: 화면유형.', '필수 칸이 비어 있습니다: 화면 내용.'])
      expect(notices).toEqual(['3칸 중 2칸은 필수 칸이 비어 있어 넣지 않았습니다. 빨간 칸에 마우스를 올리면 비어 있는 칸이 보입니다.'])
      actions.paste('작성중')
      store.settle('op2', 3, Array(3).fill('REASON_REQUIRED'))
      expect(notices.at(-1)).toBe('3칸 중 3칸은 사유가 없어 넣지 않았습니다. 상태 칸을 하나씩 바꾸면 사유를 묻습니다.')
    })

    it('one status cell the server refuses for 작성완료 shows the server\'s words; other refused commits stay quiet', () => {
      const { store, actions, notices } = setup([gridItem(1)], { sel: rows(0, 0, 6, 6) })
      actions.commit([{ itemId: 1, field: 'status', value: '작성완료' }])
      store.settle('op1', 1, ['BLANK_REQUIRED'], ['필수 칸이 비어 있습니다: 화면유형. 모두 채워야 작성완료로 바꿉니다.'])
      expect(notices).toEqual(['필수 칸이 비어 있습니다: 화면유형. 모두 채워야 작성완료로 바꿉니다.'])
      actions.commit([{ itemId: 1, field: 'name', value: '가' }])
      store.settle('op2', 1, ['CONFLICT'], ['다른 사람이 먼저 고쳤습니다.'])
      expect(notices).toHaveLength(1)
    })
  })

  describe('link cells (F22)', () => {
    const LINK: ColumnDef = { key: 'link:REQ_ITEM:in', label: '관련 요구사항', kind: 'link', readOnly: false, required: false, width: 160 }
    const flush = () => new Promise((r) => setTimeout(r, 0))
    /** The cells' context with BA 요구사항 `ba` linked to row `row`. */
    const linkedCtx = (pairs: [number, number][]) => makeCellContext({
      kind: 'DELIVERABLE', meta: { itemTypes: [], linkTypes: [], roles: [], fieldTypes: [], build: 'dev' }, bizList: [],
      links: pairs.map(([ba, row], i) => ({ id: i + 1, type: 'REQ_ITEM', attrs: {}, from: baLabel(ba, `REQ-B-000${ba}`),
        to: { id: row, type: 'SCREEN', code: `C${row}`, name: null } })),
    })

    it('a paste puts every link cell in one link request and the other cells in the batch', () => {
      const { store, actions, view } = setup([gridItem(1), gridItem(2)], { sel: rows(0, 0, 1, 1) })
      view.cols = [...GRID_COLS.slice(0, 2), LINK]
      actions.paste('가\tREQ-B-1, REQ-B-2\r\n나\tREQ-B-3\r\n')
      expect(store.applied).toEqual([{ edits: [{ itemId: 1, field: 'name', value: '가' }, { itemId: 2, field: 'name', value: '나' }] }])
      expect(store.linkCalls).toEqual([[
        { itemId: 1, column: LINK.key, text: 'REQ-B-1, REQ-B-2' }, { itemId: 2, column: LINK.key, text: 'REQ-B-3' },
      ]])
    })

    it('200 code lists pasted from Excel are one request', () => {
      const items = Array.from({ length: 200 }, (_, i) => gridItem(i + 1))
      const { store, actions, view } = setup(items, { sel: rows(0, 0, 2, 2) })
      view.cols = [...GRID_COLS.slice(0, 2), LINK]
      actions.paste(items.map((_, i) => `"REQ-B-${i}\nREQ-B-${i + 1}"`).join('\r\n'))
      expect(store.applied).toEqual([])
      expect(store.linkCalls).toHaveLength(1)
      expect(store.linkCalls[0]).toHaveLength(200)
      expect(store.linkCalls[0][199]).toEqual({ itemId: 200, column: LINK.key, text: 'REQ-B-199\nREQ-B-200' })
    })

    it('the answer names the links it removed, and 되돌리기 links them again in one request', async () => {
      const { store, actions, view, notices, noticeActions } = setup([gridItem(1)], { sel: rows(0, 0, 2, 2) })
      view.cols = [...GRID_COLS.slice(0, 2), LINK]
      store.answer = (cells) => ({
        cells: [{ ...cells[0], codes: [baLabel(3)], added: [baLabel(3)], removed: [baLabel(947, 'REQ-H-00947'), baLabel(951, 'REQ-H-00951')], error: null }],
        links: { added: [], removed: [], ends: [] },
      })
      actions.paste('REQ-B-3')
      await flush()
      expect(notices).toEqual(['연결 추가 1 · 연결 삭제 2: REQ-H-00947, REQ-H-00951'])
      expect(noticeActions.map((a) => a.label)).toEqual(['되돌리기'])
      noticeActions[0].run()
      expect(store.restoreCalls).toEqual([[{ itemId: 1, column: LINK.key, ids: [947, 951] }]])
    })

    it('a refused cell says why, and nothing is said of a paste that changed nothing', async () => {
      const { store, actions, view, notices } = setup([gridItem(1), gridItem(2)], { sel: rows(0, 0, 2, 2) })
      view.cols = [...GRID_COLS.slice(0, 2), LINK]
      store.answer = (cells) => ({
        cells: cells.map((c, i) => ({ ...c, codes: [], added: [], removed: [],
          error: i === 0 ? { code: 'UNKNOWN_CODE', message: 'REQ-H-09999는 이 프로젝트에 없습니다.' } : null })),
        links: { added: [], removed: [], ends: [] },
      })
      actions.paste('REQ-H-09999\r\nREQ-B-1\r\n')
      await flush()
      expect(notices).toEqual(['2칸 중 1칸은 넣지 않았습니다. REQ-H-09999는 이 프로젝트에 없습니다.'])
      store.answer = (cells) => ({ cells: cells.map((c) => ({ ...c, codes: [], added: [], removed: [], error: null })), links: { added: [], removed: [], ends: [] } })
      actions.paste('REQ-B-1')
      await flush()
      expect(notices).toHaveLength(1)
    })

    it('a paste past the end creates the rows but leaves their link cells, and says so', () => {
      const { store, actions, view, notices } = setup([gridItem(1)], { sel: rows(0, 0, 1, 1) })
      view.cols = [...GRID_COLS.slice(0, 2), LINK]
      actions.paste('가\tREQ-B-1\r\n나\tREQ-B-2\r\n')
      expect(store.linkCalls).toEqual([[{ itemId: 1, column: LINK.key, text: 'REQ-B-1' }]])
      expect(store.applied).toHaveLength(1)
      expect(store.applied[0].creates).toHaveLength(1)
      expect(store.applied[0].creates![0].values).not.toHaveProperty(LINK.key)
      expect(notices).toEqual(['4칸 중 1칸은 넣지 않았습니다. 새 행의 연결은 행이 저장된 뒤에 넣습니다.'])
    })

    it('a fill down copies the codes, never counting them up', () => {
      const { store, actions, view } = setup([gridItem(1), gridItem(2), gridItem(3)])
      view.cols = [...GRID_COLS.slice(0, 2), LINK]
      view.ctx = linkedCtx([[7, 1]])
      actions.fill({ r1: 0, r2: 0, c1: 2, c2: 2 }, { r1: 1, r2: 2, c1: 2, c2: 2 }, false)
      expect(store.linkCalls).toEqual([[{ itemId: 2, column: LINK.key, text: 'REQ-B-0007' }, { itemId: 3, column: LINK.key, text: 'REQ-B-0007' }]])
      expect(store.applied).toEqual([])
    })

    it('typing sends the text as the cell’s new set; Delete empties it; undo puts the codes back in one link request', async () => {
      const { store, actions, view } = setup([gridItem(1), gridItem(2)], { sel: rows(0, 1, 2, 2) })
      view.cols = [...GRID_COLS.slice(0, 2), LINK]
      view.ctx = linkedCtx([[7, 1], [8, 2]])
      actions.commit([{ itemId: 1, field: LINK.key, value: 'REQ-B-0009' }])
      expect(store.linkCalls.at(-1)).toEqual([{ itemId: 1, column: LINK.key, text: 'REQ-B-0009' }])
      store.answer = (cells) => ({ cells: cells.map((c) => ({ ...c, codes: [], added: [], removed: [baLabel(9)], error: null })),
        links: { added: [], removed: [], ends: [] } })
      actions.clear()
      await flush()
      expect(store.linkCalls.at(-1)).toEqual([{ itemId: 1, column: LINK.key, text: '' }, { itemId: 2, column: LINK.key, text: '' }])
      view.ctx = linkedCtx([])
      actions.undo()
      expect(store.linkCalls.at(-1)).toEqual([{ itemId: 1, column: LINK.key, text: 'REQ-B-0007' }, { itemId: 2, column: LINK.key, text: 'REQ-B-0008' }])
      expect(store.applied).toEqual([])
    })
  })
})

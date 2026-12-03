import type { ItemDto, ItemLabel, LinkCellEdit, LinkCellRestore, LinkCellsAnswer, Role, SessionUser } from '../api/types'
import type { Meta } from '../meta'
import { fieldValue, withField, type LocalBatch } from '../sync/ListStore'
import type { GridStore } from './actions'
import { makeCellContext, type CellContext } from './cells'
import type { ColumnDef } from './columns'

/**
 * Test helpers for the grid: a store that records batches (its created rows join `items` right after their afterId, as
 * in ListStore), items, columns and a cell context.
 */

export class FakeGridStore implements GridStore {
  /** What the grid shows: the server's items with this client's edits over them. */
  items: ItemDto[]
  /** What the server has. */
  server: ItemDto[]
  applied: LocalBatch[] = []
  /** Refuse every batch whole, as ListStore does one too big to send. */
  refuse = false
  private n = 0
  private nextTemp = -100
  private readonly temps = new Map<string, number[]>()
  private readonly real = new Map<number, number>()
  private readonly tempCbs = new Set<(temp: number, real: number | null) => void>()
  private readonly settleCbs = new Set<(op: string, rejectedCells: number, codes: readonly string[], messages: readonly string[]) => void>()
  private readonly listeners = new Set<() => void>()

  /** Every link request, cells as sent. */
  linkCalls: LinkCellEdit[][] = []
  restoreCalls: LinkCellRestore[][] = []
  /** What a link request answers; by default every cell as it was, nothing added or removed. */
  answer: (cells: LinkCellEdit[]) => LinkCellsAnswer | null = quietAnswer

  constructor(items: ItemDto[]) {
    this.items = items
    this.server = items
  }

  applyLinkCells(cells: LinkCellEdit[]): Promise<LinkCellsAnswer | null> {
    this.linkCalls.push(structuredClone(cells))
    return Promise.resolve(this.answer(cells))
  }

  restoreLinks(cells: LinkCellRestore[]): Promise<LinkCellsAnswer | null> {
    this.restoreCalls.push(structuredClone(cells))
    return Promise.resolve({ cells: [], links: { added: [], removed: [], ends: [] } })
  }

  applyBatch(b: LocalBatch): string | null {
    if (this.refuse) return null
    this.applied.push(structuredClone(b))
    for (const e of b.edits ?? []) {
      this.items = this.items.map((i) => (i.id === e.itemId ? withField(i, e.field, 'local' in e ? e.local : e.value) : i))
    }
    const op = `op${++this.n}`
    const temps = (b.creates ?? []).map(() => this.nextTemp--)
    this.temps.set(op, temps)
    let at = -1
    ;(b.creates ?? []).forEach((c, k) => {
      let row = gridItem(temps[k], { type: c.type ?? 'SCREEN', parentId: c.parentId ?? null })
      for (const [f, v] of Object.entries(c.values ?? {})) row = withField(row, f, v)
      const after = k > 0 && c.afterId === b.creates![k - 1].afterId ? at : c.afterId == null ? -1 : this.items.findIndex((i) => i.id === c.afterId)
      at = after + 1
      this.items = [...this.items.slice(0, at), row, ...this.items.slice(at)]
    })
    this.emit()
    return op
  }

  /** Called on every change of `items`. */
  subscribe(cb: () => void): () => void {
    this.listeners.add(cb)
    return () => void this.listeners.delete(cb)
  }

  private emit(): void {
    this.listeners.forEach((cb) => cb())
  }

  getSnapshot() {
    return { byId: new Map(this.items.map((i) => [i.id, i])) }
  }

  tempIdsOf(op: string): number[] {
    return this.temps.get(op) ?? []
  }

  realIdOf(id: number): number | null {
    return id >= 0 ? id : this.real.get(id) ?? null
  }

  serverValue(itemId: number, field: string): unknown {
    const it = this.server.find((i) => i.id === itemId)
    return it ? fieldValue(it, field) : undefined
  }

  onTempMapped(cb: (temp: number, real: number | null) => void): () => void {
    this.tempCbs.add(cb)
    return () => void this.tempCbs.delete(cb)
  }

  onSettled(cb: (op: string, rejectedCells: number, codes: readonly string[], messages: readonly string[]) => void): () => void {
    this.settleCbs.add(cb)
    return () => void this.settleCbs.delete(cb)
  }

  /** The ack of a create: its row takes the real id (null: refused, the row goes). */
  mapTemp(temp: number, real: number | null): void {
    if (real !== null) this.real.set(temp, real)
    this.items = real === null ? this.items.filter((i) => i.id !== temp) : this.items.map((i) => (i.id === temp ? { ...i, id: real } : i))
    this.tempCbs.forEach((cb) => cb(temp, real))
    this.emit()
  }

  /** Someone else deleted the row. */
  remove(itemId: number): void {
    this.items = this.items.filter((i) => i.id !== itemId)
    this.server = this.server.filter((i) => i.id !== itemId)
    this.emit()
  }

  /** The server answered `op`, refusing `rejectedCells` of its cells, for the reasons `codes` (in words, `messages`). */
  settle(op: string, rejectedCells = 0, codes: readonly string[] = [], messages: readonly string[] = []): void {
    this.settleCbs.forEach((cb) => cb(op, rejectedCells, codes, messages))
  }

  /** A value the server stored (an echo of ours, or someone else's edit): shown and stored. */
  set(itemId: number, patch: Partial<ItemDto>): void {
    const put = (list: ItemDto[]) => list.map((i) => (i.id === itemId ? { ...i, ...patch } : i))
    this.items = put(this.items)
    this.server = put(this.server)
    this.emit()
  }
}

/** A link request's answer that changes nothing. */
export function quietAnswer(cells: LinkCellEdit[]): LinkCellsAnswer {
  return {
    cells: cells.map((c) => ({ itemId: c.itemId, column: c.column, codes: [], added: [], removed: [], error: null })),
    links: { added: [], removed: [], ends: [] },
  }
}

/** A BA 요구사항's label by code, as an answer names it. */
export function baLabel(id: number, code = `REQ-B-${id}`): ItemLabel {
  return { id, type: 'BA_REQ', code, name: null }
}

export function gridItem(id: number, over: Partial<ItemDto> = {}): ItemDto {
  return {
    id, type: 'SCREEN', code: `C${id}`, name: null, bizId: null, systemId: null, origin: 'CURRENT', ownerId: null, status: null,
    parentId: null, sortKey: `a${id}`, fields: {}, version: 1, createdBy: 1, updatedBy: 1, updatedAt: '', ...over,
    ownerIds: over.ownerIds ?? (over.ownerId != null ? [over.ownerId] : []),
  }
}

/** A signed-in user, assigned to 업무 3 unless `bizIds` says otherwise. */
export function testUser(id: number, role: Role, bizIds = [3]): SessionUser {
  return { id, login: `u${id}`, displayName: `사용자 ${id}`, role, roleLabel: role, bizIds, mustChangePassword: false, capabilities: [] }
}

function col(key: string, over: Partial<ColumnDef> = {}): ColumnDef {
  return { key, label: key, kind: key.startsWith('fields.') ? 'field' : 'core', fieldType: 'TEXT', readOnly: false, required: false, width: 100, ...over }
}

/** Data columns: 0 code, 1 name, 2 biz, 3 system, 4 구분, 5 owner, 6 status, 7 menu_path, 8 functions. */
export const GRID_COLS: ColumnDef[] = [
  col('code', { label: '화면ID' }), col('name', { label: '화면명' }), col('biz', { label: '업무', fieldType: 'SELECT' }),
  col('system', { label: '현행 시스템' }), col('originLabel', { label: '구분', readOnly: true }), col('owner', { label: '담당자', fieldType: 'USER' }),
  col('status', { label: '상태', fieldType: 'SELECT', choices: ['작성중', '검토중'] }), col('fields.menu_path', { label: '메뉴 경로' }),
  col('fields.functions', { label: '기능 구분', fieldType: 'MULTI_SELECT', choices: ['조회', '등록'] }),
]

export function gridContext(): CellContext {
  const meta = { itemTypes: [], linkTypes: [], roles: [], fieldTypes: [], build: 'dev' } satisfies Meta
  return makeCellContext({
    kind: 'DELIVERABLE', meta, links: [], bizList: [{ id: 3, code: 'MG', name: '증거금', active: true }],
    users: new Map([[5, '김민준'], [6, '이서연']]), systems: new Map([[2, 'WINGS+']]),
  })
}

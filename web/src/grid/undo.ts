import type { Batch, FieldEdit } from '../api/types'
import { sameValue } from '../sync/fields'

/** One cell an action changed: the value it showed before, and the one it set. */
export interface UndoEdit {
  itemId: number
  field: string
  before: unknown
  after: unknown
}

/** One row an action moved: the row it came right after, and the one it went after (null = first). */
export interface UndoMove {
  itemId: number
  before: number | null
  after: number | null
}

/** Everything one grid action changed; ids may be temp ids of creates not acked yet (see {@link UndoStack.remap}). */
export interface UndoGroup {
  edits: UndoEdit[]
  createdIds: number[]
  deletedIds: number[]
  moves?: UndoMove[]
  /** The op of the batch that last applied this group (the action, an undo or a redo), for {@link UndoStack.settle}. */
  op?: string
}

export interface UndoResult {
  batch: Batch
  /** Cells left alone because their value is no longer what this group set. */
  skipped: number
}

/** A cell's value now, by item id and field address. */
export type CellValue = (itemId: number, field: string) => unknown

const LIMIT = 100

/**
 * The grid's undo and redo, as pure data: up to 100 groups, each the inverse of one action. Undo turns creates into
 * deletes, deletes into restores, each edit back to its `before`, each move back after its old anchor; redo does the
 * opposite. A cell whose current value is no longer what the group left there (someone else changed it) is skipped and
 * counted, so undo never overwrites another user's work.
 */
export class UndoStack {
  private done: UndoGroup[] = []
  private undone: UndoGroup[] = []
  /** The group the last undo or redo moved, which {@link tag} names. */
  private moved: UndoGroup | null = null
  /** Temp ids acked since the groups were last read, and their real ids (see {@link remap}). */
  private renames = new Map<number, number>()

  constructor(private readonly limit = LIMIT) {}

  get canUndo(): boolean {
    return this.done.length > 0
  }

  get canRedo(): boolean {
    return this.undone.length > 0
  }

  /** The op of the group an undo would take back now, if it was sent. */
  get lastOp(): string | null {
    return this.done.at(-1)?.op ?? null
  }

  /** A new action: it clears what could be redone. Empty groups are ignored. */
  push(group: UndoGroup): void {
    this.follow()
    const g = structuredClone(group)
    if (isEmpty(g)) return
    this.done.push(g)
    if (this.done.length > this.limit) this.done.splice(0, this.done.length - this.limit)
    this.undone = []
    this.moved = null
  }

  /** Cells it skips leave the group: a redo puts back only what the undo took. */
  undo(current: CellValue): UndoResult | null {
    this.follow()
    const g = this.done.pop()
    if (!g) return null
    const { edits, skipped } = revert(g, current, 'after', 'before')
    this.moved = isEmpty(g) ? null : g
    if (this.moved) this.undone.push(g)
    return {
      batch: compact({ edits, deletes: g.createdIds, restores: g.deletedIds, moves: (g.moves ?? []).map((m) => ({ itemId: m.itemId, afterId: m.before })) }),
      skipped,
    }
  }

  redo(current: CellValue): UndoResult | null {
    this.follow()
    const g = this.undone.pop()
    if (!g) return null
    const { edits, skipped } = revert(g, current, 'before', 'after')
    this.moved = isEmpty(g) ? null : g
    if (this.moved) this.done.push(g)
    return {
      batch: compact({ edits, restores: g.createdIds, deletes: g.deletedIds, moves: (g.moves ?? []).map((m) => ({ itemId: m.itemId, afterId: m.after })) }),
      skipped,
    }
  }

  /** The batch of the last undo or redo was sent as `op`. */
  tag(op: string): void {
    if (this.moved) this.moved.op = op
  }

  /**
   * A create was acked: its temp id is `real` from now on. The groups follow it when they are next read, all acked ids
   * in one pass: an ack of a 2,000-row paste calls this once per row, and a pass each would walk the stack 2,000 times.
   */
  remap(temp: number, real: number): void {
    this.renames.set(temp, real)
  }

  /** Puts the real ids of the acked creates into every group. */
  private follow(): void {
    if (!this.renames.size) return
    const renames = this.renames
    this.renames = new Map()
    const to = (id: number) => renames.get(id) ?? id
    const toAnchor = (id: number | null) => (id === null ? null : to(id))
    for (const g of this.all()) {
      for (const e of g.edits) e.itemId = to(e.itemId)
      g.createdIds = g.createdIds.map(to)
      g.deletedIds = g.deletedIds.map(to)
      for (const m of g.moves ?? []) {
        m.itemId = to(m.itemId)
        m.before = toAnchor(m.before)
        m.after = toAnchor(m.after)
      }
    }
  }

  /** A create was refused: nothing can be undone on its row. */
  drop(temp: number): void {
    this.follow()
    for (const g of this.all()) {
      g.edits = g.edits.filter((e) => e.itemId !== temp)
      g.createdIds = g.createdIds.filter((id) => id !== temp)
      g.deletedIds = g.deletedIds.filter((id) => id !== temp)
      if (g.moves) g.moves = g.moves.filter((m) => m.itemId !== temp && m.before !== temp && m.after !== temp)
    }
    this.done = this.done.filter((g) => !isEmpty(g))
    this.undone = this.undone.filter((g) => !isEmpty(g))
  }

  /**
   * The batch `op` was answered, and `server` gives the stored values. A pasted '2026. 11. 24.' is stored as
   * '2026-11-24', so the group's `after` becomes what the server stored (and so does the `before` of later groups that
   * started from the raw value); a cell the server refused or left unchanged is dropped. For a group just undone, its
   * `before` becomes what the undo stored, which redo then checks against.
   */
  settle(op: string, server: CellValue): void {
    this.follow()
    const i = this.done.findIndex((g) => g.op === op)
    if (i >= 0) {
      const g = this.done[i]
      const later = this.done.slice(i + 1)
      g.edits = g.edits.filter((e) => {
        const v = server(e.itemId, e.field)
        if (sameValue(v, e.before)) return false
        if (!sameValue(v, e.after)) {
          for (const x of later.flatMap((l) => l.edits)) {
            if (x.itemId === e.itemId && x.field === e.field && sameValue(x.before, e.after)) x.before = v
          }
          e.after = v
        }
        return true
      })
      if (isEmpty(g)) this.done.splice(i, 1)
      return
    }
    const u = this.undone.find((g) => g.op === op)
    if (u) for (const e of u.edits) e.before = server(e.itemId, e.field)
  }

  private all(): UndoGroup[] {
    return [...this.done, ...this.undone]
  }
}

/**
 * The edits that put `to` back where a cell still shows `from`, and how many cells no longer do; those leave the
 * group.
 */
function revert(g: UndoGroup, current: CellValue, from: 'before' | 'after', to: 'before' | 'after') {
  const out: FieldEdit[] = []
  const kept: UndoEdit[] = []
  for (const e of g.edits) {
    if (!sameValue(current(e.itemId, e.field), e[from])) continue
    out.push({ itemId: e.itemId, field: e.field, value: e[to] ?? null })
    kept.push(e)
  }
  const skipped = g.edits.length - kept.length
  g.edits = kept
  return { edits: out, skipped }
}

function isEmpty(g: UndoGroup): boolean {
  return !g.edits.length && !g.createdIds.length && !g.deletedIds.length && !g.moves?.length
}

/** Without empty lists, as the server's Batch takes it. */
function compact(b: Batch): Batch {
  const out: Batch = {}
  if (b.edits?.length) out.edits = b.edits
  if (b.deletes?.length) out.deletes = [...b.deletes]
  if (b.restores?.length) out.restores = [...b.restores]
  if (b.moves?.length) out.moves = b.moves
  return out
}

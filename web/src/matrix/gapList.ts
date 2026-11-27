import type { MatrixItem, NotApplicable, TraceMatrixView } from '../api/types'

type Items = Record<string, MatrixItem>

export const NEW_WITHOUT_REQ = 'NEW_WITHOUT_REQ'
export const IT_WITHOUT_DELIVERABLE = 'IT_WITHOUT_DELIVERABLE'
/** The lists an item is set aside from as 해당 없음 (req.matrix.Gap.setsAside). */
export const SETS_ASIDE: ReadonlySet<string> = new Set([NEW_WITHOUT_REQ, IT_WITHOUT_DELIVERABLE])
/** req.matrix.GapActions.MAX_REASON */
export const MAX_REASON = 200

/**
 * One row of a 누락 list: a top-level item with the listed children folded under it. `listed`: the item is in the list
 * itself, not only the head its listed children fold under (a 현행 화면 with 신규 IO 항목).
 */
export interface GapGroup {
  id: number
  listed: boolean
  children: number[]
}

/** The list's ids (in place order, a child after its parent) as groups, in the order each group first appears. */
export function groupGaps(ids: readonly number[], items: Items): GapGroup[] {
  const out: GapGroup[] = []
  const byId = new Map<number, GapGroup>()
  for (const id of ids) {
    const parent = items[id]?.parentId ?? null
    const head = parent ?? id
    let g = byId.get(head)
    if (!g) {
      g = { id: head, listed: false, children: [] }
      byId.set(head, g)
      out.push(g)
    }
    if (parent === null) g.listed = true
    else g.children.push(id)
  }
  return out
}

/** The ids a group's box stands for: the item when it is listed, and its listed children. */
export function groupIds(g: GapGroup): number[] {
  return g.listed ? [g.id, ...g.children] : g.children
}

/** A drawn row: a group, or (`child` set) one child of an open group. */
export interface Line {
  group: GapGroup
  child: number | null
}

export function linesOf(groups: readonly GapGroup[], open: ReadonlySet<number>): Line[] {
  const out: Line[] = []
  for (const group of groups) {
    out.push({ group, child: null })
    if (open.has(group.id)) for (const child of group.children) out.push({ group, child })
  }
  return out
}

export function lineIds(l: Line): number[] {
  return l.child === null ? groupIds(l.group) : [l.child]
}

export type BoxState = 'all' | 'some' | 'none'

export function boxState(selected: ReadonlySet<number>, ids: readonly number[]): BoxState {
  let n = 0
  for (const id of ids) if (selected.has(id)) n++
  return n === 0 ? 'none' : n === ids.length ? 'all' : 'some'
}

export function withIds(selected: ReadonlySet<number>, ids: readonly number[], on: boolean): Set<number> {
  const out = new Set(selected)
  for (const id of ids) {
    if (on) out.add(id)
    else out.delete(id)
  }
  return out
}

/** The ids of the rows from `a` to `b`, both in, either way round (Shift range). */
export function rangeIds(lines: readonly Line[], a: number, b: number): number[] {
  const out: number[] = []
  for (let i = Math.min(a, b); i <= Math.max(a, b); i++) if (lines[i]) out.push(...lineIds(lines[i]))
  return out
}

/** A 누락 점검 bulk action on the chosen items. */
export type GapAction =
  | { kind: 'link'; reqId: number; ids: number[] }
  | { kind: 'setAside'; gap: string; reason: string; ids: number[] }
  | { kind: 'undo'; ids: number[] }

/**
 * The view as the server will build it after the action, as far as the page can tell at once: the items leave the list
 * they were in (a link, 요구사항 없는 신규 항목), and 해당 없음 lists the ones set aside (at the end until the next build puts
 * them in place).
 */
export function afterAction(v: TraceMatrixView, a: GapAction, by: string, at: string): TraceMatrixView {
  const gone = new Set(a.ids)
  if (a.kind === 'undo') return { ...v, notApplicable: v.notApplicable.filter((n) => !gone.has(n.id)) }
  const from = a.kind === 'link' ? NEW_WITHOUT_REQ : a.gap
  const gaps = v.gaps.map((g) => (g.gap === from ? { ...g, ids: g.ids.filter((id) => !gone.has(id)) } : g))
  if (a.kind === 'link') return { ...v, gaps }
  const kept = v.notApplicable.filter((n) => !gone.has(n.id))
  const added: NotApplicable[] = a.ids.map((id) => ({ id, gap: a.gap, reason: a.reason, by, at }))
  return { ...v, gaps, notApplicable: [...kept, ...added] }
}

/** The 업무 an item belongs to: its own, or for a child its parent's. */
export function bizOf(id: number, items: Items): number | null {
  const it = items[id]
  if (!it) return null
  return it.bizId ?? (it.parentId === null ? null : items[it.parentId]?.bizId ?? null)
}

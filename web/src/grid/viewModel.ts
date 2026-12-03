import type { ItemDto } from '../api/types'
import { fieldValue, isBlank, sameValue } from '../sync/fields'
import { cellText, changedCounts, type CellContext } from './cells'
import { ROW_NUM, type ColumnDef } from './columns'
import { within } from '../biz/tree'

/**
 * A list's view, pure: which columns show and how, and which rows in what order. Column, sort and filter keys are the
 * column keys of columns.ts (`code`, `fields.<key>`, `link:<TYPE>:out`, …). Saved views store a ViewState as JSON.
 */
export interface ColumnState {
  key: string
  width: number
  hidden: boolean
}

export interface SortKey {
  key: string
  dir: 'asc' | 'desc'
}

export const FILTER_OPS = ['contains', 'eq', 'neq', 'empty', 'notEmpty', 'in', 'gt', 'lt', 'between'] as const
export type FilterOp = (typeof FILTER_OPS)[number]

/** `in` takes a list of cell keys (ids, choices, flags; null = empty); `between` takes [low, high], both inclusive. */
export interface Filter {
  key: string
  op: FilterOp
  value?: unknown
}

export interface ViewState {
  /** Order, widths and hidden flags; columns not listed (new template fields) follow their template neighbour. */
  columns: ColumnState[]
  /** Data columns frozen after the row number. */
  frozen: number
  sort: SortKey[]
  filters: Filter[]
  groupBy: string | null
  /** 행 높이: 1 = every row one line (32px), 'fit' = each row as tall as its longest cell (행 높이 맞춤). */
  rowLines: 1 | 'fit'
}

export const DEFAULT_VIEW: ViewState = { columns: [], frozen: 2, sort: [], filters: [], groupBy: null, rowLines: 1 }

export type Row = { kind: 'item'; item: ItemDto } | { kind: 'group'; key: string; label: string; count: number }

/** A group header as the grid places it: above item row `at`. */
export interface GroupHeader {
  key: string
  label: string
  count: number
  at: number
}

export interface RowsContext {
  cells: CellContext
  /** The 업무 the list is under (null = 전체): an implicit filter on it and every 업무 under it. */
  bizId: number | null
  /** Several 업무 in place of {@link bizId} (the user's own), each with those under it. */
  bizIn?: readonly number[] | null
  /** 내 것만 of this user: an implicit filter on the rows they own or created. */
  mine?: number | null
  /**
   * Rows this client created while the view stayed as it is, each with the row it was created after (null: first).
   * They pass every filter, and a sorted or grouped view shows them right after that row instead of where the sort
   * would put them, so a new row stays under the user's cursor (see pins.ts).
   */
  pinned?: ReadonlyMap<number, number | null>
  /** Only these rows (a 현황 count's 누락 점검 list); pinned rows pass it too. */
  only?: ReadonlySet<number> | null
  /** Only the child rows of this item (a document's IO view's 목록에서 보기). */
  parent?: number | null
}

/** A cell's value for `in` filters. */
export type FilterValue = string | number | boolean | null

export const MIN_WIDTH = 40
export const MAX_WIDTH = 1200
const EMPTY_GROUP = '(빈 값)'
const NO_BIZ = '(업무 없음)'
const collator = new Intl.Collator('ko', { numeric: true, sensitivity: 'base' })

// ---- columns

type Kind = 'text' | 'choice' | 'number' | 'date'

/** How a column filters and sorts. */
export function filterKind(col: ColumnDef): Kind {
  if (col.kind === 'count') return 'number'
  if (col.kind === 'link' || col.kind === 'change') return 'text'
  switch (col.key) {
    case 'code':
    case 'name':
    case 'parent':
      return 'text'
    case 'biz':
    case 'system':
    case 'owner':
    case 'status':
    case 'originLabel':
      return 'choice'
  }
  switch (col.fieldType) {
    case 'NUMBER':
      return 'number'
    case 'DATE':
      return 'date'
    case 'SELECT':
    case 'MULTI_SELECT':
    case 'USER':
    case 'BOOLEAN':
      return 'choice'
    default:
      return 'text'
  }
}

/** The filter conditions a column offers, in menu order. */
export function opsFor(col: ColumnDef): FilterOp[] {
  switch (filterKind(col)) {
    case 'choice':
      return ['in', 'empty', 'notEmpty']
    case 'number':
      return ['eq', 'neq', 'gt', 'lt', 'between', 'empty', 'notEmpty']
    case 'date':
      return ['eq', 'gt', 'lt', 'between', 'empty', 'notEmpty']
    default:
      return ['contains', 'eq', 'neq', 'empty', 'notEmpty']
  }
}

function dataColumns(base: ColumnDef[]): ColumnDef[] {
  return base[0]?.key === ROW_NUM ? base.slice(1) : base
}

/**
 * Every data column's state in view order: the view's own entries (those of columns not in `data` too, so another
 * 업무's columns keep their place), and each column it lacks right after the column before it in `data`, hidden if the
 * column starts so.
 */
function materialize(states: ColumnState[], data: ColumnDef[]): ColumnState[] {
  const out = states.slice()
  const known = new Set(out.map((s) => s.key))
  let prev: string | null = null
  for (const c of data) {
    if (!known.has(c.key)) {
      const i = prev === null ? -1 : out.findIndex((s) => s.key === prev)
      out.splice(i + 1, 0, { key: c.key, width: c.width, hidden: c.defaultHidden === true })
      known.add(c.key)
    }
    prev = c.key
  }
  return out
}

/** The grid's columns under the view: row number first, then the shown data columns in order at their widths. */
export function applyView(base: ColumnDef[], view: ViewState): { columns: ColumnDef[]; frozen: number } {
  const lead = base[0]?.key === ROW_NUM ? [base[0]] : []
  const data = dataColumns(base)
  const byKey = new Map(data.map((c) => [c.key, c]))
  const columns = [...lead]
  for (const s of materialize(view.columns, data)) {
    const c = byKey.get(s.key)
    if (!c || s.hidden) continue
    columns.push(s.width === c.width ? c : { ...c, width: s.width })
  }
  return { columns, frozen: Math.max(0, Math.min(view.frozen, columns.length - lead.length)) }
}

/**
 * The view with the `keys` columns shown and moved to right after the frozen ones (a 문서화 미완료 list: the cells to fill
 * come first). The rest keeps its order; the view itself is left alone.
 */
export function requiredFirst(base: ColumnDef[], view: ViewState, keys: ReadonlySet<string>): ViewState {
  const states = materialize(view.columns, dataColumns(base))
  if (!states.some((s) => keys.has(s.key))) return view
  let frozen = 0
  let at = 0
  while (at < states.length && frozen < view.frozen) {
    if (!states[at].hidden && !keys.has(states[at].key)) frozen++
    at++
  }
  const head = states.slice(0, at).filter((s) => !keys.has(s.key))
  const moved = states.filter((s) => keys.has(s.key)).map((s) => (s.hidden ? { ...s, hidden: false } : s))
  const rest = states.slice(at).filter((s) => !keys.has(s.key))
  return { ...view, columns: [...head, ...moved, ...rest] }
}

/** The data columns the view hides, those it has not shown yet of the ones hidden by default too. */
export function hiddenColumns(base: ColumnDef[], view: ViewState): ColumnDef[] {
  const data = dataColumns(base)
  const hidden = new Set(materialize(view.columns, data).filter((s) => s.hidden).map((s) => s.key))
  return data.filter((c) => hidden.has(c.key))
}

const clampWidth = (w: number) => Math.round(Math.max(MIN_WIDTH, Math.min(MAX_WIDTH, w)))

export function resizeColumn(view: ViewState, base: ColumnDef[], key: string, width: number): ViewState {
  const columns = materialize(view.columns, dataColumns(base)).map((s) => (s.key === key ? { ...s, width: clampWidth(width) } : s))
  return { ...view, columns }
}

/** Puts `key` right before `beforeKey` (null = last). */
export function moveColumn(view: ViewState, base: ColumnDef[], key: string, beforeKey: string | null): ViewState {
  if (key === beforeKey) return view
  const all = materialize(view.columns, dataColumns(base))
  const moving = all.find((s) => s.key === key)
  if (!moving) return view
  const rest = all.filter((s) => s.key !== key)
  const at = beforeKey === null ? -1 : rest.findIndex((s) => s.key === beforeKey)
  rest.splice(at < 0 ? rest.length : at, 0, moving)
  return { ...view, columns: rest }
}

export function setHidden(view: ViewState, base: ColumnDef[], key: string, hidden: boolean): ViewState {
  const columns = materialize(view.columns, dataColumns(base)).map((s) => (s.key === key ? { ...s, hidden } : s))
  return { ...view, columns }
}

/** 여기까지 고정: the first `n` shown data columns stay put. */
export function freezeThrough(view: ViewState, n: number): ViewState {
  return { ...view, frozen: Math.max(0, n) }
}

// ---- sort, filter, group, row height

/**
 * A header click: ascending, then descending, then off. Without `additive` the column becomes the only sort key;
 * with it (Shift+click) the column is added last, or changes where it is.
 */
export function toggleSort(view: ViewState, key: string, additive: boolean): ViewState {
  const cur = view.sort.find((s) => s.key === key)
  const next: SortKey | null = !cur ? { key, dir: 'asc' } : cur.dir === 'asc' ? { key, dir: 'desc' } : null
  if (!additive) return { ...view, sort: next ? [next] : [] }
  if (!cur) return { ...view, sort: [...view.sort, next!] }
  return { ...view, sort: next ? view.sort.map((s) => (s.key === key ? next : s)) : view.sort.filter((s) => s.key !== key) }
}

/** The column menu's 오름차순 / 내림차순: the column becomes the only sort key. */
export function sortBy(view: ViewState, key: string, dir: SortKey['dir']): ViewState {
  return { ...view, sort: [{ key, dir }] }
}

export function clearSort(view: ViewState, key: string): ViewState {
  return { ...view, sort: view.sort.filter((s) => s.key !== key) }
}

/** One filter per column: `filter` replaces the column's, null removes it. */
export function setFilter(view: ViewState, key: string, filter: Filter | null): ViewState {
  const rest = view.filters.filter((f) => f.key !== key)
  return { ...view, filters: filter ? [...rest, filter] : rest }
}

export function setGroup(view: ViewState, key: string | null): ViewState {
  return { ...view, groupBy: key }
}

export function toggleRowLines(view: ViewState): ViewState {
  return { ...view, rowLines: view.rowLines === 'fit' ? 1 : 'fit' }
}

/** A stored or shared view as far as it is valid; the rest takes the defaults. */
export function normalizeView(raw: unknown): ViewState {
  const o = raw !== null && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {}
  const list = (v: unknown): Record<string, unknown>[] =>
    Array.isArray(v) ? v.filter((x): x is Record<string, unknown> => x !== null && typeof x === 'object' && !Array.isArray(x)) : []
  const seen = new Set<string>()
  const fresh = (k: unknown): k is string => typeof k === 'string' && k !== '' && !seen.has(k) && (seen.add(k), true)

  const columns: ColumnState[] = []
  for (const c of list(o.columns)) {
    if (!fresh(c.key)) continue
    const w = typeof c.width === 'number' && Number.isFinite(c.width) ? clampWidth(c.width) : 120
    columns.push({ key: c.key, width: w, hidden: c.hidden === true })
  }
  seen.clear()
  const sort: SortKey[] = []
  for (const s of list(o.sort)) {
    if ((s.dir === 'asc' || s.dir === 'desc') && fresh(s.key)) sort.push({ key: s.key, dir: s.dir })
  }
  const filters: Filter[] = []
  for (const f of list(o.filters)) {
    if (typeof f.key !== 'string' || !FILTER_OPS.includes(f.op as FilterOp)) continue
    filters.push('value' in f ? { key: f.key, op: f.op as FilterOp, value: f.value } : { key: f.key, op: f.op as FilterOp })
  }
  const frozen = typeof o.frozen === 'number' && Number.isInteger(o.frozen) && o.frozen >= 0 && o.frozen <= 50 ? o.frozen : DEFAULT_VIEW.frozen
  return {
    columns,
    frozen,
    sort,
    filters,
    groupBy: typeof o.groupBy === 'string' && o.groupBy !== '' ? o.groupBy : null,
    // A view saved with 세 줄 (3), before 행 높이 맞춤, opens fitted.
    rowLines: o.rowLines === 'fit' || o.rowLines === 3 ? 'fit' : 1,
  }
}

// ---- cell values

/** The number in a NUMBER cell (a pending pasted text such as '1,000' too) or a count; null when there is none. */
function numberOf(col: ColumnDef, item: ItemDto, cells: CellContext): number | null {
  if (col.kind === 'count') {
    const t = cellText(col, item, cells)
    return t === '' ? 0 : Number(t)
  }
  const v = fieldValue(item, col.key)
  if (typeof v === 'number') return Number.isFinite(v) ? v : null
  if (typeof v === 'string' && v.trim() !== '') {
    const n = Number(v.replace(/,/g, ''))
    return Number.isFinite(n) ? n : null
  }
  return null
}

function dateOf(col: ColumnDef, item: ItemDto): string | null {
  const v = fieldValue(item, col.key)
  return typeof v === 'string' && v !== '' ? v : null
}

/** What `in` compares: ids for 업무, 현행 시스템 and users, the choice (each of a multi-select), the flag; null = empty. */
export function cellKeys(col: ColumnDef, item: ItemDto, cells: CellContext): FilterValue[] {
  if (col.kind !== 'core' && col.kind !== 'field') return [cellText(col, item, cells) || null]
  if (col.key === 'originLabel' || filterKind(col) === 'text') return [cellText(col, item, cells) || null]
  const v = fieldValue(item, col.key)
  if (isBlank(v)) return [null]
  if (Array.isArray(v)) return v.map((x) => (typeof x === 'number' || typeof x === 'boolean' ? x : String(x)))
  return [typeof v === 'number' || typeof v === 'boolean' ? v : String(v)]
}

/** The order of a choice column's values: the template's choices, 업무 in project order; null when it has none. */
function choiceRank(col: ColumnDef, cells: CellContext): ((item: ItemDto) => number) | null {
  if (col.key === 'biz') {
    const at = new Map(cells.bizList.map((b, i) => [b.id, i]))
    return (it) => at.get(it.bizId as number) ?? cells.bizList.length
  }
  if ((col.key === 'status' || col.fieldType === 'SELECT') && col.choices?.length) {
    const at = new Map(col.choices.map((c, i) => [c, i]))
    return (it) => at.get(fieldValue(it, col.key) as string) ?? col.choices!.length
  }
  if (col.fieldType === 'BOOLEAN') return (it) => (fieldValue(it, col.key) === true ? 1 : 0)
  return null
}

/** One sort key over the rows: numbers where it has them, text otherwise; `empty` rows go last either way. */
interface SortColumn {
  dir: number
  empty: Uint8Array
  nums: Float64Array | null
  strs: string[] | null
  /** Text compared as is (ISO dates) instead of by the Korean collator. */
  plain: boolean
}

function sortColumn(col: ColumnDef, dir: number, rows: ItemDto[], cells: CellContext): SortColumn {
  const n = rows.length
  const empty = new Uint8Array(n)
  const kind = filterKind(col)
  if (kind === 'number') {
    const nums = new Float64Array(n)
    rows.forEach((it, i) => {
      const v = numberOf(col, it, cells)
      if (v === null) empty[i] = 1
      else nums[i] = v
    })
    return { dir, empty, nums, strs: null, plain: false }
  }
  if (kind === 'date') {
    const strs = rows.map((it, i) => {
      const v = dateOf(col, it)
      if (v === null) empty[i] = 1
      return v ?? ''
    })
    return { dir, empty, nums: null, strs, plain: true }
  }
  const strs = rows.map((it, i) => {
    const t = cellText(col, it, cells)
    if (t === '') empty[i] = 1
    return t
  })
  const rank = choiceRank(col, cells)
  const nums = rank ? Float64Array.from(rows, rank) : null
  return { dir, empty, nums, strs, plain: false }
}

function compareAt(keys: SortColumn[], a: number, b: number): number {
  for (const k of keys) {
    const ea = k.empty[a]
    const eb = k.empty[b]
    if (ea || eb) {
      if (ea && eb) continue
      return ea ? 1 : -1 // empty last in both directions
    }
    if (k.nums) {
      const d = k.nums[a] - k.nums[b]
      if (d !== 0) return d * k.dir
    }
    if (k.strs) {
      const x = k.strs[a]
      const y = k.strs[b]
      const c = k.plain ? (x < y ? -1 : x > y ? 1 : 0) : x === y ? 0 : collator.compare(x, y)
      if (c !== 0) return c * k.dir
    }
  }
  return 0
}

// ---- filters

function toNumber(v: unknown): number | null {
  if (typeof v === 'number') return Number.isFinite(v) ? v : null
  if (typeof v === 'string' && v.trim() !== '') {
    const n = Number(v.replace(/,/g, ''))
    return Number.isFinite(n) ? n : null
  }
  return null
}

/** The test a filter makes of a row; null when the filter cannot apply (no value to compare with). */
function predicate(f: Filter, col: ColumnDef, cells: CellContext): ((it: ItemDto) => boolean) | null {
  const text = (it: ItemDto) => cellText(col, it, cells)
  const kind = filterKind(col)
  switch (f.op) {
    case 'empty':
      return (it) => text(it) === ''
    case 'notEmpty':
      return (it) => text(it) !== ''
    case 'contains': {
      const q = String(f.value ?? '').trim().toLowerCase()
      return q === '' ? null : (it) => text(it).toLowerCase().includes(q)
    }
    case 'in': {
      if (!Array.isArray(f.value)) return null
      const set = new Set<unknown>(f.value)
      return (it) => cellKeys(col, it, cells).some((k) => set.has(k))
    }
  }
  // eq, neq, gt, lt, between: by value for numbers and dates, by the shown text otherwise.
  type Cmp = (it: ItemDto, v: unknown) => number | null
  const cmp: Cmp = kind === 'number'
    ? (it, v) => {
      const a = numberOf(col, it, cells)
      const b = toNumber(v)
      return a === null || b === null ? null : a - b
    }
    : kind === 'date'
      ? (it, v) => {
        const a = dateOf(col, it)
        return a === null || typeof v !== 'string' || v === '' ? null : a < v ? -1 : a > v ? 1 : 0
      }
      : (it, v) => {
        const a = text(it)
        const b = String(v ?? '').trim()
        return a === '' || b === '' ? null : a.toLowerCase() === b.toLowerCase() ? 0 : collator.compare(a, b) || 1
      }
  switch (f.op) {
    case 'eq':
      return (it) => cmp(it, f.value) === 0
    case 'neq':
      return (it) => cmp(it, f.value) !== 0
    case 'gt':
      return (it) => (cmp(it, f.value) ?? 0) > 0
    case 'lt':
      return (it) => (cmp(it, f.value) ?? 0) < 0
    case 'between': {
      if (!Array.isArray(f.value)) return null
      const [lo, hi] = f.value
      return (it) => {
        const a = lo === null || lo === '' || lo === undefined ? 0 : cmp(it, lo)
        const b = hi === null || hi === '' || hi === undefined ? 0 : cmp(it, hi)
        return a !== null && b !== null && a >= 0 && b <= 0
      }
    }
  }
  return null
}

// ---- rows

/** Rows as source indices in display order (a group header as -1 - its index), with the groups. */
interface Plan {
  order: Int32Array
  groups: { key: string; label: string; count: number }[]
}

function effectiveFilters(view: ViewState, ctx: RowsContext): Filter[] {
  const roots = ctx.bizIn ?? (ctx.bizId === null ? null : [ctx.bizId])
  return roots === null ? view.filters : [{ key: 'biz', op: 'in', value: within(ctx.cells.bizList, roots) }, ...view.filters]
}

function plan(items: ItemDto[], view: ViewState, cols: ColumnDef[], ctx: RowsContext): Plan {
  const byKey = new Map(cols.map((c) => [c.key, c]))
  const tests: ((it: ItemDto) => boolean)[] = []
  for (const f of effectiveFilters(view, ctx)) {
    const col = byKey.get(f.key)
    const p = col && predicate(f, col, ctx.cells)
    if (p) tests.push(p)
  }
  const mine = ctx.mine
  if (mine != null) tests.push((it) => (it.ownerIds ?? []).includes(mine) || it.createdBy === mine)
  const only = ctx.only
  if (only) tests.push((it) => only.has(it.id))
  const parent = ctx.parent
  if (parent != null) tests.push((it) => it.parentId === parent)
  const pinned = ctx.pinned?.size ? ctx.pinned : null
  const reorders = view.sort.length > 0 || !!view.groupBy
  const idx: number[] = []
  const pins: number[] = [] // pinned rows of a sorted or grouped view, placed after the rest
  for (let i = 0; i < items.length; i++) {
    const it = items[i]
    if (pinned?.has(it.id)) {
      ;(reorders ? pins : idx).push(i)
      continue
    }
    let ok = true
    for (const t of tests) {
      if (!t(it)) {
        ok = false
        break
      }
    }
    if (ok) idx.push(i)
  }
  const p = arrange(items, view, byKey, ctx, idx)
  return pins.length ? placePins(p, items, pins, pinned!) : p
}

/** The filtered rows `idx` sorted and grouped. */
function arrange(items: ItemDto[], view: ViewState, byKey: Map<string, ColumnDef>, ctx: RowsContext, idx: number[]): Plan {
  const shown = idx.map((i) => items[i])
  const keys = view.sort.flatMap((s) => {
    const col = byKey.get(s.key)
    return col ? [sortColumn(col, s.dir === 'desc' ? -1 : 1, shown, ctx.cells)] : []
  })
  let local = shown.map((_, i) => i)
  if (keys.length) local.sort((a, b) => compareAt(keys, a, b) || a - b)
  idx = local.map((i) => idx[i])

  const gcol = view.groupBy ? byKey.get(view.groupBy) : undefined
  if (!gcol) return { order: Int32Array.from(idx), groups: [] }

  // Groups in the group column's own order (its sort direction when it is a sort key too), empty last; rows keep the
  // sorted order inside each group.
  const buckets = new Map<string, number[]>()
  for (const i of idx) {
    const t = cellText(gcol, items[i], ctx.cells)
    const b = buckets.get(t)
    if (b) b.push(i)
    else buckets.set(t, [i])
  }
  const firsts = [...buckets.values()].map((b) => items[b[0]])
  const dir = view.sort.find((s) => s.key === gcol.key)?.dir === 'desc' ? -1 : 1
  const gkey = sortColumn(gcol, dir, firsts, ctx.cells)
  const gorder = firsts.map((_, i) => i).sort((a, b) => compareAt([gkey], a, b) || a - b)
  const texts = [...buckets.keys()]
  const order: number[] = []
  const groups: Plan['groups'] = []
  for (const g of gorder) {
    const t = texts[g]
    const members = buckets.get(t)!
    order.push(-1 - groups.length)
    groups.push({ key: `${gcol.key}:${t}`, label: t || (gcol.key === 'biz' ? NO_BIZ : EMPTY_GROUP), count: members.length })
    for (const i of members) order.push(i)
  }
  return { order: Int32Array.from(order), groups }
}

/**
 * Pinned rows into a sorted or grouped plan: each right after the row it was created after (in that row's group), rows
 * created after the same one in list order, rows created after nothing first, and rows created after one not shown last.
 */
function placePins(p: Plan, items: ItemDto[], pins: number[], pinned: ReadonlyMap<number, number | null>): Plan {
  const shown = new Set<number>()
  for (const k of p.order) if (k >= 0) shown.add(items[k].id)
  for (const i of pins) shown.add(items[i].id)
  const after = new Map<number | null, number[]>()
  const orphans: number[] = []
  for (const i of pins) {
    const a = pinned.get(items[i].id) ?? null
    const list = a !== null && !shown.has(a) ? orphans : after.get(a) ?? after.set(a, []).get(a)!
    list.push(i)
  }
  const groups = p.groups.map((g) => ({ ...g }))
  const out: number[] = []
  let g = -1
  const put = (i: number, pin: boolean) => {
    out.push(i)
    if (pin && g >= 0) groups[g].count++
    for (const j of after.get(items[i].id) ?? []) put(j, true)
  }
  let started = false
  const start = () => {
    started = true
    for (const j of after.get(null) ?? []) put(j, true)
  }
  for (const k of p.order) {
    if (k < 0) {
      out.push(k)
      g = -1 - k
      if (!started) start()
      continue
    }
    if (!started) start()
    put(k, false)
  }
  if (!started) start()
  for (const i of orphans) put(i, true)
  return { order: Int32Array.from(out), groups }
}

function toRows(p: Plan, items: ItemDto[]): Row[] {
  const rows: Row[] = new Array(p.order.length)
  for (let k = 0; k < p.order.length; k++) {
    const i = p.order[k]
    if (i >= 0) rows[k] = { kind: 'item', item: items[i] }
    else rows[k] = { kind: 'group', ...p.groups[-1 - i] }
  }
  return rows
}

let measures = 0
function measure(start: number): void {
  if (typeof performance === 'undefined' || typeof performance.measure !== 'function') return
  try {
    if (++measures % 500 === 0) performance.clearMeasures?.('view:compute')
    performance.measure('view:compute', { start, end: performance.now() })
  } catch {
    // user timing unavailable
  }
}

/**
 * The rows of the view: the top-bar 업무, 내 것만, a 현황 count's rows and the view's filters (all must hold), then its sort keys (Korean collation
 * with numbers in text compared as numbers, numbers and dates by value, empty last either way, ties in list order),
 * then its group headers. Keys naming no column in `cols` are ignored. Pinned rows (see RowsContext) pass the filters
 * and, sorted or grouped, follow the row they were created after.
 */
export function computeRows(items: ItemDto[], view: ViewState, cols: ColumnDef[], ctx: RowsContext): Row[] {
  const t0 = performance.now()
  const rows = toRows(plan(items, view, cols, ctx), items)
  measure(t0)
  return rows
}

/** The columns whose values decide the rows of the view. */
function decidingKeys(view: ViewState, ctx: RowsContext): string[] {
  const keys = new Set<string>()
  for (const f of effectiveFilters(view, ctx)) keys.add(f.key)
  for (const s of view.sort) keys.add(s.key)
  if (view.groupBy) keys.add(view.groupBy)
  return [...keys]
}

/** Whether a row's change can move or hide it: a value of a deciding column changed. */
function decidingChange(a: ItemDto, b: ItemDto, cols: ColumnDef[]): boolean {
  for (const col of cols) {
    if (col.key === 'originLabel') {
      if (a.origin !== b.origin) return true
    } else if ((col.kind === 'core' || col.kind === 'field') && !sameValue(fieldValue(a, col.key), fieldValue(b, col.key))) {
      return true
    }
  }
  return false
}

/** The rows come out the same under both: one context, or new counts (댓글, 첨부) that no sort, filter or group reads. */
function sameCells(a: CellContext, b: CellContext, view: ViewState, ctx: RowsContext): boolean {
  if (a === b) return true
  const changed = changedCounts(a, b)
  if (changed === null) return false
  const deciding = decidingKeys(view, ctx)
  return !changed.some((k) => deciding.includes(k))
}

/**
 * {@link computeRows} for a live list, which hands in a new items array on every change: the last order is kept when
 * the list is the same rows in the same order and only cells outside the sort, filter and group columns changed
 * (they then show their new objects), or only counts the view does not decide on; anything else computes again.
 */
export function createRowsMemo(): (items: ItemDto[], view: ViewState, cols: ColumnDef[], ctx: RowsContext) => Row[] {
  let last: {
    items: ItemDto[]; sort: SortKey[]; filters: Filter[]; groupBy: string | null; cols: ColumnDef[]; cells: CellContext
    bizId: number | null; bizIn: RowsContext['bizIn']; mine: number | null; pinned: RowsContext['pinned']; only: RowsContext['only']; parent: number | null; plan: Plan
    rows: Row[]
  } | null = null
  return (items, view, cols, ctx) => {
    const t0 = performance.now()
    const l = last
    const parent = ctx.parent ?? null
    const same = l !== null && l.sort === view.sort && l.filters === view.filters && l.groupBy === view.groupBy && l.cols === cols
      && sameCells(l.cells, ctx.cells, view, ctx) && l.bizId === ctx.bizId && l.bizIn === (ctx.bizIn ?? null) && l.mine === (ctx.mine ?? null) && l.pinned === ctx.pinned
      && l.only === (ctx.only ?? null) && l.parent === parent
    if (same && l.items === items) {
      if (l.cells !== ctx.cells) last = { ...l, cells: ctx.cells }
      return l.rows
    }
    const mine = ctx.mine ?? null
    if (same && l.items.length === items.length
      && (view.sort.length || view.filters.length || view.groupBy || ctx.bizId !== null || ctx.bizIn != null || mine !== null || l.only !== null || parent !== null)) {
      const byKey = new Map(cols.map((c) => [c.key, c]))
      const deciding = decidingKeys(view, ctx).flatMap((k) => byKey.get(k) ?? [])
      let reuse = true
      for (let i = 0; i < items.length && reuse; i++) {
        const a = l.items[i]
        const b = items[i]
        if (a !== b && (a.id !== b.id || decidingChange(a, b, deciding) || (mine !== null && String(a.ownerIds) !== String(b.ownerIds))
          || (parent !== null && a.parentId !== b.parentId))) reuse = false
      }
      if (reuse) {
        const rows = toRows(l.plan, items)
        last = { ...l, items, rows }
        measure(t0)
        return rows
      }
    }
    const p = plan(items, view, cols, ctx)
    const rows = toRows(p, items)
    last = {
      items, sort: view.sort, filters: view.filters, groupBy: view.groupBy, cols, cells: ctx.cells, bizId: ctx.bizId, bizIn: ctx.bizIn ?? null, mine: ctx.mine ?? null,
      pinned: ctx.pinned, only: ctx.only ?? null, parent, plan: p, rows,
    }
    measure(t0)
    return rows
  }
}

/** The grid's input: the item rows in order (what selection, copy, paste and find work on) and the headers between. */
export function splitRows(rows: Row[]): { items: ItemDto[]; groups: GroupHeader[] } {
  const items: ItemDto[] = []
  const groups: GroupHeader[] = []
  for (const r of rows) {
    if (r.kind === 'item') items.push(r.item)
    else groups.push({ key: r.key, label: r.label, count: r.count, at: items.length })
  }
  return { items, groups }
}

/** The values a column's `in` filter offers: those in the list (and every 업무 and choice), with how many rows hold each. */
export function distinctValues(items: ItemDto[], col: ColumnDef, cells: CellContext): { value: FilterValue; label: string; count: number }[] {
  const counts = new Map<FilterValue, { label: string; count: number }>()
  const add = (value: FilterValue, label: string, n: number) => {
    const cur = counts.get(value)
    if (cur) cur.count += n
    else counts.set(value, { label, count: n })
  }
  if (col.key === 'biz') for (const b of cells.bizList) add(b.id, b.name, 0)
  else if (col.choices) for (const c of col.choices) add(c, c, 0)
  if (col.fieldType === 'BOOLEAN') {
    add(true, '예', 0)
    add(false, '아니오', 0)
  }
  for (const it of items) {
    const keys = cellKeys(col, it, cells)
    const parts = col.fieldType === 'MULTI_SELECT' ? keys : [keys[0]]
    const text = cellText(col, it, cells)
    for (const k of parts) {
      const label = k === null ? '' : col.fieldType === 'MULTI_SELECT' ? String(k) : text
      add(k, label, 1)
    }
  }
  const out = [...counts.entries()].map(([value, v]) => ({ value, label: v.label, count: v.count }))
  const empty = out.filter((v) => v.value === null)
  for (const e of empty) e.label = col.key === 'biz' ? NO_BIZ : EMPTY_GROUP
  const rest = out.filter((v) => v.value !== null)
  if (!col.choices && col.key !== 'biz') rest.sort((a, b) => collator.compare(a.label, b.label))
  return [...rest, ...(col.key === 'biz' && !empty.length ? [{ value: null, label: NO_BIZ, count: 0 }] : empty)]
}

import { setFilter, type Filter, type ViewState } from './viewModel'

/** The 업무 a scope names: each one (null: the rows with none), or every one whatever the top bar says. */
export type BizScope = (number | null)[] | 'all'

/**
 * What a list's address asks on top of its view (`?mine=1&status=반려`, a 현황 count's `?biz=3&gap=UNDOCUMENTED`): it lasts
 * while the address has it, so a link can carry it and a reload keeps it, and it is never saved into the list's view or a
 * saved view.
 */
export interface ListScope {
  /** 내 것만: the rows the user owns or created. */
  mine: boolean
  /** Only the rows in this status, in place of the view's own status filter (내 할 일's links). */
  status: string | null
  /** In place of the top bar's 업무 (`biz=3&biz=none`, `biz=all`). */
  biz: BizScope | null
  /** Only the rows of this 현행 시스템, in place of the view's own filter on it. */
  system: number | null
  /** Only the rows of this 누락 점검 list (req.matrix.Gap), as the 현황 read it. */
  gap: string | null
  /** Only the child rows of this item (a document's IO view's 목록에서 보기); a new row goes under it. */
  parent: number | null
  /** Only the rows whose 구분 reads this (신규, 변경, 현행), in place of the view's own filter on it (a 현황 문서화 count). */
  origin: string | null
}

const id = (s: string): number | null => (/^\d+$/.test(s) ? Number(s) : null)

export function scopeOf(params: URLSearchParams): ListScope {
  const named = params.getAll('biz')
  const each = named.flatMap((b) => (b === 'none' ? [null] : id(b) === null ? [] : [id(b)]))
  return {
    mine: params.get('mine') === '1',
    status: params.get('status') || null,
    biz: named.includes('all') ? 'all' : each.length ? each : null,
    system: id(params.get('system') ?? ''),
    gap: params.get('gap') || null,
    parent: id(params.get('parent') ?? ''),
    origin: params.get('origin') || null,
  }
}

/** The address params of a scope changed: the rest of the address is kept. */
export function withScope(params: URLSearchParams, change: Partial<ListScope>): URLSearchParams {
  const next = new URLSearchParams(params)
  if (change.mine !== undefined) {
    if (change.mine) next.set('mine', '1')
    else next.delete('mine')
  }
  if (change.status !== undefined) {
    if (change.status) next.set('status', change.status)
    else next.delete('status')
  }
  if (change.biz !== undefined) {
    next.delete('biz')
    if (change.biz === 'all') next.set('biz', 'all')
    else change.biz?.forEach((b) => next.append('biz', b === null ? 'none' : String(b)))
  }
  if (change.system !== undefined) {
    if (change.system !== null) next.set('system', String(change.system))
    else next.delete('system')
  }
  if (change.gap !== undefined) {
    if (change.gap) next.set('gap', change.gap)
    else next.delete('gap')
  }
  if (change.parent !== undefined) {
    if (change.parent !== null) next.set('parent', String(change.parent))
    else next.delete('parent')
  }
  if (change.origin !== undefined) {
    if (change.origin) next.set('origin', change.origin)
    else next.delete('origin')
  }
  return next
}

/** A list under a scope (내 할 일's counts and 더 보기, the 현황's counts, a document's IO view). */
export function listLink(type: string, scope: Partial<ListScope>): string {
  const s = withScope(new URLSearchParams(), scope).toString()
  return `/lists/${type}${s ? `?${s}` : ''}`
}

/**
 * The list's address to hand to someone: its scope, and the top bar's 업무 as a scope when no link named one, since the
 * receiver's top bar may show another. The view's own filters stay the sender's.
 */
export function shareLink(path: string, search: string, barBizId: number | null): string {
  const params = new URLSearchParams(search)
  const shared = scopeOf(params).biz !== null || barBizId === null ? params : withScope(params, { biz: [barBizId] })
  const s = shared.toString()
  return `${path}${s ? `?${s}` : ''}`
}

/**
 * The 업무 the list is under (its template, its columns, where a new row goes, the implicit filter): one the scope names
 * stands in for the top bar's; several, none or every one leave it unset and {@link scopedView} filters on them.
 */
export function listBizId(biz: BizScope | null, barBizId: number | null): number | null {
  if (biz === null) return barBizId
  return biz !== 'all' && biz.length === 1 ? biz[0] : null
}

type Scoped = Partial<ListScope>

/** The filters a scope sets over the view, each in place of the view's own on that column. */
function scopeFilters(scope: Scoped): Filter[] {
  const out: Filter[] = []
  if (scope.status) out.push({ key: 'status', op: 'in', value: [scope.status] })
  if (scope.biz && scope.biz !== 'all' && listBizId(scope.biz, null) === null) out.push({ key: 'biz', op: 'in', value: scope.biz })
  if (scope.system != null) out.push({ key: 'system', op: 'in', value: [scope.system] })
  if (scope.origin) out.push({ key: 'originLabel', op: 'in', value: [scope.origin] })
  return out
}

/** The columns whose filter a scope sets: the list names those by the scope, not by the filter. */
export function scopeKeys(scope: Scoped): Set<string> {
  return new Set(scopeFilters(scope).map((f) => f.key))
}

const SCOPE_KEY: Record<string, 'status' | 'biz' | 'system' | 'origin'> = { status: 'status', biz: 'biz', system: 'system', originLabel: 'origin' }

/** The view as the list shows it: a scope's status, 업무, 현행 시스템 and 구분 replace the view's own filters on them. */
export function scopedView(view: ViewState, scope: Scoped): ViewState {
  return scopeFilters(scope).reduce((v, f) => setFilter(v, f.key, f), view)
}

/**
 * A view the user changed while it showed a scope (the column menu works on what is shown): what to keep as the list's
 * view. A filter left as the scope set it is not the user's, and the view keeps its own; changed or cleared, it is theirs
 * now, and that part of the scope goes (`drop`, to apply to the address).
 */
export function ownView(changed: ViewState, base: ViewState, scope: Scoped): { view: ViewState; drop: Partial<ListScope> } {
  let view = changed
  const drop: Partial<ListScope> = {}
  for (const f of scopeFilters(scope)) {
    const shown = changed.filters.find((x) => x.key === f.key)
    if (shown && JSON.stringify(shown) === JSON.stringify(f)) view = setFilter(view, f.key, base.filters.find((x) => x.key === f.key) ?? null)
    else drop[SCOPE_KEY[f.key]] = null
  }
  return { view, drop }
}

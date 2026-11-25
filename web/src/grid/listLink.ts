import { setFilter, type Filter, type ViewState } from './viewModel'

/**
 * What a list's address asks on top of its view (`?mine=1&status=반려`): it lasts while the address has it, so a link can
 * carry it and a reload keeps it, and it is never saved into the list's view or a saved view.
 */
export interface ListScope {
  /** 내 것만: the rows the user owns or created. */
  mine: boolean
  /** Only the rows in this status, in place of the view's own status filter (내 할 일's links). */
  status: string | null
}

export function scopeOf(params: URLSearchParams): ListScope {
  return { mine: params.get('mine') === '1', status: params.get('status') || null }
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
  return next
}

/** A list under a scope (내 할 일's counts and 더 보기). */
export function listLink(type: string, scope: Partial<ListScope>): string {
  const s = withScope(new URLSearchParams(), scope).toString()
  return `/lists/${type}${s ? `?${s}` : ''}`
}

const statusFilter = (status: string): Filter => ({ key: 'status', op: 'in', value: [status] })

/** The view as the list shows it: a scope's status replaces the view's own status filter. */
export function scopedView(view: ViewState, status: string | null): ViewState {
  return status === null ? view : setFilter(view, 'status', statusFilter(status))
}

/**
 * A view the user changed while it showed a scope's status (the column menu works on what is shown): what to keep as the
 * list's view. Left as the scope set it, the status filter is not the user's, and the view keeps its own; changed or
 * cleared, it is theirs now, and the scope's status goes (`keepStatus` false).
 */
export function ownView(changed: ViewState, base: ViewState, status: string | null): { view: ViewState; keepStatus: boolean } {
  if (status === null) return { view: changed, keepStatus: true }
  const shown = changed.filters.find((f) => f.key === 'status')
  if (!shown || JSON.stringify(shown) !== JSON.stringify(statusFilter(status))) return { view: changed, keepStatus: false }
  return { view: setFilter(changed, 'status', base.filters.find((f) => f.key === 'status') ?? null), keepStatus: true }
}

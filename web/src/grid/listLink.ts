import type { Filter, ViewState } from './viewModel'

/** A list filtered on a status, on the signed-in user as 담당자, or both (내 할 일's counts and 더 보기). */
export function listLink(type: string, by: { status?: string | null; owner?: 'me' }): string {
  const q = new URLSearchParams()
  if (by.status) q.set('status', by.status)
  if (by.owner) q.set('owner', by.owner)
  const s = q.toString()
  return `/lists/${type}${s ? `?${s}` : ''}`
}

/** The view a list link asks for: its filters in place of the view's, all else kept; null when it asks none. */
export function viewFromLink(view: ViewState, params: URLSearchParams, userId: number): ViewState | null {
  const status = params.get('status')
  const owner = params.get('owner')
  if (status === null && owner === null) return null
  const filters: Filter[] = []
  if (status !== null) filters.push({ key: 'status', op: 'in', value: [status] })
  if (owner === 'me') filters.push({ key: 'owner', op: 'in', value: [userId] })
  return { ...view, filters }
}

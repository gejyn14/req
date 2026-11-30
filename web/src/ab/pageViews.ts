import { useEffect } from 'react'
import { useLocation } from 'react-router'
import { api } from '../api/http'

/** The kinds of page the A/B test counts (req.usage.PageViews.KINDS). */
export type PageKind = 'home' | 'search' | 'owner' | 'item' | 'list' | 'write' | 'status' | 'other'

/** What `navigate` carries when the search opened the page: that view counts as a search. */
export const FROM_SEARCH = { from: 'search' } as const

export function fromSearch(state: unknown): boolean {
  return (state as { from?: string } | null)?.from === 'search'
}

/** The kind of a path; null for an item's own page, which tells its kind itself (an owner page or the detail). */
export function pageKind(pathname: string): PageKind | null {
  if (pathname === '/') return 'home'
  if (/^\/items\/\d+\/?$/.test(pathname)) return null
  if (pathname.startsWith('/items/')) return 'item'
  if (pathname.startsWith('/lists/')) return 'list'
  if (pathname.startsWith('/write')) return 'write'
  if (pathname.startsWith('/status')) return 'status'
  return 'other'
}

/** One page view, told and forgotten: a failure costs the count, never the page. */
export function postPageView(page: PageKind): void {
  void api.post('/api/usage/page-views', { page }).catch(() => {})
}

/** One view per path the user goes to (a tab or a filter in the address is the same page), the search's as a search. */
export function usePageViews(): void {
  const { pathname, state } = useLocation()
  const searched = fromSearch(state)
  useEffect(() => {
    const kind = searched ? 'search' : pageKind(pathname)
    if (kind) postPageView(kind)
  }, [pathname])
}

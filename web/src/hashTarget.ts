import { useEffect } from 'react'
import { useLocation } from 'react-router'

/**
 * Brings the element the address's `#id` names into view once `ready` says the page has drawn it, and again when the
 * hash changes. The router does not scroll to a hash itself.
 */
export function useHashTarget(ready: boolean): void {
  const { hash } = useLocation()
  useEffect(() => {
    if (!ready || hash.length < 2) return
    document.getElementById(decodeURIComponent(hash.slice(1)))?.scrollIntoView?.({ block: 'start' })
  }, [ready, hash])
}

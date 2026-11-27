import { useCallback, useEffect } from 'react'
import { useSearchParams, type NavigateOptions } from 'react-router'

/** The last address written and the address it was written over, until a render shows it. One router per page. */
let pending: { over: string; next: URLSearchParams } | null = null

/**
 * useSearchParams whose writes build on each other. The router renders a new address in a transition, so a second
 * choice can come while `params` is still the address before the first: built on `params`, it would drop the first
 * (K4 met it on 현황). Each write starts from what the one before wrote until a render shows it, whichever component
 * wrote it. `change` returns the next params; it may change and return the ones it is given.
 */
export function useAddressParams(): [URLSearchParams, (change: (p: URLSearchParams) => URLSearchParams, options?: NavigateOptions) => void] {
  const [params, setParams] = useSearchParams()
  useEffect(() => {
    pending = null
  }, [params])
  const write = useCallback((change: (p: URLSearchParams) => URLSearchParams, options?: NavigateOptions) => {
    const over = params.toString()
    const next = change(new URLSearchParams(pending?.over === over ? pending.next : params))
    pending = { over, next }
    setParams(next, options)
  }, [params, setParams])
  return [params, write]
}

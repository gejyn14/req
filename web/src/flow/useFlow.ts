import { useCallback, useEffect, useState } from 'react'
import { api, ApiError } from '../api/http'
import type { FlowAction, FlowView } from '../api/types'

export interface Flow {
  view: FlowView | null
  /** Why loading or the last action failed. */
  error: string | null
  /** The action on its way to the server. */
  busy: FlowAction | null
  /** Takes the action on the status shown; resolves to null when done, else why not (also in `error`). */
  act: (action: FlowAction, text?: string) => Promise<string | null>
}

const errorText = (e: unknown) => (e instanceof ApiError ? e.message : '요청을 처리하지 못했습니다.')
const isView = (v: unknown): v is FlowView => v !== null && typeof v === 'object' && Array.isArray((v as FlowView).actions)

/**
 * One item's FlowView (GET /api/items/{id}/flow), loaded again whenever the item changes (`version`: a status moves in an
 * `items` message), its round changes (`watch`: ListStore.watchFlow) or `again` does (what decides who a 확인요청 asks).
 * An action sends the status it was offered on and the version of the item shown: a status that moved in between, or for
 * an answer a text that changed, answers 409 STALE with the view now.
 */
export function useFlow(itemId: number, version: number, watch: ((cb: (itemId: number) => void) => () => void) | undefined, again: string): Flow {
  const [view, setView] = useState<FlowView | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState<FlowAction | null>(null)
  const [tick, setTick] = useState(0)
  useEffect(() => watch?.((id) => {
    if (id === itemId) setTick((n) => n + 1)
  }), [watch, itemId])
  useEffect(() => {
    let live = true
    api.get<FlowView>(`/api/items/${itemId}/flow`).then(
      (v) => live && setView(v),
      (e) => live && setError(errorText(e)),
    )
    return () => {
      live = false
    }
  }, [itemId, version, tick, again])

  const seen = view?.status ?? null
  const act = useCallback(async (action: FlowAction, text?: string): Promise<string | null> => {
    setBusy(action)
    setError(null)
    try {
      setView(await api.post<FlowView>(`/api/items/${itemId}/flow`, { action, text: text ?? null, seenStatus: seen, seenVersion: version }))
      return null
    } catch (e) {
      if (e instanceof ApiError && e.code === 'STALE' && isView(e.extra.view)) setView(e.extra.view)
      const why = errorText(e)
      setError(why)
      return why
    } finally {
      setBusy(null)
    }
  }, [itemId, seen, version])

  return { view, error, busy, act }
}

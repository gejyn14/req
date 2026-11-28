import { useCallback, useEffect, useState } from 'react'
import { api, ApiError } from '../api/http'
import type { FlowAction, FlowView, ImpactView } from '../api/types'

export interface Flow {
  view: FlowView | null
  /** Why loading or the last action failed. */
  error: string | null
  /** The action on its way to the server ('IMPACT': 영향확인 처리). */
  busy: FlowAction | 'IMPACT' | null
  /**
   * Takes the action on the status shown; resolves to null when done, else why not (also in `error`). `recipients`: whom
   * a 확인요청 asks, by id, instead of the writers of what the item refines.
   */
  act: (action: FlowAction, text?: string, recipients?: number[]) => Promise<string | null>
  /** 영향확인 처리: clears every flag of the item; the view shows the reasons left (none). */
  acknowledge: () => Promise<void>
  /** Reads the view again (after 같은 내용 모두 확인 cleared some of its reasons). */
  reload: () => void
}

const errorText = (e: unknown) => (e instanceof ApiError ? e.message : '요청을 처리하지 못했습니다. 잠시 뒤 다시 해 보세요.')
const isView = (v: unknown): v is FlowView => v !== null && typeof v === 'object' && Array.isArray((v as FlowView).actions)

/**
 * One item's FlowView (GET /api/items/{id}/flow), loaded again whenever the item changes (`version`: a status moves in an
 * `items` message), its round or 영향확인 reasons change (`watch`: ListStore.watchFlow) or `again` does (what decides who
 * a 확인요청 asks). An action sends the status it was offered on and the version of the item shown: a status that moved
 * in between, or for an answer a text that changed, answers 409 STALE with the view now.
 */
export function useFlow(itemId: number, version: number, watch: ((cb: (itemId: number) => void) => () => void) | undefined, again: string): Flow {
  const [view, setView] = useState<FlowView | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState<Flow['busy']>(null)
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
  const act = useCallback(async (action: FlowAction, text?: string, recipients?: number[]): Promise<string | null> => {
    setBusy(action)
    setError(null)
    try {
      const body = { action, text: text ?? null, seenStatus: seen, seenVersion: version }
      setView(await api.post<FlowView>(`/api/items/${itemId}/flow`, recipients ? { ...body, recipients } : body))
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

  const acknowledge = useCallback(async () => {
    setBusy('IMPACT')
    setError(null)
    try {
      const impact = await api.post<ImpactView>(`/api/items/${itemId}/impact/ack`, {})
      setView((v) => (v ? { ...v, impact } : v))
    } catch (e) {
      setError(errorText(e))
    } finally {
      setBusy(null)
    }
  }, [itemId])

  const reload = useCallback(() => setTick((n) => n + 1), [])

  return { view, error, busy, act, acknowledge, reload }
}

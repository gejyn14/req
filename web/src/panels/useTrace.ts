import { useCallback, useEffect, useReducer, useState } from 'react'
import { api, ApiError } from '../api/http'
import type { Trace } from '../api/types'

/** A root visited before the current one: what the breadcrumb shows and ← 이전 goes back to. */
export interface TrailStep {
  id: number
  code: string
}

export interface TraceNavState {
  root: number
  /** Oldest first. */
  trail: TrailStep[]
}

export type TraceNavAction =
  | { t: 'reroot'; id: number; from: string }
  | { t: 'back'; index: number }

/** Hop by hop: re-rooting puts the current root on the trail; going back to a step drops it and every later one. */
export function traceNav(s: TraceNavState, a: TraceNavAction): TraceNavState {
  switch (a.t) {
    case 'reroot':
      return a.id === s.root ? s : { root: a.id, trail: [...s.trail, { id: s.root, code: a.from }] }
    case 'back': {
      const step = s.trail[a.index]
      return step ? { root: step.id, trail: s.trail.slice(0, a.index) } : s
    }
  }
}

/**
 * 연결 보기 with its back trail: the trace of the current root at the chosen depth (0 = 전체), fetched again whenever
 * `refresh` changes (links were added or removed). The previous trace stays shown while the next one loads.
 */
export function useTrace(start: number, startTrail: TrailStep[] = [], refresh: unknown = null) {
  const [nav, dispatch] = useReducer(traceNav, { root: start, trail: startTrail })
  const [depth, setDepth] = useState(0)
  const [state, setState] = useState<{ trace: Trace | null; error: string | null; loading: boolean }>({ trace: null, error: null, loading: true })
  useEffect(() => {
    let live = true
    setState((s) => ({ ...s, loading: true }))
    api.get<Trace>(`/api/items/${nav.root}/trace?depth=${depth}`).then(
      (trace) => live && setState({ trace, error: null, loading: false }),
      (e: unknown) => live && setState({ trace: null, error: e instanceof ApiError ? e.message : '연결을 불러오지 못했습니다. 새로 고쳐 보세요.', loading: false }),
    )
    return () => {
      live = false
    }
  }, [nav.root, depth, refresh])
  const { trace } = state
  const reroot = useCallback((id: number) => {
    dispatch({ t: 'reroot', id, from: trace && trace.root.id === nav.root ? trace.root.code : `#${nav.root}` })
  }, [trace, nav.root])
  const back = useCallback((index: number) => dispatch({ t: 'back', index }), [])
  return { ...state, nav, depth, setDepth, reroot, back }
}

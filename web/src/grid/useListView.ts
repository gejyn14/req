import { useCallback, useEffect, useState } from 'react'
import { DEFAULT_VIEW, normalizeView, type ViewState } from './viewModel'

/** The view a list shows: a saved view (its id) as changed since, or the default one (null). */
export interface ListView {
  viewId: number | null
  view: ViewState
}

const storageKey = (type: string) => `req.view.${type}`

/** The last view of this list in this browser; storage may be missing or refuse (private windows, Tauri settings). */
export function loadListView(type: string): ListView {
  try {
    const raw = localStorage.getItem(storageKey(type))
    if (raw) {
      const o = JSON.parse(raw) as { viewId?: unknown; view?: unknown } | null
      return { viewId: typeof o?.viewId === 'number' ? o.viewId : null, view: normalizeView(o?.view) }
    }
  } catch {
    // unreadable: the default view
  }
  return { viewId: null, view: DEFAULT_VIEW }
}

function storeListView(type: string, v: ListView): void {
  try {
    localStorage.setItem(storageKey(type), JSON.stringify(v))
  } catch {
    // storage full or refused: the view lasts as long as the page
  }
}

/** One list's view, kept per item type in `localStorage['req.view.<type>']`. */
export function useListView(type: string): ListView & {
  setView: (change: (v: ViewState) => ViewState) => void
  pick: (viewId: number | null, view: ViewState) => void
} {
  const [state, setState] = useState(() => ({ type, ...loadListView(type) }))
  const cur = state.type === type ? state : { type, ...loadListView(type) }
  if (cur !== state) setState(cur) // another list: its own view

  useEffect(() => {
    if (state.type === type) storeListView(type, { viewId: state.viewId, view: state.view })
  }, [type, state])

  const setView = useCallback((change: (v: ViewState) => ViewState) => setState((s) => ({ ...s, view: change(s.view) })), [])
  const pick = useCallback((viewId: number | null, view: ViewState) => setState((s) => ({ ...s, viewId, view })), [])
  return { viewId: cur.viewId, view: cur.view, setView, pick }
}

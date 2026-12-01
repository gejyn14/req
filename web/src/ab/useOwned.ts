import { useCallback, useEffect, useState } from 'react'
import { ownerApi, type UnderRow } from './api'

/** The types whose list shows the 명세 and 요청 written under each row. */
export const OWNER_TYPES: ReadonlySet<string> = new Set(['SCREEN', 'RULE'])

/**
 * The 명세 and 요청 under every 화면 or 업무 규칙 of the project, by owner id, for that list (`type` null: none). Read
 * again when the page comes back into view and on `reload`, since they are other lists' items.
 */
export function useOwned(projectId: number | undefined, type: string | null): { byOwner: ReadonlyMap<number, UnderRow[]> | null; reload: () => void } {
  const [byOwner, setByOwner] = useState<ReadonlyMap<number, UnderRow[]> | null>(null)
  const [tick, setTick] = useState(0)
  const reload = useCallback(() => setTick((n) => n + 1), [])
  useEffect(() => {
    if (projectId === undefined || type === null) {
      setByOwner(null)
      return
    }
    let live = true
    ownerApi.owned(projectId, type).then((r) => {
      if (!live) return
      const m = new Map<number, UnderRow[]>()
      for (const row of r.rows) {
        const list = m.get(row.ownerItemId)
        if (list) list.push(row)
        else m.set(row.ownerItemId, [row])
      }
      setByOwner(m)
    }, () => {})
    return () => {
      live = false
    }
  }, [projectId, type, tick])
  useEffect(() => {
    if (type === null) return
    const onShow = () => document.visibilityState === 'visible' && reload()
    document.addEventListener('visibilitychange', onShow)
    window.addEventListener('focus', reload)
    return () => {
      document.removeEventListener('visibilitychange', onShow)
      window.removeEventListener('focus', reload)
    }
  }, [type, reload])
  return { byOwner, reload }
}

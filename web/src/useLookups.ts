import { useEffect, useState } from 'react'
import type { ItemLabel } from './api/types'
import { loadLabels, loadSystems, loadUsers } from './lookups'

/** Names for the ids in 담당자, USER and 현행 시스템 cells (shared, loaded once per page). */
export function useNames(projectId: number | undefined) {
  const [users, setUsers] = useState<Map<number, string>>(() => new Map())
  const [systems, setSystems] = useState<Map<number, string>>(() => new Map())
  useEffect(() => {
    let live = true
    loadUsers().then((list) => live && setUsers(new Map(list.map((u) => [u.id, u.displayName]))), () => {})
    return () => {
      live = false
    }
  }, [])
  useEffect(() => {
    if (projectId === undefined) return
    let live = true
    loadSystems(projectId).then((list) => live && setSystems(new Map(list.map((x) => [x.id, x.name]))), () => {})
    return () => {
      live = false
    }
  }, [projectId])
  return { users, systems }
}

const NO_REFS: ReadonlyMap<number, ItemLabel> = new Map()

/**
 * Codes for the items `ids` name (ITEM_REF cells, a child's parent), as they load; the same map until a new one
 * arrives, so cells do not draw again for nothing. Pass a memoized `ids`.
 */
export function useRefs(projectId: number | undefined, ids: readonly number[]): ReadonlyMap<number, ItemLabel> {
  const [refs, setRefs] = useState<ReadonlyMap<number, ItemLabel>>(NO_REFS)
  useEffect(() => {
    if (projectId === undefined || ids.length === 0) return
    let live = true
    loadLabels(projectId, ids).then((found) => {
      if (!live) return
      setRefs((cur) => {
        let changed = false
        for (const [id, l] of found) {
          if (cur.get(id) !== l) {
            changed = true
            break
          }
        }
        if (!changed) return cur
        const next = new Map(cur)
        for (const [id, l] of found) next.set(id, l)
        return next
      })
    }, () => {})
    return () => {
      live = false
    }
  }, [projectId, ids])
  return refs
}

import { useEffect, useState } from 'react'
import { api } from '../api/http'
import { baselinesPath, type BaselineView } from './api'

/** The project's baselines, newest first, fetched when the caller mounts (a few rows); null until they arrive or on failure. */
export function useBaselines(projectId: number | undefined): BaselineView[] | null {
  const [list, setList] = useState<BaselineView[] | null>(null)
  useEffect(() => {
    if (projectId === undefined) return
    let live = true
    api.get<BaselineView[]>(baselinesPath(projectId)).then((l) => live && setList(l), () => {})
    return () => {
      live = false
    }
  }, [projectId])
  return list
}

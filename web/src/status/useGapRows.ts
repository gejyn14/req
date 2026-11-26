import { useEffect, useState } from 'react'
import { statusApi } from './api'

/** The rows a list opened from a 현황 누락 count keeps, read once when it opens. */
export interface GapRows {
  ids: ReadonlySet<number>
  label: string
}

/** null: no 누락 scope; undefined: still reading (the list waits rather than show every row first). */
export function useGapRows(projectId: number | undefined, gap: string | null, type: string | undefined): GapRows | null | undefined {
  const [got, setGot] = useState<{ key: string; rows: GapRows } | null>(null)
  const key = gap && type && projectId !== undefined ? `${projectId}|${gap}|${type}` : null
  useEffect(() => {
    if (!key || !gap || !type || projectId === undefined) return
    let live = true
    statusApi.gapIds(projectId, gap, type).then(
      (g) => live && setGot({ key, rows: { ids: new Set(g.ids), label: g.label } }),
      () => live && setGot({ key, rows: { ids: new Set(), label: `${gap} (불러오지 못함)` } }),
    )
    return () => {
      live = false
    }
  }, [key, projectId, gap, type])
  if (!key) return null
  return got?.key === key ? got.rows : undefined
}

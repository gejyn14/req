import { useEffect, useState } from 'react'
import { api } from '../api/http'
import { NO_USED, type UsedCounts } from '../grid/cells'
import type { BaselineView } from './api'

/** GET /api/projects/{p}/baselines/used-changes (req.baseline.UsedChanges); counts keyed by 프로그램 id as JSON strings. */
export interface UsedChanges {
  baseline: BaselineView | null
  counts: Record<string, number>
}

export function usedChangesPath(projectId: number, against: number | null): string {
  return `/api/projects/${projectId}/baselines/used-changes${against === null ? '' : `?against=${against}`}`
}

/**
 * 쓰는 것 변경 of a 프로그램 list (`on`): against `against`, the baseline a list compare picked; undefined (no compare)
 * leaves it to the server, the newest 설계 확정 기준선. Read once per point, not on every edit. Empty while off, loading
 * or failing, and against now (null), which has nothing to count.
 */
export function useUsedChanges(projectId: number | undefined, on: boolean, against: number | null | undefined): UsedCounts {
  const [counts, setCounts] = useState<{ key: string; value: UsedCounts } | null>(null)
  const key = !on || projectId === undefined || against === null ? null : `${projectId}:${against ?? ''}`
  useEffect(() => {
    if (key === null || projectId === undefined) return
    let live = true
    api.get<UsedChanges>(usedChangesPath(projectId, against ?? null)).then(
      (r) => live && setCounts({ key, value: new Map(Object.entries(r.counts).map(([id, n]) => [Number(id), n])) }),
      () => {},
    )
    return () => {
      live = false
    }
  }, [key, projectId, against])
  return counts && counts.key === key ? counts.value : NO_USED
}

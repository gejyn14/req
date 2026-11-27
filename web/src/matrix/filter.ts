import type { GapList, MatrixItem, MatrixRow, NotApplicable, TraceMatrixView } from '../api/types'

/**
 * The 요구사항추적표's filters (P6), the only copy of their rules. 업무 and 현행 시스템 match a row through its BA
 * requirement, or its 현업 requirement when it has none, and a gap item through itself. 구분 keeps the rows with a
 * 산출물 cell of that 구분 and does not apply to gap lists. Null is 전체.
 */
export interface MatrixFilter {
  bizId: number | null
  systemId: number | null
  origin: string | null
}

export const ORIGINS = ['신규', '변경', '현행'] as const

type Items = Record<string, MatrixItem>

function placeMatches(it: MatrixItem | undefined, f: MatrixFilter): boolean {
  if (!it) return false
  return (f.bizId === null || it.bizId === f.bizId) && (f.systemId === null || it.systemId === f.systemId)
}

function hasOrigin(r: MatrixRow, items: Items, origin: string): boolean {
  for (const ids of Object.values(r.cells)) {
    for (const id of ids) if (items[id]?.origin === origin) return true
  }
  return false
}

export function filterRows(v: TraceMatrixView, f: MatrixFilter): MatrixRow[] {
  if (f.bizId === null && f.systemId === null && f.origin === null) return v.rows
  return v.rows.filter((r) => {
    const anchor = v.items[(r.req ?? r.biz)!]
    return placeMatches(anchor, f) && (f.origin === null || hasOrigin(r, v.items, f.origin))
  })
}

export function filterGaps(v: TraceMatrixView, f: MatrixFilter): GapList[] {
  if (f.bizId === null && f.systemId === null) return v.gaps
  return v.gaps.map((g) => ({ ...g, ids: g.ids.filter((id) => placeMatches(v.items[id], f)) }))
}

/** The 해당 없음 items the filter keeps, placed as gap items are: through themselves. */
export function filterNotApplicable(v: TraceMatrixView, f: MatrixFilter): NotApplicable[] {
  if (f.bizId === null && f.systemId === null) return v.notApplicable
  return v.notApplicable.filter((n) => placeMatches(v.items[n.id], f))
}

/** How many of the items each 업무 has (null: no 업무), in the order the 업무 first appear. */
export function undocumentedByBiz(ids: number[], items: Items): Map<number | null, number> {
  const out = new Map<number | null, number>()
  for (const id of ids) {
    const biz = items[id]?.bizId ?? null
    out.set(biz, (out.get(biz) ?? 0) + 1)
  }
  return out
}

function positiveId(s: string | null): number | null {
  const n = Number(s)
  return s !== null && Number.isInteger(n) && n > 0 ? n : null
}

export function readFilter(params: URLSearchParams): MatrixFilter {
  const origin = params.get('origin')
  return {
    bizId: positiveId(params.get('biz')),
    systemId: positiveId(params.get('system')),
    origin: origin !== null && (ORIGINS as readonly string[]).includes(origin) ? origin : null,
  }
}

/** `params` with the filter's keys set to `f`; a key not chosen is left out. */
export function writeFilter(params: URLSearchParams, f: MatrixFilter): URLSearchParams {
  const out = new URLSearchParams(params)
  const put = (key: string, value: string | number | null) => {
    if (value === null) out.delete(key)
    else out.set(key, String(value))
  }
  put('biz', f.bizId)
  put('system', f.systemId)
  put('origin', f.origin)
  return out
}

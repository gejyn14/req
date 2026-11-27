import { useEffect, useState } from 'react'
import type { ItemDto } from '../api/types'
import { statusApi, type GapIds } from './api'

/**
 * The cells that make a row 문서화 미완료: the required field columns of the row's 업무. `keys`: every such column of any
 * 업무, which the list moves left.
 */
export interface Needed {
  keys: ReadonlySet<string>
  of: (item: ItemDto) => ReadonlySet<string>
}

/** The rows a list opened from a 현황 누락 count keeps, read once when it opens. */
export interface GapRows {
  ids: ReadonlySet<number>
  label: string
  /** 문서화 미완료: the cells each row must fill; null for the other lists. */
  required: Needed | null
}

const NOTHING: ReadonlySet<string> = new Set()

/** The column keys (`fields.<key>`) each 업무's items must fill, as the server's 문서화 미완료 counts them. */
export function needed(required: GapIds['required']): Needed | null {
  if (!required.length) return null
  const byBiz = new Map(required.map((r) => [r.bizId, new Set(r.keys.map((k) => `fields.${k}`))]))
  const keys = new Set([...byBiz.values()].flatMap((s) => [...s]))
  return { keys, of: (item) => byBiz.get(item.bizId) ?? NOTHING }
}

/** null: no 누락 scope; undefined: still reading (the list waits rather than show every row first). */
export function useGapRows(projectId: number | undefined, gap: string | null, type: string | undefined): GapRows | null | undefined {
  const [got, setGot] = useState<{ key: string; rows: GapRows } | null>(null)
  const key = gap && type && projectId !== undefined ? `${projectId}|${gap}|${type}` : null
  useEffect(() => {
    if (!key || !gap || !type || projectId === undefined) return
    let live = true
    statusApi.gapIds(projectId, gap, type).then(
      (g) => live && setGot({ key, rows: { ids: new Set(g.ids), label: g.label, required: needed(g.required ?? []) } }),
      () => live && setGot({ key, rows: { ids: new Set(), label: `${gap} (불러오지 못함)`, required: null } }),
    )
    return () => {
      live = false
    }
  }, [key, projectId, gap, type])
  if (!key) return null
  return got?.key === key ? got.rows : undefined
}

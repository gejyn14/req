import { useState, useSyncExternalStore } from 'react'
import { ApiError } from '../api/http'
import type { ItemDto, SessionUser } from '../api/types'
import type { AnalysisMarks } from '../grid/cells'
import type { ColumnDef } from '../grid/columns'
import type { GridCursor } from '../grid/Grid'
import { canSetAside } from '../permissions'
import { analysisApi, proposalText } from './api'
import './analysis.css'

/** The grid's active cell, kept outside React state so a cursor move draws this bar alone, not the list. */
export interface CursorBox {
  get(): GridCursor | null
  set(cell: GridCursor | null): void
  subscribe(cb: () => void): () => void
}

export function cursorBox(): CursorBox {
  let cell: GridCursor | null = null
  const listeners = new Set<() => void>()
  return {
    get: () => cell,
    set: (c) => {
      if (c?.id === cell?.id && c?.key === cell?.key) return
      cell = c
      listeners.forEach((cb) => cb())
    },
    subscribe: (cb) => {
      listeners.add(cb)
      return () => listeners.delete(cb)
    },
  }
}

/**
 * The 현행 분석 proposal of the active cell, over the grid's foot: the value a rerun proposes in place of one a person
 * wrote or a BA confirmed. A BA of the item's 업무 (or ADMIN) applies it, as their own edit, or dismisses it; the same
 * value from a later run stays dismissed. Others read it.
 */
export function ProposalBar({ cursor, marks, items, columns, user, onDone }: {
  cursor: CursorBox
  marks: AnalysisMarks
  items: ReadonlyMap<number, ItemDto>
  columns: readonly ColumnDef[]
  user: SessionUser | null
  onDone: (text: string) => void
}) {
  const cell = useSyncExternalStore(cursor.subscribe, cursor.get)
  const [busy, setBusy] = useState(false)
  const value = cell ? marks.get(cell.id)?.proposals[cell.key] : undefined
  const item = cell ? items.get(cell.id) : undefined
  if (!cell || value === undefined || !item) return null
  const col = columns.find((c) => c.key === cell.key)
  const may = !!user && canSetAside(user, item.bizId)
  const act = (how: 'apply' | 'dismiss') => {
    setBusy(true)
    analysisApi[how](cell.id, cell.key).then(
      () => onDone(how === 'apply' ? '제안을 적용했습니다.' : '제안을 무시했습니다.'),
      (e: unknown) => onDone(e instanceof ApiError ? e.message : '요청을 처리하지 못했습니다. 잠시 뒤 다시 해 보세요.'),
    ).finally(() => setBusy(false))
  }
  return (
    <div className="propbar" role="region" aria-label="현행 분석 제안">
      <span className="proptag">제안</span>
      <span className="proptext" title={proposalText(value)}>
        <b>{item.code} · {col?.label ?? cell.key}</b> {proposalText(value)}
      </span>
      {may && (
        <>
          <button type="button" className="btn sm primary" disabled={busy} onClick={() => act('apply')}>적용</button>
          <button type="button" className="btn sm" disabled={busy} onClick={() => act('dismiss')}>무시</button>
        </>
      )}
    </div>
  )
}

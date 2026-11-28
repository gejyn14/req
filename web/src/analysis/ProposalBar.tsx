import { useState, useSyncExternalStore } from 'react'
import { ApiError } from '../api/http'
import type { ItemDto, SessionUser } from '../api/types'
import type { AnalysisMarks } from '../grid/cells'
import type { ColumnDef } from '../grid/columns'
import type { GridCursor } from '../grid/Grid'
import { canSetAside } from '../permissions'
import { analysisApi, DELETE, proposalText } from './api'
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
 * value from a later run stays dismissed. Others read it. With none of the cell, a 삭제 제안 of its links (a link column)
 * or of the row: the newer file no longer has them, and the BA removes them (휴지통, 연결 끊기) or leaves them.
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
  const proposals = cell ? marks.get(cell.id)?.proposals : undefined
  const address = !cell || !proposals ? null
    : proposals[cell.key] !== undefined ? cell.key
    : proposals[`${DELETE}:${cell.key}`] !== undefined ? `${DELETE}:${cell.key}`
    : proposals[DELETE] !== undefined ? DELETE : null
  const item = cell ? items.get(cell.id) : undefined
  if (!cell || !address || !item) return null
  const value = proposals![address]
  const col = columns.find((c) => c.key === cell.key)
  const may = !!user && canSetAside(user, item.bizId)
  const deletion = address !== cell.key
  const act = (how: 'apply' | 'dismiss') => {
    setBusy(true)
    analysisApi[how](cell.id, address).then(
      () => onDone(how === 'dismiss' ? (deletion ? '그대로 두었습니다.' : '제안을 무시했습니다.')
        : address === DELETE ? '휴지통으로 옮겼습니다.' : deletion ? '연결을 끊었습니다.' : '제안을 적용했습니다.'),
      (e: unknown) => onDone(e instanceof ApiError ? e.message : '요청을 처리하지 못했습니다. 잠시 뒤 다시 해 보세요.'),
    ).finally(() => setBusy(false))
  }
  if (deletion) {
    const what = address === DELETE ? `${item.code}` : `${item.code} · ${col?.label ?? cell.key} 연결`
    const text = address === DELETE ? proposalText(value) : `${proposalText(value)}: 새 현행 분석에 없는 연결입니다`
    return (
      <div className="propbar" role="region" aria-label="현행 분석 삭제 제안">
        <span className="proptag del">삭제 제안</span>
        <span className="proptext" title={text}><b>{what}</b> {text}</span>
        {may && (
          <>
            <button type="button" className="btn sm danger" disabled={busy} onClick={() => act('apply')}>
              {address === DELETE ? '휴지통으로' : '연결 끊기'}
            </button>
            <button type="button" className="btn sm" disabled={busy} onClick={() => act('dismiss')}>그대로 두기</button>
          </>
        )}
      </div>
    )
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

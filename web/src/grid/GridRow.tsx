import { memo } from 'react'
import type { ItemDto } from '../api/types'
import { cellKey, type CellError, type CellKey } from '../sync/ListStore'
import { CellContent, isEmpty, rawValue, type CellContext } from './cells'
import { ROW_NUM, type ColumnDef } from './columns'
import { contains } from './selection'

export function HeaderCell({ col, index, left, frozen }: { col: ColumnDef; index: number; left?: number; frozen?: boolean }) {
  return (
    <div role="columnheader" aria-colindex={index + 1} data-col={col.key} title={col.label}
      className={`ghcell${frozen ? ' frozen' : ''}${col.readOnly ? ' ro' : ''}`}
      style={{ width: col.width, left: frozen ? left : undefined }}>
      {col.label}
      {col.required && <span className="req" aria-hidden="true">*</span>}
    </div>
  )
}

export interface RowProps {
  item: ItemDto
  r: number
  top: number
  height: number
  width: number
  columns: ColumnDef[]
  colIdx: number[]
  frozenCount: number
  spacer: number
  offsets: number[]
  lead: number
  selC1: number
  selC2: number
  /** The row is within the selection's rows. */
  rowSel: boolean
  curC: number
  pending: ReadonlyMap<CellKey, unknown>
  rejected: ReadonlyMap<CellKey, CellError>
  ctx: CellContext
}

/** Memoized: scrolling re-renders only the rows that come into view. */
export const Row = memo(function Row(p: RowProps) {
  const rng = { r1: p.r, r2: p.r, c1: p.selC1, c2: p.selC2 }
  const cell = (i: number) => {
    const col = p.columns[i]
    const frozen = i < p.frozenCount
    const style = { width: col.width, left: frozen ? p.offsets[i] : undefined }
    if (col.key === ROW_NUM) {
      return <div key={col.key} role="rowheader" data-rh={p.r} className={`gcell grn frozen${p.rowSel ? ' rsel' : ''}`} style={style}>{p.r + 1}</div>
    }
    const c = i - p.lead
    const k = cellKey(p.item.id, col.key)
    const rej = p.rejected.get(k)
    const cls = ['gcell']
    if (frozen) cls.push('frozen')
    if (col.readOnly) cls.push('ro')
    else if (col.required && isEmpty(rawValue(col, p.item))) cls.push('missing')
    if (p.selC1 >= 0 && contains(rng, p.r, c)) cls.push('insel')
    if (c === p.curC) cls.push('cur')
    if (rej) cls.push('rejected')
    if (p.pending.has(k)) cls.push('pending')
    return (
      <div key={col.key} role="gridcell" aria-colindex={i + 1} aria-selected={c === p.curC || undefined} aria-readonly={col.readOnly || undefined}
        data-r={p.r} data-c={c} data-col={col.key} title={rej?.message} className={cls.join(' ')} style={style}>
        <CellContent col={col} item={p.item} ctx={p.ctx} />
      </div>
    )
  }
  return (
    <div role="row" aria-rowindex={p.r + 2} className="grw" style={{ top: p.top, height: p.height, width: p.width }}>
      {p.colIdx.slice(0, p.frozenCount).map(cell)}
      {p.spacer > 0 && <div className="gspacer" style={{ width: p.spacer }} />}
      {p.colIdx.slice(p.frozenCount).map(cell)}
    </div>
  )
})

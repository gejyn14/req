import { useVirtualizer } from '@tanstack/react-virtual'
import { useEffect, useRef } from 'react'
import { Link } from 'react-router'
import type { GapList, MatrixItem, MatrixRow, TraceMatrixView } from '../api/types'
import { OriginPill } from '../panels/TraceTree'

type Items = TraceMatrixView['items']

/** Every entry of a cell list is one line of this height (app.css keeps it so). */
const LINE = 22
const ROW_PAD = 8
const GAP_ROW = 34

/**
 * The rows of a scroll box that are in view, with the space above and below them. Heights are known from the data and
 * read once, so a caller remounts the table (a new key) when its rows change.
 */
function useWindow(count: number, height: (i: number) => number) {
  const box = useRef<HTMLDivElement>(null)
  const v = useVirtualizer({
    count,
    getScrollElement: () => box.current,
    estimateSize: height,
    overscan: 8,
    // jsdom and the first paint have no size yet: start with a screenful rather than nothing.
    initialRect: { width: 0, height: 800 },
  })
  const drawn = v.getVirtualItems()
  const total = v.getTotalSize()
  return { box, drawn, top: drawn[0]?.start ?? 0, bottom: drawn.length ? total - drawn[drawn.length - 1].end : 0 }
}

/** The code (a child as "parent › code") opening the item, its 구분, and 연결 보기. */
function ItemLinks({ item, items }: { item: MatrixItem; items: Items }) {
  const parent = item.parentId === null ? undefined : items[item.parentId]
  const code = parent ? `${parent.code} › ${item.code}` : item.code
  return (
    <span className="mentry">
      <Link className="mono" to={`/items/${item.id}`} title={item.name}>{code}</Link>
      <OriginPill label={item.origin} />
      <Link className="mtrace" to={`/items/${item.id}/trace`} aria-label={`${code} 연결 보기`} title="연결 보기">⇄</Link>
    </span>
  )
}

function lines(r: MatrixRow): number {
  let n = Math.max(1, r.tests.length)
  for (const ids of Object.values(r.cells)) n = Math.max(n, ids.length)
  return n
}

function Requirement({ id, items, details }: { id: number | null; items: Items; details?: boolean }) {
  const it = id === null ? undefined : items[id]
  return (
    <>
      <td>{it && <ItemLinks item={it} items={items} />}</td>
      {details && <td className="mname" title={it?.name}>{it?.name}</td>}
      {details && <td className="nowrap">{it?.status}</td>}
    </>
  )
}

function Cell({ ids, items }: { ids: number[] | undefined; items: Items }) {
  return <td>{ids?.map((id) => items[id] && <div key={id}><ItemLinks item={items[id]} items={items} /></div>)}</td>
}

/**
 * 추적표: a row per (현업, BA) pair, as high as its longest cell list; only the rows in view are drawn (the row half of
 * grid/layout.ts's approach). `onDrawn` runs once rows are on screen.
 */
export function MatrixTable({ view, rows, onDrawn }: { view: TraceMatrixView; rows: MatrixRow[]; onDrawn?: () => void }) {
  const w = useWindow(rows.length, (i) => ROW_PAD + LINE * lines(rows[i]))
  const drew = w.drawn.length > 0
  useEffect(() => {
    if (drew) onDrawn?.()
  }, [drew, onDrawn])

  const items = view.items
  if (rows.length === 0) return <p className="meta">표시할 행이 없습니다.</p>
  return (
    <div ref={w.box} className="matrixbox">
      <table className="tbl matrix" aria-label="요구사항추적표" aria-rowcount={rows.length + 2}>
        <thead>
          <tr>
            <th rowSpan={2}>원장 목표</th>
            <th colSpan={3}>현업 요구사항</th>
            <th colSpan={3}>BA 요구사항</th>
            {view.columns.map((c) => <th key={c.type} rowSpan={2}>{c.label}</th>)}
            <th rowSpan={2}>단위테스트</th>
          </tr>
          <tr>
            <th>코드</th><th>이름</th><th>상태</th>
            <th>코드</th><th>이름</th><th>상태</th>
          </tr>
        </thead>
        <tbody>
          {w.top > 0 && <tr className="spacer" aria-hidden style={{ height: w.top }} />}
          {w.drawn.map(({ index, size }) => {
            const r = rows[index]
            return (
              <tr key={`${r.biz ?? ''}:${r.ba ?? ''}`} style={{ height: size }} aria-rowindex={index + 3}>
                <Requirement id={r.goal} items={items} />
                <Requirement id={r.biz} items={items} details />
                <Requirement id={r.ba} items={items} details />
                {view.columns.map((c) => <Cell key={c.type} ids={r.cells[c.type]} items={items} />)}
                <Cell ids={r.tests} items={items} />
              </tr>
            )
          })}
          {w.bottom > 0 && <tr className="spacer" aria-hidden style={{ height: w.bottom }} />}
        </tbody>
      </table>
    </div>
  )
}

/** One gap kind's items; only the rows in view are drawn. */
export function GapTable({ gap, items, typeLabel, bizName }: {
  gap: GapList
  items: Items
  typeLabel: (type: string) => string
  bizName: (id: number | null) => string
}) {
  const w = useWindow(gap.ids.length, () => GAP_ROW)
  if (gap.ids.length === 0) return <p className="meta">해당하는 항목이 없습니다.</p>
  return (
    <div ref={w.box} className="matrixbox">
      <table className="tbl gaps" aria-label={gap.label} aria-rowcount={gap.ids.length + 1}>
        <thead>
          <tr><th>유형</th><th>코드</th><th>이름</th><th>업무</th><th>상태</th></tr>
        </thead>
        <tbody>
          {w.top > 0 && <tr className="spacer" aria-hidden style={{ height: w.top }} />}
          {w.drawn.map(({ index }) => {
            const it = items[gap.ids[index]]
            return (
              <tr key={gap.ids[index]} style={{ height: GAP_ROW }} aria-rowindex={index + 2}>
                <td className="nowrap">{it && typeLabel(it.type)}</td>
                <td>{it && <ItemLinks item={it} items={items} />}</td>
                <td className="mname" title={it?.name}>{it?.name}</td>
                <td className="nowrap">{it && bizName(it.bizId)}</td>
                <td className="nowrap">{it?.status}</td>
              </tr>
            )
          })}
          {w.bottom > 0 && <tr className="spacer" aria-hidden style={{ height: w.bottom }} />}
        </tbody>
      </table>
    </div>
  )
}

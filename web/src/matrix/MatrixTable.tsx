import { useVirtualizer } from '@tanstack/react-virtual'
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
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

function codeOf(item: MatrixItem, items: Items): string {
  const parent = item.parentId === null ? undefined : items[item.parentId]
  return parent ? `${parent.code} › ${item.code}` : item.code
}

/** The code (a child as "parent › code") opening the item, its 구분, and 연결 보기. */
function ItemLinks({ item, items }: { item: MatrixItem; items: Items }) {
  const code = codeOf(item, items)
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

/** One column of the 추적표: the items it holds in a row, and what it shows of each. */
interface Column {
  ids: (r: MatrixRow) => number[]
  shows: 'code' | 'name' | 'status'
}

/** 원장 목표 and the 현업 and BA 요구사항 columns: they stay in view while the 산출물 scroll under them. */
const STICKY = 7

function columnsOf(view: TraceMatrixView): Column[] {
  const one = (id: number | null) => (id === null ? [] : [id])
  const requirement = (side: (r: MatrixRow) => number | null) =>
    (['code', 'name', 'status'] as const).map((shows): Column => ({ ids: (r) => one(side(r)), shows }))
  return [
    { ids: (r) => one(r.goal), shows: 'code' },
    ...requirement((r) => r.biz),
    ...requirement((r) => r.ba),
    ...view.columns.map((c): Column => ({ ids: (r) => r.cells[c.type] ?? [], shows: 'code' })),
    { ids: (r) => r.tests, shows: 'code' },
  ]
}

function shown(item: MatrixItem, shows: Column['shows'], items: Items): string {
  if (shows === 'code') return codeOf(item, items)
  return (shows === 'name' ? item.name : item.status) ?? ''
}

/** How wide a text reads, in narrow characters: Hangul and the other wide scripts count two. */
function span(s: string): number {
  let n = 0
  for (const ch of s) {
    const c = ch.codePointAt(0)!
    n += c >= 0x2e80 || (c >= 0x1100 && c <= 0x11ff) ? 2 : 1
  }
  return n
}

/** Per column, the item any row shows widest there; null when the column is empty in every row. */
function widest(columns: Column[], rows: MatrixRow[], items: Items): (number | null)[] {
  return columns.map((c) => {
    let best: number | null = null
    let width = -1
    for (const r of rows) {
      for (const id of c.ids(r)) {
        const w = items[id] ? span(shown(items[id], c.shows, items)) : -1
        if (w > width) [best, width] = [id, w]
      }
    }
    return best
  })
}

function Entry({ item, shows, items }: { item: MatrixItem; shows: Column['shows']; items: Items }) {
  if (shows === 'code') return <div><ItemLinks item={item} items={items} /></div>
  const text = shown(item, shows, items)
  return <div title={shows === 'name' ? text : undefined}>{text}</div>
}

/**
 * 추적표: a row per (현업, BA) pair, as high as its longest cell list; only the rows in view are drawn (the row half of
 * grid/layout.ts's approach). A hidden row under the header holds each column's widest entry of all the rows and alone
 * sizes the columns (app.css keeps drawn cells from widening them). So the columns hold still while rows come and go,
 * and the offsets of the sticky requirement columns are measured once. `onDrawn` runs once rows are on screen.
 */
export function MatrixTable({ view, rows, onDrawn }: { view: TraceMatrixView; rows: MatrixRow[]; onDrawn?: () => void }) {
  const w = useWindow(rows.length, (i) => ROW_PAD + LINE * lines(rows[i]))
  const drew = w.drawn.length > 0
  useEffect(() => {
    if (drew) onDrawn?.()
  }, [drew, onDrawn])

  const items = view.items
  const columns = useMemo(() => columnsOf(view), [view])
  const sizes = useMemo(() => widest(columns, rows, items), [columns, rows, items])
  const sizing = useRef<HTMLTableRowElement>(null)
  const [lefts, setLefts] = useState<number[]>([])
  useLayoutEffect(() => {
    const row = sizing.current
    if (!row) return
    // Fractional pixels: offsetLeft rounds, and the scrolling cells would show through the seams.
    const start = row.getBoundingClientRect().left
    setLefts([...row.children].slice(0, STICKY).map((c) => c.getBoundingClientRect().left - start))
  }, [sizes])
  /** A requirement column's cell sticks at its column's left edge; the last one draws the edge the 산출물 pass under. */
  const stick = (i: number, edge = i === STICKY - 1) => (i < STICKY ? { className: edge ? 'stick edge' : 'stick', style: { left: lefts[i] } } : {})
  const named = (c: Column) => (c.shows === 'name' ? 'mname' : undefined)

  if (rows.length === 0) return <p className="meta">표시할 행이 없습니다.</p>
  return (
    <div ref={w.box} className="matrixbox">
      <table className="tbl matrix" aria-label="요구사항추적표" aria-rowcount={rows.length + 2}>
        <thead>
          <tr>
            <th rowSpan={2} {...stick(0)}>원장 목표</th>
            <th colSpan={3} {...stick(1)}>현업 요구사항</th>
            <th colSpan={3} {...stick(4, true)}>BA 요구사항</th>
            {view.columns.map((c) => <th key={c.type} rowSpan={2}>{c.label}</th>)}
            <th rowSpan={2}>단위테스트</th>
          </tr>
          <tr>
            {['코드', '이름', '상태', '코드', '이름', '상태'].map((label, k) => <th key={k} {...stick(k + 1)}>{label}</th>)}
          </tr>
          <tr ref={sizing} className="sizing" aria-hidden="true">
            {columns.map((c, i) => {
              const id = sizes[i]
              return <td key={i} className={named(c)}>{id !== null && <Entry item={items[id]} shows={c.shows} items={items} />}</td>
            })}
          </tr>
        </thead>
        <tbody>
          {w.top > 0 && <tr className="spacer" aria-hidden style={{ height: w.top }} />}
          {w.drawn.map(({ index, size }) => {
            const r = rows[index]
            return (
              <tr key={`${r.biz ?? ''}:${r.ba ?? ''}`} style={{ height: size }} aria-rowindex={index + 3}>
                {columns.map((c, i) => {
                  const { className, style } = stick(i)
                  return (
                    <td key={i} className={[className, named(c)].filter(Boolean).join(' ') || undefined} style={style}>
                      {c.ids(r).map((id) => items[id] && <Entry key={id} item={items[id]} shows={c.shows} items={items} />)}
                    </td>
                  )
                })}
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

import { useVirtualizer } from '@tanstack/react-virtual'
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { Link } from 'react-router'
import type { Build, MatrixItem, MatrixRow, TraceMatrixView } from '../api/types'
import { BUILD_RULE, buildFigure } from '../flow/BuildLine'
import { OriginPill } from '../panels/TraceTree'
import { keep, recall } from './kept'

export type Items = TraceMatrixView['items']

/** Every entry of a cell list is one line of this height (app.css keeps it so). */
const LINE = 22
const ROW_PAD = 8

/**
 * The rows of a scroll box that are in view, with the space above and below them. Heights are known from the data and
 * read once, so a caller remounts the table (a new key) when its rows change heights. With `keptKey` the box opens
 * where it was last left under that key ({@link recall}).
 */
export function useWindow(count: number, height: (i: number) => number, keptKey?: string) {
  const box = useRef<HTMLDivElement>(null)
  const v = useVirtualizer({
    count,
    getScrollElement: () => box.current,
    estimateSize: height,
    overscan: 8,
    // jsdom and the first paint have no size yet: start with a screenful rather than nothing.
    initialRect: { width: 0, height: 800 },
    initialOffset: () => (keptKey ? recall(keptKey).top : 0),
  })
  const shown = count > 0
  useLayoutEffect(() => {
    const el = box.current
    if (!el || !keptKey) return
    const top = recall(keptKey).top
    if (top > 0) el.scrollTop = top
    const onScroll = () => keep(keptKey, { top: el.scrollTop })
    el.addEventListener('scroll', onScroll, { passive: true })
    return () => el.removeEventListener('scroll', onScroll)
  }, [keptKey, shown])
  const drawn = v.getVirtualItems()
  const total = v.getTotalSize()
  return { box, drawn, top: drawn[0]?.start ?? 0, bottom: drawn.length ? total - drawn[drawn.length - 1].end : 0 }
}

export function codeOf(item: MatrixItem, items: Items): string {
  const parent = item.parentId === null ? undefined : items[item.parentId]
  return parent ? `${parent.code} › ${item.code}` : item.code
}

/** The code (a child as "parent › code") opening the item, its 구분, and 연결 보기. */
export function ItemLinks({ item, items }: { item: MatrixItem; items: Items }) {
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

interface Column {
  ids: (r: MatrixRow) => number[]
  /** build: the BA 요구사항's or IT 요건's 구현 진행. */
  shows: 'code' | 'name' | 'status' | 'build'
}

/** RFP 요구사항 and the 현업 요구사항 and BA 요구사항 · IT 요건 columns: they stay in view while the 산출물 scroll under them. */
const STICKY = 8

function columnsOf(view: TraceMatrixView): Column[] {
  const one = (id: number | null) => (id === null ? [] : [id])
  const requirement = (side: (r: MatrixRow) => number | null) =>
    (['code', 'name', 'status'] as const).map((shows): Column => ({ ids: (r) => one(side(r)), shows }))
  return [
    { ids: (r) => one(r.goal), shows: 'code' },
    ...requirement((r) => r.biz),
    ...requirement((r) => r.req),
    { ids: (r) => one(r.req), shows: 'build' },
    ...view.columns.map((c): Column => ({ ids: (r) => r.cells[c.type] ?? [], shows: 'code' })),
    { ids: (r) => r.tests, shows: 'code' },
  ]
}

type Builds = TraceMatrixView['builds']

function shown(item: MatrixItem, shows: Column['shows'], items: Items, builds: Builds): string {
  if (shows === 'code') return codeOf(item, items)
  if (shows === 'build') return buildFigure(builds?.[item.id] as Build | undefined)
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

function widest(columns: Column[], rows: MatrixRow[], items: Items, builds: Builds): (number | null)[] {
  return columns.map((c) => {
    let best: number | null = null
    let width = -1
    for (const r of rows) {
      for (const id of c.ids(r)) {
        const w = items[id] ? span(shown(items[id], c.shows, items, builds)) : -1
        if (w > width) [best, width] = [id, w]
      }
    }
    return best
  })
}

function Entry({ item, shows, items, builds }: { item: MatrixItem; shows: Column['shows']; items: Items; builds: Builds }) {
  if (shows === 'code') return <div><ItemLinks item={item} items={items} /></div>
  const text = shown(item, shows, items, builds)
  return <div className={shows === 'build' ? 'num' : undefined} title={shows === 'name' ? text : undefined}>{text}</div>
}

/**
 * 추적표: a row per (현업, BA) pair, as high as its longest cell list; only the rows in view are drawn (the row half of
 * grid/layout.ts's approach). A hidden row under the header holds each column's widest entry of all the rows and alone
 * sizes the columns (app.css keeps drawn cells from widening them). So the columns hold still while rows come and go,
 * and the offsets of the sticky requirement columns are measured once. `onDrawn` runs once rows are on screen.
 */
export function MatrixTable({ view, rows, onDrawn, keptKey }: { view: TraceMatrixView; rows: MatrixRow[]; onDrawn?: () => void; keptKey?: string }) {
  const w = useWindow(rows.length, (i) => ROW_PAD + LINE * lines(rows[i]), keptKey)
  const drew = w.drawn.length > 0
  useEffect(() => {
    if (drew) onDrawn?.()
  }, [drew, onDrawn])

  const items = view.items
  const columns = useMemo(() => columnsOf(view), [view])
  const sizes = useMemo(() => widest(columns, rows, items, view.builds), [columns, rows, items, view.builds])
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
            <th rowSpan={2} {...stick(0)}>RFP 요구사항</th>
            <th colSpan={3} {...stick(1)}>현업 요구사항</th>
            <th colSpan={4} {...stick(4, true)}>BA 요구사항 · IT 요건</th>
            {view.columns.map((c) => <th key={c.type} rowSpan={2}>{c.label}</th>)}
            <th rowSpan={2}>단위테스트</th>
          </tr>
          <tr>
            {['코드', '이름', '상태', '코드', '이름', '상태', '구현 진행'].map((label, k) => (
              <th key={k} {...stick(k + 1)} title={k === 6 ? BUILD_RULE : undefined}>{label}</th>
            ))}
          </tr>
          <tr ref={sizing} className="sizing" aria-hidden="true">
            {columns.map((c, i) => {
              const id = sizes[i]
              return <td key={i} className={named(c)}>{id !== null && <Entry item={items[id]} shows={c.shows} items={items} builds={view.builds} />}</td>
            })}
          </tr>
        </thead>
        <tbody>
          {w.top > 0 && <tr className="spacer" aria-hidden style={{ height: w.top }} />}
          {w.drawn.map(({ index, size }) => {
            const r = rows[index]
            return (
              <tr key={`${r.biz ?? ''}:${r.req ?? ''}`} style={{ height: size }} aria-rowindex={index + 3}>
                {columns.map((c, i) => {
                  const { className, style } = stick(i)
                  return (
                    <td key={i} className={[className, named(c)].filter(Boolean).join(' ') || undefined} style={style}>
                      {c.ids(r).map((id) => items[id] && <Entry key={id} item={items[id]} shows={c.shows} items={items} builds={view.builds} />)}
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

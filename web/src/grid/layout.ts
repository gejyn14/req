import { defaultRangeExtractor, useVirtualizer, type Range as VRange } from '@tanstack/react-virtual'
import { useCallback, useLayoutEffect, useMemo, type RefObject, useRef } from 'react'
import type { ItemDto } from '../api/types'
import type { AnalysisMarks, ImpactCounts } from './cells'
import { ROW_NUM, type ColumnDef } from './columns'
import { openOnRow, type CommentCounts } from './commentMarks'
import type { GroupHeader } from './viewModel'

/** At most the width of a digit in the row number's code font (grid.css `.grn`, 11.5px; its badges' 10.5px). */
const DIGIT = 7
/** The AI of a row not reviewed: its 22 and a gap of 4 (grid.css `.grnai`). */
const AI_BADGE = 26
const NO_MARKS: AnalysisMarks = new Map()

/**
 * How wide the row number is for the rows a grid shows, laid out as grid.css `.grn` draws it: the cell's padding and
 * border (17), the ↗ (16), the 영향확인 "!" when a row has one (16 and a gap of 4), the AI of a row a 현행 분석 wrote and no one
 * has reviewed (22 and a gap of 4), the open comments' count when a row
 * has one (its digits and 8 of padding, at least 16, and a gap of 4), and the widest number, with 2 to spare. Every row
 * shown decides, not only those in view, so scrolling down never moves a column. 56 at the least: up to 999 rows.
 */
export function rowNumWidth(rows: readonly ItemDto[], comments: CommentCounts, impact: ImpactCounts, analysis: AnalysisMarks = NO_MARKS): number {
  let open = 0
  let flagged = false
  let ai = false
  for (const r of rows) {
    open = Math.max(open, openOnRow(comments, r.id))
    flagged ||= (impact.get(r.id) ?? 0) > 0
    ai ||= analysis.get(r.id)?.unreviewed === true
  }
  const digits = (n: number) => String(n).length * DIGIT
  const count = open > 0 ? Math.max(16, 8 + digits(open)) + 4 : 0
  return Math.max(56, 17 + 16 + (flagged ? 20 : 0) + (ai ? AI_BADGE : 0) + count + digits(rows.length) + 2)
}

/**
 * Column geometry and both virtualizers. `lead` is 1 when the first column is the row header, which is frozen but
 * not selectable; `frozenCount` counts it, so the frozen columns are `columns[0 .. frozenCount)`. `rowCount` counts the
 * rows drawn: item rows and group headers.
 */
export function useGridLayout(scrollRef: RefObject<HTMLDivElement | null>, columns: ColumnDef[], rowCount: number, rowSize: (i: number) => number,
  sizesKey: unknown, frozen: number) {
  const sizeRef = useRef(rowSize)
  sizeRef.current = rowSize
  const lead = columns[0]?.key === ROW_NUM ? 1 : 0
  const dataCols = useMemo(() => columns.slice(lead), [columns, lead])
  const offsets = useMemo(() => {
    const o = [0]
    for (const c of columns) o.push(o[o.length - 1] + c.width)
    return o
  }, [columns])
  const frozenCount = lead + Math.min(frozen, dataCols.length)

  const rowV = useVirtualizer({
    count: rowCount,
    getScrollElement: () => scrollRef.current,
    estimateSize: (i) => sizeRef.current(i),
    overscan: 8,
  })
  // Frozen columns stay rendered however far the list scrolls right.
  const rangeExtractor = useCallback((r: VRange) => {
    const keep = new Set(defaultRangeExtractor(r))
    for (let i = 0; i < frozenCount; i++) keep.add(i)
    return [...keep].sort((a, b) => a - b)
  }, [frozenCount])
  const colV = useVirtualizer({
    horizontal: true,
    count: columns.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: (i) => columns[i].width,
    overscan: 2,
    rangeExtractor,
  })
  const widthsKey = columns.map((c) => c.width).join(',')
  useLayoutEffect(() => rowV.measure(), [rowV, sizesKey])
  useLayoutEffect(() => colV.measure(), [colV, widthsKey])

  const totalWidth = offsets[offsets.length - 1]
  return {
    lead,
    dataCols,
    offsets,
    totalWidth,
    contentWidth: contentWidthFor(offsets, frozenCount, colV.scrollRect?.width ?? 0),
    frozenCount,
    frozenWidth: offsets[frozenCount],
    rowV,
    colV,
  }
}

/**
 * How wide the scrolled content is: the columns, and past them as little room as lets the grid scroll all the way
 * right with a column starting at the frozen edge, so the right end does not leave a column half under the frozen ones
 * with its label hidden.
 */
export function contentWidthFor(offsets: number[], frozenCount: number, viewWidth: number): number {
  const total = offsets[offsets.length - 1]
  const fw = offsets[frozenCount]
  if (viewWidth <= fw || total <= viewWidth) return total
  let s = frozenCount
  while (s < offsets.length - 1 && total - offsets[s] > viewWidth - fw) s++
  return Math.max(total, offsets[s] - fw + viewWidth)
}

/**
 * The scrollLeft that shows column `ci` whole, with the first scrolling column starting at the frozen edge (so no
 * column is left half under the frozen ones); null when it is in view already or frozen. Keys (arrows, Home, End) scroll
 * through this, whatever the snapping does.
 */
export function scrollLeftFor(offsets: number[], frozenCount: number, ci: number, scrollLeft: number, viewWidth: number): number | null {
  if (ci < frozenCount || ci >= offsets.length - 1) return null
  const fw = offsets[frozenCount]
  if (offsets[ci] < scrollLeft + fw) return offsets[ci] - fw
  if (offsets[ci + 1] <= scrollLeft + viewWidth) return null
  let s = frozenCount
  while (s < ci && offsets[ci + 1] - offsets[s] + fw > viewWidth) s++
  return offsets[s] - fw
}

/**
 * A read-only line under an item row (a 화면's 명세 and 요청), drawn above item row `at`: right under row `at - 1`,
 * before a group header that starts at `at`. Selection, keys and find pass it by.
 */
export interface SubRow {
  key: string
  at: number
  id: number
  type: string
  /** What it is beside the row: 명세 or 요청. */
  tag: string
  code: string
  name: string | null
  status: string | null
  /** 담당자. */
  who: string | null
}

/** The rows the grid draws: item rows with the group headers of a grouped view and the lines under rows between them. */
export interface DisplayRows {
  count: number
  /** The drawn row of item row `r`; `r` = the item count gives the end. */
  displayOf(r: number): number
  /** What drawn row `d` shows: an item row index, `-1 - g` for group header `g`, `-1 - groups - s` for sub row `s`. */
  at(d: number): number
}

/** `subs` are in order of `at`, as `groups` are. */
export function displayRows(itemCount: number, groups: readonly GroupHeader[], subs: readonly SubRow[] = []): DisplayRows {
  if (!groups.length && !subs.length) return { count: itemCount, displayOf: (r) => r, at: (d) => d }
  const count = itemCount + groups.length + subs.length
  const dOf = new Int32Array(itemCount + 1)
  const at = new Int32Array(count)
  let d = 0
  let g = 0
  let s = 0
  for (let r = 0; r <= itemCount; r++) {
    while (s < subs.length && subs[s].at === r) at[d++] = -1 - groups.length - s++
    while (g < groups.length && groups[g].at === r) at[d++] = -1 - g++
    dOf[r] = d
    if (r < itemCount) at[d++] = r
  }
  return { count, displayOf: (r) => dOf[Math.max(0, Math.min(itemCount, r))], at: (i) => at[i] }
}

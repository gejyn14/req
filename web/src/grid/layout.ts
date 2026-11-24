import { defaultRangeExtractor, useVirtualizer, type Range as VRange } from '@tanstack/react-virtual'
import { useCallback, useLayoutEffect, useMemo, type RefObject } from 'react'
import { ROW_NUM, type ColumnDef } from './columns'
import type { GroupHeader } from './viewModel'

/**
 * Column geometry and both virtualizers. `lead` is 1 when the first column is the row header, which is frozen but
 * not selectable; `frozenCount` counts it, so the frozen columns are `columns[0 .. frozenCount)`. `rowCount` counts the
 * rows drawn: item rows and group headers.
 */
export function useGridLayout(scrollRef: RefObject<HTMLDivElement | null>, columns: ColumnDef[], rowCount: number, rowHeight: number, frozen: number) {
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
    estimateSize: () => rowHeight,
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
  useLayoutEffect(() => rowV.measure(), [rowV, rowHeight])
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

/** The rows the grid draws: item rows with the group headers of a grouped view between them. */
export interface DisplayRows {
  count: number
  /** The drawn row of item row `r`; `r` = the item count gives the end. */
  displayOf(r: number): number
  /** What drawn row `d` shows: an item row index, or `-1 - g` for group header `g`. */
  at(d: number): number
}

export function displayRows(itemCount: number, groups: readonly GroupHeader[]): DisplayRows {
  if (!groups.length) return { count: itemCount, displayOf: (r) => r, at: (d) => d }
  const count = itemCount + groups.length
  const dOf = new Int32Array(itemCount + 1)
  const at = new Int32Array(count)
  let d = 0
  let g = 0
  for (let r = 0; r <= itemCount; r++) {
    while (g < groups.length && groups[g].at === r) at[d++] = -1 - g++
    dOf[r] = d
    if (r < itemCount) at[d++] = r
  }
  return { count, displayOf: (r) => dOf[Math.max(0, Math.min(itemCount, r))], at: (i) => at[i] }
}

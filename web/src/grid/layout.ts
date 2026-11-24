import { defaultRangeExtractor, useVirtualizer, type Range as VRange } from '@tanstack/react-virtual'
import { useCallback, useLayoutEffect, useMemo, type RefObject } from 'react'
import { ROW_NUM, type ColumnDef } from './columns'

/**
 * Column geometry and both virtualizers. `lead` is 1 when the first column is the row header, which is frozen but
 * not selectable; `frozenCount` counts it, so the frozen columns are `columns[0 .. frozenCount)`.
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

  return {
    lead,
    dataCols,
    offsets,
    totalWidth: offsets[offsets.length - 1],
    frozenCount,
    frozenWidth: offsets[frozenCount],
    rowV,
    colV,
  }
}

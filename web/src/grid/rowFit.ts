import type { ItemDto } from '../api/types'
import { cellText, type CellContext } from './cells'
import { ROW_NUM, type ColumnDef } from './columns'

/** A row of one line, and each line more in 행 높이 맞춤. */
export const ROW_H = 32
export const LINE_H = 20
/** A row grows to at most this many lines; a longer cell is cut with an ellipsis and read whole in 상세. */
export const FIT_LINES = 10
/** A cell's padding left and right. */
const PAD_X = 16
/** A link chip's padding and the gap after it. */
const CHIP_X = 12

/** How wide a piece of text is drawn, in px. */
export type Measure = (text: string) => number

/** The row height that shows `lines` lines: 32 for one, 20 more for each other. */
export const fitHeight = (lines: number) => ROW_H - LINE_H + LINE_H * Math.min(FIT_LINES, Math.max(1, lines))

/**
 * The lines `text` takes in `width` px as a cell wraps it (white-space: pre-line, overflow-wrap: anywhere): at its line
 * breaks, at spaces, and inside a word too long for a line. Counting stops at FIT_LINES.
 */
export function linesOf(text: string, width: number, measure: Measure): number {
  if (!text || width <= 0) return 1
  const space = measure(' ')
  let lines = 0
  for (const para of text.split('\n')) {
    lines++
    let used = 0
    for (const word of para.split(/\s+/)) {
      if (!word) continue
      const w = measure(word)
      const gap = used > 0 ? space : 0
      if (used + gap + w <= width) {
        used += gap + w
        continue
      }
      if (used > 0) lines++
      if (w <= width) {
        used = w
      } else {
        const spans = Math.ceil(w / width)
        lines += spans - 1
        used = w - (spans - 1) * width
      }
      if (lines >= FIT_LINES) return FIT_LINES
    }
    if (lines >= FIT_LINES) return FIT_LINES
  }
  return lines
}

/** The height item `item` needs so that every column's text shows whole (up to FIT_LINES lines). */
export function rowFitHeight(item: ItemDto, columns: readonly ColumnDef[], ctx: CellContext, measure: Measure): number {
  let most = 1
  for (const col of columns) {
    if (col.key === ROW_NUM || col.kind === 'count') continue
    const text = cellText(col, item, ctx)
    if (!text) continue
    const width = col.width - PAD_X
    const n = col.kind === 'link'
      ? linesOf(text.split(', ').join(' '), width, (t) => (t === ' ' ? 0 : measure(t) + CHIP_X))
      : linesOf(text, width, measure)
    if (n > most) most = n
    if (most >= FIT_LINES) break
  }
  return fitHeight(most)
}

/**
 * Text widths from a canvas with the grid's font, each remembered; where there is no canvas (tests), an estimate: 13 px
 * for a Hangul or other wide letter, 7 px for the rest.
 */
export function textMeasure(font: string): Measure {
  const canvas = typeof document === 'undefined' ? null : document.createElement('canvas')
  let g: CanvasRenderingContext2D | null = null
  try {
    g = canvas?.getContext('2d') ?? null
  } catch {
    g = null
  }
  if (g) g.font = font
  const known = new Map<string, number>()
  return (text) => {
    let w = known.get(text)
    if (w === undefined) {
      w = g ? g.measureText(text).width : estimate(text)
      if (known.size > 20000) known.clear()
      known.set(text, w)
    }
    return w
  }
}

function estimate(text: string): number {
  let w = 0
  for (const ch of text) w += ch.charCodeAt(0) >= 0x1100 ? 13 : 7
  return w
}

import dagre from '@dagrejs/dagre'
import { bounds, type Rect, type XY } from './geometry'

/** A box to lay out: its size only. */
export interface Sized {
  id: number
  width: number
  height: number
}

/** A line between two boxes. */
export interface Pair {
  from: number
  to: number
}

const GAP = 48

/** The boxes connected to one another, each group in the order its first box comes. */
function groups(boxes: readonly Sized[], pairs: readonly Pair[]): Sized[][] {
  const parent = new Map<number, number>(boxes.map((b) => [b.id, b.id]))
  const find = (x: number): number => {
    let r = x
    while (parent.get(r) !== r) r = parent.get(r)!
    parent.set(x, r)
    return r
  }
  for (const p of pairs) {
    if (!parent.has(p.from) || !parent.has(p.to)) continue
    parent.set(find(p.from), find(p.to))
  }
  const out = new Map<number, Sized[]>()
  for (const b of boxes) {
    const root = find(b.id)
    let g = out.get(root)
    if (!g) out.set(root, (g = []))
    g.push(b)
  }
  return [...out.values()]
}

/** One group laid out by dagre, top down, with its top left corner at 0,0. */
function layoutGroup(group: readonly Sized[], pairs: readonly Pair[]): Map<number, XY> {
  if (group.length === 1) return new Map([[group[0].id, { x: 0, y: 0 }]])
  const ids = new Set(group.map((b) => b.id))
  const g = new dagre.graphlib.Graph()
  g.setGraph({ rankdir: 'TB', nodesep: GAP, ranksep: GAP * 1.5, marginx: 0, marginy: 0 })
  g.setDefaultEdgeLabel(() => ({}))
  for (const b of group) g.setNode(String(b.id), { width: b.width, height: b.height })
  for (const p of pairs) if (ids.has(p.from) && ids.has(p.to) && p.from !== p.to) g.setEdge(String(p.from), String(p.to))
  dagre.layout(g)
  const out = new Map<number, XY>()
  let minX = Infinity, minY = Infinity
  for (const b of group) {
    const n = g.node(String(b.id))
    const x = n.x - b.width / 2, y = n.y - b.height / 2
    out.set(b.id, { x, y })
    minX = Math.min(minX, x)
    minY = Math.min(minY, y)
  }
  for (const [id, p] of out) out.set(id, { x: Math.round(p.x - minX), y: Math.round(p.y - minY) })
  return out
}

/**
 * Lays the boxes out from `origin`: each connected group by dagre, and the groups in rows, the tallest first, about as
 * wide as they are tall, so a hundred boxes without lines still make a square and not one long column.
 */
export function layoutAll(boxes: readonly Sized[], pairs: readonly Pair[], origin: XY = { x: 0, y: 0 }): Map<number, XY> {
  const sizes = new Map(boxes.map((b) => [b.id, b]))
  const laid = groups(boxes, pairs).map((g) => {
    const at = layoutGroup(g, pairs)
    const box = bounds([...at].map(([id, p]) => ({ ...p, width: sizes.get(id)!.width, height: sizes.get(id)!.height })))!
    return { at, width: box.width, height: box.height }
  })
  laid.sort((a, b) => b.height - a.height)
  const area = laid.reduce((s, g) => s + (g.width + GAP) * (g.height + GAP), 0)
  const rowWidth = Math.max(Math.sqrt(area) * 1.5, ...laid.map((g) => g.width))
  const out = new Map<number, XY>()
  let x = 0, y = 0, rowHeight = 0
  for (const g of laid) {
    if (x > 0 && x + g.width > rowWidth) {
      x = 0
      y += rowHeight + GAP
      rowHeight = 0
    }
    for (const [id, p] of g.at) out.set(id, { x: origin.x + x + p.x, y: origin.y + y + p.y })
    x += g.width + GAP
    rowHeight = Math.max(rowHeight, g.height)
  }
  return out
}

/** Places the boxes not placed yet: laid out among themselves, to the right of those already placed. */
export function placeNew(placed: readonly Rect[], fresh: readonly Sized[], pairs: readonly Pair[]): Map<number, XY> {
  const box = bounds(placed)
  return layoutAll(fresh, pairs, box ? { x: box.x + box.width + GAP * 2, y: box.y } : { x: 0, y: 0 })
}

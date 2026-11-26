/** A point on the canvas, in canvas units. */
export interface XY {
  x: number
  y: number
}

/** A box on the canvas: its top left corner and its size. */
export interface Rect extends XY {
  width: number
  height: number
}

/** Where a line between two boxes leaves each, and the direction it leaves in (radians, 0 = to the right). */
export interface LinkEnds {
  from: XY
  to: XY
  /** The direction from `from` toward `to`. */
  angle: number
}

const center = (r: Rect): XY => ({ x: r.x + r.width / 2, y: r.y + r.height / 2 })

/** Where the ray from the box's centre toward `toward` crosses its border. */
function border(r: Rect, toward: XY): XY {
  const c = center(r)
  const dx = toward.x - c.x
  const dy = toward.y - c.y
  if (dx === 0 && dy === 0) return c
  const sx = dx === 0 ? Infinity : r.width / 2 / Math.abs(dx)
  const sy = dy === 0 ? Infinity : r.height / 2 / Math.abs(dy)
  const s = Math.min(sx, sy)
  return { x: c.x + dx * s, y: c.y + dy * s }
}

/** The straight line between two boxes, from border to border along their centres. */
export function linkEnds(a: Rect, b: Rect): LinkEnds {
  const from = border(a, center(b))
  const to = border(b, center(a))
  return { from, to, angle: Math.atan2(to.y - from.y, to.x - from.x) }
}

/** The smallest rectangle holding every box; null for none. */
export function bounds(rects: Iterable<Rect>): Rect | null {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity
  for (const r of rects) {
    minX = Math.min(minX, r.x)
    minY = Math.min(minY, r.y)
    maxX = Math.max(maxX, r.x + r.width)
    maxY = Math.max(maxY, r.y + r.height)
  }
  return minX === Infinity ? null : { x: minX, y: minY, width: maxX - minX, height: maxY - minY }
}

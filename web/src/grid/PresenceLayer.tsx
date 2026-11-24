import type { GridIndex } from './anchor'
import type { Box } from './FillHandle'
import type { Range } from './selection'

/** Someone else's cursor in this list: the cell they are on, by item id and column key. */
export interface PresenceMark {
  userId: number
  name: string
  color: string
  id: number
  key: string
}

/**
 * Where the others viewing the list are: a 2px outline in each one's color around the cell they are on, with their
 * name on a tag above it (below it on the first row, where the header would cover it). Cells not shown are skipped.
 */
export function PresenceLayer({ marks, ix, boxOf }: { marks: readonly PresenceMark[]; ix: GridIndex; boxOf: (g: Range) => Box | null }) {
  return (
    <>
      {marks.map((m) => {
        const r = ix.rowOf.get(m.id)
        const c = ix.colOf.get(m.key)
        if (r === undefined || c === undefined) return null
        const box = boxOf({ r1: r, r2: r, c1: c, c2: c })
        if (!box) return null
        return (
          <div key={m.userId} className={r === 0 ? 'pmark below' : 'pmark'} data-cell={`${m.id}|${m.key}`} aria-hidden="true"
            style={{ left: box.left, top: box.top, width: box.width, height: box.height, borderColor: m.color }}>
            <span className="ptag" style={{ background: m.color }}>{m.name}</span>
          </div>
        )
      })}
    </>
  )
}

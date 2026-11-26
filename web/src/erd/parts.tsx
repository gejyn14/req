import type { ItemDto } from '../api/types'
import type { LineRenderProps } from '../canvas/Canvas'
import type { XY } from '../canvas/geometry'
import type { ErdKind } from './api'

/** An item at the other end of a MAPS link: the 테이블 of a 엔터티, or the 엔터티 of a 테이블. */
export interface MapEnd {
  id: number
  code: string
  name: string | null
}

export interface BoxData {
  kind: ErdKind
  item: ItemDto
  rows: readonly ItemDto[]
  maps: readonly MapEnd[]
  keyField: string
  onMap: (id: number) => void
}

export interface RelData {
  from: string
  to: string
  cardinality: string
  label: string
}

/** Box width; the canvas measures the height. */
export const BOX_WIDTH = 240
const HEAD = 34
const ROW = 21

/** About how tall a box is before it has been drawn, for placing boxes nobody has placed. */
export function estimateHeight(rows: number, maps: number): number {
  return HEAD + (maps > 0 ? 20 : 0) + Math.max(rows, 1) * ROW + 8
}

const text = (v: unknown) => (v === null || v === undefined ? '' : String(v))

function columnType(c: ItemDto): string {
  const t = text(c.fields.data_type)
  const len = text(c.fields.length)
  return t && len ? `${t}(${len})` : t
}

/** One 엔터티 with its 속성, or one 테이블 with its 컬럼; key rows (식별자, PK) first in look, not in order. */
export function EntityBox({ kind, item, rows, maps, keyField, onMap }: BoxData) {
  const physical = kind === 'physical'
  const title = physical ? item.code : item.name ?? item.code
  const sub = physical ? item.name : item.code
  const mapLabel = physical ? '논리 엔터티' : '물리 테이블'
  return (
    <div className="erd-box" style={{ width: BOX_WIDTH }}>
      <div className="erd-head">
        <span className="erd-name">{title}</span>
        {sub && sub !== title && <span className="erd-sub">{sub}</span>}
      </div>
      {maps.length > 0 && (
        <div className="erd-maps">
          {maps.map((m) => {
            const shown = physical ? m.name ?? m.code : m.code
            return (
              <button key={m.id} type="button" className="erd-map nodrag" aria-label={`${mapLabel} ${shown}`} title={`${mapLabel} ${shown}로 가기`}
                onMouseDown={(e) => e.stopPropagation()} onClick={(e) => {
                  e.stopPropagation()
                  onMap(m.id)
                }}>
                {physical ? '← ' : '→ '}{shown}
              </button>
            )
          })}
        </div>
      )}
      <ul className="erd-rows">
        {rows.length === 0 && <li className="erd-row empty">{physical ? '컬럼 없음' : '속성 없음'}</li>}
        {rows.map((r) => {
          const key = r.fields[keyField] === true
          return (
            <li key={r.id} className={`erd-row${key ? ' key' : ''}`}>
              <span className="erd-key" aria-label={key ? (physical ? 'PK' : '식별자') : undefined}>{key ? (physical ? 'PK' : '식별') : ''}</span>
              <span className="erd-col">{physical ? r.code : r.name ?? r.code}</span>
              <span className="erd-type">{physical ? columnType(r) : text(r.fields.domain)}</span>
            </li>
          )
        })}
      </ul>
    </div>
  )
}

const TICK = 6
const FOOT = 7

function along(p: XY, ux: number, uy: number, t: number): XY {
  return { x: p.x + ux * t, y: p.y + uy * t }
}

/** The mark at one end of a 관계, at `p` on the box's border, `dir` pointing away from the box. */
function EndMark({ p, dir, many }: { p: XY; dir: number; many: boolean }) {
  const ux = Math.cos(dir), uy = Math.sin(dir)
  const px = -uy, py = ux
  const tick = (t: number) => {
    const c = along(p, ux, uy, t)
    return `M${c.x + px * TICK},${c.y + py * TICK}L${c.x - px * TICK},${c.y - py * TICK}`
  }
  if (!many) return <path className="erd-end one" d={`${tick(8)}${tick(14)}`} />
  const q = along(p, ux, uy, 14)
  const d = `M${q.x},${q.y}L${p.x + px * FOOT},${p.y + py * FOOT}M${q.x},${q.y}L${p.x},${p.y}M${q.x},${q.y}L${p.x - px * FOOT},${p.y - py * FOOT}${tick(18)}`
  return <path className="erd-end many" d={d} />
}

/** How a 관계 reads: `고객 1:N 주문 (주문한다)`. */
export const relationName = (d: RelData) => `${d.from} ${d.cardinality || '관계'} ${d.to}${d.label ? ` (${d.label})` : ''}`

/**
 * A 관계 between two boxes: one bar pair at a 1 end, a crow's foot at an N or M end, and its name in the middle. Its
 * accessible name is the canvas line's ({@link relationName}).
 */
export function RelationLine({ data, ends, selected }: LineRenderProps<RelData>) {
  const [a, b] = data.cardinality.split(':')
  const { from, to, angle } = ends
  const mid = { x: (from.x + to.x) / 2, y: (from.y + to.y) / 2 }
  return (
    <g className={`erd-rel${selected ? ' sel' : ''}`}>
      <title>{relationName(data)}</title>
      <path className="erd-hit" d={`M${from.x},${from.y}L${to.x},${to.y}`} />
      <path className="erd-line" d={`M${from.x},${from.y}L${to.x},${to.y}`} />
      {a && <EndMark p={from} dir={angle} many={a !== '1'} />}
      {b && <EndMark p={to} dir={angle + Math.PI} many={b !== '1'} />}
      {data.label && <text className="erd-label" x={mid.x} y={mid.y - 6} textAnchor="middle">{data.label}</text>}
    </g>
  )
}

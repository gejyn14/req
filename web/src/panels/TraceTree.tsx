import { Fragment, useEffect, useRef, useState, type ReactNode } from 'react'
import type { ItemRef, Trace, TraceNode } from '../api/types'
import { originLabel } from '../grid/columns'
import type { Meta } from '../meta'
import { ErrorNote } from '../ui/State'
import { TraceList } from './TraceList'
import type { TrailStep } from './useTrace'

export interface TraceTreeProps {
  /** Null while the first trace loads. */
  trace: Trace | null
  meta: Meta
  /** The roots visited before this one, oldest first. */
  trail: readonly TrailStep[]
  /** 0 = 전체. */
  depth: number
  onDepth: (depth: number) => void
  /** A node was clicked: show its own 연결 보기. */
  onReroot: (id: number) => void
  /** 열기: the node's detail. */
  onOpen: (item: ItemRef) => void
  /** Back to the trail's step `index` (← 이전: the last one). */
  onBack: (index: number) => void
  error?: string | null
  /** Shown at the end of the bar (전체 화면). */
  actions?: ReactNode
}

const DEPTHS = [0, 1, 2, 3]
const FLASH_MS = 1500

/** The 구분 pill: 신규, 변경 or 현행; requirements have none. */
export function OriginPill({ label }: { label: string }) {
  if (!label) return null
  const cls = label === '신규' ? 'new' : label === '변경' ? 'chg' : 'cur'
  return <span className={`pill ${cls}`}>{label}</span>
}

/**
 * 연결 보기 as a tree: what leads to the root (위로) and what it leads to (아래로), each level grouped by item type. A
 * node re-roots the tree on itself when clicked, and 열기 opens its detail; a node already shown in the same direction
 * is a grey leaf whose 이미 표시됨 points at the first one (above it or, in a level ordered by type and code, below).
 * Presentation only: the caller fetches and keeps the trail.
 */
export function TraceTree({ trace, meta, trail, depth, onDepth, onReroot, onOpen, onBack, error, actions }: TraceTreeProps) {
  const box = useRef<HTMLElement>(null)
  const [flash, setFlash] = useState<string | null>(null)
  const [asList, setAsList] = useState(false)
  useEffect(() => {
    if (!flash) return
    const t = setTimeout(() => setFlash(null), FLASH_MS)
    return () => clearTimeout(t)
  }, [flash])

  const kinds = new Map(meta.itemTypes.map((t) => [t.code, t]))
  const linked = new Set(trace?.reqLinked ?? [])
  const origin = (r: ItemRef) => originLabel(kinds.get(r.type)?.kind ?? 'DELIVERABLE', r.origin, linked.has(r.id) ? 1 : 0)

  /** The first, expanded node of an item in that direction (or the root, when a cycle leads back to it). */
  const showFirst = (dir: string, id: number) => {
    const el = box.current?.querySelector<HTMLElement>(`.tside[data-dir="${dir}"] .tnode[data-id="${id}"]:not(.seen)`)
      ?? box.current?.querySelector<HTMLElement>(`.traceroot[data-id="${id}"]`)
    el?.scrollIntoView?.({ block: 'nearest' })
    setFlash(`${el?.classList.contains('traceroot') ? 'root' : dir}:${id}`)
  }

  const side = (label: string, dir: 'up' | 'down', nodes: TraceNode[]) => (
    <section className="tside" aria-label={label} data-dir={dir}>
      <h4>{label}</h4>
      {nodes.length === 0
        ? <p className="meta">연결된 항목이 없습니다</p>
        : <Groups nodes={nodes} dir={dir} meta={meta} origin={origin} flash={flash} onReroot={onReroot} onOpen={onOpen} onSeen={showFirst} />}
    </section>
  )

  return (
    <section ref={box} className="trace" aria-label="연결 보기">
      <div className="tracebar">
        {trail.length > 0 && (
          <button type="button" className="btn sm" onClick={() => onBack(trail.length - 1)}>← 이전</button>
        )}
        <nav className="crumbs" aria-label="지나온 항목">
          {trail.map((s, i) => (
            <Fragment key={`${i}:${s.id}`}>
              <button type="button" className="crumb" onClick={() => onBack(i)}>{s.code}</button>
              <span className="sep" aria-hidden="true">›</span>
            </Fragment>
          ))}
          <span className="crumb cur" aria-current="page">{trace?.root.code ?? '…'}</span>
        </nav>
        <div className="grow" />
        <label className="depth">
          깊이
          <select className="sel sm" aria-label="깊이" value={depth} onChange={(e) => onDepth(Number(e.target.value))}>
            {DEPTHS.map((d) => <option key={d} value={d}>{d === 0 ? '전체' : d}</option>)}
          </select>
        </label>
        <button type="button" className="btn ghost sm" aria-pressed={asList} onClick={() => setAsList((v) => !v)}>
          {asList ? '나무로 보기' : '목록으로 보기'}
        </button>
        {actions}
      </div>
      {error && <ErrorNote>{error}</ErrorNote>}
      {trace && asList && <TraceList trace={trace} meta={meta} onOpen={onOpen} />}
      {trace && !asList && (
        <>
          <div className={`traceroot${flash === `root:${trace.root.id}` ? ' flash' : ''}`} data-id={trace.root.id}>
            <span className="tcode">{trace.root.code}</span>
            {trace.root.name && <span className="tname">{trace.root.name}</span>}
            <OriginPill label={origin(trace.root)} />
            {trace.root.status && <span className="tstatus">{trace.root.status}</span>}
            <span className="meta">{kinds.get(trace.root.type)?.label ?? trace.root.type}</span>
          </div>
          {trace.truncated && <p className="notice" role="status">2,000개까지만 표시했습니다.</p>}
          {side('위로', 'up', trace.upstream)}
          {side('아래로', 'down', trace.downstream)}
        </>
      )}
    </section>
  )
}

interface GroupsProps {
  nodes: TraceNode[]
  dir: 'up' | 'down'
  meta: Meta
  origin: (r: ItemRef) => string
  flash: string | null
  onReroot: (id: number) => void
  onOpen: (item: ItemRef) => void
  onSeen: (dir: string, id: number) => void
}

/** One level: its nodes by item type, in the order the server sent them (type, then code). */
function Groups(p: GroupsProps) {
  const groups = new Map<string, TraceNode[]>()
  for (const n of p.nodes) {
    const g = groups.get(n.item.type)
    if (g) g.push(n)
    else groups.set(n.item.type, [n])
  }
  return (
    <ul className="tgroups">
      {[...groups].map(([type, nodes]) => (
        <li key={type} className="tgroup">
          <span className="tglabel">{p.meta.itemTypes.find((t) => t.code === type)?.label ?? type}<span className="count">{nodes.length}</span></span>
          <ul className="tnodes">
            {nodes.map((n, i) => (
              <Node key={`${n.item.id}:${n.via}:${i}`} n={n} dir={p.dir} meta={p.meta} origin={p.origin} flash={p.flash} onReroot={p.onReroot}
                onOpen={p.onOpen} onSeen={p.onSeen} />
            ))}
          </ul>
        </li>
      ))}
    </ul>
  )
}

/** The 연결 메모 of a link: what its 산출물 must change; empty when none. */
export function noteText(attrs: Record<string, unknown> | undefined): string {
  const n = attrs?.note
  return typeof n === 'string' ? n : ''
}

export function attrText(attrs: Record<string, unknown>): string {
  const parts = [attrs.crud, attrs.cardinality, attrs.label].filter((v) => typeof v === 'string' && v !== '')
  return parts.length ? ` · ${parts.join(' ')}` : ''
}

function Node({ n, dir, meta, origin, flash, onReroot, onOpen, onSeen }: Omit<GroupsProps, 'nodes'> & { n: TraceNode }) {
  const lt = meta.linkTypes.find((t) => t.code === n.via)
  const label = (dir === 'down' || lt?.lateral ? lt?.forwardLabel : lt?.reverseLabel) ?? n.via
  const cls = ['tnode']
  if (n.seen) cls.push('seen')
  else if (flash === `${dir}:${n.item.id}`) cls.push('flash')
  return (
    <li className={cls.join(' ')} data-id={n.item.id}>
      <div className="trow">
        <span className="tvia">{label}{attrText(n.attrs)}</span>
        {noteText(n.attrs) && <span className="linknote" title="연결 메모">{noteText(n.attrs)}</span>}
        <button type="button" className="tgo" title="이 항목에서 연결 보기" onClick={() => onReroot(n.item.id)}>
          <span className="tcode">{n.item.code}</span>{n.item.name ? <> <span className="tname">{n.item.name}</span></> : null}
        </button>
        <OriginPill label={origin(n.item)} />
        {n.item.status && <span className="tstatus">{n.item.status}</span>}
        {n.seen && <button type="button" className="tseen" onClick={() => onSeen(dir, n.item.id)} title="처음 표시된 곳으로">이미 표시됨</button>}
        <div className="grow" />
        <button type="button" className="btn ghost sm" aria-label={`${n.item.code} 열기`} onClick={() => onOpen(n.item)}>열기</button>
      </div>
      {n.children.length > 0 && (
        <Groups nodes={n.children} dir={dir} meta={meta} origin={origin} flash={flash} onReroot={onReroot} onOpen={onOpen} onSeen={onSeen} />
      )}
    </li>
  )
}

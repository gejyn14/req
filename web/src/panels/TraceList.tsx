import { useState } from 'react'
import type { ItemRef, Trace, TraceNode } from '../api/types'
import { toTsv } from '../grid/tsv'
import type { Meta } from '../meta'
import { platform } from '../platform'

interface Row {
  item: ItemRef
  up: boolean
  down: boolean
}

interface Group {
  type: string
  label: string
  rows: Row[]
}

/** Every item of the trace but its root, once, grouped by type in the order the tree first shows each (위로, then 아래로). */
export function traceGroups(trace: Trace, meta: Meta): Group[] {
  const rows = new Map<number, Row>()
  const walk = (nodes: TraceNode[], up: boolean) => {
    for (const n of nodes) {
      if (n.item.id !== trace.root.id) {
        const r = rows.get(n.item.id) ?? { item: n.item, up: false, down: false }
        if (up) r.up = true
        else r.down = true
        rows.set(n.item.id, r)
      }
      walk(n.children, up)
    }
  }
  walk(trace.upstream, true)
  walk(trace.downstream, false)
  const groups = new Map<string, Group>()
  for (const r of rows.values()) {
    const g = groups.get(r.item.type) ?? { type: r.item.type, label: meta.itemTypes.find((t) => t.code === r.item.type)?.label ?? r.item.type, rows: [] }
    g.rows.push(r)
    groups.set(r.item.type, g)
  }
  return [...groups.values()]
}

const way = (r: Row) => [r.up && '위', r.down && '아래'].filter(Boolean).join(', ')

/**
 * 연결 보기 as one list (F31): what the root reaches, each item once, by type with its count; 복사 puts it on the
 * clipboard as a table that pastes into Excel as rows.
 */
export function TraceList({ trace, meta, onOpen }: { trace: Trace; meta: Meta; onOpen: (item: ItemRef) => void }) {
  const groups = traceGroups(trace, meta)
  const count = groups.reduce((n, g) => n + g.rows.length, 0)
  const [copied, setCopied] = useState<string | null>(null)
  const copy = async () => {
    const rows = groups.flatMap((g) => g.rows.map((r) => [g.label, r.item.code, r.item.name ?? '', r.item.status ?? '', way(r)]))
    try {
      await platform.writeClipboardText(toTsv([['유형', '코드', '이름', '상태', '방향'], ...rows]))
      setCopied(`${count.toLocaleString()}건을 복사했습니다. 엑셀에 붙여 넣으세요.`)
    } catch {
      setCopied('복사하지 못했습니다. 브라우저가 클립보드를 막았습니다.')
    }
  }
  return (
    <section className="tracelist" aria-label="연결 목록">
      <div className="tracelistbar">
        <span className="meta">{count.toLocaleString()}건</span>
        <button type="button" className="btn sm" disabled={count === 0} onClick={() => void copy()}>복사</button>
        {copied && <span className="meta" role="status">{copied}</span>}
      </div>
      {count === 0 && <p className="meta">연결된 항목이 없습니다</p>}
      {groups.map((g) => (
        <section key={g.type} aria-label={g.label}>
          <h4>{g.label} {g.rows.length.toLocaleString()}건</h4>
          <table className="tracetable" aria-label={g.label}>
            <tbody>
              {g.rows.map((r) => (
                <tr key={r.item.id}>
                  <td><button type="button" className="linkbtn tcode" onClick={() => onOpen(r.item)}>{r.item.code}</button></td>
                  <td className="tname">{r.item.name}</td>
                  <td>{r.item.status}</td>
                  <td className="meta">{way(r)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      ))}
    </section>
  )
}

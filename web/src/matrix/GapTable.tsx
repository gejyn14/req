import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import type { NotApplicable } from '../api/types'
import { seoulText } from '../time'
import { boxState, bizOf, groupGaps, groupIds, lineIds, linesOf, rangeIds, withIds, type BoxState, type Line } from './gapList'
import { keep, recall } from './kept'
import { ItemLinks, useWindow, type Items } from './MatrixTable'

const GAP_ROW = 34

export interface GapTableProps {
  label: string
  ids: number[]
  items: Items
  typeLabel: (type: string) => string
  bizName: (id: number | null) => string
  /** Where the list was left (scroll, chosen rows, open groups) is kept under this key. */
  keptKey: string
  /** The 해당 없음 list: why, who and when for each row. */
  setAside?: ReadonlyMap<number, NotApplicable>
  /**
   * The actions on the chosen items, given them in list order and a way to clear the choice; none: rows are not chosen
   * here.
   */
  actions?: (chosen: number[], clear: () => void) => ReactNode
}

function Box({ state, label, onPick }: { state: BoxState; label: string; onPick: (shift: boolean) => void }) {
  const ref = useRef<HTMLInputElement>(null)
  useEffect(() => {
    if (ref.current) ref.current.indeterminate = state === 'some'
  }, [state])
  return (
    <input ref={ref} type="checkbox" aria-label={label} checked={state === 'all'}
      // Shift+click would also select the page text between the two rows.
      onMouseDown={(e) => e.shiftKey && e.preventDefault()}
      onChange={(e) => onPick((e.nativeEvent as MouseEvent).shiftKey === true)} />
  )
}

/**
 * One gap kind's items; only the rows in view are drawn. A child folds under its parent's row with a count, and the
 * parent's row stands for both (a parent that is not listed itself heads its listed children). With `actions`, rows are
 * chosen with a box each, Shift for a range, or all of the list at once.
 */
export function GapTable({ label, ids, items, typeLabel, bizName, keptKey, setAside, actions }: GapTableProps) {
  const groups = useMemo(() => groupGaps(ids, items), [ids, items])
  const all = useMemo(() => groups.flatMap(groupIds), [groups])
  const [open, setOpenState] = useState<ReadonlySet<number>>(() => new Set(recall(keptKey).open))
  const [selected, setSelectedState] = useState<ReadonlySet<number>>(() => new Set(recall(keptKey).selected))
  const anchor = useRef<number | null>(null)
  const setOpen = (next: Set<number>) => {
    setOpenState(next)
    keep(keptKey, { open: [...next] })
    anchor.current = null
  }
  const setSelected = (next: ReadonlySet<number>) => {
    setSelectedState(next)
    keep(keptKey, { selected: [...next] })
  }
  const lines = useMemo(() => linesOf(groups, open), [groups, open])
  const chosen = useMemo(() => all.filter((id) => selected.has(id)), [all, selected])
  const w = useWindow(lines.length, () => GAP_ROW, keptKey)

  const pick = (i: number, shift: boolean) => {
    const on = boxState(selected, lineIds(lines[i])) !== 'all'
    const range = shift && anchor.current !== null ? rangeIds(lines, anchor.current, i) : lineIds(lines[i])
    setSelected(withIds(selected, range, on))
    anchor.current = i
  }
  const fold = (g: Line['group']) => {
    const next = new Set(open)
    if (next.has(g.id)) next.delete(g.id)
    else next.add(g.id)
    setOpen(next)
  }

  if (ids.length === 0) return <p className="meta">해당하는 항목이 없습니다.</p>
  const choosing = actions !== undefined
  const allState = boxState(selected, all)
  return (
    <>
      {choosing && (
        <div className="gapbar" role="toolbar" aria-label="고른 항목">
          <label className="gapall">
            <Box state={allState} label="전체 선택" onPick={() => setSelected(withIds(selected, all, allState !== 'all'))} />
            전체 {all.length.toLocaleString('ko-KR')}건
          </label>
          <span className="meta" aria-live="polite">{chosen.length.toLocaleString('ko-KR')}건 선택</span>
          {actions(chosen, () => setSelected(new Set()))}
        </div>
      )}
      <div ref={w.box} className="matrixbox">
        <table className="tbl gaps" aria-label={label} aria-rowcount={lines.length + 1}>
          <thead>
            <tr>
              {choosing && <th className="gbox"><span className="sr">고르기</span></th>}
              <th>유형</th><th>코드</th><th>이름</th><th>업무</th><th>상태</th>
              {setAside && <><th>해당 없음 사유</th><th>처리한 사람</th><th>처리 일시</th></>}
            </tr>
          </thead>
          <tbody>
            {w.top > 0 && <tr className="spacer" aria-hidden style={{ height: w.top }} />}
            {w.drawn.map(({ index }) => {
              const line = lines[index]
              const id = line.child ?? line.group.id
              const it = items[id]
              const head = line.child === null && !line.group.listed
              const n = line.group.children.length
              const why = setAside?.get(id)
              const code = it ? (line.child === null ? it.code : `${items[line.group.id]?.code ?? ''} › ${it.code}`) : String(id)
              return (
                <tr key={line.child === null ? `g${id}` : `c${id}`} style={{ height: GAP_ROW }} aria-rowindex={index + 2}
                  className={line.child !== null ? 'gchild' : head ? 'ghead' : undefined}>
                  {choosing && (
                    <td className="gbox">
                      <Box state={boxState(selected, lineIds(line))} label={`${code} 고르기`} onPick={(shift) => pick(index, shift)} />
                    </td>
                  )}
                  <td className="nowrap">{it && typeLabel(it.type)}</td>
                  <td className="nowrap">
                    {it && <ItemLinks item={it} items={items} />}
                    {head && <span className="meta" title="이 항목은 누락이 아닙니다. 아래 항목만 누락입니다."> (아래만)</span>}
                    {line.child === null && n > 0 && (
                      <button type="button" className="btn ghost sm gfold" aria-expanded={open.has(id)}
                        aria-label={`${it?.code ?? id} 아래 ${n}건 ${open.has(id) ? '접기' : '펴기'}`} onClick={() => fold(line.group)}>
                        {open.has(id) ? '▾' : '▸'} {typeLabel(items[line.group.children[0]]?.type ?? '')} {n.toLocaleString('ko-KR')}
                      </button>
                    )}
                  </td>
                  <td className="mname" title={it?.name}>{it?.name}</td>
                  <td className="nowrap">{it && bizName(bizOf(id, items))}</td>
                  <td className="nowrap">{it?.status}</td>
                  {setAside && (
                    <>
                      <td className="mname" title={why?.reason}>{why?.reason}</td>
                      <td className="nowrap">{why?.by}</td>
                      <td className="nowrap">{why && seoulText(why.at)}</td>
                    </>
                  )}
                </tr>
              )
            })}
            {w.bottom > 0 && <tr className="spacer" aria-hidden style={{ height: w.bottom }} />}
          </tbody>
        </table>
      </div>
    </>
  )
}

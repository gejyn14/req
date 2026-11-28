import { GitCompare } from 'lucide-react'
import { useEffect, useMemo, useRef, useState } from 'react'
import { api, ApiError } from '../api/http'
import type { ItemDto } from '../api/types'
import { withChanges, type CellContext } from '../grid/cells'
import type { ColumnDef } from '../grid/columns'
import { applyView, type ViewState } from '../grid/viewModel'
import type { ListRights } from '../permissions'
import { ErrorNote } from '../ui/State'
import { baselineChangesPath, baselineOption, baselinesPath, type BaselineView, type ChangeMark, type ListChanges } from './api'
import { CHANGE_COLUMNS, CHANGED_ONLY, changeIndex, compareRights, withChangeColumns } from './changes'
import './baseline.css'

/** How soon a live list compared with a baseline asks again once its rows change: at most this often while edits go on. */
export const REFRESH_MS = 5000

const NONE: ItemDto[] = []

export interface ListCompare {
  on: boolean
  start: () => void
  stop: () => void
  /** The other point: a baseline's id, or null for now; undefined while off or while the baselines load. */
  against: number | null | undefined
  pick: (against: number | null) => void
  /** The project's baselines, newest first, once the compare was first turned on. */
  baselines: BaselineView[] | null
  /** The changes against `against`; null while they load or when off. */
  changes: ListChanges | null
  error: string
  changedOnly: boolean
  setChangedOnly: (on: boolean) => void
}

/**
 * 무엇이 바뀌었나 for one list at `at` (a baseline, or null for the live list): off until turned on, then against the
 * newest baseline (the live list) or now (a baseline's), until another point is picked. The baselines are read only
 * once it is on. A live list asks again {@link REFRESH_MS} after its rows change, so the marks follow the edits.
 */
export function useListCompare(projectId: number | undefined, type: string | undefined, at: number | null, items: readonly ItemDto[] | null): ListCompare {
  const [on, setOn] = useState(false)
  const [picked, setPicked] = useState<number | null | undefined>(undefined)
  const [baselines, setBaselines] = useState<BaselineView[] | null>(null)
  const [changes, setChanges] = useState<{ key: string; value: ListChanges } | null>(null)
  const [error, setError] = useState('')
  const [changedOnly, setChangedOnly] = useState(false)
  const [tick, setTick] = useState(0)
  const itemsNow = useRef(items)
  itemsNow.current = items
  const comparedItems = useRef<readonly ItemDto[] | null>(null)
  const refresh = useRef<ReturnType<typeof setTimeout> | null>(null)
  const against = !on ? undefined : picked !== undefined ? picked : at !== null ? null : baselines?.[0]?.id

  useEffect(() => {
    if (!on || baselines !== null || projectId === undefined) return
    let live = true
    api.get<BaselineView[]>(baselinesPath(projectId)).then((l) => live && setBaselines(l), (e) => live && setError(errorText(e)))
    return () => {
      live = false
    }
  }, [on, baselines, projectId])

  const key = projectId === undefined || type === undefined || against === undefined ? null : `${type}:${at}:${against}`
  useEffect(() => {
    if (key === null || projectId === undefined || type === undefined || against === undefined) return
    let live = true
    setError('')
    comparedItems.current = itemsNow.current
    api.get<ListChanges>(baselineChangesPath(projectId, type, at, against)).then(
      (value) => live && setChanges({ key, value }),
      (e) => live && setError(errorText(e)),
    )
    return () => {
      live = false
    }
  }, [key, projectId, type, at, against, tick])

  useEffect(() => {
    if (at !== null || !on || items === null || items === comparedItems.current || refresh.current) return
    refresh.current = setTimeout(() => {
      refresh.current = null
      setTick((n) => n + 1)
    }, REFRESH_MS)
  }, [at, on, items])
  useEffect(() => () => {
    if (refresh.current) clearTimeout(refresh.current)
  }, [])

  return {
    on, against, baselines, error, changedOnly, setChangedOnly,
    changes: changes && changes.key === key ? changes.value : null,
    start: () => setOn(true),
    stop: () => {
      setOn(false)
      setPicked(undefined)
      setChangedOnly(false)
      setError('')
    },
    pick: setPicked,
  }
}

const errorText = (e: unknown) => (e instanceof ApiError ? e.message : '비교하지 못했습니다. 잠시 뒤 다시 해 보세요.')

/** A list's grid inputs as compared: the change columns and marks, the rows only the other point has, and 바뀐 행만. */
export function useCompared(compare: ListCompare, o: {
  columns: ColumnDef[] | null
  view: ViewState
  items: ItemDto[] | null
  cells: CellContext | null
  rights: ListRights | undefined
  /** The label of the list's child rows (컬럼), which 바뀐 곳 counts; null for a type without. */
  childLabel: string | null
}) {
  const { changes, changedOnly } = compare
  const { columns, view, items, cells, rights, childLabel } = o
  const index = useMemo(() => (changes && columns ? changeIndex(changes, columns, childLabel) : null), [changes, columns, childLabel])
  const others = index && changes ? changes.others : NONE
  const rows = useMemo(() => (items && others.length ? [...items, ...others] : items), [items, others])
  const ctx = useMemo(() => (cells ? withChanges(cells, index) : null), [cells, index])
  const listColumns = useMemo(() => (columns && index ? [...columns, ...CHANGE_COLUMNS] : columns), [columns, index])
  // Kept while only the changes are read again, so the list's pins (pins.ts) last until 바뀐 행만 or the view changes.
  const filtering = !!index && changedOnly
  const listView = useMemo(() => (filtering ? { ...view, filters: [...view.filters, CHANGED_ONLY] } : view), [filtering, view])
  const shown = useMemo(() => {
    if (!columns) return null
    const s = applyView(columns, view)
    return index ? withChangeColumns(s) : s
  }, [columns, view, index])
  const listRights = useMemo(() => (rights && index ? compareRights(rights, others) : rights), [rights, index, others])
  return { index, rows, ctx, listColumns, listView, shown, rights: listRights }
}


/** The list toolbar's 기준선 비교: turns the compare on, and off again. */
export function CompareToggle({ compare }: { compare: ListCompare }) {
  return (
    <button type="button" className="btn" aria-pressed={compare.on} title="기준선과 비교해 추가, 삭제, 변경된 행을 표시합니다"
      onClick={compare.on ? compare.stop : compare.start}><GitCompare />기준선 비교</button>
  )
}

/**
 * The bar under a compared list's toolbar: the point to compare with, how many rows are marked, and 바뀐 행만. `at`: the
 * baseline the list is opened at (its options are 현재 and the other baselines), or null for the live list.
 */
export function CompareBar({ compare, at }: { compare: ListCompare; at: number | null }) {
  const { on, against, baselines, changes, error } = compare
  if (!on) return null
  const choices = (baselines ?? []).filter((b) => b.id !== at)
  const counts = changes ? count(changes) : null
  const none = at === null && baselines !== null && baselines.length === 0
  return (
    <div className="lcompare" role="group" aria-label="기준선 비교">
      <span className="lcompare-title">기준선 비교</span>
      {none ? <span className="meta">아직 기준선이 없습니다.</span> : (
        <select className="inp" aria-label="비교할 시점" value={against === undefined ? '' : against === null ? 'now' : String(against)}
          onChange={(e) => compare.pick(e.target.value === 'now' ? null : Number(e.target.value))}>
          {against === undefined && <option value="">불러오는 중…</option>}
          {at !== null && <option value="now">현재</option>}
          {choices.map((b) => <option key={b.id} value={b.id}>{baselineOption(b)}</option>)}
        </select>
      )}
      {counts && (
        <span className="meta" aria-label="비교 결과">
          변경 {counts.CHANGED.toLocaleString('ko-KR')} · 추가 {counts.ADDED.toLocaleString('ko-KR')} · 삭제 {counts.REMOVED.toLocaleString('ko-KR')}
          {counts.OUTSIDE > 0 && ` · 기준선 밖 ${counts.OUTSIDE.toLocaleString('ko-KR')}`}
        </span>
      )}
      {!counts && !error && !none && <span className="meta">비교하는 중…</span>}
      <button type="button" className="btn" aria-pressed={compare.changedOnly} disabled={!changes}
        onClick={() => compare.setChangedOnly(!compare.changedOnly)}>바뀐 행만</button>
      {error && <ErrorNote inline>{error}</ErrorNote>}
    </div>
  )
}

function count(c: ListChanges): Record<ChangeMark, number> {
  const out = { ADDED: 0, REMOVED: 0, CHANGED: 0, OUTSIDE: 0 }
  for (const r of c.rows) out[r.mark]++
  return out
}

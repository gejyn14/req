import { useEffect, useState, type ReactNode } from 'react'
import { Link } from 'react-router'
import { ApiError } from '../api/http'
import type { ItemDto, SessionUser } from '../api/types'
import { OriginPill } from '../panels/TraceTree'
import { canEditCell } from '../permissions'
import { ErrorNote, Loading } from '../ui/State'
import { ownerApi, type Belong, type SpecRow } from './api'
import { NO_OWNER, OwnerPick } from './OwnerPick'

/** The status a 명세 the 현업 accepted is at. */
export const CONFIRMED = '확인완료'

/**
 * One requirement's 소속 as the server tells it, read again whenever what decides it changes: its 소속, 화면 요소 or
 * origin, and `again` (its REFINES links, which make a 현행 one 변경). Null while loading or for another type.
 */
export function useBelong(projectId: number, item: ItemDto | undefined, enabled: boolean, again: string): Belong | null {
  const [belong, setBelong] = useState<Belong | null>(null)
  const id = item?.id
  const owner = item?.ownerItemId ?? null
  const part = item?.ownerPartId ?? null
  const seq = item?.ownerSeq ?? null
  const origin = item?.origin
  useEffect(() => {
    if (!enabled || id === undefined) return
    let live = true
    ownerApi.belong(projectId, id).then((b) => live && setBelong(b), () => live && setBelong(null))
    return () => {
      live = false
    }
  }, [projectId, id, owner, part, seq, origin, enabled, again])
  return enabled ? belong : null
}

/**
 * B's 소속 row of a 요청 or 명세: the 화면 or 업무 규칙 it is written under (or 없음 (업무)), the component of a 화면 it
 * is pinned to, and a 명세's 구분 (현행 or 신규 chosen, 변경 computed). Each change is one cell of the batch.
 */
export function BelongRow({ projectId, item, belong, me, onEdit }: {
  projectId: number
  item: ItemDto
  belong: Belong | null
  me: SessionUser | null
  onEdit: (field: string, value: unknown) => void
}) {
  const owner = belong?.owner ?? null
  const may = (field: string) => !!me && canEditCell(me, item, field)
  return (
    <div className="belong" aria-label="소속">
      <span className="ilabel">소속</span>
      {belong === null && item.ownerItemId ? <Loading /> : (
        <OwnerPick projectId={projectId} value={owner} disabled={!may('ownerItem')} onChange={(o) => onEdit('ownerItem', o?.id ?? null)} />
      )}
      {owner?.type === 'SCREEN' && (
        <label className="bfield">
          <span className="ilabel">화면 요소</span>
          <select className="sel" value={item.ownerPartId ?? ''} disabled={!may('ownerPart')}
            onChange={(e) => onEdit('ownerPart', e.target.value === '' ? null : Number(e.target.value))}>
            <option value="">화면 전체</option>
            {belong?.parts.map((p) => <option key={p.id} value={p.id}>{p.name || p.code}</option>)}
          </select>
        </label>
      )}
      {item.type === 'BA_REQ' && (
        <label className="bfield">
          <span className="ilabel">구분</span>
          <select className="sel" value={item.origin === 'NEW' ? 'NEW' : 'CURRENT'} disabled={!may('origin')}
            title="변경은 고르지 않습니다. 요청이 연결된 현행 명세가 변경입니다."
            onChange={(e) => onEdit('origin', e.target.value)}>
            <option value="CURRENT">현행</option>
            <option value="NEW">신규</option>
          </select>
        </label>
      )}
    </div>
  )
}

/** The 소속 a 명세 is grouped by: its owner's name, or 업무 when it has none. */
export function groupName(s: SpecRow): string {
  return s.ownerCode ? s.ownerName || s.ownerCode : '업무'
}

/**
 * 나눈 명세 of a 요청: the 명세 it was split into (REFINES), grouped by their 소속, each with its alias or code, name and
 * status, and how many are 확인완료. Read again when its links change (`again`).
 */
export function SplitSpecs({ projectId, requestId, again }: { projectId: number; requestId: number; again: string }) {
  const [specs, setSpecs] = useState<SpecRow[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  useEffect(() => {
    let live = true
    ownerApi.split(projectId, requestId).then((r) => {
      if (!live) return
      setSpecs(r.specs)
      setError(null)
    }, (e) => live && setError(e instanceof ApiError ? e.message : '나눈 명세를 불러오지 못했습니다.'))
    return () => {
      live = false
    }
  }, [projectId, requestId, again])
  if (error) return <ErrorNote className="split">{error}</ErrorNote>
  if (specs === null) return null
  const groups = new Map<string, SpecRow[]>()
  for (const s of specs) groups.set(groupName(s), [...(groups.get(groupName(s)) ?? []), s])
  const confirmed = specs.filter((s) => s.status === CONFIRMED).length
  return (
    <section className="split" aria-label="나눈 명세">
      <header>
        <h4>나눈 명세 <span className="hcount">{specs.length}</span></h4>
        {specs.length > 0 && <span className="meta">{CONFIRMED} {confirmed} / {specs.length}</span>}
      </header>
      {specs.length === 0 ? <p className="meta">아직 나눈 명세가 없습니다. 연결 탭의 명세 만들기로 나눕니다.</p> : [...groups].map(([name, rows]) => (
        <div key={name} className="splitgroup">
          <h5>{name}</h5>
          <ul className="srows">
            {rows.map((s) => <SpecLine key={s.id} s={s} />)}
          </ul>
        </div>
      ))}
    </section>
  )
}

/** One 명세: its alias (else its code), name, 구분 and status; it opens the 명세. */
export function SpecLine({ s, owner, pin, lit }: { s: SpecRow; owner?: boolean; pin?: ReactNode; lit?: boolean }) {
  return (
    <li className={lit ? 'pinlit' : undefined} data-item={s.id}>
      {pin}
      <Link to={`/items/${s.id}`} className="srow">
        <span className="tcode">{s.alias ?? s.code}</span>
        {s.alias && <span className="meta">{s.code}</span>}
        <span className="sname">{s.name}</span>
      </Link>
      {s.kind && <OriginPill label={s.kind} />}
      {s.status && <span className="tstatus">{s.status}</span>}
      {owner && <span className="meta">{s.ownerCode ? `${s.ownerCode} ${s.ownerName ?? ''}` : NO_OWNER}</span>}
    </li>
  )
}

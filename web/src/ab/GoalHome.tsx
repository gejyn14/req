import { useCallback, useEffect, useMemo, useState } from 'react'
import { Link } from 'react-router'
import { api, ApiError } from '../api/http'
import type { BatchResult } from '../api/types'
import { attachmentApi, fileUrl } from '../attachments/api'
import type { AttachmentView } from '../attachments/types'
import { useAuth } from '../auth/AuthContext'
import { useBiz } from '../biz/BizContext'
import { pathLabel } from '../biz/tree'
import { deckApi, slideUrl, type DeckSummary } from '../deck/api'
import { loadMeta, type Meta } from '../meta'
import { canCreate } from '../permissions'
import { ErrorNote, Loading } from '../ui/State'
import { ownerApi, type GoalPageData, type SpecRow } from './api'
import { typeLabel } from './variant'

const errorText = (e: unknown) => (e instanceof ApiError ? e.message : '요청을 처리하지 못했습니다. 잠시 뒤 다시 해 보세요.')

const STATUSES = ['작성중', '확인요청', '보완요청', '확인완료'] as const

/**
 * B's page of an RFP 요구사항: the home of its work. How far its 명세 are confirmed, what waits on the reader, its 기획서
 * and 참고자료, its 명세 with each one's 업무, 대상 and the 요청 behind it, then the 업무 규칙 they reach, its 요청 and IT 요건,
 * and the 산출물 its 명세 reach by type. 상세 정보 opens the item's usual detail.
 */
export function GoalHome({ projectId, goalId }: { projectId: number; goalId: number }) {
  const { user } = useAuth()
  const { bizList } = useBiz()
  const [data, setData] = useState<GoalPageData | null>(null)
  const [decks, setDecks] = useState<DeckSummary[] | null>(null)
  const [files, setFiles] = useState<AttachmentView[] | null>(null)
  const [meta, setMeta] = useState<Meta | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [biz, setBiz] = useState<number | null>(null)
  const [status, setStatus] = useState<string | null>(null)

  const load = useCallback(() => {
    ownerApi.goal(projectId, goalId).then((d) => {
      setData(d)
      setError(null)
    }, (e) => setError(errorText(e)))
    deckApi.list(projectId, goalId).then(setDecks, () => setDecks([]))
    attachmentApi.forItem(goalId).then(setFiles, () => setFiles([]))
  }, [projectId, goalId])
  useEffect(load, [load])
  useEffect(() => {
    loadMeta().then(setMeta, () => setMeta(null))
  }, [])
  useEffect(() => {
    const onShow = () => document.visibilityState === 'visible' && load()
    document.addEventListener('visibilitychange', onShow)
    return () => document.removeEventListener('visibilitychange', onShow)
  }, [load])

  const specBiz = useMemo(() => [...new Set((data?.specs ?? []).map((s) => s.bizId).filter((b): b is number => b != null))], [data])
  if (error && !data) return <ErrorNote className="page">{error}</ErrorNote>
  if (!data) return <Loading className="page" />
  const { goal, specs, todo } = data
  const count = (s: string) => specs.filter((x) => x.status === s).length
  const confirmed = count('확인완료')
  const shown = specs.filter((s) => (biz === null || s.bizId === biz) && (status === null || s.status === status))
  const label = (type: string) => {
    const t = meta?.itemTypes.find((x) => x.code === type)
    return t ? typeLabel(t.code, t.label) : type
  }
  const addTo = user ? bizList.filter((b) => b.active && canCreate(user, 'BA_REQ', b.id)) : []

  return (
    <div className="page goalpage">
      <header className="ohead">
        <h2><span className="tcode">{goal.code}</span> {goal.name}</h2>
        <span className="meta">RFP 요구사항</span>
        {goal.status && <span className="tstatus">{goal.status}</span>}
        {goal.owners.length > 0 && <span className="meta">담당 {goal.owners.join(', ')}</span>}
        <div className="grow" />
        <Link className="btn ghost sm" to={`/items/${goal.id}?view=detail`} title="정보, 문서, 연결, 댓글, 이력">상세 정보</Link>
      </header>
      {error && <ErrorNote>{error}</ErrorNote>}

      <section className="osec gstrip" aria-label="진행">
        <p>
          <strong>명세 {specs.length}</strong>
          <span className="meta"> 확인 {confirmed} · 확인요청 {count('확인요청')} · 보완요청 {count('보완요청')} · 작성 중 {count('작성중')}</span>
          <span className="gsep" />
          <span>요청 {data.requests.length}</span>
          <span>IT 요건 {data.its.length}</span>
          <span>기획서 {decks?.length ?? 0}</span>
        </p>
        <div className="gbar" role="img" aria-label={`확인 ${pct(confirmed, specs.length)}%`}>
          <span style={{ width: `${pct(confirmed, specs.length)}%` }} />
        </div>
        <span className="meta">확인 {pct(confirmed, specs.length)}%</span>
      </section>

      <div className="gtwo">
        <section className="osec" aria-label="내 할 일">
          <header className="osechead"><h3>내 할 일</h3></header>
          <ul className="gtodo">
            <li><span>확인요청 받은 명세</span><strong>{todo.toConfirm}</strong></li>
            <li><span>보완요청된 명세</span><strong>{todo.toRevise}</strong></li>
            <li><span>답이 없는 댓글</span><strong>{todo.openThreads}</strong></li>
          </ul>
        </section>
        <section className="osec" aria-label="자료">
          <header className="osechead">
            <h3>자료</h3>
            <div className="grow" />
            <Link className="btn ghost sm" to={`/decks?goal=${goal.id}`}>기획서 올리기</Link>
          </header>
          {decks === null ? <Loading /> : decks.length === 0 ? <p className="meta">이 RFP 요구사항에 둔 기획서가 없습니다. 기획서 화면에서 올릴 때 고릅니다.</p> : (
            <ul className="gdecks">
              {decks.map((d) => (
                <li key={d.id}>
                  <Link to={`/decks/${d.id}`}>
                    {d.kind === 'XLSX' ? <span className="gthumb gxls">엑셀</span>
                      : <span className="gthumb">{d.drawn > 0 && <img src={slideUrl(d.id, d.version, 1, 'thumb')} alt="" loading="lazy" />}</span>}
                    <span className="gdname">{d.title}</span>
                    <span className="meta">{d.version}판 · {d.kind === 'XLSX' ? `시트 ${d.slides}개` : `${d.slides}장`}</span>
                  </Link>
                </li>
              ))}
            </ul>
          )}
          <p className="gfiles">
            <span className="ilabel">참고자료</span>
            {(files ?? []).slice(0, 6).map((f) => <a key={f.id} href={fileUrl(f.id)}>{f.fileName}</a>)}
            {files !== null && files.length === 0 && <span className="meta">없음</span>}
            {files !== null && files.length > 6 && <span className="meta">외 {files.length - 6}개</span>}
            <Link className="btn ghost sm" to={`/items/${goal.id}?view=detail&tab=attachments`}>올리기</Link>
          </p>
        </section>
      </div>

      <section className="osec" aria-label="명세">
        <header className="osechead">
          <h3>명세 <span className="hcount">{shown.length}</span></h3>
          <div className="grow" />
          <select className="sel" aria-label="업무" value={biz ?? ''} onChange={(e) => setBiz(e.target.value === '' ? null : Number(e.target.value))}>
            <option value="">업무 전체</option>
            {specBiz.map((b) => <option key={b} value={b}>{pathLabel(bizList, b)}</option>)}
          </select>
          <select className="sel" aria-label="상태" value={status ?? ''} onChange={(e) => setStatus(e.target.value === '' ? null : e.target.value)}>
            <option value="">상태 전체</option>
            {STATUSES.map((s) => <option key={s} value={s}>{s}</option>)}
          </select>
        </header>
        {addTo.length > 0 && <AddSpec projectId={projectId} goalId={goal.id} bizzes={addTo.map((b) => ({ id: b.id, label: pathLabel(bizList, b.id) }))} onAdded={load} />}
        {shown.length === 0 ? <p className="meta">{specs.length === 0 ? '아직 명세가 없습니다.' : '조건에 맞는 명세가 없습니다.'}</p> : (
          <div className="gtablewrap">
            <table className="gspecs">
              <thead>
                <tr><th>코드</th><th>이름</th><th>업무</th><th>대상</th><th>근거</th><th>구분</th><th>상태</th></tr>
              </thead>
              <tbody>
                {shown.map((s) => <SpecTr key={s.id} s={s} grounds={data.grounds[s.id] ?? []} bizLabel={s.bizId == null ? '' : pathLabel(bizList, s.bizId)} />)}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <div className="gthree">
        <section className="osec" aria-label="업무 규칙">
          <header className="osechead"><h3>업무 규칙 <span className="hcount">{data.rules.length}</span></h3></header>
          {data.rules.length === 0 ? <p className="meta">명세가 닿는 업무 규칙이 없습니다.</p> : (
            <ul className="srows">
              {data.rules.map((r) => (
                <li key={r.id}><Link to={`/items/${r.id}`} className="srow"><span className="sname">{r.name || r.code}</span></Link><span className="meta">{r.kind}</span></li>
              ))}
            </ul>
          )}
        </section>
        <section className="osec" aria-label="요청과 IT 요건">
          <header className="osechead"><h3>요청 <span className="hcount">{data.requests.length}</span></h3></header>
          <Rows rows={data.requests} empty="들어온 요청이 없습니다." />
          <header className="osechead"><h3>IT 요건 <span className="hcount">{data.its.length}</span></h3></header>
          <Rows rows={data.its} empty="IT 요건이 없습니다." />
        </section>
        <section className="osec" aria-label="영향">
          <header className="osechead"><h3>영향</h3></header>
          {data.impact.length === 0 ? <p className="meta">명세에 연결된 산출물이 없습니다.</p> : (
            <ul className="gtodo">
              {data.impact.map((c) => <li key={c.type}><span>{label(c.type)}</span><strong>{c.count}</strong></li>)}
            </ul>
          )}
        </section>
      </div>
    </div>
  )
}

const pct = (n: number, of: number) => (of === 0 ? 0 : Math.round((n * 100) / of))

function SpecTr({ s, grounds, bizLabel }: { s: SpecRow; grounds: { id: number; code: string }[]; bizLabel: string }) {
  return (
    <tr>
      <td><Link to={`/items/${s.id}`} className="tcode">{s.code}</Link></td>
      <td><Link to={`/items/${s.id}`}>{s.name || '(이름 없음)'}</Link></td>
      <td className="meta">{bizLabel}</td>
      <td>{s.ownerItemId != null ? <Link to={`/items/${s.ownerItemId}`}>{s.ownerType === 'SCREEN' ? '화면' : '규칙'} {s.ownerName || s.ownerCode}</Link> : <span className="meta">업무</span>}</td>
      <td>{grounds.length === 0 ? <span className="meta">없음</span> : grounds.map((g) => <Link key={g.id} to={`/items/${g.id}`} className="gref">요청 {g.code}</Link>)}</td>
      <td className="meta">{s.kind}</td>
      <td><span className="tstatus">{s.status}</span></td>
    </tr>
  )
}

function Rows({ rows, empty }: { rows: GoalPageData['requests']; empty: string }) {
  if (rows.length === 0) return <p className="meta">{empty}</p>
  return (
    <ul className="srows">
      {rows.map((r) => (
        <li key={r.id}>
          <Link to={`/items/${r.id}`} className="srow"><span className="tcode">{r.code}</span><span className="sname">{r.name}</span></Link>
          {r.status && <span className="tstatus">{r.status}</span>}
        </li>
      ))}
    </ul>
  )
}

/** 명세 추가: a 명세 in the 업무 picked, hung from this RFP 요구사항. */
function AddSpec({ projectId, goalId, bizzes, onAdded }: {
  projectId: number
  goalId: number
  bizzes: { id: number; label: string }[]
  onAdded: () => void
}) {
  const [name, setName] = useState('')
  const [biz, setBiz] = useState(bizzes[0].id)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const add = async () => {
    const n = name.trim()
    if (!n || busy) return
    setBusy(true)
    setError(null)
    try {
      const r = await api.post<BatchResult>(`/api/projects/${projectId}/batch`, { creates: [{ type: 'BA_REQ', values: { name: n, biz } }] })
      const id = r.createdIds[0]
      if (id == null) {
        setError(r.rejected[0]?.message ?? '명세를 만들지 못했습니다. 잠시 뒤 다시 해 보세요.')
        return
      }
      await api.post('/api/links', { type: 'GOAL_BA', fromId: goalId, toId: id, attrs: {} })
      setName('')
      onAdded()
    } catch (e) {
      setError(errorText(e))
    } finally {
      setBusy(false)
    }
  }
  return (
    <form className="oadd" onSubmit={(e) => {
      e.preventDefault()
      void add()
    }}>
      {bizzes.length > 1 && (
        <select className="sel" aria-label="명세의 업무" value={biz} onChange={(e) => setBiz(Number(e.target.value))}>
          {bizzes.map((b) => <option key={b.id} value={b.id}>{b.label}</option>)}
        </select>
      )}
      <input className="inp" aria-label="새 명세 이름" placeholder="새 명세 이름" value={name} onChange={(e) => setName(e.target.value)} />
      <button type="submit" className="btn sm" disabled={busy || name.trim() === ''}>{busy ? '추가하는 중…' : '명세 추가'}</button>
      {error && <span className="ierr" role="alert">{error}</span>}
    </form>
  )
}

import { useEffect, useMemo, useState } from 'react'
import { Link, useNavigate, useParams } from 'react-router'
import { ApiError } from '../api/http'
import { useBiz } from '../biz/BizContext'
import { BizTreeList, pickCovers, pickName } from '../biz/BizTree'
import { pathLabel } from '../biz/tree'
import { ErrorNote, Loading } from '../ui/State'
import { ownerApi, type BizHomeData } from './api'

const KINDS = ['전체', '현행', '변경', '신규'] as const
type KindFilter = (typeof KINDS)[number]

const pct = (n: number, of: number) => (of === 0 ? 0 : Math.round((n * 100) / of))

/**
 * 업무 홈 (`/biz`, `/biz/:id`, `/biz/mine`): the 업무 tree on the left, and on the right the 업무 picked with those under it
 * (전체: the whole project). How much of its 원장 is written down (화면 and 업무 규칙 with a 명세, 명세 by 구분), the RFP
 * 요구사항 its 명세 hang from, the changes asked without one, and its 화면 and 업무 규칙, those with no 명세 first.
 */
export function BizHomePage() {
  const { id } = useParams()
  const pick = id === 'mine' ? 'mine' : Number(id) > 0 ? Number(id) : null
  const navigate = useNavigate()
  const { project, bizList, own } = useBiz()
  const projectId = project?.id
  const covers = useMemo(() => pickCovers(bizList, pick, own), [bizList, pick, own])
  const key = covers === null ? 'all' : covers.join(',')
  const [loaded, setLoaded] = useState<{ key: string; data?: BizHomeData; error?: string } | null>(null)

  useEffect(() => {
    if (projectId === undefined || key === '') return
    let live = true
    ownerApi.bizHome(projectId, key === 'all' ? null : key.split(',').map(Number)).then(
      (data) => live && setLoaded({ key, data }),
      (e) => live && setLoaded({ key, error: e instanceof ApiError ? e.message : '업무 홈을 불러오지 못했습니다. 잠시 뒤 다시 해 보세요.' }),
    )
    return () => {
      live = false
    }
  }, [projectId, key])

  const title = typeof pick === 'number' ? pathLabel(bizList, pick) : pickName(bizList, pick)
  const data = loaded?.key === key ? loaded.data : undefined
  return (
    <div className="listwrap">
      <aside className="biztree" aria-label="업무">
        <div className="bthead"><span>업무</span></div>
        <BizTreeList pick={pick} onPick={(p) => navigate(p === null ? '/biz' : `/biz/${p}`)} />
      </aside>
      <section className="page bizhome" aria-labelledby="bizhome-title">
        <header className="ohead">
          <h2 id="bizhome-title">{title}</h2>
          {data && <People people={data.people} />}
        </header>
        {covers !== null && covers.length === 0 ? <p className="meta">맡은 업무가 없습니다. 왼쪽에서 업무를 고르세요.</p>
          : loaded?.key === key && loaded.error ? <ErrorNote>{loaded.error}</ErrorNote>
          : !data ? <Loading /> : <Home data={data} />}
      </section>
    </div>
  )
}

function People({ people }: { people: BizHomeData['people'] }) {
  const ba = people.filter((p) => p.role === 'BA').map((p) => p.name)
  const business = people.filter((p) => p.role === 'BUSINESS').length
  const parts = [ba.length > 0 ? `BA ${ba.length > 2 ? `${ba.slice(0, 2).join(', ')} 외 ${ba.length - 2}` : ba.join(', ')}` : '', business > 0 ? `현업 ${business}명` : '']
  const text = parts.filter(Boolean).join(' · ')
  return text ? <span className="meta">{text}</span> : null
}

function Home({ data }: { data: BizHomeData }) {
  const screens = data.places.filter((p) => p.type === 'SCREEN')
  const rules = data.places.filter((p) => p.type === 'RULE')
  const { current, changed, added } = data.kinds
  return (
    <>
      <section className="osec bdocs" aria-label="문서화">
        <Documented label="화면" places={screens} />
        <Documented label="업무 규칙" places={rules} />
        <p><strong>명세 {current + changed + added}</strong><span className="meta"> 현행 {current} · 변경 {changed} · 신규 {added}</span></p>
      </section>
      <div className="gtwo beven">
        <section className="osec" aria-label="이 업무에 걸친 RFP 요구사항">
          <header className="osechead"><h3>이 업무에 걸친 RFP 요구사항 <span className="hcount">{data.goals.length}</span></h3></header>
          {data.goals.length === 0 ? <p className="meta">이 업무의 명세가 걸린 RFP 요구사항이 없습니다.</p> : (
            <ul className="srows">
              {data.goals.map((g) => (
                <li key={g.id}>
                  <Link to={`/items/${g.id}`} className="srow"><span className="sname">{g.name || g.code}</span></Link>
                  <span className="meta">명세 {g.specs} · 확인 {pct(g.confirmed, g.specs)}%</span>
                </li>
              ))}
            </ul>
          )}
        </section>
        <section className="osec" aria-label="RFP 요구사항 없는 명세">
          <header className="osechead"><h3>RFP 요구사항 없는 명세 <span className="hcount">{data.loose.length}</span></h3></header>
          {data.loose.length === 0 ? <p className="meta">RFP 요구사항 없이 바꾸는 명세가 없습니다.</p> : (
            <ul className="srows">
              {data.loose.map((s) => (
                <li key={s.id}>
                  <Link to={`/items/${s.id}`} className="srow"><span className="tcode">{s.code}</span><span className="sname">{s.name}</span></Link>
                  <span className="meta">{s.kind}</span>
                  <span className="tstatus">{s.status}</span>
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>
      <div className="gtwo beven">
        <Places label="화면" places={screens} />
        <Places label="업무 규칙" places={rules} />
      </div>
    </>
  )
}

function Documented({ label, places }: { label: string; places: BizHomeData['places'] }) {
  const done = places.filter((p) => p.specs > 0).length
  return (
    <div className="bdoc">
      <span><strong>{label} {places.length}</strong><span className="meta"> 명세 있음 {done} ({pct(done, places.length)}%)</span></span>
      <span className="gbar" role="img" aria-label={`${label} 명세 있음 ${pct(done, places.length)}%`}><span style={{ width: `${pct(done, places.length)}%` }} /></span>
    </div>
  )
}

function Places({ label, places }: { label: string; places: BizHomeData['places'] }) {
  const [kind, setKind] = useState<KindFilter>('전체')
  const shown = places.filter((p) => kind === '전체' || p.kind === kind)
    .sort((a, b) => Number(a.specs > 0) - Number(b.specs > 0) || a.code.localeCompare(b.code))
  return (
    <section className="osec" aria-label={label}>
      <header className="osechead">
        <h3>{label} <span className="hcount">{shown.length}</span></h3>
        <div className="grow" />
        <select className="sel" aria-label={`${label} 구분`} value={kind} onChange={(e) => setKind(e.target.value as KindFilter)}>
          {KINDS.map((k) => <option key={k} value={k}>{k}</option>)}
        </select>
      </header>
      {shown.length === 0 ? <p className="meta">{places.length === 0 ? `${label}이 없습니다.` : '조건에 맞는 것이 없습니다.'}</p> : (
        <ul className="srows bplaces">
          {shown.map((p) => (
            <li key={p.id}>
              <Link to={`/items/${p.id}`} className="srow"><span className="sname">{p.name || p.code}</span></Link>
              <span className={p.specs > 0 ? 'meta' : 'bnone'}>{p.specs > 0 ? `명세 ${p.specs}` : '명세 없음'}</span>
              <span className="meta">{p.kind}</span>
            </li>
          ))}
        </ul>
      )}
    </section>
  )
}

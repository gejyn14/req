import { useCallback, useEffect, useState } from 'react'
import { Link } from 'react-router'
import { api, ApiError } from '../api/http'
import type { BatchResult } from '../api/types'
import { useAuth } from '../auth/AuthContext'
import { BizPath } from '../biz/BizTree'
import { WriteButton } from '../compose/WriteButton'
import { ScreenHtml } from '../screen/ScreenHtml'
import { PinBadge, PinBar, PinnedComments, usePins } from '../screen/pins'
import { canCreate, canEdit } from '../permissions'
import { canWrite } from '../compose/draft'
import { ErrorNote, Loading } from '../ui/State'
import { ownerApi, type OwnerPageData, type SpecRow } from './api'
import { SpecLine } from './Belonging'
import { ScreenUses } from './ScreenUses'

const errorText = (e: unknown) => (e instanceof ApiError ? e.message : '요청을 처리하지 못했습니다. 잠시 뒤 다시 해 보세요.')

/** The 구분 filter: every 명세, or those of one 구분. */
const KINDS = ['전체', '현행', '변경', '신규'] as const
type KindFilter = (typeof KINDS)[number]

/**
 * B's page of a 화면 or 업무 규칙: the place its requirements are written. Its components (a 화면's IO 항목; one picked
 * narrows the 명세 to it), its 명세 by number with 명세 추가, the other 명세 that touch it, and the 요청 written under it.
 * 상세 정보 opens the item's usual detail.
 */
export function OwnerPage({ projectId, ownerId }: { projectId: number; ownerId: number }) {
  const { user } = useAuth()
  const [data, setData] = useState<OwnerPageData | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [part, setPart] = useState<number | null>(null)
  const [kind, setKind] = useState<KindFilter>('전체')
  const [aside, setAside] = useState(true)
  const pins = usePins(data?.owner.type === 'SCREEN' ? ownerId : null)
  // A pin opened on the screen brings its row into view.
  useEffect(() => {
    if (pins.selected === null) return
    const pin = pins.pins.find((p) => p.id === pins.selected)
    if (pin?.itemId != null) document.querySelector(`[data-item="${pin.itemId}"]`)?.scrollIntoView?.({ block: 'nearest' })
  }, [pins.selected, pins.pins])

  const load = useCallback(() => {
    ownerApi.page(projectId, ownerId).then((d) => {
      setData(d)
      setError(null)
    }, (e) => setError(errorText(e)))
  }, [projectId, ownerId])
  useEffect(load, [load])
  useEffect(() => {
    const onShow = () => document.visibilityState === 'visible' && load()
    document.addEventListener('visibilitychange', onShow)
    return () => document.removeEventListener('visibilitychange', onShow)
  }, [load])

  if (error && !data) return <ErrorNote className="page">{error}</ErrorNote>
  if (!data) return <Loading className="page" />
  const { owner } = data
  const screen = owner.type === 'SCREEN'
  const here = screen ? '이 화면' : '이 규칙'
  const shows = (s: SpecRow) => kind === '전체' || s.kind === kind
  const specs = data.specs.filter((s) => (part === null || s.partId === part) && shows(s))
  const others = data.others.filter(shows)
  const partName = data.parts.find((p) => p.id === part)?.name ?? null
  const mayAdd = !!user && canCreate(user, 'BA_REQ', owner.bizId)
  const writeTo = `/write?owner=${owner.id}${part !== null ? `&part=${part}` : ''}`
  const editsScreen = !!user && canEdit(user, 'SCREEN', owner.bizId, -1)
  const lit = (id: number) => {
    const p = pins.ofItem.get(id)
    return !!p && (pins.hover === p.id || pins.selected === p.id)
  }
  const specPin = (s: SpecRow) => screen && <PinBadge pins={pins} itemId={s.id} label={`명세 ${s.alias ?? s.code}`} mayPlace={editsScreen || mayAdd} />

  return (
    <div className={`page ownerpage${screen ? ' wide' : ''}`}>
      <BizPath bizId={owner.bizId} />
      <header className="ohead">
        <h2><span className="tcode">{owner.code}</span> {owner.name}</h2>
        <span className="meta">{screen ? '화면' : '업무 규칙'}</span>
        {owner.status && <span className="tstatus">{owner.status}</span>}
        {owner.ownerName && <span className="meta">담당 {owner.ownerName}</span>}
        <div className="grow" />
        <Link className="btn ghost sm" to={`/items/${owner.id}?view=detail`} title="정보, 문서, 연결, 댓글, 이력">상세 정보</Link>
        <Link className="btn ghost sm" to={`/items/${owner.id}/spec`}>개발 명세</Link>
      </header>
      {error && <ErrorNote>{error}</ErrorNote>}
      <div className={`obody${screen ? ' withhtml' : ''}${screen && !aside ? ' noside' : ''}`}>
        {screen && (
          <ScreenHtml itemId={owner.id} aside={{ shown: aside, toggle: () => setAside(!aside) }} pins={pins}
            panel={<PinBar projectId={projectId} data={data} pins={pins} onChanged={load} />} />
        )}
        <div className="oside">
          {screen && (
            <section className="osec oparts" aria-label="화면 요소">
              <h3>화면 요소</h3>
              <ul className="opartlist">
                <li>
                  <button type="button" className="btn ghost sm" aria-pressed={part === null} onClick={() => setPart(null)}>
                    화면 전체 <span className="hcount">{data.specs.length}</span>
                  </button>
                </li>
                {data.parts.map((p) => (
                  <li key={p.id}>
                    <button type="button" className="btn ghost sm" aria-pressed={part === p.id} onClick={() => setPart(part === p.id ? null : p.id)}>
                      {p.name || p.code} <span className="hcount">{p.specs}</span>
                    </button>
                  </li>
                ))}
              </ul>
              {data.parts.length === 0 && <p className="meta">화면 IO 항목이 없습니다. 상세 정보의 하위 항목에서 넣습니다.</p>}
            </section>
          )}
          {screen && <ScreenUses projectId={projectId} data={data} editable={editsScreen} onChanged={load} />}
          <div className="omain">
            <div className="ofilter">
              <label>
                <span className="ilabel">구분</span>
                <select className="sel" value={kind} onChange={(e) => setKind(e.target.value as KindFilter)}>
                  {KINDS.map((k) => <option key={k} value={k}>{k}</option>)}
                </select>
              </label>
            </div>
            <section className="osec" aria-label={`${here}의 명세`}>
              <header className="osechead">
                <h3>{here}의 명세 <span className="hcount">{specs.length}</span></h3>
                {partName && <span className="meta">{partName}만</span>}
              </header>
              {mayAdd && <AddSpec projectId={projectId} ownerId={owner.id} bizId={owner.bizId} part={part} partName={partName} onAdded={load} />}
              {specs.length === 0 ? <p className="meta">{part === null && kind === '전체' ? '아직 명세가 없습니다.' : '조건에 맞는 명세가 없습니다.'}</p> : (
                <ul className="srows">{specs.map((s) => <SpecLine key={s.id} s={s} pin={specPin(s)} lit={lit(s.id)} />)}</ul>
              )}
            </section>
            <section className="osec" aria-label={`${here}에 영향을 주는 다른 명세`}>
              <header className="osechead"><h3>{here}에 영향을 주는 다른 명세 <span className="hcount">{others.length}</span></h3></header>
              {others.length === 0 ? <p className="meta">다른 곳에 쓴 명세 가운데 {here}이나 화면 요소에 연결된 것이 없습니다.</p> : (
                <ul className="srows">{others.map((s) => <SpecLine key={s.id} s={s} owner pin={specPin(s)} lit={lit(s.id)} />)}</ul>
              )}
            </section>
            <section className="osec" aria-label={`${here}에 들어온 요청`}>
              <header className="osechead">
                <h3>{here}에 들어온 요청 <span className="hcount">{data.requests.length}</span></h3>
                <div className="grow" />
                <WriteButton to={writeTo} />
              </header>
              {data.requests.length === 0 ? <p className="meta">들어온 요청이 없습니다.</p> : (
                <ul className="srows">
                  {data.requests.map((r) => (
                    <li key={r.id} className={lit(r.id) ? 'pinlit' : undefined} data-item={r.id}>
                      {screen && <PinBadge pins={pins} itemId={r.id} label={`요청 ${r.code}`} mayPlace={editsScreen || canWrite(user)} />}
                      <Link to={`/items/${r.id}`} className="srow"><span className="tcode">{r.code}</span><span className="sname">{r.name}</span></Link>
                      {r.status && <span className="tstatus">{r.status}</span>}
                    </li>
                  ))}
                </ul>
              )}
            </section>
            {screen && <PinnedComments projectId={projectId} data={data} pins={pins} />}
          </div>
        </div>
      </div>
    </div>
  )
}

/** 명세 추가: a 명세 written here by its name, pinned to the picked component; it is 현행 until a 요청 is linked to it. */
function AddSpec({ projectId, ownerId, bizId, part, partName, onAdded }: {
  projectId: number
  ownerId: number
  bizId: number | null
  part: number | null
  partName: string | null
  onAdded: () => void
}) {
  const { user } = useAuth()
  const [name, setName] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const add = async () => {
    const n = name.trim()
    if (!n || busy) return
    setBusy(true)
    setError(null)
    try {
      const values: Record<string, unknown> = { name: n, ownerItem: ownerId }
      if (part !== null) values.ownerPart = part
      if (bizId !== null && user && canCreate(user, 'BA_REQ', bizId)) values.biz = bizId
      const r = await api.post<BatchResult>(`/api/projects/${projectId}/batch`, { creates: [{ type: 'BA_REQ', values }] })
      if (r.createdIds[0] == null) {
        setError(r.rejected[0]?.message ?? '명세를 만들지 못했습니다. 잠시 뒤 다시 해 보세요.')
        return
      }
      if (r.rejected.length) setError(r.rejected.map((x) => x.message).join(' '))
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
      <input className="inp" aria-label="새 명세 이름" placeholder={partName ? `${partName}에 대한 명세 이름` : '새 명세 이름'} value={name}
        onChange={(e) => setName(e.target.value)} />
      <button type="submit" className="btn sm" disabled={busy || name.trim() === ''}>{busy ? '추가하는 중…' : '명세 추가'}</button>
      {error && <span className="ierr" role="alert">{error}</span>}
    </form>
  )
}

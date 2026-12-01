import { useState } from 'react'
import { Link } from 'react-router'
import { api, ApiError } from '../api/http'
import type { BatchResult, ItemRef } from '../api/types'
import { useAuth } from '../auth/AuthContext'
import { josa } from '../josa'
import { canCreate } from '../permissions'
import { ItemPicker } from '../search/ItemPicker'
import { ErrorNote } from '../ui/State'
import type { OwnerPageData } from './api'

type UseType = 'PROCESS' | 'PROGRAM'
const KINDS: { type: UseType; label: string }[] = [{ type: 'PROCESS', label: '프로세스' }, { type: 'PROGRAM', label: '프로그램' }]
const labelOf = (type: string) => KINDS.find((k) => k.type === type)?.label ?? type
const errorText = (e: unknown) => (e instanceof ApiError ? e.message : '처리하지 못했습니다. 잠시 뒤 다시 해 보세요.')

/**
 * A 화면's 프로세스 and 프로그램, its 사용 links: one found by code or name is linked, a name nothing matches makes a new
 * one in the 화면's 업무, and 빼기 takes the link off (the item stays).
 */
export function ScreenUses({ projectId, data, editable, onChanged }: {
  projectId: number
  data: OwnerPageData
  /** May change the 화면's links. */
  editable: boolean
  onChanged: () => void
}) {
  const { user } = useAuth()
  const [type, setType] = useState<UseType>('PROCESS')
  const [query, setQuery] = useState('')
  const [target, setTarget] = useState<ItemRef | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const owner = data.owner
  const taken = new Set(data.uses.map((u) => u.id))
  const label = labelOf(type)
  const makes = !!user && canCreate(user, type, owner.bizId)

  const run = async (f: () => Promise<string | null>) => {
    setBusy(true)
    setError(null)
    try {
      const failed = await f()
      if (failed) setError(failed)
      else onChanged()
    } catch (e) {
      setError(errorText(e))
    } finally {
      setBusy(false)
    }
  }
  const link = (id: number) => api.post('/api/links', { type: 'USES', fromId: owner.id, toId: id, attrs: {} })
  const add = (it: ItemRef) => run(async () => {
    await link(it.id)
    setTarget(null)
    setQuery('')
    return null
  })
  const make = () => run(async () => {
    const name = query.trim()
    const r = await api.post<BatchResult>(`/api/projects/${projectId}/batch`,
      { creates: [{ type, values: owner.bizId === null ? { name } : { name, biz: owner.bizId } }] })
    const id = r.createdIds[0]
    if (id == null) return r.rejected[0]?.message ?? `${label}${josa(label, '을/를')} 만들지 못했습니다. 잠시 뒤 다시 해 보세요.`
    await link(id)
    setQuery('')
    return null
  })

  return (
    <section className="osec ouses" aria-label="이 화면의 프로세스와 프로그램">
      <header className="osechead"><h3>프로세스·프로그램 <span className="hcount">{data.uses.length}</span></h3></header>
      {data.uses.length === 0 ? <p className="meta">이 화면에 연결한 프로세스나 프로그램이 없습니다.</p> : (
        <ul className="srows">
          {data.uses.map((u) => (
            <li key={u.linkId}>
              <span className="utag">{labelOf(u.type)}</span>
              <Link to={`/items/${u.id}`} className="srow"><span className="tcode">{u.code}</span><span className="sname">{u.name}</span></Link>
              {u.status && <span className="tstatus">{u.status}</span>}
              {editable && (
                <button type="button" className="btn ghost sm" disabled={busy} aria-label={`${u.code} 빼기`} title="연결만 끊습니다. 항목은 그대로 있습니다."
                  onClick={() => void run(async () => {
                    await api.del(`/api/links/${u.linkId}`)
                    return null
                  })}>빼기</button>
              )}
            </li>
          ))}
        </ul>
      )}
      {editable && (
        <div className="oadd">
          <select className="sel" aria-label="종류" value={type} disabled={busy} onChange={(e) => {
            setType(e.target.value as UseType)
            setTarget(null)
            setQuery('')
          }}>
            {KINDS.map((k) => <option key={k.type} value={k.type}>{k.label}</option>)}
          </select>
          <ItemPicker key={type} projectId={projectId} types={[type]} label={`연결할 ${label}`} exclude={(id) => taken.has(id)} query={query}
            none={makes ? `일치하는 ${label}${josa(label, '이/가')} 없습니다. 새로 만들기를 누르면 이 이름으로 만들어 연결합니다.` : `일치하는 ${label}${josa(label, '이/가')} 없습니다.`}
            onQuery={(q) => {
              setQuery(q)
              setTarget(null)
            }}
            onPick={(it) => {
              setTarget(it)
              setQuery(it.code)
            }} />
          <button type="button" className="btn primary sm" disabled={!target || busy} onClick={() => target && void add(target)}>연결</button>
          {makes && (
            <button type="button" className="btn sm" disabled={!query.trim() || target !== null || busy} title={`적은 이름으로 새 ${label}${josa(label, '을/를')} 만들어 연결합니다.`}
              onClick={() => void make()}>새로 만들기</button>
          )}
        </div>
      )}
      {error && <ErrorNote>{error}</ErrorNote>}
    </section>
  )
}

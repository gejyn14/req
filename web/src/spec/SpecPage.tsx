import { useEffect, useMemo, useState } from 'react'
import { useNavigate, useParams } from 'react-router'
import { useAddressParams } from '../address'
import { api, ApiError } from '../api/http'
import type { DevSpec } from '../api/types'
import { useSignedIn } from '../auth/AuthContext'
import { baselineOption } from '../baseline/api'
import { useBaselines } from '../baseline/useBaselines'
import { useBiz } from '../biz/BizContext'
import { quickFor } from '../panels/makeLinked'
import { QuickMake } from '../panels/QuickMake'
import { loadMeta, type Meta } from '../meta'
import { ErrorNote, Loading } from '../ui/State'
import { useNames, useRefs } from '../useLookups'
import { useDocumentTitle } from '../ui/title'
import { DevSpecView, specRefIds } from './DevSpecView'

/**
 * /items/:id/spec — 개발 명세: one item with everything needed to build it, read-only and printable. `?baseline=`: the page
 * against that 기준선, each field, child row and document changed since marked.
 */
export function SpecPage() {
  const { id = '' } = useParams()
  return <SpecBody key={id} itemId={Number(id)} />
}

function SpecBody({ itemId }: { itemId: number }) {
  const { project, bizList } = useBiz()
  const me = useSignedIn()
  const navigate = useNavigate()
  const [meta, setMeta] = useState<Meta | null>(null)
  const [spec, setSpec] = useState<DevSpec | null>(null)
  useDocumentTitle(spec ? `명세 ${[spec.root.item.code, spec.root.item.name].filter(Boolean).join(' ')}` : null)
  const [error, setError] = useState<string | null>(null)
  const [read, setRead] = useState(0)
  const [params, write] = useAddressParams()
  const baselineId = Number(params.get('baseline')) || null
  useEffect(() => {
    loadMeta().then(setMeta, () => setError('기본 정보를 불러오지 못했습니다. 새로 고쳐 보세요.'))
  }, [])
  useEffect(() => {
    if (!Number.isInteger(itemId) || itemId <= 0) {
      setError('없는 항목입니다.')
      return
    }
    let live = true
    api.get<DevSpec>(`/api/items/${itemId}/spec${baselineId === null ? '' : `?baseline=${baselineId}`}`).then(
      (s) => live && setSpec(s),
      (e: unknown) => live && setError(e instanceof ApiError ? e.message : '명세를 불러오지 못했습니다. 새로 고쳐 보세요.'),
    )
    return () => {
      live = false
    }
  }, [itemId, read, baselineId])
  const projectId = project?.id
  const baselines = useBaselines(projectId)
  const { users, systems } = useNames(projectId)
  const ids = useMemo(() => (spec ? specRefIds(spec) : []), [spec])
  const refs = useRefs(projectId, ids)
  const lookups = useMemo(() => ({ bizList, users, systems, refs }), [bizList, users, systems, refs])

  if (error) return <ErrorNote className="page">{error}</ErrorNote>
  if (!spec || !meta) return <Loading />
  const quick = projectId === undefined ? null : quickFor(spec.root.item, me)
  const make = quick && projectId !== undefined
    ? <QuickMake projectId={projectId} item={spec.root.item} quick={quick} onMade={(made) => navigate(`/items/${made.id}`)} />
    : null
  const compare = baselines?.length ? (
    <select className="inp sm" aria-label="비교할 기준선" value={baselineId ?? ''} title="고른 기준선 이후 바뀐 값, 하위 항목, 문서를 표시합니다"
      onChange={(e) => write((p) => {
        if (e.target.value) p.set('baseline', e.target.value)
        else p.delete('baseline')
        return p
      }, { replace: true })}>
      <option value="">기준선과 비교 안 함</option>
      {baselines.map((b) => <option key={b.id} value={b.id}>{baselineOption(b)}</option>)}
    </select>
  ) : null
  return <DevSpecView spec={spec} meta={meta} lookups={lookups} actions={<>{compare}{make}</>} onAsked={() => setRead((n) => n + 1)} />
}

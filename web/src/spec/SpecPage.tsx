import { useEffect, useMemo, useState } from 'react'
import { useNavigate, useParams } from 'react-router'
import { api, ApiError } from '../api/http'
import type { DevSpec } from '../api/types'
import { useSignedIn } from '../auth/AuthContext'
import { useBiz } from '../biz/BizContext'
import { quickFor } from '../panels/makeLinked'
import { QuickMake } from '../panels/QuickMake'
import { loadMeta, type Meta } from '../meta'
import { useNames, useRefs } from '../useLookups'
import { DevSpecView, specRefIds } from './DevSpecView'

/** /items/:id/spec — 개발 명세: one item with everything needed to build it, read-only and printable. */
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
  const [error, setError] = useState<string | null>(null)
  const [read, setRead] = useState(0)
  useEffect(() => {
    loadMeta().then(setMeta, () => setError('메타 정보를 불러오지 못했습니다.'))
  }, [])
  useEffect(() => {
    if (!Number.isInteger(itemId) || itemId <= 0) {
      setError('없는 항목입니다.')
      return
    }
    let live = true
    api.get<DevSpec>(`/api/items/${itemId}/spec`).then(
      (s) => live && setSpec(s),
      (e: unknown) => live && setError(e instanceof ApiError ? e.message : '명세를 불러오지 못했습니다.'),
    )
    return () => {
      live = false
    }
  }, [itemId, read])
  const projectId = project?.id
  const { users, systems } = useNames(projectId)
  const ids = useMemo(() => (spec ? specRefIds(spec) : []), [spec])
  const refs = useRefs(projectId, ids)
  const lookups = useMemo(() => ({ bizList, users, systems, refs }), [bizList, users, systems, refs])

  if (error) return <p className="error page" role="alert">{error}</p>
  if (!spec || !meta) return <p className="meta">불러오는 중…</p>
  const quick = projectId === undefined ? null : quickFor(spec.root.item, me)
  const make = quick && projectId !== undefined
    ? <QuickMake projectId={projectId} item={spec.root.item} quick={quick} onMade={(made) => navigate(`/items/${made.id}`)} />
    : null
  return <DevSpecView spec={spec} meta={meta} lookups={lookups} actions={make} onAsked={() => setRead((n) => n + 1)} />
}

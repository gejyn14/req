import { useEffect, useState } from 'react'
import { Link, useLocation, useNavigate, useParams } from 'react-router'
import { loadMeta, type Meta } from '../meta'
import { TraceTree } from '../panels/TraceTree'
import { useTrace, type TrailStep } from '../panels/useTrace'
import { ErrorNote } from '../ui/State'
import { useDocumentTitle } from '../ui/title'

/** /items/:id/trace — 연결 보기 on a page of its own, hop by hop with the trail it was opened with (전체 화면). */
export function TracePage() {
  const { id = '' } = useParams()
  const location = useLocation()
  const state = location.state as { trail?: TrailStep[] } | null
  return <TraceBody key={id} start={Number(id)} trail={Array.isArray(state?.trail) ? state.trail : []} />
}

function TraceBody({ start, trail }: { start: number; trail: TrailStep[] }) {
  const navigate = useNavigate()
  const [meta, setMeta] = useState<Meta | null>(null)
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    loadMeta().then(setMeta, () => setFailed(true))
  }, [])
  const t = useTrace(start, trail)
  // "연결 보기 REQ-B-0002 · 요구사항 관리": a tab of its own among the item's others (the root it has moved to, once loaded)
  const root = t.trace?.root.id === t.nav.root ? t.trace.root.code : null
  useDocumentTitle(root ? `연결 보기 ${root}` : '연결 보기')
  if (failed) return <ErrorNote className="page">기본 정보를 불러오지 못했습니다. 새로 고쳐 보세요.</ErrorNote>
  if (!meta) return null
  return (
    <div className="page tracepage">
      <h2>연결 보기</h2>
      <TraceTree trace={t.trace} meta={meta} trail={t.nav.trail} depth={t.depth} onDepth={t.setDepth} onReroot={t.reroot}
        onOpen={(ref) => navigate(`/items/${ref.id}`)} onBack={t.back} error={t.error}
        actions={<>
          <Link className="btn ghost sm" to={`/items/${t.nav.root}/spec`}>명세</Link>
          <Link className="btn ghost sm" to={`/items/${t.nav.root}`}>상세</Link>
        </>} />
    </div>
  )
}

import { useEffect, useState } from 'react'
import { ApiError } from '../api/http'
import type { AnalysisMark } from '../api/types'
import type { ColumnDef } from '../grid/columns'
import { seoulText } from '../time'
import { AI_MARK, analysisApi, DELETE, deletedLinks, proposalText, type ItemMark } from './api'
import './analysis.css'

/**
 * The item's 현행 분석 mark: the 상세 header's line under 정보, 문서 and the other tabs. AI 작성 · 검토 전 with the run that
 * wrote it, and 검토 완료 for a BA of the item's 업무 (or ADMIN); then each proposal of a rerun, applied or dismissed here.
 * A 삭제 제안 (the newer file no longer has the item, or a link the import made) says what goes with it: the BA moves the
 * item to 휴지통 or cuts the links, or leaves them.
 * Loaded again whenever the list's mark of the item changes (a review, a proposal, a rerun), and on `again`.
 */
export function AnalysisStrip({ projectId, itemId, mark, again, columns, onMark }: {
  projectId: number
  itemId: number
  /** The list's mark of the item: its identity changes when the server tells of a change. */
  mark: AnalysisMark
  /** Anything else that changes what the import still holds (the item itself, after an edit). */
  again: unknown
  columns: readonly ColumnDef[] | null
  /** The fields the import wrote that the item still holds, for 정보's AI marks. */
  onMark: (m: ItemMark | null) => void
}) {
  const [m, setM] = useState<ItemMark | null>(null)
  const [busy, setBusy] = useState(false)
  const [note, setNote] = useState<string | null>(null)
  useEffect(() => {
    let live = true
    analysisApi.mark(itemId).then((r) => {
      if (!live) return
      setM(r ?? null)
      onMark(r ?? null)
    }, () => {})
    return () => {
      live = false
    }
  }, [itemId, mark, again, onMark])
  if (!m) return null
  const label = (address: string) => (address === 'document' ? '문서' : columns?.find((c) => c.key === address)?.label ?? address)
  const run = (p: Promise<unknown>, done: string) => {
    setBusy(true)
    setNote(null)
    p.then(() => setNote(done), (e: unknown) => setNote(e instanceof ApiError ? e.message : '요청을 처리하지 못했습니다. 잠시 뒤 다시 해 보세요.')).finally(() => setBusy(false))
  }
  const proposals = Object.entries(m.proposals)
  return (
    <div className="aistrip" role="region" aria-label="현행 분석">
      <div className="aihead">
        {m.unreviewed
          ? <span className="aitag" title={`${m.run}이 썼습니다. 검토하면 표시가 사라집니다.`}>{AI_MARK}</span>
          : <span className="meta">검토 완료 · {m.reviewedBy ?? ''} · {m.reviewedAt ? seoulText(m.reviewedAt) : ''}</span>}
        <span className="meta">{m.run}</span>
        {m.unreviewed && m.canReview && (
          <button type="button" className="btn sm" disabled={busy} onClick={() => run(analysisApi.review(projectId, [itemId]), '검토 완료로 바꿨습니다.')}>
            검토 완료
          </button>
        )}
        {note && <span className="meta" role="status">{note}</span>}
      </div>
      {proposals.length > 0 && (
        <ul className="aiprops" aria-label="제안">
          {proposals.map(([address, value]) => {
            const links = deletedLinks(address)
            if (address === DELETE || links !== null) {
              return (
                <li key={address} className="deletion">
                  <span className="proptag del">삭제 제안</span>
                  <b>{address === DELETE ? '이 항목' : `${label(links!)} 연결`}</b>
                  <span className="proptext">
                    {address === DELETE
                      ? `${proposalText(value)}. ${m.linked.length ? `지금 연결 ${m.linked.length}건: ${linkedText(m.linked)}` : '지금 연결은 없습니다.'}`
                      : `${proposalText(value)}: 새 현행 분석에 없는 연결입니다.`}
                  </span>
                  {m.canReview && (
                    <button type="button" className="btn sm danger" disabled={busy}
                      onClick={() => run(analysisApi.apply(itemId, address), address === DELETE ? '휴지통으로 옮겼습니다.' : '연결을 끊었습니다.')}>
                      {address === DELETE ? '휴지통으로' : '연결 끊기'}
                    </button>
                  )}
                  {m.canReview && (
                    <button type="button" className="btn sm" disabled={busy} onClick={() => run(analysisApi.dismiss(itemId, address), '그대로 두었습니다.')}>
                      그대로 두기
                    </button>
                  )}
                </li>
              )
            }
            return (
            <li key={address}>
              <span className="proptag">제안</span>
              <b>{label(address)}</b>
              <span className="proptext">{proposalText(value)}</span>
              {address === 'document' && <span className="meta">문서의 버전 기록에서 보고 되돌립니다.</span>}
              {m.canReview && address !== 'document' && (
                <button type="button" className="btn sm primary" disabled={busy} onClick={() => run(analysisApi.apply(itemId, address), '제안을 적용했습니다.')}>
                  적용
                </button>
              )}
              {m.canReview && (
                <button type="button" className="btn sm" disabled={busy} onClick={() => run(analysisApi.dismiss(itemId, address), '제안을 무시했습니다.')}>
                  무시
                </button>
              )}
            </li>
            )
          })}
        </ul>
      )}
    </div>
  )
}

/** The links of an item as one line: 사용처 PGM-1, 사용처 PGM-2 외 3건. */
export function linkedText(linked: ItemMark['linked'], shown = 5): string {
  const head = linked.slice(0, shown).map((l) => `${l.what} ${l.code}`).join(', ')
  return linked.length > shown ? `${head} 외 ${(linked.length - shown).toLocaleString('ko-KR')}건` : head
}

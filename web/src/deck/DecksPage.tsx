import { useCallback, useEffect, useMemo, useState, type DragEvent } from 'react'
import { Link, useNavigate, useSearchParams } from 'react-router'
import { ApiError } from '../api/http'
import { useAuth } from '../auth/AuthContext'
import { useBiz } from '../biz/BizContext'
import { pathLabel } from '../biz/tree'
import { canUploadDeck } from '../permissions'
import { seoulMonthDay } from '../time'
import { ErrorNote, Loading } from '../ui/State'
import { deckApi, pickPlanFile, planAccept, slideUrl, type DeckSummary } from './api'
import { GoalSelect } from './GoalSelect'
import './deck.css'

const failed = (e: unknown, what: string) => (e instanceof ApiError ? e.message : `${what} 잠시 뒤 다시 해 보세요.`)

/**
 * 기획서: the PPT and Excel files of the 업무 chosen in the tree, newest upload first. A .pptx or .xlsx dropped on the
 * page or picked goes to the 업무 named above the list (and the RFP 요구사항, preset by `goal`), and opens once it is read.
 */
export function DecksPage() {
  const { user } = useAuth()
  const { project, bizList, bizIn, newBiz } = useBiz()
  const navigate = useNavigate()
  const projectId = project?.id ?? null
  const [decks, setDecks] = useState<DeckSummary[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [note, setNote] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [dragging, setDragging] = useState(false)
  const targets = useMemo(() => (user ? bizList.filter((b) => canUploadDeck(user, b.id)) : []), [user, bizList])
  const [target, setTarget] = useState<number | null>(null)
  const [params] = useSearchParams()
  const [goal, setGoal] = useState<number | null>(Number(params.get('goal')) || null)
  const into = target ?? (targets.some((b) => b.id === newBiz) ? newBiz : (targets[0]?.id ?? null))

  const load = useCallback(() => {
    if (projectId == null) return
    deckApi.list(projectId).then(setDecks, (e) => setError(failed(e, '기획서를 불러오지 못했습니다.')))
  }, [projectId])
  useEffect(load, [load])

  // Thumbnails of decks still being drawn appear as they are ready.
  const drawing = decks?.some((d) => d.drawn < d.slides) ?? false
  useEffect(() => {
    if (!drawing) return
    const t = window.setTimeout(load, 2000)
    return () => window.clearTimeout(t)
  }, [drawing, decks, load])

  const send = async (files: readonly File[]) => {
    setDragging(false)
    const file = pickPlanFile(files)
    if (typeof file === 'string') return setNote(file)
    if (projectId == null || into == null) return setNote('기획서를 올릴 수 있는 업무가 없습니다. 업무를 맡은 BA나 현업이 올립니다.')
    setBusy(true)
    setNote(null)
    try {
      const d = await deckApi.create(projectId, into, file, goal)
      navigate(`/decks/${d.id}`)
    } catch (e) {
      setNote(failed(e, '올리지 못했습니다.'))
    } finally {
      setBusy(false)
    }
  }

  const pick = () => {
    const input = document.createElement('input')
    input.type = 'file'
    input.accept = planAccept()
    input.onchange = () => void send([...(input.files ?? [])])
    input.click()
  }

  const onDrop = (e: DragEvent) => {
    e.preventDefault()
    void send([...e.dataTransfer.files])
  }

  const shown = decks?.filter((d) => bizIn == null || bizIn.includes(d.bizId)) ?? null
  const canUpload = targets.length > 0

  return (
    <section className="page decks" aria-labelledby="decks-title"
      onDragEnter={(e) => canUpload && e.dataTransfer.types.includes('Files') && setDragging(true)}>
      <header className="deckshead">
        <h2 id="decks-title">기획서</h2>
        <p className="meta">화면과 업무를 기획한 PPT와 엑셀을 그대로 올려 둡니다. 고친 파일은 같은 기획서에 새 판으로 올립니다.</p>
      </header>
      {canUpload && (
        <div className="decksup">
          <label className="field">
            <span>올릴 업무</span>
            <select className="sel" value={into ?? ''} onChange={(e) => setTarget(Number(e.target.value))}>
              {targets.map((b) => <option key={b.id} value={b.id}>{pathLabel(bizList, b.id)}</option>)}
            </select>
          </label>
          {projectId != null && (
            <label className="field">
              <span>RFP 요구사항</span>
              <GoalSelect projectId={projectId} value={goal} onChange={setGoal} />
            </label>
          )}
          <button type="button" className="btn primary sm" disabled={busy} onClick={pick}>파일 올리기</button>
          <span className="meta">{busy ? '올리는 중입니다. 파일을 읽고 있습니다.' : '.pptx나 .xlsx 파일을 이곳에 끌어다 놓아도 됩니다.'}</span>
        </div>
      )}
      {note && <p className="meta" role="status">{note}</p>}
      {error ? <ErrorNote>{error}</ErrorNote> : !shown ? <Loading /> : shown.length === 0 ? (
        <p className="deckempty">{bizIn == null ? '올린 기획서가 없습니다.' : '이 업무에 올린 기획서가 없습니다.'}</p>
      ) : (
        <ul className="decklist" aria-label="기획서 목록">
          {shown.map((d) => (
            <li key={d.id}>
              <Link to={`/decks/${d.id}`} className="deckcard">
                {d.kind === 'XLSX' ? <span className="deckthumb deckxls">엑셀</span> : (
                  <span className="deckthumb">
                    {d.drawn > 0 ? <img src={slideUrl(d.id, d.version, 1, 'thumb')} alt="" loading="lazy" /> : <span className="meta">그리는 중</span>}
                  </span>
                )}
                <span className="decktitle">{d.title}</span>
                <span className="meta">{pathLabel(bizList, d.bizId)}{d.goal && ` · ${d.goal.name}`}</span>
                <span className="meta">
                  {d.version}판 · {d.kind === 'XLSX' ? `시트 ${d.slides}개` : `슬라이드 ${d.slides}장`} · {d.uploadedBy} · {seoulMonthDay(d.uploadedAt)}
                  {d.drawn < d.slides && ` · 그리는 중 ${d.drawn}/${d.slides}`}
                </span>
              </Link>
            </li>
          ))}
        </ul>
      )}
      {(dragging || busy) && canUpload && (
        <div className="deckdrop"
          onDragOver={(e) => {
            e.preventDefault()
            e.dataTransfer.dropEffect = 'copy'
          }}
          onDragLeave={() => setDragging(false)}
          onDrop={onDrop}>
          {busy ? '올리는 중입니다.' : `놓으면 ${pathLabel(bizList, into)}에 새 기획서로 올립니다.`}
        </div>
      )}
    </section>
  )
}

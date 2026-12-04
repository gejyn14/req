import { useCallback, useEffect, useRef, useState, type CSSProperties, type DragEvent } from 'react'
import { Link, useNavigate, useParams, useSearchParams } from 'react-router'
import { ApiError } from '../api/http'
import { fileSize } from '../attachments/api'
import { useBiz } from '../biz/BizContext'
import { pathLabel } from '../biz/tree'
import { seoulText } from '../time'
import { ErrorNote, Loading } from '../ui/State'
import { deckApi, fileUrl, pickPlanFile, planAccept, slideUrl, type DeckSlide, type DeckView } from './api'
import { GoalSelect } from './GoalSelect'
import { Workbook } from './Workbook'
import './deck.css'

const failed = (e: unknown, what: string) => (e instanceof ApiError ? e.message : `${what} 잠시 뒤 다시 해 보세요.`)

/**
 * One 기획서 as PowerPoint shows it: the slides' thumbnails down the left, the slide picked large on the right; or an
 * Excel 기획서 as Excel shows it, a sheet at a time. The version (`v`) and slide or sheet (`s`) are in the address, so a
 * link opens the same one. A file of the same kind dropped here is the next 판.
 */
export function DeckPage() {
  const id = Number(useParams().id)
  const [params, setParams] = useSearchParams()
  const navigate = useNavigate()
  const { bizList, project } = useBiz()
  const asked = Number(params.get('v')) || undefined
  const [deck, setDeck] = useState<DeckView | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [note, setNote] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [dragging, setDragging] = useState(false)
  const [deleting, setDeleting] = useState(false)
  const list = useRef<HTMLOListElement>(null)

  const load = useCallback(() => {
    deckApi.view(id, asked).then((d) => {
      setDeck(d)
      setError(null)
    }, (e) => setError(failed(e, '기획서를 불러오지 못했습니다.')))
  }, [id, asked])
  useEffect(load, [load])

  // Slides appear as they are drawn.
  const drawing = deck?.slides.some((s) => s.state === 'DRAWING') ?? false
  useEffect(() => {
    if (!drawing) return
    const t = window.setTimeout(load, 1500)
    return () => window.clearTimeout(t)
  }, [drawing, deck, load])

  const excel = deck?.kind === 'XLSX'
  const count = (excel ? deck?.sheets.length : deck?.slides.length) ?? 0
  const at = Math.min(Math.max(Number(params.get('s')) || 1, 1), Math.max(count, 1))
  const go = useCallback((no: number, version?: number) => {
    setParams((p) => {
      const next = new URLSearchParams(p)
      next.set('s', String(no))
      if (version !== undefined) next.set('v', String(version))
      return next
    }, { replace: true })
  }, [setParams])

  useEffect(() => {
    if (excel) return
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.altKey || e.ctrlKey || e.metaKey) return
      const t = e.target as HTMLElement | null
      if (t && (t.closest('input, select, textarea, [contenteditable="true"]'))) return
      const step = { ArrowDown: 1, ArrowRight: 1, PageDown: 1, ArrowUp: -1, ArrowLeft: -1, PageUp: -1 }[e.key]
      const to = step ? at + step : e.key === 'Home' ? 1 : e.key === 'End' ? count : 0
      if (to < 1 || to > count || to === at) return
      e.preventDefault()
      go(to)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [at, count, go, excel])

  useEffect(() => {
    list.current?.querySelector('[aria-current="true"]')?.scrollIntoView({ block: 'nearest' })
  }, [at, deck?.shown])

  const send = async (files: readonly File[]) => {
    setDragging(false)
    if (!deck?.canUpload) return
    const file = pickPlanFile(files, deck.kind)
    if (typeof file === 'string') return setNote(file)
    setBusy(true)
    setNote(null)
    try {
      const d = await deckApi.addVersion(id, file)
      setDeck(d)
      go(Math.max(1, Math.min(at, d.kind === 'XLSX' ? d.sheets.length : d.slides.length)), d.shown)
      setNote(`${d.shown}판을 올렸습니다.`)
    } catch (e) {
      setNote(failed(e, '올리지 못했습니다.'))
    } finally {
      setBusy(false)
    }
  }

  const pick = () => {
    const input = document.createElement('input')
    input.type = 'file'
    input.accept = planAccept(deck?.kind)
    input.onchange = () => void send([...(input.files ?? [])])
    input.click()
  }

  const remove = async () => {
    try {
      await deckApi.remove(id)
      navigate('/decks')
    } catch (e) {
      setNote(failed(e, '지우지 못했습니다.'))
      setDeleting(false)
    }
  }

  if (!deck) return <section className="page deck">{error ? <ErrorNote>{error}</ErrorNote> : <Loading />}</section>

  const version = deck.versions.find((v) => v.version === deck.shown) ?? deck.versions[0]
  const slide: DeckSlide | undefined = deck.slides[at - 1]
  const newest = deck.versions[0]?.version

  return (
    <section className="page deck" aria-labelledby="deck-title"
      onDragEnter={(e) => deck.canUpload && e.dataTransfer.types.includes('Files') && setDragging(true)}>
      <header className="deckbar">
        <Link to="/decks" className="btn ghost sm">기획서</Link>
        <h2 id="deck-title">{deck.title}</h2>
        <span className="meta">{pathLabel(bizList, deck.bizId)}</span>
        {deck.canUpload && project ? (
          <GoalSelect projectId={project.id} value={deck.goal?.id ?? null} current={deck.goal}
            onChange={(g) => deckApi.setGoal(deck.id, g).then(load, (e) => setNote(failed(e, 'RFP 요구사항을 바꾸지 못했습니다.')))} />
        ) : deck.goal && <Link to={`/items/${deck.goal.id}`} className="meta">{deck.goal.name}</Link>}
        <div className="grow" />
        <select className="sel" aria-label="판" value={deck.shown} onChange={(e) => go(1, Number(e.target.value))}>
          {deck.versions.map((v) => <option key={v.version} value={v.version}>{v.version}판{v.version === newest ? ' (최신)' : ''}</option>)}
        </select>
        <a className="btn ghost sm" href={fileUrl(deck.id, deck.shown)} download>원본 내려받기</a>
        {deck.canUpload && <button type="button" className="btn ghost sm" disabled={busy} onClick={pick}>새 판 올리기</button>}
        {deck.canDelete && (deleting ? (
          <span className="deckconfirm" role="group" aria-label="기획서 지우기">
            <span>판을 모두 지웁니다.</span>
            <button type="button" className="btn ghost danger sm" onClick={() => void remove()}>지우기</button>
            <button type="button" className="btn ghost sm" onClick={() => setDeleting(false)}>그만두기</button>
          </span>
        ) : <button type="button" className="btn ghost sm" onClick={() => setDeleting(true)}>지우기</button>)}
      </header>
      {version && (
        <p className="meta deckmeta">
          {version.fileName} · {fileSize(version.size)} · {version.uploadedBy} · {seoulText(version.uploadedAt)}
          {drawing && ` · 슬라이드를 그리는 중입니다 (${deck.slides.filter((s) => s.state !== 'DRAWING').length}/${count})`}
        </p>
      )}
      {(note || busy) && <p className="meta" role="status">{busy ? `올리는 중입니다. ${excel ? '시트를' : '슬라이드의 글을'} 읽고 있습니다.` : note}</p>}
      {excel ? <Workbook deck={deck} at={at} go={go} /> : (
      <div className="deckbody">
        <ol className="deckthumbs" aria-label="슬라이드" ref={list}>
          {deck.slides.map((s) => (
            <li key={s.no}>
              <button type="button" aria-current={s.no === at} className={s.hidden ? 'hidden' : undefined} title={s.title || undefined} onClick={() => go(s.no)}>
                <span className="deckno">{s.no}</span>
                <span className="deckthumb" style={{ aspectRatio: `${deck.width} / ${deck.height}` }}>
                  <Picture deck={deck} slide={s} kind="thumb" />
                </span>
              </button>
            </li>
          ))}
        </ol>
        <figure className="deckstage">
          <div className="deckslide" style={{ aspectRatio: `${deck.width} / ${deck.height}`, '--ratio': deck.width / deck.height } as CSSProperties}>
            {slide && <Picture deck={deck} slide={slide} kind="image" />}
          </div>
          <figcaption className="meta">
            {at} / {count}{slide?.title ? ` · ${slide.title}` : ''}{slide?.hidden ? ' · 숨긴 슬라이드' : ''}
          </figcaption>
        </figure>
      </div>
      )}
      {(dragging || busy) && deck.canUpload && (
        <div className="deckdrop"
          onDragOver={(e) => {
            e.preventDefault()
            e.dataTransfer.dropEffect = 'copy'
          }}
          onDragLeave={() => setDragging(false)}
          onDrop={(e: DragEvent) => {
            e.preventDefault()
            void send([...e.dataTransfer.files])
          }}>
          {busy ? '올리는 중입니다.' : '놓으면 이 기획서의 새 판으로 올립니다.'}
        </div>
      )}
    </section>
  )
}

function Picture({ deck, slide, kind }: { deck: DeckView; slide: DeckSlide; kind: 'image' | 'thumb' }) {
  if (slide.state === 'READY') {
    return <img src={slideUrl(deck.id, deck.shown, slide.no, kind)} alt={kind === 'image' ? `${slide.no}번 슬라이드${slide.title ? `: ${slide.title}` : ''}` : ''} />
  }
  return <span className="deckwait">{slide.state === 'FAILED' ? '그리지 못한 슬라이드입니다. 원본을 내려받아 보세요.' : '그리는 중'}</span>
}

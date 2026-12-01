import { useCallback, useEffect, useLayoutEffect, useRef, useState, type DragEvent } from 'react'
import { ApiError } from '../api/http'
import { fileSize } from '../attachments/api'
import { seoulMonthDay, seoulText } from '../time'
import { ErrorNote } from '../ui/State'
import { droppedFiles, pageUrl, screenHtmlApi, type PathedFile, type ScreenHtmlList } from './api'

/** The width screens are drawn for (company PCs: Edge at 1440 px); 맞춤 scales that down to the space there is. */
const DESIGN_WIDTH = 1440
/** What the frame runs: scripts, forms and popups, but never with req's origin, so it cannot reach req. */
const SANDBOX = 'allow-scripts allow-forms allow-modals allow-popups'

const errorText = (e: unknown) => (e instanceof ApiError ? e.message : '화면 HTML을 불러오지 못했습니다. 잠시 뒤 다시 해 보세요.')

/**
 * 화면 HTML: the screen's pages as the LLM made them, running (clicks, popups) in a sandboxed frame, with the version
 * and page to show, and uploading a new version from files, a folder or a zip, picked or dropped.
 */
export function ScreenHtml({ itemId, aside }: { itemId: number; aside?: { shown: boolean; toggle: () => void } }) {
  const [data, setData] = useState<ScreenHtmlList | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [at, setAt] = useState<number | null>(null)
  const [src, setSrc] = useState<string | null>(null)
  // Picking the page the frame was first opened on, after following its links, reloads it all the same.
  const [opened, setOpened] = useState(0)
  const [shown, setShown] = useState<string | null>(null)
  const [fit, setFit] = useState(true)
  const [busy, setBusy] = useState(false)
  const [note, setNote] = useState<string | null>(null)
  const [dragging, setDragging] = useState(false)
  const frame = useRef<HTMLIFrameElement>(null)
  const box = useRef<HTMLDivElement>(null)
  const [size, setSize] = useState({ width: 0, height: 0 })

  const load = useCallback(() => screenHtmlApi.list(itemId).then(setData, (e) => setError(errorText(e))), [itemId])
  useEffect(() => {
    void load()
  }, [load])

  const version = data?.versions.find((v) => v.version === at) ?? data?.versions[0] ?? null
  useEffect(() => {
    setSrc(version ? pageUrl(version, version.entry) : null)
    setShown(version?.entry ?? null)
  }, [version])

  // The frame says which page it shows as people follow its links.
  useEffect(() => {
    const onMessage = (e: MessageEvent) => {
      if (e.source !== frame.current?.contentWindow) return
      const m = e.data as { req?: string; type?: string; page?: string } | null
      if (m?.req !== 'screen-html') return
      if (m.type === 'page' && typeof m.page === 'string') setShown(m.page)
      if (m.type === 'drag') setDragging(true)
    }
    window.addEventListener('message', onMessage)
    return () => window.removeEventListener('message', onMessage)
  }, [])

  useLayoutEffect(() => {
    const el = box.current
    if (!el || typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(([entry]) => setSize({ width: entry.contentRect.width, height: entry.contentRect.height }))
    observer.observe(el)
    return () => observer.disconnect()
  }, [data])

  const send = async (files: PathedFile[]) => {
    if (files.length === 0) return
    setBusy(true)
    setNote(null)
    setError(null)
    try {
      const r = await screenHtmlApi.upload(itemId, files)
      await load()
      setAt(null)
      const left = r.skipped.length ? ` 화면에 쓰지 않는 형식이라 ${r.skipped.length}개는 뺐습니다: ${r.skipped.slice(0, 3).join(', ')}${r.skipped.length > 3 ? ' 등' : ''}` : ''
      setNote(`판 ${r.version.version}을 올렸습니다. 파일 ${r.version.files}개.${left}`)
    } catch (e) {
      setError(errorText(e))
    } finally {
      setBusy(false)
    }
  }

  const pick = (folder: boolean) => {
    const input = document.createElement('input')
    input.type = 'file'
    input.multiple = true
    if (folder) input.webkitdirectory = true
    else input.accept = '.html,.htm,.zip,.css,.js,.json,.svg,.png,.jpg,.jpeg,.gif,.webp,.woff,.woff2'
    input.onchange = () => void send([...(input.files ?? [])].map((file) => ({ file, path: file.webkitRelativePath || file.name })))
    input.click()
  }

  const onDrop = async (e: DragEvent) => {
    e.preventDefault()
    e.stopPropagation()
    setDragging(false)
    if (!data?.canUpload) return
    await send(await droppedFiles(e.dataTransfer.items))
  }

  if (!data) return <section className="shtml">{error ? <ErrorNote>{error}</ErrorNote> : <p className="meta">화면을 불러오는 중입니다.</p>}</section>

  const scale = fit && size.width > 0 ? Math.min(1, size.width / DESIGN_WIDTH) : 1
  const frameStyle = fit
    ? { width: DESIGN_WIDTH, height: size.height / scale, transform: `scale(${scale})` }
    : { width: '100%', height: '100%' }

  return (
    <section className="shtml" aria-label="화면 HTML" onDragEnter={(e) => data.canUpload && e.dataTransfer.types.includes('Files') && setDragging(true)}>
      <div className="shtmlbar">
        {version ? (
          <>
            <select className="sel" aria-label="판" value={version.version} onChange={(e) => setAt(Number(e.target.value))}>
              {data.versions.map((v) => (
                <option key={v.version} value={v.version} title={`${seoulText(v.uploadedAt)} ${v.uploadedBy}`}>
                  판 {v.version} · {seoulMonthDay(v.uploadedAt)} {v.uploadedBy}
                </option>
              ))}
            </select>
            <select className="sel" aria-label="페이지" value={shown ?? ''} onChange={(e) => {
              setSrc(pageUrl(version, e.target.value))
              setOpened((n) => n + 1)
            }}>
              {shown !== null && !version.pages.includes(shown) && <option value={shown}>{shown}</option>}
              {version.pages.map((p) => <option key={p} value={p}>{p}</option>)}
            </select>
            <select className="sel" aria-label="크기" value={fit ? 'fit' : 'full'} onChange={(e) => setFit(e.target.value === 'fit')}>
              <option value="fit">{DESIGN_WIDTH} 맞춤</option>
              <option value="full">칸 너비</option>
            </select>
            <a className="btn ghost sm" href={src ?? undefined} target="_blank" rel="noopener noreferrer">새 창</a>
            <span className="meta">파일 {version.files}개 · {fileSize(version.size)}</span>
          </>
        ) : (
          <span className="meta">화면 HTML이 아직 없습니다.</span>
        )}
        <div className="grow" />
        {aside && (
          <button type="button" className="btn ghost sm" aria-pressed={!aside.shown} onClick={aside.toggle}>
            {aside.shown ? '목록 접기' : '목록 펴기'}
          </button>
        )}
        {data.canUpload && (
          <>
            <button type="button" className="btn ghost sm" disabled={busy} onClick={() => pick(false)}>파일 올리기</button>
            <button type="button" className="btn ghost sm" disabled={busy} onClick={() => pick(true)}>폴더 올리기</button>
          </>
        )}
      </div>
      {error && <ErrorNote>{error}</ErrorNote>}
      {note && <p className="meta" role="status">{note}</p>}
      <div className={`shtmlbox${fit ? ' fit' : ''}`} ref={box}>
        {src ? (
          <iframe ref={frame} key={`${src} ${opened}`} src={src} title="화면 HTML" sandbox={SANDBOX} style={frameStyle} />
        ) : (
          <div className="shtmlempty">
            <p>LLM이 만든 화면 HTML을 올리면 여기서 바로 눌러 볼 수 있습니다.</p>
            {data.canUpload ? <p className="meta">HTML 파일 여러 개, 폴더, zip 모두 됩니다. 이곳에 끌어다 놓아도 됩니다.</p> : <p className="meta">이 화면을 고칠 수 있는 사람이 올립니다.</p>}
          </div>
        )}
        {(dragging || busy) && data.canUpload && (
          <div
            className="shtmldrop"
            onDragOver={(e) => {
              e.preventDefault()
              e.dataTransfer.dropEffect = 'copy'
            }}
            onDragLeave={() => setDragging(false)}
            onDrop={(e) => void onDrop(e)}
          >
            {busy ? '올리는 중입니다.' : '놓으면 새 판으로 올립니다.'}
          </div>
        )}
      </div>
    </section>
  )
}

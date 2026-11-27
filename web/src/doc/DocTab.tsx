import type { Editor } from '@tiptap/react'
import { useCallback, useEffect, useId, useMemo, useRef, useState, useSyncExternalStore, type RefObject } from 'react'
import { createPortal } from 'react-dom'
import * as Y from 'yjs'
import { analysisApi, type NamedVersion } from '../analysis/api'
import { api, ApiError } from '../api/http'
import type { ItemDto, SessionUser } from '../api/types'
import { attachmentApi } from '../attachments/api'
import type { BizItem } from '../biz/BizContext'
import type { RangeAnchor, ThreadView } from '../comments/types'
import { loadUsers } from '../lookups'
import type { Meta } from '../meta'
import { keyLabel, keymap } from '../keymap'
import { platform } from '../platform'
import { DrawingPreview } from '../drawing/DrawingPreview'
import { DrawingViewContext, type DrawingViewRenderer } from '../richtext/drawingView'
import { IoViewContext, type IoViewRenderer } from '../richtext/ioView'
import type { MarkdownOut } from '../richtext/markdown'
import type { RichNode } from '../richtext/value'
import { useSync } from '../sync/SyncContext'
import { seoulText } from '../time'
import { DocComments, inFilter, SelectionButton, selectedRange, useRangeThreads, type NoteFilter } from './DocComments'
import { exportDocument, fileSafe, importedDoc, putImported, readImport, useMarkdownOut, type Imported } from './docMarkdown'
import { DocEditor } from './DocEditor'
import { DocProvider, docUrl, type DocSnapshot } from './DocProvider'
import { IoView } from './IoView'
import { RangeMarks, setMarks } from './rangeMarks'
import { anchorOf } from './ranges'
import './doc.css'

/** GET /api/items/{id}/document/versions (req.doc.DocService.Version). */
export interface DocVersion {
  id: number
  seq: number
  madeAt: string
  madeBy: { id: number; name: string }
  people: { id: number; name: string }[]
  firstAt: string | null
  lastAt: string | null
  bytes: number
}

const HUE = '#868e96'
const NO_BIZ: BizItem[] = []
const NO_WATCH = () => () => {}

const errorText = (e: unknown) => (e instanceof ApiError ? e.message : '요청을 처리하지 못했습니다. 잠시 뒤 다시 해 보세요.')

/**
 * 문서: the item's co-edited document. Everyone signed in reads it; who may change what the item says writes in it, at
 * the same time as others, each one's caret shown with their name. A refused change (rights taken away meanwhile)
 * opens it again from what is stored. 버전 기록 lists the kept versions; one opens read-only, and 이 버전으로 되돌리기
 * puts its content back as one more change. An IO view in it shows the 화면's IO 항목 as they are now. 내보내기 saves it
 * as markdown with its pictures; 가져오기 puts a markdown (or a zip of one and its pictures) in as one change. Words
 * selected take a comment (댓글 by the selection, or keymap.comment); 문서 댓글 beside the document lists those threads,
 * and each open one is highlighted on its words wherever others' typing moves them; a change that writes the words
 * again (a join, a heading, a list, undo, a restored version, 가져오기) moves the anchor, saved by the side that made
 * it. `focus`: a thread to show (a note
 * of the bell); `watch`: the item's comments messages, ListStore.watchComments.
 */
export function DocTab({ item, me, meta, projectId, bizList = NO_BIZ, watch = NO_WATCH, focus = null }: {
  item: ItemDto; me: SessionUser | null; meta: Meta; projectId: number; bizList?: BizItem[]
  watch?: (cb: (itemId: number) => void) => () => void; focus?: number | null
}) {
  const [round, setRound] = useState(0)
  const [notice, setNotice] = useState<string | null>(null)
  const socket = useSync()
  const { out, onTable } = useMarkdownOut(projectId, item.id)
  // The IO views draw the 화면's IO 항목 live, the same list 하위 항목 edits.
  const io = useCallback<IoViewRenderer>(
    (screen) => <IoView screenId={screen ?? item.id} own={item} socket={socket} projectId={projectId} meta={meta} bizList={bizList} onTable={onTable} />,
    [item, socket, projectId, meta, bizList, onTable],
  )
  const drawn = useCallback<DrawingViewRenderer>(
    (doc) => <DrawingPreview doc={doc} screen={item} socket={socket} projectId={projectId} meta={meta} bizList={bizList} />,
    [item, socket, projectId, meta, bizList],
  )
  return (
    <IoViewContext.Provider value={io}>
      <DrawingViewContext.Provider value={drawn}>
        <DocSession key={`${item.id}:${round}`} item={item} me={me} notice={notice} out={out} notes={{ projectId, watch, focus }}
          onDenied={(reason) => {
            setNotice(`${reason} 저장된 내용으로 다시 열었습니다.`)
            setRound((r) => r + 1)
          }} />
      </DrawingViewContext.Provider>
    </IoViewContext.Provider>
  )
}

interface Session {
  doc: Y.Doc
  provider: DocProvider
}

/** What the comments on the text need from the page. */
interface NotesProps {
  projectId: number
  watch: (cb: (itemId: number) => void) => () => void
  focus: number | null
}

function DocSession({ item, me, notice, out, notes, onDenied }: {
  item: ItemDto; me: SessionUser | null; notice: string | null; out: () => MarkdownOut; notes: NotesProps; onDenied: (reason: string) => void
}) {
  const [session, setSession] = useState<Session | null>(null)
  const editor = useRef<Editor | null>(null)
  const denied = useRef(onDenied)
  denied.current = onDenied
  const outRef = useRef(out)
  outRef.current = out
  useEffect(() => {
    const doc = new Y.Doc()
    const provider = new DocProvider({
      url: docUrl(item.id),
      doc,
      markdown: () => outRef.current(),
      onDenied: (reason) => denied.current(reason),
    })
    setSession({ doc, provider })
    const away = () => provider.leave()
    const hidden = () => document.visibilityState === 'hidden' && provider.flush()
    window.addEventListener('pagehide', away)
    document.addEventListener('visibilitychange', hidden)
    return () => {
      window.removeEventListener('pagehide', away)
      document.removeEventListener('visibilitychange', hidden)
      provider.destroy()
      doc.destroy()
    }
  }, [item.id])
  if (!session) return <p className="meta">문서를 여는 중…</p>
  return <Live session={session} item={item} me={me} notice={notice} editor={editor} out={out} notes={notes} />
}

function statusText(s: DocSnapshot): string {
  switch (s.status) {
    case 'connecting':
      return '문서를 여는 중…'
    case 'syncing':
      return '다시 연결하는 중…'
    case 'offline':
      return s.canWrite ? '연결 끊김. 고친 내용은 다시 연결되면 보냅니다.' : '연결 끊김.'
    case 'gone':
      return '문서를 찾을 수 없습니다. 항목이 삭제되었을 수 있습니다.'
    case 'ended':
      return '로그인이 끝났습니다. 다시 로그인하세요.'
    case 'live':
      if (s.reconnected) return '다시 연결됨'
      if (!s.canWrite) return '읽기 전용'
      return s.unsaved > 0 ? '보내는 중…' : '저장됨'
  }
}

/** The other people in the document now, by their awareness: name and colour, once each. */
function usePeople(provider: DocProvider): { name: string; color: string }[] {
  const [people, setPeople] = useState<{ name: string; color: string }[]>([])
  useEffect(() => {
    const read = () => {
      const seen = new Map<string, { name: string; color: string }>()
      provider.awareness.getStates().forEach((state, client) => {
        const u = (state as { user?: { name?: unknown; color?: unknown; id?: unknown } }).user
        if (client === provider.doc.clientID || !u || typeof u.name !== 'string' || !u.name) return
        seen.set(String(u.id ?? u.name), { name: u.name, color: typeof u.color === 'string' ? u.color : HUE })
      })
      setPeople([...seen.values()])
    }
    read()
    provider.awareness.on('change', read)
    return () => provider.awareness.off('change', read)
  }, [provider])
  return people
}

function Live({ session, item, me, notice, editor, out, notes }: { session: Session; item: ItemDto; me: SessionUser | null;
  notice: string | null; editor: RefObject<Editor | null>; out: () => MarkdownOut; notes: NotesProps }) {
  const snap = useSyncExternalStore(session.provider.subscribe, session.provider.getSnapshot)
  const people = usePeople(session.provider)
  const [side, setSide] = useState<'versions' | 'comments' | null>(null)
  const [note, setNote] = useState<string | null>(null)
  const [ed, setEd] = useState<Editor | null>(null)
  const onEditor = useCallback((e: Editor | null) => {
    editor.current = e
    setEd(e)
  }, [editor])
  const { threads, error: threadsError, reload, move } = useRangeThreads(item.id, notes.watch)
  const [filter, setFilter] = useState<NoteFilter>('open')
  const [active, setActive] = useState<number | null>(null)
  /** The document scrolls to the active thread's words once they are drawn. */
  const [revealing, setRevealing] = useState(false)
  const [draft, setDraft] = useState<{ anchor: RangeAnchor; key: number } | null>(null)
  const openCount = threads?.filter((t) => t.resolvedAt === null).length ?? 0

  const show = (id: number, reveal: boolean) => {
    const t = threads?.find((x) => x.id === id)
    setSide('comments')
    if (t && !inFilter(t, filter, me)) setFilter(t.resolvedAt ? 'resolved' : 'open')
    setActive(id)
    setRevealing(reveal)
  }
  const startDraft = () => {
    const e = editor.current
    if (!e || e.isDestroyed) return
    const r = selectedRange(e)
    const anchor = r && anchorOf(e.state, r.from, r.to)
    if (!anchor) {
      setNote('댓글을 달 글을 먼저 고르세요.')
      return
    }
    setNote(null)
    setDraft({ anchor, key: Date.now() })
    setSide('comments')
    setFilter('open')
  }
  const actions = useRef({ show, startDraft, move })
  actions.current = { show, startDraft, move }
  const extensions = useMemo(() => [RangeMarks.configure({
    onOpen: (id) => actions.current.show(id, false),
    onComment: () => actions.current.startDraft(),
    onMove: (id, from, to) => actions.current.move(id, from, to),
  })], [])

  // Every thread keeps its words; open ones are marked, a resolved one only while it is picked in a list that shows it.
  useEffect(() => {
    if (!ed || ed.isDestroyed) return
    const picked = (t: ThreadView) => t.id === active && side === 'comments' && inFilter(t, filter, me)
    setMarks(ed.view, { marks: (threads ?? []).map((t) => ({ id: t.id, anchor: t.anchor, hidden: t.resolvedAt !== null && !picked(t) })), active })
  }, [ed, threads, active, side, filter, me])
  useEffect(() => {
    if (ed && !ed.isDestroyed) setMarks(ed.view, { draft: draft?.anchor ?? null })
  }, [ed, draft])
  useEffect(() => {
    if (!ed || active === null || !revealing) return
    const reveal = () => {
      const el = ed.isDestroyed ? null : ed.view.dom.querySelector(`[data-thread="${active}"]`)
      if (!el) return
      el.scrollIntoView?.({ block: 'center' })
      setRevealing(false)
    }
    reveal()
    ed.on('transaction', reveal)
    return () => {
      ed.off('transaction', reveal)
    }
  }, [ed, active, revealing])
  // The panel opens by itself once, when the document has open threads, and on the thread a note of the bell names.
  const opened = useRef(false)
  useEffect(() => {
    if (opened.current || !threads) return
    opened.current = true
    if (threads.some((t) => t.resolvedAt === null)) setSide((s) => s ?? 'comments')
  }, [threads])
  const shownFocus = useRef<number | null>(null)
  useEffect(() => {
    if (notes.focus === null || !threads || shownFocus.current === notes.focus) return
    shownFocus.current = notes.focus
    actions.current.show(notes.focus, true)
  }, [notes.focus, threads])
  const [busy, setBusy] = useState<string | null>(null)
  const [asking, setAsking] = useState<Imported | null>(null)
  const fileRef = useRef<HTMLInputElement>(null)
  const started = snap.status !== 'connecting'
  const editable = started && snap.canWrite && snap.status !== 'gone' && snap.status !== 'ended'
  const upload = editable ? (file: File) => attachmentApi.toItem(item.id, file).then((a) => a.id) : undefined
  const down = snap.status === 'offline' || snap.status === 'syncing'
  // A writer who opens an empty document (a new one) can type at once. The editor's own effect has set the ref by now.
  const focused = useRef(false)
  useEffect(() => {
    const ed = editor.current
    if (focused.current || !ed || ed.isDestroyed || snap.status !== 'live' || !editable || !ed.isEmpty) return
    focused.current = true
    ed.commands.focus('end')
  }, [editor, snap.status, editable])

  const exportIt = async () => {
    const ed = editor.current
    if (!ed || ed.isDestroyed) return
    setNote(null)
    setBusy('내보내는 중…')
    try {
      const { name, zip } = await exportDocument(ed.getJSON() as RichNode, fileSafe(`${item.code} ${item.name ?? ''}`), out())
      await platform.saveFile(name, zip)
    } catch (e) {
      setNote(errorText(e))
    } finally {
      setBusy(null)
    }
  }

  const put = async (imp: Imported, how: 'append' | 'replace') => {
    setAsking(null)
    if (!upload) return
    setBusy('가져오는 중…')
    try {
      const doc = await importedDoc(imp, upload, await loadUsers().catch(() => []), setNote)
      const ed = editor.current
      if (ed && !ed.isDestroyed && ed.isEditable) putImported(ed, doc, how)
    } catch (e) {
      setNote(errorText(e))
    } finally {
      setBusy(null)
    }
  }

  const importIt = async (file: File) => {
    setNote(null)
    setBusy('가져오는 중…')
    let imp: Imported
    try {
      imp = await readImport(file)
    } catch (e) {
      setNote(e instanceof Error && e.message ? e.message : '파일을 읽지 못했습니다.')
      setBusy(null)
      return
    }
    setBusy(null)
    if (editor.current?.isEmpty) void put(imp, 'replace')
    else setAsking(imp)
  }

  return (
    <div className="doctab">
      <div className="docbar">
        <span className={`docstatus${down ? ' down' : snap.reconnected ? ' back' : ''}`} role="status" aria-live="polite">{statusText(snap)}</span>
        {people.length > 0 && (
          <span className="docpeople" aria-label="함께 보는 사람">
            {people.map((p) => <span key={p.name} className="docperson" style={{ borderColor: p.color }}>{p.name}</span>)}
          </span>
        )}
        <div className="grow" />
        {busy && <span className="meta" role="status">{busy}</span>}
        {editable && (
          <>
            <button type="button" className="btn ghost sm" disabled={busy !== null} title=".md 파일, 또는 .md와 그림을 담은 zip을 문서에 넣기"
              onClick={() => fileRef.current?.click()}>가져오기</button>
            <input ref={fileRef} type="file" hidden aria-label="가져올 파일" accept=".md,.markdown,.zip,text/markdown,application/zip"
              onChange={(e) => {
                const file = e.target.files?.[0]
                e.target.value = ''
                if (file) void importIt(file)
              }} />
          </>
        )}
        <button type="button" className="btn ghost sm" disabled={busy !== null || !started} title="문서를 .md 파일과 그림을 담은 zip으로 받기"
          onClick={() => void exportIt()}>내보내기</button>
        <button type="button" className="btn ghost sm" aria-expanded={side === 'comments'} title="문서의 글에 단 댓글"
          onClick={() => setSide((s) => (s === 'comments' ? null : 'comments'))}>
          댓글{openCount > 0 && <span className="tcount"> {openCount}</span>}
        </button>
        <button type="button" className="btn ghost sm" aria-expanded={side === 'versions'}
          onClick={() => setSide((s) => (s === 'versions' ? null : 'versions'))}>버전 기록</button>
      </div>
      {asking && <ImportChoice onClose={() => setAsking(null)} onChoose={(how) => void put(asking, how)} />}
      {notice && <p className="meta" role="status">{notice}</p>}
      {note && <p className="error" role="alert">{note}</p>}
      {snap.status === 'gone' ? null : (
        <div className={side ? 'docsplit' : 'docone'}>
          {started ? (
            <div className="docmain">
              <DocEditor doc={session.doc} provider={session.provider} editable={editable} label="문서"
                user={me ? { name: me.displayName, color: HUE } : undefined} upload={upload} onError={setNote} extensions={extensions}
                onEditor={onEditor} />
              {ed && !draft && <SelectionButton editor={ed} onComment={startDraft} />}
            </div>
          ) : <p className="meta">문서를 여는 중…</p>}
          {side === 'comments' && (
            <DocComments item={item} me={me} projectId={notes.projectId} editor={ed} threads={threads} error={threadsError}
              filter={filter} onFilter={setFilter} active={active} onPick={(id) => show(id, true)} draft={draft}
              onDraftDone={(made) => {
                setDraft(null)
                if (made === null) return
                reload()
                setActive(made)
              }}
              onChanged={reload} onClose={() => setSide(null)} />
          )}
          {side === 'versions' && (
            <Versions itemId={item.id} canRestore={editable} onClose={() => setSide(null)} onRestore={(json) => {
              const ed = editor.current
              if (!ed || ed.isDestroyed) return
              ed.commands.setContent(json)
              setNote(null)
            }} />
          )}
        </div>
      )}
    </div>
  )
}

/** Where imported content goes when the document already has some: after it, or in its place. */
function ImportChoice({ onChoose, onClose }: { onChoose: (how: 'append' | 'replace') => void; onClose: () => void }) {
  const titleId = useId()
  const first = useRef<HTMLButtonElement>(null)
  useEffect(() => first.current?.focus(), [])
  return createPortal(
    <div className="backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="dialog card" role="dialog" aria-modal="true" aria-labelledby={titleId} onKeyDown={(e) => {
        if (e.key === 'Escape') {
          e.preventDefault()
          onClose()
        }
      }}>
        <h3 id={titleId}>가져오기</h3>
        <p>문서에 이미 내용이 있습니다. 가져온 내용을 어디에 넣을까요?</p>
        <p className="meta">바꾸기를 해도 지금 내용은 {keyLabel(String(keymap.undo))}로 다시 살릴 수 있습니다.</p>
        <div className="mactions">
          <div className="grow" />
          <button type="button" className="btn" onClick={onClose}>취소</button>
          <button type="button" className="btn" onClick={() => onChoose('replace')}>바꾸기</button>
          <button ref={first} type="button" className="btn primary" onClick={() => onChoose('append')}>끝에 붙이기</button>
        </div>
      </div>
    </div>,
    document.body,
  )
}

function Versions({ itemId, canRestore, onRestore, onClose }: { itemId: number; canRestore: boolean; onRestore: (json: object) => void;
  onClose: () => void }) {
  const [list, setList] = useState<DocVersion[] | null>(null)
  const [named, setNamed] = useState<NamedVersion[]>([])
  const [error, setError] = useState<string | null>(null)
  const [shown, setShown] = useState<Shown | null>(null)
  const [restored, setRestored] = useState(false)
  const viewer = useRef<Editor | null>(null)
  useEffect(() => {
    let live = true
    api.get<DocVersion[]>(`/api/items/${itemId}/document/versions`).then((l) => live && setList(l), (e) => live && setError(errorText(e)))
    // a rerun of a 현행 분석 keeps its document beside one someone wrote in, under the run's name
    analysisApi.named(itemId).then((l) => live && setNamed(l), () => {})
    return () => {
      live = false
    }
  }, [itemId])
  useEffect(() => () => shown?.doc.destroy(), [shown])

  const show = async (key: string, label: string, at: string, load: () => Promise<Blob>, onRestored: () => void) => {
    setError(null)
    setRestored(false)
    try {
      const blob = await load()
      const doc = new Y.Doc()
      Y.applyUpdate(doc, new Uint8Array(await blob.arrayBuffer()))
      setShown({ key, label, at, doc, onRestored })
    } catch (e) {
      setError(errorText(e))
    }
  }
  const when = (v: DocVersion) => seoulText(v.lastAt ?? v.madeAt)
  const showVersion = (v: DocVersion) => void show(`v${v.id}`, `${when(v)} 버전`, v.lastAt ?? v.madeAt,
    () => api.get<Blob>(`/api/items/${itemId}/document/versions/${v.id}`),
    // the mark keeps this version through the next week's thinning (req.doc.DocThinner); a failed one changes nothing shown
    () => void api.post(`/api/items/${itemId}/document/versions/${v.id}/restored`).catch(() => {}))
  const showNamed = (n: NamedVersion) => void show(`n${n.id}`, n.name, n.madeAt, () => analysisApi.namedData(itemId, n.id),
    // restoring it applies the 현행 분석's proposal, so its mark goes (for a BA of the 업무; for others it stays)
    () => void analysisApi.apply(itemId, 'document').catch(() => {}))
  return (
    <aside className="docversions" aria-label="버전 기록">
      <div className="docvhead">
        <h4>버전 기록</h4>
        <button type="button" className="btn ghost sm" onClick={onClose}>닫기</button>
      </div>
      {error && <p className="error" role="alert">{error}</p>}
      {named.length > 0 && (
        <ul className="docvlist" aria-label="이름 붙은 버전">
          {named.map((n) => (
            <li key={n.id}>
              <button type="button" className={shown?.key === `n${n.id}` ? 'docv on' : 'docv'} aria-pressed={shown?.key === `n${n.id}`}
                onClick={() => showNamed(n)}>
                <span className="docvwhen">{n.name}</span>
                <span className="meta">{seoulText(n.madeAt)} · 사람이 쓴 문서라 덮어쓰지 않고 남긴 현행 분석</span>
              </button>
            </li>
          ))}
        </ul>
      )}
      {list === null ? <p className="meta">불러오는 중…</p> : list.length === 0
        ? <p className="meta">아직 남은 버전이 없습니다. 고친 뒤 1분쯤 지나면 버전이 남습니다.</p>
        : (
          <ul className="docvlist">
            {list.map((v) => (
              <li key={v.id}>
                <button type="button" className={shown?.key === `v${v.id}` ? 'docv on' : 'docv'} aria-pressed={shown?.key === `v${v.id}`}
                  onClick={() => showVersion(v)}>
                  <span className="docvwhen">{when(v)}</span>
                  <span className="meta">{v.people.map((p) => p.name).join(', ')}</span>
                </button>
              </li>
            ))}
          </ul>
        )}
      {shown && (
        <div className="docvview">
          <p className="meta">{shown.label}입니다. 읽기만 할 수 있습니다. 항목과 사람은 그때 이름으로 보이고, 마우스를 올리면 지금 이름이 보입니다.</p>
          <DocEditor key={shown.key} doc={shown.doc} editable={false} label={shown.label} asOf={shown.at} onEditor={(e) => {
            viewer.current = e
          }} />
          {canRestore && (
            <button type="button" className="btn sm" onClick={() => {
              if (!viewer.current) return
              onRestore(viewer.current.getJSON())
              setRestored(true)
              shown.onRestored()
            }}>이 버전으로 되돌리기</button>
          )}
          {restored && <p className="meta" role="status">되돌렸습니다. 지금 내용은 {keyLabel(String(keymap.undo))}로 다시 살릴 수 있습니다.</p>}
        </div>
      )}
    </aside>
  )
}

/** A version open in 버전 기록: a kept one or a 현행 분석's named one, and what restoring it tells the server. */
interface Shown {
  key: string
  label: string
  /** When it was: its chips name items and people as they were then. */
  at: string
  doc: Y.Doc
  onRestored: () => void
}

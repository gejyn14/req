import type { Editor } from '@tiptap/react'
import { useCallback, useEffect, useId, useRef, useState, useSyncExternalStore, type RefObject } from 'react'
import { createPortal } from 'react-dom'
import * as Y from 'yjs'
import { api, ApiError } from '../api/http'
import type { ItemDto, SessionUser } from '../api/types'
import { attachmentApi } from '../attachments/api'
import type { BizItem } from '../biz/BizContext'
import { loadUsers, type UserRef } from '../lookups'
import type { Meta } from '../meta'
import { platform } from '../platform'
import { IoViewContext, type IoViewRenderer } from '../richtext/ioView'
import { toMarkdown, type IoTable, type MarkdownOut } from '../richtext/markdown'
import type { RichNode } from '../richtext/value'
import { useSync } from '../sync/SyncContext'
import { seoulText } from '../time'
import { exportDocument, fileSafe, importedDoc, markdownOut, putImported, readImport, type Imported } from './docMarkdown'
import { DocEditor } from './DocEditor'
import { DocProvider, type DocSnapshot } from './DocProvider'
import { IoView } from './IoView'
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

export const docUrl = (itemId: number) => `${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws/doc/${itemId}`

const HUE = '#868e96'
const NO_BIZ: BizItem[] = []

const errorText = (e: unknown) => (e instanceof ApiError ? e.message : '요청을 처리하지 못했습니다.')

/**
 * 문서: the item's co-edited document. Everyone signed in reads it; who may change what the item says writes in it, at
 * the same time as others, each one's caret shown with their name. A refused change (rights taken away meanwhile)
 * opens it again from what is stored. 버전 기록 lists the kept versions; one opens read-only, and 이 버전으로 되돌리기
 * puts its content back as one more change. An IO view in it shows the 화면's IO 항목 as they are now. 내보내기 saves it
 * as markdown with its pictures; 가져오기 puts a markdown (or a zip of one and its pictures) in as one change.
 */
export function DocTab({ item, me, meta, projectId, bizList = NO_BIZ }: {
  item: ItemDto; me: SessionUser | null; meta: Meta; projectId: number; bizList?: BizItem[]
}) {
  const [round, setRound] = useState(0)
  const [notice, setNotice] = useState<string | null>(null)
  const socket = useSync()
  const tables = useRef(new Map<number, IoTable>())
  const users = useRef<UserRef[] | null>(null)
  useEffect(() => {
    let live = true
    loadUsers().then((list) => {
      if (live) users.current = list
    }, () => {})
    return () => {
      live = false
    }
  }, [])
  const onTable = useCallback((screen: number, table: IoTable) => {
    tables.current.set(screen, table)
  }, [])
  // The IO views draw the 화면's IO 항목 live, the same list 하위 항목 edits.
  const io = useCallback<IoViewRenderer>(
    (screen) => <IoView screenId={screen ?? item.id} own={item} socket={socket} projectId={projectId} meta={meta} bizList={bizList} onTable={onTable} />,
    [item, socket, projectId, meta, bizList, onTable],
  )
  const out = useCallback(() => markdownOut(projectId, item.id, () => users.current, tables.current), [projectId, item.id])
  return (
    <IoViewContext.Provider value={io}>
      <DocSession key={`${item.id}:${round}`} item={item} me={me} notice={notice} out={out} onDenied={(reason) => {
        setNotice(`${reason} 저장된 내용으로 다시 열었습니다.`)
        setRound((r) => r + 1)
      }} />
    </IoViewContext.Provider>
  )
}

interface Session {
  doc: Y.Doc
  provider: DocProvider
}

function DocSession({ item, me, notice, out, onDenied }: {
  item: ItemDto; me: SessionUser | null; notice: string | null; out: () => MarkdownOut; onDenied: (reason: string) => void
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
      readable: () => {
        const ed = editor.current
        if (!ed || ed.isDestroyed) return null
        const json = ed.getJSON() as RichNode
        return { doc: json, markdown: toMarkdown(json, outRef.current()).markdown }
      },
      onDenied: (reason) => denied.current(reason),
    })
    setSession({ doc, provider })
    const away = () => provider.leave()
    window.addEventListener('pagehide', away)
    return () => {
      window.removeEventListener('pagehide', away)
      provider.destroy()
      doc.destroy()
    }
  }, [item.id])
  if (!session) return <p className="meta">문서를 여는 중…</p>
  return <Live session={session} item={item} me={me} notice={notice} editor={editor} out={out} />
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

function Live({ session, item, me, notice, editor, out }: { session: Session; item: ItemDto; me: SessionUser | null; notice: string | null;
  editor: RefObject<Editor | null>; out: () => MarkdownOut }) {
  const snap = useSyncExternalStore(session.provider.subscribe, session.provider.getSnapshot)
  const people = usePeople(session.provider)
  const [versions, setVersions] = useState(false)
  const [note, setNote] = useState<string | null>(null)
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
        <button type="button" className="btn ghost sm" aria-expanded={versions} onClick={() => setVersions((v) => !v)}>버전 기록</button>
      </div>
      {asking && <ImportChoice onClose={() => setAsking(null)} onChoose={(how) => void put(asking, how)} />}
      {notice && <p className="meta" role="status">{notice}</p>}
      {note && <p className="error" role="alert">{note}</p>}
      {snap.status === 'gone' ? null : (
        <div className={versions ? 'docsplit' : 'docone'}>
          {started
            ? <DocEditor doc={session.doc} provider={session.provider} editable={editable} label="문서"
                user={me ? { name: me.displayName, color: HUE } : undefined} upload={upload} onError={setNote}
                onEditor={(e) => {
                  editor.current = e
                }} />
            : <p className="meta">문서를 여는 중…</p>}
          {versions && (
            <Versions itemId={item.id} canRestore={editable} onClose={() => setVersions(false)} onRestore={(json) => {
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
        <p className="meta">바꾸기를 해도 지금 내용은 Ctrl+Z로 다시 살릴 수 있습니다.</p>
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
  const [error, setError] = useState<string | null>(null)
  const [shown, setShown] = useState<{ v: DocVersion; doc: Y.Doc } | null>(null)
  const [restored, setRestored] = useState(false)
  const viewer = useRef<Editor | null>(null)
  useEffect(() => {
    let live = true
    api.get<DocVersion[]>(`/api/items/${itemId}/document/versions`).then((l) => live && setList(l), (e) => live && setError(errorText(e)))
    return () => {
      live = false
    }
  }, [itemId])
  useEffect(() => () => shown?.doc.destroy(), [shown])

  const show = async (v: DocVersion) => {
    setError(null)
    setRestored(false)
    try {
      const blob = await api.get<Blob>(`/api/items/${itemId}/document/versions/${v.id}`)
      const doc = new Y.Doc()
      Y.applyUpdate(doc, new Uint8Array(await blob.arrayBuffer()))
      setShown({ v, doc })
    } catch (e) {
      setError(errorText(e))
    }
  }
  const when = (v: DocVersion) => seoulText(v.lastAt ?? v.madeAt)
  return (
    <aside className="docversions" aria-label="버전 기록">
      <div className="docvhead">
        <h4>버전 기록</h4>
        <button type="button" className="btn ghost sm" onClick={onClose}>닫기</button>
      </div>
      {error && <p className="error" role="alert">{error}</p>}
      {list === null ? <p className="meta">불러오는 중…</p> : list.length === 0
        ? <p className="meta">아직 남은 버전이 없습니다. 고친 뒤 1분쯤 지나면 버전이 남습니다.</p>
        : (
          <ul className="docvlist">
            {list.map((v) => (
              <li key={v.id}>
                <button type="button" className={shown?.v.id === v.id ? 'docv on' : 'docv'} aria-pressed={shown?.v.id === v.id} onClick={() => void show(v)}>
                  <span className="docvwhen">{when(v)}</span>
                  <span className="meta">{v.people.map((p) => p.name).join(', ')}</span>
                </button>
              </li>
            ))}
          </ul>
        )}
      {shown && (
        <div className="docvview">
          <p className="meta">{when(shown.v)} 버전입니다. 읽기만 할 수 있습니다.</p>
          <DocEditor key={shown.v.id} doc={shown.doc} editable={false} label={`${when(shown.v)} 버전`} onEditor={(e) => {
            viewer.current = e
          }} />
          {canRestore && (
            <button type="button" className="btn sm" onClick={() => {
              if (!viewer.current) return
              onRestore(viewer.current.getJSON())
              setRestored(true)
              // the mark keeps this version through the next week's thinning (req.doc.DocThinner); a failed one changes nothing shown
              api.post(`/api/items/${itemId}/document/versions/${shown.v.id}/restored`).catch(() => {})
            }}>이 버전으로 되돌리기</button>
          )}
          {restored && <p className="meta" role="status">되돌렸습니다. 지금 내용은 Ctrl+Z로 다시 살릴 수 있습니다.</p>}
        </div>
      )}
    </aside>
  )
}

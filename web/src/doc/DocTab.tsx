import type { Editor } from '@tiptap/react'
import { useCallback, useEffect, useRef, useState, useSyncExternalStore, type RefObject } from 'react'
import * as Y from 'yjs'
import { api, ApiError } from '../api/http'
import type { ItemDto, SessionUser } from '../api/types'
import { attachmentApi } from '../attachments/api'
import type { BizItem } from '../biz/BizContext'
import type { Meta } from '../meta'
import { IoViewContext, type IoViewRenderer } from '../richtext/ioView'
import { useSync } from '../sync/SyncContext'
import { seoulText } from '../time'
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
 * puts its content back as one more change. An IO view in it shows the 화면's IO 항목 as they are now.
 */
export function DocTab({ item, me, meta, projectId, bizList = NO_BIZ }: {
  item: ItemDto; me: SessionUser | null; meta: Meta; projectId: number; bizList?: BizItem[]
}) {
  const [round, setRound] = useState(0)
  const [notice, setNotice] = useState<string | null>(null)
  const socket = useSync()
  // The IO views draw the 화면's IO 항목 live, the same list 하위 항목 edits.
  const io = useCallback<IoViewRenderer>(
    (screen) => <IoView screenId={screen ?? item.id} own={item} socket={socket} projectId={projectId} meta={meta} bizList={bizList} />,
    [item, socket, projectId, meta, bizList],
  )
  return (
    <IoViewContext.Provider value={io}>
      <DocSession key={`${item.id}:${round}`} item={item} me={me} notice={notice} onDenied={(reason) => {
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

function DocSession({ item, me, notice, onDenied }: { item: ItemDto; me: SessionUser | null; notice: string | null; onDenied: (reason: string) => void }) {
  const [session, setSession] = useState<Session | null>(null)
  const editor = useRef<Editor | null>(null)
  const denied = useRef(onDenied)
  denied.current = onDenied
  useEffect(() => {
    const doc = new Y.Doc()
    const provider = new DocProvider({
      url: docUrl(item.id),
      doc,
      readable: () => (editor.current && !editor.current.isDestroyed ? editor.current.getJSON() : null),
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
  return <Live session={session} item={item} me={me} notice={notice} editor={editor} />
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

function Live({ session, item, me, notice, editor }: { session: Session; item: ItemDto; me: SessionUser | null; notice: string | null;
  editor: RefObject<Editor | null> }) {
  const snap = useSyncExternalStore(session.provider.subscribe, session.provider.getSnapshot)
  const people = usePeople(session.provider)
  const [versions, setVersions] = useState(false)
  const [note, setNote] = useState<string | null>(null)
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
        <button type="button" className="btn ghost sm" aria-expanded={versions} onClick={() => setVersions((v) => !v)}>버전 기록</button>
      </div>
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

import { useCallback, useEffect, useState } from 'react'
import { useNavigate } from 'react-router'
import { api, ApiError } from '../api/http'
import type { InboxPage, ItemLabel, NotificationView, Todo } from '../api/types'
import { noteLink } from '../notify/osNotify'
import { seoulText } from '../time'
import { Popup } from '../ui/Popup'
import { RecheckGroups } from './RecheckGroups'
import { tab, Tablist } from '../ui/Tablist'

export type InboxView = 'notes' | 'confirm' | 'recheck'

const failed = (e: unknown, what: string) => (e instanceof ApiError ? e.message : `${what}을 불러오지 못했습니다.`)

/**
 * The bell's panel: 알림 (newest first, 50 a page), 확인 대기 and 영향확인 대기 (computed by the server as things are
 * now), opened on `initial`. Opening a notification marks it read; `onRead` asks for the unread count again.
 */
export function InboxPanel({ projectId, initial = 'notes', button, onClose, onRead }: {
  projectId: number
  initial?: InboxView
  /** The bell: the panel opens under it, and Esc gives it the focus back. */
  button: HTMLElement
  onClose: () => void
  onRead: () => void
}) {
  const navigate = useNavigate()
  const [view, setView] = useState<InboxView>(initial)
  const [notes, setNotes] = useState<NotificationView[] | null>(null)
  const [next, setNext] = useState<string | null>(null)
  const [todo, setTodo] = useState<Todo | null>(null)
  const [error, setError] = useState<string | null>(null)
  const base = `/api/projects/${projectId}/notifications`

  const loadTodo = useCallback(() => {
    api.get<Todo>(`/api/projects/${projectId}/todo`).then(setTodo, (e) => setError(failed(e, '할 일')))
  }, [projectId])
  useEffect(() => {
    api.get<InboxPage>(base).then((p) => {
      setNotes(p.items)
      setNext(p.next)
    }, (e) => setError(failed(e, '알림')))
    loadTodo()
  }, [base, loadTodo])

  const more = () => {
    if (!next) return
    api.get<InboxPage>(`${base}?before=${encodeURIComponent(next)}`).then((p) => {
      setNotes((n) => [...(n ?? []), ...p.items])
      setNext(p.next)
    }, (e) => setError(failed(e, '알림')))
  }

  const go = (item: ItemLabel, tab?: 'history') => {
    onClose()
    navigate(`/items/${item.id}${tab ? `?tab=${tab}` : ''}`)
  }

  const openNote = (n: NotificationView) => {
    if (!n.read) {
      setNotes((all) => all?.map((x) => (x.id === n.id ? { ...x, read: true } : x)) ?? null)
      api.post(`/api/notifications/${n.id}/read`).then(onRead, () => {})
    }
    if (n.opens === 'recheck') {
      setView('recheck')
    } else {
      onClose()
      navigate(noteLink(n))
    }
  }

  const readAll = () => {
    api.post(`${base}/read-all`).then(() => {
      setNotes((all) => all?.map((x) => ({ ...x, read: true })) ?? null)
      onRead()
    }, (e) => setError(e instanceof ApiError ? e.message : '읽음으로 바꾸지 못했습니다.'))
  }

  const ack = (sourceId: number) => {
    api.post(`/api/impact/sources/${sourceId}/ack`).then(() => {
      loadTodo()
      onRead()
    }, (e) => setError(e instanceof ApiError ? e.message : '확인하지 못했습니다.'))
  }

  const tabs: { view: InboxView; label: string; count?: number }[] = [
    { view: 'notes', label: '알림' },
    { view: 'confirm', label: '확인 대기', count: todo?.confirm.length },
    { view: 'recheck', label: '영향확인 대기', count: todo?.recheck.reduce((n, g) => n + g.count, 0) },
  ]

  return (
    <Popup label="알림" role="dialog" anchor={button} align="end" width={440} trigger={button} className="inboxpanel" onClose={onClose}>
      <div className="inboxhead">
        <Tablist label="알림 보기" className="inboxtabs">
          {tabs.map((t) => (
            <button key={t.view} type="button" {...tab(view === t.view)} onClick={() => setView(t.view)}>
              {t.label}
              {t.count !== undefined && <> <span className="tabcount">{t.count}</span></>}
            </button>
          ))}
        </Tablist>
        {view === 'notes' && (
          <button type="button" className="btn ghost sm" onClick={readAll}>모두 읽음</button>
        )}
      </div>
      {error && <p className="error" role="alert">{error}</p>}
      <div className="inboxbody" role="tabpanel">
        {view === 'notes' && (notes === null ? <p className="empty">불러오는 중…</p> : (
          <>
            {notes.length === 0 && <p className="empty">알림이 없습니다</p>}
            <ul className="notes">
              {notes.map((n) => (
                <li key={n.id} className={n.read ? undefined : 'unread'}>
                  <button type="button" className="note" onClick={() => openNote(n)}>
                    <span className="nsum">{n.summary}</span>
                    {n.changes && <span className="nchanges">{n.changes}</span>}
                    <span className="nmeta">
                      <span className="tcode">{n.item.code}</span> {n.item.name} · {seoulText(n.at)}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
            {next && <button type="button" className="btn ghost sm more" onClick={more}>더 보기</button>}
          </>
        ))}
        {view === 'confirm' && (todo === null ? <p className="empty">불러오는 중…</p> : (
          <>
            {todo.confirm.length === 0 && <p className="empty">확인할 요구사항이 없습니다</p>}
            <ul className="notes">
              {todo.confirm.map((c) => (
                <li key={c.item.id}>
                  <button type="button" className="note" onClick={() => go(c.item)}>
                    <span className="nsum"><span className="tcode">{c.item.code}</span> {c.item.name}</span>
                    <span className="nmeta">{c.requestedBy.name} 요청 · {seoulText(c.requestedAt)}</span>
                  </button>
                </li>
              ))}
            </ul>
          </>
        ))}
        {view === 'recheck' && (todo === null ? <p className="empty">불러오는 중…</p> : (
          <>
            {todo.recheck.length === 0 && <p className="empty">영향확인할 항목이 없습니다</p>}
            <RecheckGroups groups={todo.recheck} onOpen={go} onAck={ack} onSame={() => {
              loadTodo()
              onRead()
            }} />
          </>
        ))}
      </div>
    </Popup>
  )
}

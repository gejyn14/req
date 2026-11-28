import { useEffect, useState } from 'react'
import { ApiError } from '../api/http'
import type { ItemDto } from '../api/types'
import { anchorLabel } from '../comments/anchors'
import { commentApi } from '../comments/api'
import { MentionText } from '../comments/MentionText'
import type { PanelFilter, ThreadView } from '../comments/types'
import type { ColumnDef } from '../grid/columns'
import { keymap, matches } from '../keymap'
import { seoulText } from '../time'
import { ErrorNote, Loading } from '../ui/State'
import { useNames } from '../useLookups'
import { tab, Tablist } from '../ui/Tablist'

const FILTERS: { value: PanelFilter; label: string }[] = [
  { value: 'open', label: '열림' }, { value: 'resolved', label: '해결됨' }, { value: 'mentioned', label: '나를 부른 댓글' },
]
/** Changes come in bursts (a busy list): one load after they settle. */
const RELOAD_MS = 400

export interface CommentsPanelProps {
  projectId: number
  type: string
  columns: ColumnDef[] | null
  /** The list's live rows: a thread of a row not among them (deleted meanwhile) is left out. */
  items: ReadonlyMap<number, ItemDto>
  /** ListStore.watchComments of the list: after its comments messages settle, the panel loads again. */
  watch: (cb: (itemId: number) => void) => () => void
  /** A thread was clicked: the list selects its row and cell and opens the drawer on 댓글. */
  onPick: (t: ThreadView) => void
  onClose: () => void
}

/** The list's 댓글 panel: its threads with the newest activity first, as 열림, 해결됨 or 나를 부른 댓글. */
export function CommentsPanel({ projectId, type, columns, items, watch, onPick, onClose }: CommentsPanelProps) {
  const { users } = useNames(projectId)
  const [filter, setFilter] = useState<PanelFilter>('open')
  const [threads, setThreads] = useState<ThreadView[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [tick, setTick] = useState(0)
  useEffect(() => {
    let t: ReturnType<typeof setTimeout> | null = null
    const off = watch(() => {
      if (t) clearTimeout(t)
      t = setTimeout(() => setTick((n) => n + 1), RELOAD_MS)
    })
    return () => {
      off()
      if (t) clearTimeout(t)
    }
  }, [watch])
  useEffect(() => {
    let live = true
    commentApi.forList(projectId, type, filter).then(
      (list) => {
        if (!live) return
        setThreads(list)
        setError(null)
      },
      (e) => live && setError(e instanceof ApiError ? e.message : '댓글을 불러오지 못했습니다. 새로 고쳐 보세요.'),
    )
    return () => {
      live = false
    }
  }, [projectId, type, filter, tick])

  const shown = threads?.filter((t) => items.has(t.item.id)) ?? null
  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.defaultPrevented || !matches(e.nativeEvent, keymap.closePanel)) return
    e.preventDefault()
    onClose()
  }

  return (
    <aside className="cpanel" aria-label="댓글" onKeyDown={onKeyDown}>
      <header className="dhead">
        <h3 className="dtitle">댓글</h3>
        <button type="button" className="btn sm" onClick={onClose}>닫기</button>
      </header>
      <Tablist label="댓글 보기">
        {FILTERS.map((f) => (
          <button key={f.value} type="button" {...tab(f.value === filter)} className={f.value === filter ? 'on' : undefined}
            onClick={() => {
              setThreads(null)
              setFilter(f.value)
            }}>{f.label}</button>
        ))}
      </Tablist>
      <div className="dbody">
        {error && <ErrorNote>{error}</ErrorNote>}
        {!shown ? <Loading /> : shown.length === 0 ? <p className="meta">댓글이 없습니다.</p> : (
          <ul className="cplist">
            {shown.map((t) => {
              const head = t.comments.find((c) => !c.deleted)
              const replies = t.comments.filter((c) => !c.deleted).length - 1
              return (
                <li key={t.id}>
                  <button type="button" className="cpitem" onClick={() => onPick(t)}>
                    <span className="cptitle">
                      <span className="tcode">{t.item.code}</span>
                      {t.item.name && <span className="cpname">{t.item.name}</span>}
                    </span>
                    <span className="canchor">{anchorLabel(t, columns)}</span>
                    {head?.body && <span className="cpbody"><MentionText body={head.body} users={users} /></span>}
                    <span className="meta">
                      {head ? users.get(head.authorId) ?? `#${head.authorId}` : ''} · {seoulText(t.lastActivityAt)}
                      {replies > 0 ? ` · 답글 ${replies}` : ''}
                    </span>
                  </button>
                </li>
              )
            })}
          </ul>
        )}
      </div>
    </aside>
  )
}

import { useEffect, useRef, useState, type ReactNode } from 'react'
import { ApiError } from '../api/http'
import { attachmentApi } from '../attachments/api'
import { CommentFiles } from '../attachments/FileList'
import { CopyLink } from '../CopyLink'
import { seoulText } from '../time'
import { ConfirmDialog } from '../ui/Dialog'
import { ErrorNote } from '../ui/State'
import { commentApi } from './api'
import { Composer } from './Composer'
import { MentionText } from './MentionText'
import type { CommentView, ThreadView } from './types'

const errorText = (e: unknown) => (e instanceof ApiError ? e.message : '요청을 처리하지 못했습니다. 잠시 뒤 다시 해 보세요.')

/** The element id of a thread's card, which a link's `#` brings into view. */
export const threadAnchor = (threadId: number) => `thread-${threadId}`

/** The address of one thread: its item opened on 댓글, scrolled to the thread. */
export const threadPath = (itemId: number, threadId: number) => `/items/${itemId}?tab=comments#${threadAnchor(threadId)}`

export interface ThreadCardProps {
  thread: ThreadView
  /** What the thread is on: 행 전체, the column's label, or 문서. */
  anchor: string
  /** A thread on the document's text whose words were deleted: its quote shows struck through. */
  gone?: boolean
  meId: number | null
  /** May 해결 or 다시 열기 the thread. */
  mayResolve: boolean
  users: ReadonlyMap<number, string>
  /** After any change made here: load the threads again. */
  onChanged: () => void
  /** Opened to answer it (the one open thread 질문 N names): its reply box open and focused. */
  answer?: boolean
  /** Shown instead of the anchor's label, such as a screen pin's numbered dot; `anchor` still names the card. */
  marker?: ReactNode
}

/**
 * One thread: its comments in order (a deleted one as 삭제된 댓글입니다), 해결 / 다시 열기 for who may, a reply composer, and
 * 수정 and 삭제 on the reader's own comments. A refusal shows here.
 */
export function ThreadCard({ thread, anchor, gone = false, meId, mayResolve, users, onChanged, answer = false, marker }: ThreadCardProps) {
  const [replying, setReplying] = useState(answer)
  const [error, setError] = useState<string | null>(null)
  const resolved = thread.resolvedAt !== null
  // Opened from a thread's 링크 복사 address: this card comes into view once the item's threads have loaded.
  const card = useRef<HTMLElement>(null)
  useEffect(() => {
    if (window.location.hash === `#${threadAnchor(thread.id)}`) card.current?.scrollIntoView?.({ block: 'start' })
  }, [thread.id])

  const run = async (action: () => Promise<unknown>) => {
    setError(null)
    try {
      await action()
      onChanged()
    } catch (e) {
      setError(errorText(e))
    }
  }

  // The first comment's line heads the card: what the thread is on, who started it, and the thread's own actions.
  const head = (
    <>
      {marker ?? <span className="canchor">{anchor}</span>}
      {resolved && <span className="tstatus">해결됨</span>}
    </>
  )
  const threadActions = (
    <>
      <span className="soft"><CopyLink className="btn ghost sm" what="이 댓글" path={() => threadPath(thread.item.id, thread.id)} /></span>
      {mayResolve && (
        <button type="button" className="btn ghost sm"
          onClick={() => void run(() => (resolved ? commentApi.reopen(thread.id) : commentApi.resolve(thread.id)))}>
          {resolved ? '다시 열기' : '해결'}
        </button>
      )}
    </>
  )
  const quote = thread.anchor && (gone ? (
    <p className="cquote gone"><del>{thread.anchor.quote}</del> <span className="meta">원문이 지워졌습니다</span></p>
  ) : <p className="cquote">{thread.anchor.quote}</p>)

  return (
    <article ref={card} id={threadAnchor(thread.id)} className={`cthread${resolved ? ' resolved' : ''}`} aria-label={`댓글 스레드 · ${anchor}`}>
      <ol className="ccomments">
        {thread.comments.map((c, i) => (
          <CommentRow key={c.id} comment={c} own={c.authorId === meId} users={users} itemId={thread.item.id} onChanged={onChanged}
            {...(i === 0 ? { lead: head, actions: threadActions, quote } : {})} />
        ))}
      </ol>
      {error && <ErrorNote>{error}</ErrorNote>}
      {!resolved && (replying ? (
        <Composer label="답글 입력" submitLabel="답글" autoFocus attachments itemId={thread.item.id} onCancel={() => setReplying(false)}
          onSubmit={async (body) => (await commentApi.reply(thread.id, body)).id}
          onSaved={() => {
            setReplying(false)
            onChanged()
          }} />
      ) : (
        <button type="button" className="btn ghost sm creply" onClick={() => setReplying(true)}>답글</button>
      ))}
    </article>
  )
}

function CommentRow({ comment: c, own, users, itemId, onChanged, lead, actions, quote }: {
  comment: CommentView; own: boolean; users: ReadonlyMap<number, string>; itemId: number; onChanged: () => void
  /** The first comment only: the thread's anchor before the author, its actions after, and the quoted words below. */
  lead?: ReactNode; actions?: ReactNode; quote?: ReactNode
}) {
  const [editing, setEditing] = useState(false)
  const [deleting, setDeleting] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const remove = async () => {
    try {
      await commentApi.remove(c.id)
    } catch (e) {
      return errorText(e)
    }
    onChanged()
    return null
  }
  return (
    <li className={`ccomment${lead ? '' : ' creplyrow'}`} data-comment={c.id}>
      <div className="cmeta">
        {lead}
        <span className="who">{users.get(c.authorId) ?? `#${c.authorId}`}</span>
        <span className="meta">{seoulText(c.createdAt)}{c.editedAt && !c.deleted ? ' · 수정됨' : ''}</span>
        <span className="cactions">
          {own && !c.deleted && !editing && (
            <span className="soft">
              <button type="button" className="btn ghost sm" onClick={() => setEditing(true)}>수정</button>
              <button type="button" className="btn ghost sm" onClick={() => setDeleting(true)}>삭제</button>
            </span>
          )}
          {actions}
        </span>
      </div>
      {quote}
      {c.deleted || c.body === null ? (
        <p className="cbody deleted">삭제된 댓글입니다</p>
      ) : editing ? (
        <Composer label="댓글 수정" submitLabel="저장" initial={c.body} autoFocus itemId={itemId} onCancel={() => setEditing(false)} onSubmit={async (body) => {
          await commentApi.edit(c.id, body)
          setEditing(false)
          onChanged()
        }} />
      ) : (
        <p className="cbody"><MentionText body={c.body} users={users} links /></p>
      )}
      {!c.deleted && (
        <CommentFiles files={c.attachments ?? []} onRemove={own ? (a) => {
          setError(null)
          attachmentApi.remove(a.id).then(onChanged, (e: unknown) => setError(errorText(e)))
        } : undefined} />
      )}
      {error && <ErrorNote>{error}</ErrorNote>}
      {deleting && <ConfirmDialog title="댓글을 삭제할까요?" note="댓글 자리에 삭제된 댓글이라고 남습니다." submitLabel="삭제" onConfirm={remove} onClose={() => setDeleting(false)} />}
    </li>
  )
}

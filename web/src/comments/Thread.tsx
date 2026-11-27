import { useEffect, useRef, useState } from 'react'
import { ApiError } from '../api/http'
import { attachmentApi } from '../attachments/api'
import { CommentFiles } from '../attachments/FileList'
import { CopyLink } from '../CopyLink'
import { seoulText } from '../time'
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
}

/**
 * One thread: its comments in order (a deleted one as 삭제된 댓글입니다), 해결 / 다시 열기 for who may, a reply composer, and
 * 수정 and 삭제 on the reader's own comments. A refusal shows here.
 */
export function ThreadCard({ thread, anchor, gone = false, meId, mayResolve, users, onChanged, answer = false }: ThreadCardProps) {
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

  return (
    <article ref={card} id={threadAnchor(thread.id)} className={`cthread${resolved ? ' resolved' : ''}`} aria-label={`댓글 스레드 · ${anchor}`}>
      <header className="cthead">
        <span className="canchor">{anchor}</span>
        {resolved && <span className="tstatus">해결됨</span>}
        <span className="grow" />
        <CopyLink className="btn ghost sm" what="이 댓글" path={() => threadPath(thread.item.id, thread.id)} />
        {mayResolve && (
          <button type="button" className="btn ghost sm"
            onClick={() => void run(() => (resolved ? commentApi.reopen(thread.id) : commentApi.resolve(thread.id)))}>
            {resolved ? '다시 열기' : '해결'}
          </button>
        )}
      </header>
      {thread.anchor && (gone ? (
        <p className="cquote gone"><del>{thread.anchor.quote}</del> <span className="meta">원문이 지워졌습니다</span></p>
      ) : <p className="cquote">{thread.anchor.quote}</p>)}
      <ol className="ccomments">
        {thread.comments.map((c) => (
          <CommentRow key={c.id} comment={c} own={c.authorId === meId} users={users} itemId={thread.item.id} onChanged={onChanged} />
        ))}
      </ol>
      {error && <p className="error" role="alert">{error}</p>}
      {!resolved && (replying ? (
        <Composer label="답글 입력" submitLabel="답글" autoFocus attachments itemId={thread.item.id} onCancel={() => setReplying(false)}
          onSubmit={async (body) => (await commentApi.reply(thread.id, body)).id}
          onSaved={() => {
            setReplying(false)
            onChanged()
          }} />
      ) : (
        <button type="button" className="btn ghost sm" onClick={() => setReplying(true)}>답글</button>
      ))}
    </article>
  )
}

function CommentRow({ comment: c, own, users, itemId, onChanged }: {
  comment: CommentView; own: boolean; users: ReadonlyMap<number, string>; itemId: number; onChanged: () => void
}) {
  const [editing, setEditing] = useState(false)
  const [confirming, setConfirming] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const remove = async () => {
    setError(null)
    try {
      await commentApi.remove(c.id)
      onChanged()
    } catch (e) {
      setError(errorText(e))
    }
    setConfirming(false)
  }
  return (
    <li className="ccomment" data-comment={c.id}>
      <div className="cmeta">
        <span className="who">{users.get(c.authorId) ?? `#${c.authorId}`}</span>
        <span className="meta">{seoulText(c.createdAt)}{c.editedAt && !c.deleted ? ' · 수정됨' : ''}</span>
        {own && !c.deleted && !editing && (
          confirming ? (
            <span className="cconfirm">
              <span className="meta">삭제할까요?</span>
              <button type="button" className="btn ghost sm" onClick={() => void remove()}>삭제</button>
              <button type="button" className="btn ghost sm" onClick={() => setConfirming(false)}>취소</button>
            </span>
          ) : (
            <span className="cactions">
              <button type="button" className="btn ghost sm" onClick={() => setEditing(true)}>수정</button>
              <button type="button" className="btn ghost sm" onClick={() => setConfirming(true)}>삭제</button>
            </span>
          )
        )}
      </div>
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
      {error && <p className="error" role="alert">{error}</p>}
    </li>
  )
}

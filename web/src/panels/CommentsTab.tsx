import { useCallback, useEffect, useState } from 'react'
import { ApiError } from '../api/http'
import type { ItemDto, SessionUser } from '../api/types'
import { anchorLabel, anchorOptions } from '../comments/anchors'
import { commentApi } from '../comments/api'
import { Composer } from '../comments/Composer'
import { ThreadCard } from '../comments/Thread'
import type { ThreadView } from '../comments/types'
import type { ColumnDef } from '../grid/columns'
import { canEdit } from '../permissions'
import { ErrorNote, Loading } from '../ui/State'
import { useNames } from '../useLookups'

/**
 * A new thread to start: on `field` (null: the row); a new `key` opens and focuses the composer again. `initial`: its
 * first text, such as a person @-named from the 진행 줄.
 */
export interface CommentCompose {
  field: string | null
  key: number
  initial?: string
}

export interface CommentsTabProps {
  item: ItemDto
  /** The item's columns: anchor labels and the cells a thread may take. */
  columns: ColumnDef[] | null
  /** ListStore.watchComments of the item's store: the threads load again on each comments message for the item. */
  watch: (cb: (itemId: number) => void) => () => void
  projectId: number
  /** The signed-in user (null: not known yet): their own comments, and the threads they may resolve. */
  me: SessionUser | null
  /** keymap.comment on a cell or row: the composer for a thread there, focused. */
  compose?: CommentCompose
  /**
   * The open threads of one place alone (a field's key, or `_row` for the row), as 질문 N of the 개발 명세 asks: one is
   * shown with its reply box open; 모든 댓글 보기 shows the rest.
   */
  openAt?: string
}

/** Whether a thread is on the place a 명세's 질문 N names (req.comment.CommentRepository.ADDR). */
const isAt = (t: ThreadView, at: string) => (at === '_row' ? t.field === null && t.anchor === null : t.field === at)

/**
 * 댓글: the item's threads (open first, then 해결됨), each with replies; 댓글 쓰기 starts one on the row or on a cell. It
 * loads on its own, again after each change made here and on each comments message for the item (anyone's change).
 */
export function CommentsTab({ item, columns, watch, projectId, me, compose, openAt }: CommentsTabProps) {
  const { users } = useNames(projectId)
  const [threads, setThreads] = useState<ThreadView[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [tick, setTick] = useState(0)
  const reload = useCallback(() => setTick((n) => n + 1), [])
  useEffect(() => {
    let live = true
    commentApi.forItem(item.id).then(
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
  }, [item.id, tick])
  useEffect(() => watch((id) => {
    if (id === item.id) reload()
  }), [watch, item.id, reload])

  const [draft, setDraft] = useState<CommentCompose | null>(compose ?? null)
  useEffect(() => {
    if (compose) setDraft(compose)
  }, [compose])

  const [only, setOnly] = useState(openAt ?? null)
  const open = threads?.filter((t) => t.resolvedAt === null && (only === null || isAt(t, only))) ?? []
  const resolved = only !== null ? [] : threads?.filter((t) => t.resolvedAt !== null) ?? []
  const placeLabel = only === null ? null : only === '_row' ? '행 전체' : columns?.find((c) => c.key === only)?.label ?? only
  // CommentService.setResolved: the thread's starter, or one who may edit the item.
  const editsItem = me !== null && canEdit(me, item.type, item.bizId, item.createdBy)
  const card = (t: ThreadView) => (
    <ThreadCard key={t.id} thread={t} anchor={anchorLabel(t, columns)} meId={me?.id ?? null}
      mayResolve={editsItem || t.createdBy === me?.id} users={users} onChanged={reload} answer={only !== null && open.length === 1} />
  )

  return (
    <div className="commentstab">
      {draft ? (
        <section className="cnew" aria-label="새 댓글 쓰기">
          <label className="depth">
            대상
            <select className="sel sm" aria-label="댓글 대상" value={draft.field ?? ''}
              onChange={(e) => setDraft({ ...draft, field: e.target.value || null })}>
              {anchorOptions(columns, draft.field).map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
            </select>
          </label>
          <Composer key={draft.key} label="새 댓글" submitLabel="등록" placeholder="댓글을 입력하세요" autoFocus attachments itemId={item.id}
            initial={draft.initial}
            onCancel={() => setDraft(null)}
            onSubmit={async (body) => (await commentApi.create(item.id, draft.field, body)).comments[0]?.id}
            onSaved={() => {
              setDraft(null)
              reload()
            }} />
        </section>
      ) : (
        <div className="tabbar">
          <button type="button" className="btn sm" onClick={() => setDraft({ field: null, key: Date.now() })}>댓글 쓰기</button>
        </div>
      )}
      {error && <ErrorNote>{error}</ErrorNote>}
      {threads && only !== null && (
        <p className="meta conly">
          {placeLabel}의 열린 질문 {open.length}개만 봅니다.{' '}
          <button type="button" className="btn ghost sm" onClick={() => setOnly(null)}>모든 댓글 보기</button>
        </p>
      )}
      {!threads ? <Loading>댓글을 불러오는 중…</Loading> : threads.length === 0 ? <p className="meta">댓글이 없습니다.</p> : (
        <>
          {open.map(card)}
          {resolved.length > 0 && (
            <details className="cresolved" open={open.length === 0}>
              <summary>해결됨 {resolved.length}</summary>
              {resolved.map(card)}
            </details>
          )}
        </>
      )}
    </div>
  )
}

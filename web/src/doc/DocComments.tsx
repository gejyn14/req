import type { Editor } from '@tiptap/react'
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { ApiError } from '../api/http'
import type { ItemDto, SessionUser } from '../api/types'
import { DOC_LABEL } from '../comments/anchors'
import { commentApi } from '../comments/api'
import { Composer } from '../comments/Composer'
import { ThreadCard } from '../comments/Thread'
import type { RangeAnchor, ThreadView } from '../comments/types'
import { keyLabel, keymap } from '../keymap'
import { canEdit } from '../permissions'
import { ErrorNote, Loading } from '../ui/State'
import { useNames } from '../useLookups'
import { drawnAt } from './rangeMarks'
import { samePlace, whereOf, type Where } from './ranges'
import { tab, Tablist } from '../ui/Tablist'

/** The panel's filters. */
export type NoteFilter = 'open' | 'resolved' | 'mine'

const FILTERS: { value: NoteFilter; label: string }[] = [
  { value: 'open', label: '열림' }, { value: 'resolved', label: '해결됨' }, { value: 'mine', label: '나를 부른 댓글' },
]

/** Whether the filter shows the thread: 나를 부른 댓글 is one with a live comment naming me. */
export function inFilter(t: ThreadView, filter: NoteFilter, me: SessionUser | null): boolean {
  if (filter === 'open') return t.resolvedAt === null
  if (filter === 'resolved') return t.resolvedAt !== null
  return me !== null && t.comments.some((c) => !c.deleted && c.mentions.includes(me.id))
}

/** Comments messages come in bursts (a reply, then its counts): one load after they settle. */
const RELOAD_MS = 200
/** How often, at most, the panel reads where the threads are while people type. */
const LAYOUT_MS = 300

/** A thread on the document's text. */
export type RangeThread = ThreadView & { anchor: RangeAnchor }

/**
 * The item's threads on its document's text, loaded again after each comments message for the item. `move` shows a
 * thread at its new anchor at once and saves it; one thread's moves go one after another, each from the last. Until the
 * server has it, a load that returns an anchor the thread was moved from shows the new one. A move refused because
 * someone moved the thread first (409 STALE_ANCHOR) shows the anchor the refusal carries and resolves to it (rangeMarks
 * finds the words again from it); any other refusal (rights gone) loads again, and every other move resolves to null.
 */
export function useRangeThreads(itemId: number, watch: (cb: (itemId: number) => void) => () => void) {
  const [threads, setThreads] = useState<RangeThread[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [tick, setTick] = useState(0)
  const moving = useRef(new Map<number, { from: RangeAnchor[]; to: RangeAnchor; sent: Promise<unknown> }>())
  useEffect(() => {
    let t: ReturnType<typeof setTimeout> | null = null
    const off = watch((id) => {
      if (id !== itemId) return
      if (t) clearTimeout(t)
      t = setTimeout(() => setTick((n) => n + 1), RELOAD_MS)
    })
    return () => {
      off()
      if (t) clearTimeout(t)
    }
  }, [watch, itemId])
  useEffect(() => {
    let live = true
    commentApi.forItem(itemId).then((list) => {
      if (!live) return
      setThreads(list.filter((t): t is RangeThread => t.anchor?.kind === 'range').map((t) => {
        const m = moving.current.get(t.id)
        if (m?.from.some((a) => samePlace(a, t.anchor))) return { ...t, anchor: m.to }
        if (m) moving.current.delete(t.id)
        return t
      }))
      setError(null)
    }, (e) => live && setError(e instanceof ApiError ? e.message : '댓글을 불러오지 못했습니다. 새로 고쳐 보세요.'))
    return () => {
      live = false
    }
  }, [itemId, tick])
  const move = useCallback((id: number, from: RangeAnchor, to: RangeAnchor): Promise<RangeAnchor | null> => {
    const before = moving.current.get(id)
    const sent: Promise<RangeAnchor | null> = (before?.sent ?? Promise.resolve()).then(() => commentApi.moveAnchor(id, from, to)).then(() => null,
      (e: unknown) => {
        if (moving.current.get(id)?.sent === sent) moving.current.delete(id)
        const server = staleAnchor(e)
        if (server) setThreads((list) => list && list.map((t) => (t.id === id ? { ...t, anchor: server } : t)))
        else setTick((n) => n + 1)
        return server
      })
    moving.current.set(id, { from: [...(before?.from ?? []), from], to, sent })
    setThreads((list) => list && list.map((t) => (t.id === id ? { ...t, anchor: to } : t)))
    return sent
  }, [])
  return { threads, error, reload: () => setTick((n) => n + 1), move }
}

/** The anchor a refused move says the server has: 409 STALE_ANCHOR carries it. */
function staleAnchor(e: unknown): RangeAnchor | null {
  if (!(e instanceof ApiError) || e.code !== 'STALE_ANCHOR') return null
  const a = e.extra.anchor as Partial<RangeAnchor> | null | undefined
  return a?.kind === 'range' && typeof a.start === 'string' && typeof a.end === 'string' && typeof a.quote === 'string' ? (a as RangeAnchor) : null
}

/** The text selected in the editor, by ProseMirror positions: its own selection, or the page's in a read-only one. */
export function selectedRange(editor: Editor): { from: number; to: number } | null {
  const { view, state } = editor
  if (view.editable) return state.selection.empty ? null : { from: state.selection.from, to: state.selection.to }
  const sel = view.dom.ownerDocument.getSelection()
  if (!sel || sel.isCollapsed || !sel.rangeCount) return null
  const r = sel.getRangeAt(0)
  if (!view.dom.contains(r.startContainer) || !view.dom.contains(r.endContainer)) return null
  try {
    const from = view.posAtDOM(r.startContainer, r.startOffset)
    const to = view.posAtDOM(r.endContainer, r.endOffset)
    return from < to ? { from, to } : null
  } catch {
    return null
  }
}

/** 댓글 beside a selection: where the selection ends, inside the positioned box around the editor. */
export function SelectionButton({ editor, onComment }: { editor: Editor; onComment: () => void }) {
  const [at, setAt] = useState<{ top: number; left: number } | null>(null)
  const self = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    const place = () => {
      const r = editor.isDestroyed ? null : selectedRange(editor)
      const box = self.current?.offsetParent ?? editor.view.dom.parentElement
      if (!r || !box) return setAt(null)
      try {
        const c = editor.view.coordsAtPos(r.to)
        const b = box.getBoundingClientRect()
        setAt({ top: c.bottom - b.top + 4, left: Math.max(0, Math.min(c.left - b.left, b.width - 64)) })
      } catch {
        setAt(null)
      }
    }
    const doc = editor.view.dom.ownerDocument
    editor.on('selectionUpdate', place)
    editor.on('blur', place)
    doc.addEventListener('selectionchange', place)
    return () => {
      editor.off('selectionUpdate', place)
      editor.off('blur', place)
      doc.removeEventListener('selectionchange', place)
    }
  }, [editor])
  return (
    <button ref={self} type="button" className="btn sm primary dselbtn" hidden={!at} style={at ?? undefined}
      title={`고른 글에 댓글 달기 (${keyLabel(String(keymap.comment))})`}
      onMouseDown={(e) => e.preventDefault()} onClick={onComment}>댓글</button>
  )
}

/**
 * Where each thread is, in document order: read from the editor, at most every {@link LAYOUT_MS} while it changes. A
 * thread still highlighted is not gone, though its anchor is: another side's move of it is on the way.
 */
function useLayout(editor: Editor | null, threads: readonly RangeThread[]): { order: number[]; where: Map<number, Where> } {
  const [layout, setLayout] = useState<{ order: number[]; where: Map<number, Where>; key: string }>({ order: [], where: new Map(), key: '' })
  useLayoutEffect(() => {
    if (!editor) return
    const read = () => {
      if (editor.isDestroyed) return
      const where = new Map(threads.map((t): [number, Where] => {
        const w = whereOf(editor.state, t.anchor)
        return [t.id, typeof w === 'object' ? w : drawnAt(editor.state, t.id) ?? w]
      }))
      const at = (id: number) => {
        const w = where.get(id)
        return typeof w === 'object' ? w.from : w === 'pending' ? Number.MAX_SAFE_INTEGER - 1 : Number.MAX_SAFE_INTEGER
      }
      const order = threads.map((t) => t.id).sort((a, b) => at(a) - at(b) || a - b)
      const key = order.map((id) => `${id}:${typeof where.get(id) === 'object' ? '' : where.get(id)}`).join(',')
      setLayout((prev) => (prev.key === key ? prev : { order, where, key }))
    }
    read()
    let timer: ReturnType<typeof setTimeout> | null = null
    const later = () => {
      if (!timer) timer = setTimeout(() => {
        timer = null
        read()
      }, LAYOUT_MS)
    }
    editor.on('transaction', later)
    return () => {
      editor.off('transaction', later)
      if (timer) clearTimeout(timer)
    }
  }, [editor, threads])
  return layout
}

export interface DocCommentsProps {
  item: ItemDto
  me: SessionUser | null
  projectId: number
  editor: Editor | null
  threads: RangeThread[] | null
  error: string | null
  filter: NoteFilter
  onFilter: (f: NoteFilter) => void
  /** The thread marked: its highlight is drawn stronger and its card is scrolled to. */
  active: number | null
  /** A thread was clicked: mark it and scroll the document to its words. */
  onPick: (id: number) => void
  /** A new thread being written on this range. */
  draft: { anchor: RangeAnchor; key: number } | null
  onDraftDone: (made: number | null) => void
  onChanged: () => void
  onClose: () => void
}

/**
 * 문서 댓글: the document's threads on its text in the order of the document, as 열림, 해결됨 or 나를 부른 댓글. A thread
 * whose words were deleted shows its quote struck through. Replies, @, #, resolve and reopen are those of every thread.
 */
export function DocComments({
  item, me, projectId, editor, threads, error, filter, onFilter, active, onPick, draft, onDraftDone, onChanged, onClose,
}: DocCommentsProps) {
  const { users } = useNames(projectId)
  const all = threads ?? []
  const { order, where } = useLayout(editor, all)
  const byId = new Map(all.map((t) => [t.id, t]))
  const shown = order.map((id) => byId.get(id)).filter((t): t is RangeThread => t !== undefined && inFilter(t, filter, me))
  const editsItem = me !== null && canEdit(me, item.type, item.bizId, item.createdBy)
  const made = useRef<number | null>(null)
  const list = useRef<HTMLUListElement>(null)
  useEffect(() => {
    if (active !== null) list.current?.querySelector(`[data-note="${active}"]`)?.scrollIntoView?.({ block: 'nearest' })
  }, [active, filter, threads])

  const pick = (e: React.MouseEvent, id: number) => {
    if ((e.target as Element).closest('button, a, textarea, input, select, label')) return
    onPick(id)
  }

  return (
    <aside className="docnotes" aria-label="문서 댓글">
      <div className="docvhead">
        <h4>문서 댓글</h4>
        <button type="button" className="btn ghost sm" onClick={onClose}>닫기</button>
      </div>
      <Tablist label="문서 댓글 보기">
        {FILTERS.map((f) => (
          <button key={f.value} type="button" {...tab(f.value === filter)} className={f.value === filter ? 'on' : undefined}
            onClick={() => onFilter(f.value)}>{f.label}</button>
        ))}
      </Tablist>
      {draft && (
        <section className="cnew" aria-label="새 문서 댓글">
          <p className="cquote">{draft.anchor.quote}</p>
          <Composer key={draft.key} label="새 댓글" submitLabel="등록" placeholder="댓글을 입력하세요" autoFocus attachments itemId={item.id}
            onCancel={() => onDraftDone(null)}
            onSubmit={async (body) => {
              const t = await commentApi.createOnRange(item.id, draft.anchor, body)
              made.current = t.id
              return t.comments[0]?.id
            }}
            onSaved={() => onDraftDone(made.current)} />
        </section>
      )}
      {error && <ErrorNote>{error}</ErrorNote>}
      {!threads ? <Loading /> : shown.length === 0 ? (
        <p className="meta">{filter === 'open' ? `글을 고르고 댓글을 누르면 그 글에 댓글을 답니다.` : '댓글이 없습니다.'}</p>
      ) : (
        <ul ref={list} className="docnotelist">
          {shown.map((t) => (
            <li key={t.id} data-note={t.id} className={t.id === active ? 'docnote on' : 'docnote'} aria-current={t.id === active ? 'true' : undefined}
              onClick={(e) => pick(e, t.id)}>
              <ThreadCard thread={t} anchor={DOC_LABEL} gone={where.get(t.id) === 'gone'} meId={me?.id ?? null}
                mayResolve={editsItem || t.createdBy === me?.id} users={users} onChanged={onChanged} />
            </li>
          ))}
        </ul>
      )}
    </aside>
  )
}

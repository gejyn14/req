import { useEffect, useMemo, useRef, useState } from 'react'
import { useNavigate } from 'react-router'
import { FROM_SEARCH } from '../ab/pageViews'
import type { ItemLabel } from '../api/types'
import { MentionText } from '../comments/MentionText'
import { homeApi, type Marks } from '../home/api'
import { isImeKey, keyLabel, keymap, matches } from '../keymap'
import { loadMeta, type Meta } from '../meta'
import { useNames } from '../useLookups'
import type { CommentHit, ItemHit } from './api'
import { groupHits, HitLabel, Marked } from './hits'
import { useSearch } from './useSearch'

type Row =
  | { kind: 'item'; hit: ItemHit; key: string }
  | { kind: 'mark'; item: ItemLabel; key: string }
  | { kind: 'comment'; hit: CommentHit; key: string }
  | { kind: 'doc'; hit: ItemHit; key: string }
  | { kind: 'head'; label: string; key: string }

const LIMIT = 20
/** 요구사항 come first, ahead of the 20, so the IO 항목 that share their words cannot push every one out. */
const REQ_TYPES = ['BIZ_REQ', 'BA_REQ', 'IT_REQ']
const REQ_LIMIT = 5

/**
 * The top bar's search over the project's items and comments. Mod+K focuses it; while it is blank it lists the user's
 * 고정 items, then 최근 본 항목. ↑ ↓ move, Enter opens the item, Shift+Enter its 연결 보기, Esc closes and gives the
 * focus back. Keys do nothing while a Korean IME composes.
 */
export function SearchBox({ projectId, label = '검색', shortcut = true, placeholder }: {
  projectId: number | undefined
  label?: string
  /** Mod+K focuses it: the top bar's alone, where a page holds a second one (없는 화면). */
  shortcut?: boolean
  /** What the empty box says, when not the default. */
  placeholder?: string
}) {
  const navigate = useNavigate()
  const input = useRef<HTMLInputElement>(null)
  const from = useRef<HTMLElement | null>(null)
  const [query, setQuery] = useState('')
  const [open, setOpen] = useState(false)
  const [hi, setHi] = useState(0)
  const [meta, setMeta] = useState<Meta | null>(null)
  const { users } = useNames(projectId)
  const { result, pending, error } = useSearch(projectId, query, { enabled: open, limit: LIMIT, lead: REQ_TYPES, first: REQ_LIMIT, documents: true })
  useEffect(() => {
    loadMeta().then(setMeta, () => {})
  }, [])
  const q = query.trim()
  const blank = q === ''
  const [marks, setMarks] = useState<Marks | null>(null)
  useEffect(() => {
    if (!open || !blank || projectId === undefined) return
    let live = true
    homeApi.marks(projectId).then((m) => live && setMarks(m), () => live && setMarks({ pinned: [], recent: [] }))
    return () => {
      live = false
    }
  }, [open, blank, projectId])

  useEffect(() => {
    if (!shortcut) return
    const focus = () => {
      if (document.activeElement !== input.current && document.activeElement instanceof HTMLElement) from.current = document.activeElement
      input.current?.focus()
      input.current?.select()
    }
    const onKey = (e: KeyboardEvent) => {
      if (!matches(e, keymap.search)) return
      e.preventDefault()
      focus()
    }
    window.addEventListener('keydown', onKey)
    // The desktop app's global shortcut, pressed in another program.
    window.addEventListener('req:search', focus)
    return () => {
      window.removeEventListener('keydown', onKey)
      window.removeEventListener('req:search', focus)
    }
  }, [shortcut])

  const rows = useMemo<Row[]>(() => {
    if (blank) {
      if (!marks) return []
      const out: Row[] = []
      if (marks.pinned.length) out.push({ kind: 'head', label: '고정', key: 'h-pinned' })
      for (const m of marks.pinned) out.push({ kind: 'mark', item: m.item, key: `p-${m.item.id}` })
      if (marks.recent.length) out.push({ kind: 'head', label: '최근 본 항목', key: 'h-recent' })
      for (const m of marks.recent) out.push({ kind: 'mark', item: m.item, key: `r-${m.item.id}` })
      return out
    }
    if (!result) return []
    const out: Row[] = []
    for (const g of groupHits(result.items, meta)) {
      out.push({ kind: 'head', label: g.label, key: `h-${g.type}` })
      for (const hit of g.hits) out.push({ kind: 'item', hit, key: `i-${hit.item.id}` })
    }
    if (result.comments.length) out.push({ kind: 'head', label: '댓글', key: 'h-comments' })
    for (const hit of result.comments) out.push({ kind: 'comment', hit, key: `c-${hit.commentId}` })
    const docs = result.documents ?? []
    if (docs.length) out.push({ kind: 'head', label: '문서', key: 'h-docs' })
    for (const hit of docs) out.push({ kind: 'doc', hit, key: `d-${hit.item.id}` })
    return out
  }, [blank, marks, result, meta])
  const options = useMemo(() => rows.filter((r) => r.kind !== 'head'), [rows])
  const current = options[Math.min(hi, options.length - 1)]

  /** After opening a hit: the focus goes to the page it opened, so the next Tab is there and not back in the top bar. */
  const done = () => {
    setOpen(false)
    setQuery('')
    const main = document.getElementById('main')
    if (main) main.focus({ preventScroll: true })
    else input.current?.blur()
  }
  const openItem = (r: Row | undefined) => {
    if (!r || r.kind === 'head') return
    const tab = r.kind === 'comment' ? 'comments' : r.kind === 'doc' ? 'document' : null
    navigate(`/items/${itemOf(r).id}`, { state: tab ? { tab, ...FROM_SEARCH } : FROM_SEARCH })
    done()
  }
  const openTrace = (r: Row | undefined) => {
    if (!r || r.kind === 'head') return
    navigate(`/items/${itemOf(r).id}/trace`, { state: FROM_SEARCH })
    done()
  }
  const close = () => {
    setOpen(false)
    const back = from.current
    if (back && back.isConnected && back !== input.current) back.focus()
    else input.current?.blur()
  }

  const listId = 'searchbox-list'
  const listed = open && (!blank || projectId !== undefined)
  return (
    <div className="searchbox">
      <input ref={input} className="inp" type="search" role="combobox" aria-label={label} aria-expanded={listed} aria-controls={listId}
        aria-autocomplete="list" aria-activedescendant={open && current ? `sb-${current.key}` : undefined}
        placeholder={placeholder ?? (shortcut ? `검색 ${keyLabel(keymap.search as string)} · 코드, 이름, 내용, 댓글` : '코드, 이름, 내용, 댓글로 찾기')}
        value={query} autoComplete="off"
        onChange={(e) => {
          setQuery(e.target.value)
          setOpen(true)
          setHi(0)
        }}
        onFocus={(e) => {
          if (e.relatedTarget instanceof HTMLElement) from.current = e.relatedTarget
          setOpen(true)
        }}
        onBlur={() => setOpen(false)}
        onKeyDown={(e) => {
          if (isImeKey(e)) return
          if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
            e.preventDefault()
            setOpen(true)
            setHi((h) => Math.max(0, Math.min(options.length - 1, Math.min(h, options.length - 1) + (e.key === 'ArrowDown' ? 1 : -1))))
          } else if (e.key === 'Escape') {
            e.preventDefault()
            e.stopPropagation()
            close()
          } else if (matches(e.nativeEvent, keymap.searchTrace)) {
            e.preventDefault()
            if (open && !pending) openTrace(current) // not on the hits of an earlier query
          } else if (e.key === 'Enter' && !e.shiftKey && !e.ctrlKey && !e.metaKey && !e.altKey) {
            e.preventDefault()
            if (open && !pending) openItem(current)
          }
        }} />
      {listed && (
        <ul id={listId} className="gchoices searchlist" role="listbox" aria-label="검색 결과" onMouseDown={(e) => e.preventDefault()}>
          {!blank && error && <li className="empty" role="alert">{error}</li>}
          {blank && rows.length === 0 && <li className="empty">{marks ? '고정하거나 최근 본 항목이 없습니다' : '불러오는 중…'}</li>}
          {!blank && !error && rows.length === 0 && <li className="empty">{pending || !result ? '검색 중…' : '일치하는 항목이 없습니다'}</li>}
          {rows.map((r) => {
            if (r.kind === 'head') return <li key={r.key} role="presentation" className="shead">{r.label}</li>
            const on = r === current
            return (
              <li key={r.key} id={`sb-${r.key}`} role="option" aria-selected={on} className={on ? 'hi' : undefined}
                onMouseEnter={() => setHi(options.indexOf(r))} onClick={() => openItem(r)}>
                {r.kind === 'mark' ? <MarkRow item={r.item} onTrace={() => openTrace(r)} /> : r.kind === 'item' ? <ItemRow hit={r.hit} q={q} onTrace={() => openTrace(r)} /> : r.kind === 'doc' ? (
                  <span className="shit">
                    <span className="tcode">{r.hit.item.code}</span> {r.hit.item.name}{' '}
                    <span className="ssnip"><Marked text={r.hit.snippet} q={q} /></span>
                  </span>
                ) : (
                  <span className="shit">
                    <span className="tcode">{r.hit.parentCode ? `${r.hit.parentCode} › ${r.hit.item.code}` : r.hit.item.code}</span>{' '}
                    <span className="ssnip"><MentionText body={r.hit.snippet} users={users} /></span>
                  </span>
                )}
              </li>
            )
          })}
        </ul>
      )}
    </div>
  )
}

function itemOf(r: Exclude<Row, { kind: 'head' }>): { id: number } {
  return r.kind === 'mark' ? r.item : r.hit.item
}

function MarkRow({ item, onTrace }: { item: ItemLabel; onTrace: () => void }) {
  return (
    <>
      <span className="shit"><span className="tcode">{item.code}</span> {item.name}</span>
      <TraceButton code={item.code} onTrace={onTrace} />
    </>
  )
}

function TraceButton({ code, onTrace }: { code: string; onTrace: () => void }) {
  return (
    <button type="button" className="btn ghost sm" tabIndex={-1} aria-label={`${code} 연결 보기`}
      onClick={(e) => {
        e.stopPropagation()
        onTrace()
      }}>연결 보기</button>
  )
}

function ItemRow({ hit, q, onTrace }: { hit: ItemHit; q: string; onTrace: () => void }) {
  const plain = hit.snippet === hit.item.code || hit.snippet === hit.item.name
  return (
    <>
      <span className="shit">
        <HitLabel hit={hit} q={q} />
        {!plain && <span className="ssnip"><Marked text={hit.snippet} q={q} /></span>}
      </span>
      <TraceButton code={hit.item.code} onTrace={onTrace} />
    </>
  )
}

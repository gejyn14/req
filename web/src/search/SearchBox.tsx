import { useEffect, useMemo, useRef, useState } from 'react'
import { useNavigate } from 'react-router'
import { MentionText } from '../comments/MentionText'
import { isImeKey, keymap, matches } from '../keymap'
import { loadMeta, type Meta } from '../meta'
import { useNames } from '../useLookups'
import type { CommentHit, ItemHit } from './api'
import { groupHits, HitLabel, Marked } from './hits'
import { useSearch } from './useSearch'

type Row =
  | { kind: 'item'; hit: ItemHit; key: string }
  | { kind: 'comment'; hit: CommentHit; key: string }
  | { kind: 'head'; label: string; key: string }

const LIMIT = 20

/**
 * The top bar's search over the project's items and comments. Mod+K focuses it; ↑ ↓ move, Enter opens the item,
 * Shift+Enter its 연결 보기, Esc closes and gives the focus back. Keys do nothing while a Korean IME composes.
 */
export function SearchBox({ projectId }: { projectId: number | undefined }) {
  const navigate = useNavigate()
  const input = useRef<HTMLInputElement>(null)
  const from = useRef<HTMLElement | null>(null)
  const [query, setQuery] = useState('')
  const [open, setOpen] = useState(false)
  const [hi, setHi] = useState(0)
  const [meta, setMeta] = useState<Meta | null>(null)
  const { users } = useNames(projectId)
  const { result, pending, error } = useSearch(projectId, query, { enabled: open, limit: LIMIT })
  useEffect(() => {
    loadMeta().then(setMeta, () => {})
  }, [])

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!matches(e, keymap.search)) return
      e.preventDefault()
      if (document.activeElement !== input.current && document.activeElement instanceof HTMLElement) from.current = document.activeElement
      input.current?.focus()
      input.current?.select()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  const rows = useMemo<Row[]>(() => {
    if (!result) return []
    const out: Row[] = []
    for (const g of groupHits(result.items, meta)) {
      out.push({ kind: 'head', label: g.label, key: `h-${g.type}` })
      for (const hit of g.hits) out.push({ kind: 'item', hit, key: `i-${hit.item.id}` })
    }
    if (result.comments.length) out.push({ kind: 'head', label: '댓글', key: 'h-comments' })
    for (const hit of result.comments) out.push({ kind: 'comment', hit, key: `c-${hit.commentId}` })
    return out
  }, [result, meta])
  const options = useMemo(() => rows.filter((r) => r.kind !== 'head'), [rows])
  const current = options[Math.min(hi, options.length - 1)]

  const done = () => {
    setOpen(false)
    setQuery('')
    input.current?.blur()
  }
  const openItem = (r: Row | undefined) => {
    if (!r || r.kind === 'head') return
    navigate(`/items/${r.hit.item.id}`, r.kind === 'comment' ? { state: { tab: 'comments' } } : undefined)
    done()
  }
  const openTrace = (r: Row | undefined) => {
    if (!r || r.kind === 'head') return
    navigate(`/items/${r.hit.item.id}/trace`)
    done()
  }
  const close = () => {
    setOpen(false)
    const back = from.current
    if (back && back.isConnected && back !== input.current) back.focus()
    else input.current?.blur()
  }

  const q = query.trim()
  const listId = 'searchbox-list'
  return (
    <div className="searchbox">
      <input ref={input} className="inp" type="search" role="combobox" aria-label="검색" aria-expanded={open && q !== ''} aria-controls={listId}
        aria-autocomplete="list" aria-activedescendant={open && current ? `sb-${current.key}` : undefined}
        placeholder="검색 (코드, 이름, 내용, 댓글)" value={query} autoComplete="off"
        onChange={(e) => {
          setQuery(e.target.value)
          setOpen(true)
          setHi(0)
        }}
        onFocus={(e) => {
          if (e.relatedTarget instanceof HTMLElement) from.current = e.relatedTarget
          if (query.trim()) setOpen(true)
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
      {open && q !== '' && (
        <ul id={listId} className="gchoices searchlist" role="listbox" aria-label="검색 결과" onMouseDown={(e) => e.preventDefault()}>
          {error && <li className="empty" role="alert">{error}</li>}
          {!error && rows.length === 0 && <li className="empty">{pending || !result ? '검색 중…' : '일치하는 항목이 없습니다'}</li>}
          {rows.map((r) => {
            if (r.kind === 'head') return <li key={r.key} role="presentation" className="shead">{r.label}</li>
            const on = r === current
            return (
              <li key={r.key} id={`sb-${r.key}`} role="option" aria-selected={on} className={on ? 'hi' : undefined}
                onMouseEnter={() => setHi(options.indexOf(r))} onClick={() => openItem(r)}>
                {r.kind === 'item' ? <ItemRow hit={r.hit} q={q} onTrace={() => openTrace(r)} /> : (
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

function ItemRow({ hit, q, onTrace }: { hit: ItemHit; q: string; onTrace: () => void }) {
  const plain = hit.snippet === hit.item.code || hit.snippet === hit.item.name
  return (
    <>
      <span className="shit">
        <HitLabel hit={hit} q={q} />
        {!plain && <span className="ssnip"><Marked text={hit.snippet} q={q} /></span>}
      </span>
      <button type="button" className="btn ghost sm" tabIndex={-1} aria-label={`${hit.item.code} 연결 보기`}
        onClick={(e) => {
          e.stopPropagation()
          onTrace()
        }}>연결 보기</button>
    </>
  )
}

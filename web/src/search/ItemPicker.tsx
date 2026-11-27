import { useId, useState } from 'react'
import type { ItemRef } from '../api/types'
import { isImeKey } from '../keymap'
import { HitLabel } from './hits'
import { useSearch } from './useSearch'

/** How many hits a picker lists. */
const PICK_LIMIT = 50

/**
 * One item, found by code or name among the live items of `types` through the search (debounced, at most PICK_LIMIT
 * hits; `exclude`: those not to offer). The 연결 탭's other end and 누락 점검's BA 요구사항 are picked with it.
 */
export function ItemPicker({ projectId, types, label, listLabel = '찾은 항목', none = '일치하는 항목이 없습니다', exclude, query, onQuery, onPick }: {
  projectId: number
  types: readonly string[]
  /** The field's name. */
  label: string
  listLabel?: string
  /** What the list says when nothing matches. */
  none?: string
  exclude?: (id: number) => boolean
  query: string
  onQuery: (q: string) => void
  onPick: (it: ItemRef) => void
}) {
  const [open, setOpen] = useState(false)
  const [hi, setHi] = useState(0)
  const listId = useId()
  const { result, pending, error } = useSearch(projectId, query, { types: [...types], limit: PICK_LIMIT, comments: false, enabled: open })
  const q = query.trim()
  const matches = !q || !result ? [] : result.items.filter((h) => !exclude?.(h.item.id))
  const pick = (h: (typeof matches)[number] | undefined) => {
    if (!h || pending) return
    onPick(h.item)
    setOpen(false)
  }
  return (
    <div className="picker">
      <input className="inp" role="combobox" aria-label={label} aria-expanded={open && matches.length > 0} aria-controls={listId}
        aria-autocomplete="list" placeholder="코드나 이름" value={query}
        onChange={(e) => {
          onQuery(e.target.value)
          setOpen(true)
          setHi(0)
        }}
        onFocus={() => setOpen(true)}
        onBlur={() => setOpen(false)}
        onKeyDown={(e) => {
          if (isImeKey(e)) return
          if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
            e.preventDefault()
            setOpen(true)
            setHi((h) => Math.max(0, Math.min(matches.length - 1, h + (e.key === 'ArrowDown' ? 1 : -1))))
          } else if (e.key === 'Enter') {
            e.preventDefault()
            pick(matches[hi])
          } else if (e.key === 'Escape' && open) {
            e.preventDefault() // in a dialog, the first Escape closes the list only
            e.stopPropagation()
            setOpen(false)
          }
        }} />
      {error && <span className="ierr" role="alert">{error}</span>}
      {open && q && (
        <ul id={listId} className="gchoices pickerlist" role="listbox" aria-label={listLabel} onMouseDown={(e) => e.preventDefault()}>
          {matches.length === 0 && <li className="empty">{pending || !result ? '검색 중…' : none}</li>}
          {matches.map((h, i) => (
            <li key={h.item.id} role="option" aria-selected={i === hi} className={i === hi ? 'hi' : undefined} onMouseEnter={() => setHi(i)}
              onClick={() => pick(h)}>
              <HitLabel hit={h} q="" />
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}

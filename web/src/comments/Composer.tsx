import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { api, ApiError } from '../api/http'
import { keymap, matches } from '../keymap'
import type { UserRef } from '../lookups'
import { insertMention, mentionQuery, type MentionQuery } from './mentions'

const SEARCH_MS = 200
export const MAX_BODY = 10_000

/** GET /api/users?q=: up to 20 active users matching login or name. */
export const searchUsers = (q: string) => api.get<UserRef[]>(`/api/users?q=${encodeURIComponent(q)}`)

export interface ComposerProps {
  /** The textarea's accessible name. */
  label: string
  submitLabel: string
  placeholder?: string
  initial?: string
  autoFocus?: boolean
  /** Resolves once saved (the text is cleared); a rejection keeps the text and shows why. */
  onSubmit: (body: string) => Promise<void>
  /** keymap.commentCancel; without it Esc goes on to the drawer. */
  onCancel?: () => void
  searchUsers?: (q: string) => Promise<UserRef[]>
}

interface Picker {
  q: MentionQuery
  caret: number
  users: UserRef[]
  hi: number
}

/**
 * A comment textarea. keymap.commentSubmit sends, keymap.commentCancel closes. Typing `@` and a name offers users after a
 * pause (↑/↓ choose, Enter or Tab inserts the mention token, Esc closes the list); while an IME composition is open
 * (Korean), no key picks or sends.
 */
export function Composer({ label, submitLabel, placeholder, initial = '', autoFocus, onSubmit, onCancel, searchUsers: search = searchUsers }: ComposerProps) {
  const [text, setText] = useState(initial)
  const [picker, setPicker] = useState<Picker | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const box = useRef<HTMLTextAreaElement>(null)
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const asked = useRef(0)
  const caretAfter = useRef<number | null>(null)

  useEffect(() => {
    if (autoFocus) box.current?.focus()
  }, [autoFocus])
  useEffect(() => () => {
    if (timer.current) clearTimeout(timer.current)
  }, [])
  useLayoutEffect(() => {
    const c = caretAfter.current
    if (c === null || !box.current) return
    caretAfter.current = null
    box.current.setSelectionRange(c, c)
  }, [text])

  const closePicker = () => {
    asked.current++
    if (timer.current) clearTimeout(timer.current)
    timer.current = null
    setPicker(null)
  }

  const onChange = (e: React.ChangeEvent<HTMLTextAreaElement>) => {
    const value = e.currentTarget.value
    const caret = e.currentTarget.selectionStart ?? value.length
    setText(value)
    setError(null)
    const q = mentionQuery(value, caret)
    closePicker()
    if (!q || !q.query) return
    const n = asked.current
    timer.current = setTimeout(() => {
      timer.current = null
      search(q.query).then((users) => {
        if (n !== asked.current) return // typed on meanwhile
        setPicker(users.length ? { q, caret, users, hi: 0 } : null)
      }, () => {})
    }, SEARCH_MS)
  }

  const pick = (p: Picker, u: UserRef) => {
    const next = insertMention(text, p.q, p.caret, u)
    caretAfter.current = next.caret
    setText(next.text)
    closePicker()
    box.current?.focus()
  }

  const submit = async () => {
    const body = text.trim()
    if (!body || busy) return
    setBusy(true)
    setError(null)
    try {
      await onSubmit(body)
      setText('')
      closePicker()
    } catch (e) {
      setError(e instanceof ApiError ? e.message : '댓글을 저장하지 못했습니다.')
    } finally {
      setBusy(false)
    }
  }

  const onKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.nativeEvent.isComposing || e.keyCode === 229) return // the IME owns this key
    const plain = !e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey
    if (picker) {
      if ((e.key === 'ArrowDown' || e.key === 'ArrowUp') && plain) {
        e.preventDefault()
        const hi = Math.max(0, Math.min(picker.users.length - 1, picker.hi + (e.key === 'ArrowDown' ? 1 : -1)))
        setPicker({ ...picker, hi })
        return
      }
      if ((e.key === 'Enter' || e.key === 'Tab') && plain) {
        e.preventDefault()
        pick(picker, picker.users[picker.hi])
        return
      }
      if (e.key === 'Escape') {
        e.preventDefault()
        closePicker()
        return
      }
    }
    if (matches(e.nativeEvent, keymap.commentSubmit)) {
      e.preventDefault()
      void submit()
    } else if (onCancel && matches(e.nativeEvent, keymap.commentCancel)) {
      e.preventDefault()
      onCancel()
    }
  }

  return (
    <div className="composer">
      <textarea ref={box} className="inp" aria-label={label} placeholder={placeholder} value={text} maxLength={MAX_BODY} rows={3}
        aria-expanded={picker !== null} aria-autocomplete="list" onChange={onChange} onKeyDown={onKeyDown} onBlur={closePicker} />
      {picker && (
        <ul className="mentionpick" role="listbox" aria-label="사용자 선택">
          {picker.users.map((u, i) => (
            <li key={u.id} role="option" aria-selected={i === picker.hi} className={i === picker.hi ? 'hi' : undefined}
              onMouseDown={(e) => {
                e.preventDefault() // keeps the focus in the textarea
                pick(picker, u)
              }}>
              <span className="who">{u.displayName}</span> <span className="meta">{u.department} · {u.login}</span>
            </li>
          ))}
        </ul>
      )}
      {error && <p className="error" role="alert">{error}</p>}
      <div className="composerbar">
        <span className="meta">@이름으로 언급 · Ctrl+Enter 등록</span>
        {onCancel && <button type="button" className="btn ghost sm" onClick={onCancel}>취소</button>}
        <button type="button" className="btn primary sm" disabled={busy || !text.trim()} onClick={() => void submit()}>{submitLabel}</button>
      </div>
    </div>
  )
}

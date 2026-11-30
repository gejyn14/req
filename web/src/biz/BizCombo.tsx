import { useId, useMemo, useState } from 'react'
import { ApiError } from '../api/http'
import { useSignedIn } from '../auth/AuthContext'
import { canAddBiz } from '../permissions'
import { useAddBiz, type BizItem } from './BizContext'
import { depthOf, pathLabel } from './tree'
import './biz.css'

/** One line of the dropdown: an 업무, the blank choice, or adding the 업무 typed. */
type Line = { kind: 'biz'; biz: BizItem } | { kind: 'empty' } | { kind: 'add'; name: string }

export interface BizComboProps {
  bizList: BizItem[]
  value: number | null
  /** `biz`: the one chosen, also when it was just added (before the list has it). */
  onChange: (id: number | null, biz: BizItem | null) => void
  label: string
  /** The 업무 that may be chosen; the others are left out. */
  allowed?: (id: number) => boolean
  /** The blank choice's text; absent when the value cannot be cleared. */
  empty?: string
  placeholder?: string
  invalid?: boolean
  required?: boolean
  describedBy?: string
}

/**
 * A form's 업무: shows the chosen one's path, and typing narrows the 업무 by name, code or path. A name no 업무 has offers
 * "'이름' 업무 추가": a new 업무 under the chosen one (at the top with none), made and chosen at once, for one who may add
 * 업무 there.
 */
export function BizCombo({ bizList, value, onChange, label, allowed, empty, placeholder, invalid, required, describedBy }: BizComboProps) {
  const user = useSignedIn()
  const addBiz = useAddBiz()
  const listId = useId()
  const [text, setText] = useState<string | null>(null)
  const [hi, setHi] = useState(0)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const open = text !== null
  const query = (text ?? '').trim().toLowerCase()
  const current = value === null ? '' : pathLabel(bizList, value) || ''

  const lines = useMemo<Line[]>(() => {
    if (text === null) return []
    const pickable = bizList.filter((b) => b.id === value || !allowed || allowed(b.id))
    const found = query
      ? pickable.filter((b) => b.name.toLowerCase().includes(query) || b.code.toLowerCase().includes(query)
        || pathLabel(bizList, b.id).toLowerCase().includes(query))
      : pickable
    const out: Line[] = [...(empty !== undefined && !query ? [{ kind: 'empty' } as Line] : []), ...found.map((biz) => ({ kind: 'biz', biz }) as Line)]
    const exact = bizList.some((b) => b.name.trim().toLowerCase() === query)
    if (query && !exact && addBiz && canAddBiz(user, value)) out.push({ kind: 'add', name: (text ?? '').trim() })
    return out
  }, [text, query, bizList, value, allowed, empty, addBiz, user])

  const close = () => {
    setText(null)
    setHi(0)
  }
  const choose = async (line: Line | undefined) => {
    if (!line) return
    if (line.kind === 'empty') {
      close()
      if (value !== null) onChange(null, null)
      return
    }
    if (line.kind === 'biz') {
      close()
      if (line.biz.id !== value) onChange(line.biz.id, line.biz)
      return
    }
    if (!addBiz) return
    setBusy(true)
    setError(null)
    try {
      const made = await addBiz(line.name, value)
      close()
      onChange(made.id, made)
    } catch (e) {
      setError(e instanceof ApiError ? e.message : '업무를 추가하지 못했습니다. 잠시 뒤 다시 해 보세요.')
    } finally {
      setBusy(false)
    }
  }
  const parentName = value === null ? null : bizList.find((b) => b.id === value)?.name ?? null

  return (
    <div className="bizcombo">
      <input className="sel" role="combobox" aria-label={label} aria-expanded={open} aria-controls={listId} aria-autocomplete="list"
        aria-invalid={invalid || undefined} aria-required={required || undefined} aria-describedby={describedBy} autoComplete="off"
        spellCheck={false} disabled={busy} placeholder={placeholder ?? '업무 선택'} value={text ?? current}
        onFocus={(e) => {
          setText('')
          setHi(Math.max(0, lines.findIndex((l) => l.kind === 'biz' && l.biz.id === value)))
          e.currentTarget.select()
        }}
        onChange={(e) => {
          setText(e.target.value)
          setHi(0)
          setError(null)
        }}
        onBlur={() => !busy && close()}
        onKeyDown={(e) => {
          if (e.nativeEvent.isComposing) return
          if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
            e.preventDefault()
            if (!open) setText('')
            setHi((h) => Math.max(0, Math.min(lines.length - 1, h + (e.key === 'ArrowDown' ? 1 : -1))))
          } else if (e.key === 'Enter' && open) {
            e.preventDefault()
            void choose(lines[hi])
          } else if (e.key === 'Escape' && open) {
            e.preventDefault()
            e.stopPropagation()
            close()
          }
        }} />
      {open && (
        <ul id={listId} role="listbox" aria-label={label} onMouseDown={(e) => e.preventDefault()}>
          {lines.length === 0 && <li className="empty">맞는 업무가 없습니다.</li>}
          {lines.map((l, i) => (
            <li key={l.kind === 'biz' ? l.biz.id : l.kind} role="option" aria-selected={l.kind === 'biz' ? l.biz.id === value : l.kind === 'empty' && value === null}
              className={[i === hi ? 'hi' : '', l.kind === 'add' ? 'add' : ''].filter(Boolean).join(' ') || undefined}
              title={l.kind === 'biz' ? pathLabel(bizList, l.biz.id) : undefined}
              onMouseEnter={() => setHi(i)} onClick={() => void choose(l)}>
              {l.kind === 'empty' ? empty
                : l.kind === 'add' ? `'${l.name}' 업무 추가${parentName ? ` · ${parentName} 아래` : ''}`
                : query ? pathLabel(bizList, l.biz.id) : `${'　'.repeat(depthOf(bizList, l.biz.id) - 1)}${l.biz.name}`}
            </li>
          ))}
        </ul>
      )}
      {error && <span className="ierr" role="alert">{error}</span>}
    </div>
  )
}

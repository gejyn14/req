import { useState, type KeyboardEvent } from 'react'
import { X } from 'lucide-react'
import type { FieldType } from '../api/types'
import { FIELD_TYPE_LABELS } from '../pages/admin/templateEdit'
import { COLUMN_TYPES, SAFE_TYPE, TYPE_REFUSED } from './columnEdit'
import type { ColumnDef } from './columns'

export interface ColumnEdit {
  /** Each resolves to an error to show, or null once saved. */
  rename: (label: string) => Promise<string | null>
  setChoices: (choices: string[]) => Promise<string | null>
  setType: (type: FieldType) => Promise<string | null>
}

/** Keys typed here stay here: the menu around it moves between its items on arrows, Home and End. */
const keep = (e: KeyboardEvent) => {
  if (e.key !== 'Escape') e.stopPropagation()
}

/**
 * The top of an editable column's menu: its name, typed in place; a 선택's choices, each removed by its × and added by
 * typing; its type, which changes only where every value stays (짧은 글 to 긴 글, 선택 to 다중 선택).
 */
export function ColumnEditor({ col, edit }: { col: ColumnDef; edit: ColumnEdit }) {
  const [label, setLabel] = useState(col.label)
  const [choice, setChoice] = useState('')
  const [note, setNote] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const choices = col.choices ?? []
  const type = col.fieldType ?? 'TEXT'
  const hasChoices = type === 'SELECT' || type === 'MULTI_SELECT'

  const run = async (f: () => Promise<string | null>) => {
    setBusy(true)
    setNote(await f())
    setBusy(false)
  }
  const rename = () => {
    const l = label.trim()
    if (!l || l === col.label) return setLabel(col.label)
    void run(() => edit.rename(l))
  }
  const addChoice = () => {
    const c = choice.trim()
    if (!c) return
    if (choices.includes(c)) return setNote('이미 있는 선택지입니다.')
    setChoice('')
    void run(() => edit.setChoices([...choices, c]))
  }

  return (
    <div className="coledit" onKeyDown={keep}>
      <input className="inp sm" aria-label="열 이름" value={label} maxLength={100} disabled={busy}
        onChange={(e) => setLabel(e.target.value)} onBlur={rename}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
            e.preventDefault()
            rename()
          }
        }} />
      <label className="coltype">
        <span className="meta">형식</span>
        <select className="sel sm" aria-label="형식" value={type} disabled={busy} onChange={(e) => {
          const to = e.target.value as FieldType
          if (to === type) return
          if (SAFE_TYPE[type] !== to) {
            e.target.value = type
            setNote(TYPE_REFUSED)
            return
          }
          void run(() => edit.setType(to))
        }}>
          {[...new Set([type, ...COLUMN_TYPES])].map((t) => <option key={t} value={t}>{FIELD_TYPE_LABELS[t] ?? t}</option>)}
        </select>
      </label>
      {hasChoices && (
        <div className="colchoices" role="group" aria-label="선택지">
          {choices.map((c) => (
            <span key={c} className="scopechip">
              {c}
              <button type="button" className="chipx" aria-label={`${c} 빼기`} disabled={busy || choices.length === 1}
                title={choices.length === 1 ? '선택지는 하나 이상 있어야 합니다.' : undefined}
                onClick={() => void run(() => edit.setChoices(choices.filter((x) => x !== c)))}><X /></button>
            </span>
          ))}
          <input className="inp sm" aria-label="선택지 추가" placeholder="선택지 추가" value={choice} disabled={busy}
            onChange={(e) => setChoice(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
                e.preventDefault()
                addChoice()
              }
            }} />
        </div>
      )}
      {note && <p className="meta warntext" role="status">{note}</p>}
    </div>
  )
}

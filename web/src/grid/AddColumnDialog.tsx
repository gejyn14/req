import { useEffect, useRef, useState, type FormEvent } from 'react'
import { createPortal } from 'react-dom'
import { api, ApiError } from '../api/http'
import type { FieldDef, FieldType } from '../api/types'
import type { BizItem } from '../biz/BizContext'
import { FIELD_TYPE_LABELS, parseChoices } from '../pages/admin/templateEdit'

/** The field types one 업무 may add as a column (no item references). */
const TYPES: FieldType[] = ['TEXT', 'LONG_TEXT', 'NUMBER', 'DATE', 'SELECT', 'MULTI_SELECT', 'USER', 'BOOLEAN']

export interface AddColumnDialogProps {
  projectId: number
  type: string
  biz: BizItem
  /** 열 편집: the 업무's own field; absent to add one. */
  field?: FieldDef
  /** The template changed (added, edited or deleted). */
  onDone: (text: string) => void
  onClose: () => void
}

const choicesText = (f?: FieldDef) => (Array.isArray(f?.options.choices) ? (f.options.choices as string[]).join(', ') : '')

/**
 * 열 추가 for the selected 업무 (its BA or ADMIN): a field of this item type that only that 업무 sees. 열 편집 changes
 * its name, choices and 필수, or deletes it (its values stay); its type is fixed once added.
 */
export function AddColumnDialog({ projectId, type, biz, field, onDone, onClose }: AddColumnDialogProps) {
  const [label, setLabel] = useState(field?.label ?? '')
  const [ftype, setFtype] = useState<FieldType>(field?.type ?? 'TEXT')
  const [choices, setChoices] = useState(choicesText(field))
  const [required, setRequired] = useState(field?.required ?? false)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [confirmDelete, setConfirmDelete] = useState(false)
  const nameRef = useRef<HTMLInputElement>(null)
  useEffect(() => nameRef.current?.focus(), [])

  const base = `/api/projects/${projectId}/templates/${type}/biz-fields`
  const hasChoices = ftype === 'SELECT' || ftype === 'MULTI_SELECT'
  const options = hasChoices ? { ...(field?.options ?? {}), choices: parseChoices(choices) } : (field?.options ?? {})

  const run = async (f: () => Promise<string>) => {
    setBusy(true)
    setError(null)
    try {
      onDone(await f())
    } catch (e) {
      setError(e instanceof ApiError ? e.message : '열을 저장하지 못했습니다. 잠시 뒤 다시 해 보세요.')
      setBusy(false)
    }
  }

  const submit = (e: FormEvent) => {
    e.preventDefault()
    if (label.trim() === '') {
      setError('이름을 입력하세요.')
      return
    }
    if (hasChoices && parseChoices(choices).length === 0) {
      setError('선택지를 하나 이상 입력하세요.')
      return
    }
    void run(async () => {
      if (field) {
        await api.patch(`${base}/${field.key}?biz=${biz.id}`, { label: label.trim(), options, required })
        return `'${label.trim()}' 열을 바꿨습니다.`
      }
      await api.post(`${base}?biz=${biz.id}`, { label: label.trim(), type: ftype, options, required })
      return `'${label.trim()}' 열을 추가했습니다.`
    })
  }

  const remove = () => {
    if (!field) return
    if (!confirmDelete) {
      setConfirmDelete(true)
      return
    }
    void run(async () => {
      await api.del(`${base}/${field.key}?biz=${biz.id}`)
      return `'${field.label}' 열을 삭제했습니다.`
    })
  }

  return createPortal(
    <div className="backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <form className="dialog card" role="dialog" aria-modal="true" aria-labelledby="addcol-title" onSubmit={submit}
        onKeyDown={(e) => {
          if (e.key === 'Escape') {
            e.preventDefault()
            onClose()
          }
        }}>
        <h3 id="addcol-title">{field ? '열 편집' : '열 추가'}</h3>
        <p className="meta">{biz.name} 업무에서만 보이는 열입니다.</p>
        <label className="field"><span>이름</span>
          <input ref={nameRef} className="inp" aria-label="이름" value={label} maxLength={100} onChange={(e) => setLabel(e.target.value)} />
        </label>
        <label className="field"><span>형식</span>
          <select className="sel" aria-label="형식" value={ftype} disabled={!!field} onChange={(e) => setFtype(e.target.value as FieldType)}>
            {TYPES.map((t) => <option key={t} value={t}>{FIELD_TYPE_LABELS[t] ?? t}</option>)}
          </select>
        </label>
        {hasChoices && (
          <label className="field"><span>선택지 (쉼표 또는 줄바꿈)</span>
            <textarea className="inp" aria-label="선택지" rows={3} value={choices} onChange={(e) => setChoices(e.target.value)} />
          </label>
        )}
        <label className="findopt">
          <input type="checkbox" checked={required} onChange={(e) => setRequired(e.target.checked)} />필수
        </label>
        {error && <p className="error" role="alert">{error}</p>}
        <div className="mactions">
          {field && (
            <button type="button" className={confirmDelete ? 'btn danger' : 'btn ghost'} disabled={busy} onClick={remove}>
              {confirmDelete ? '삭제 확인 (입력된 값은 보존)' : '열 삭제'}
            </button>
          )}
          <div className="grow" />
          <button type="button" className="btn" onClick={onClose}>취소</button>
          <button type="submit" className="btn primary" disabled={busy}>{field ? '저장' : '추가'}</button>
        </div>
      </form>
    </div>,
    document.body,
  )
}

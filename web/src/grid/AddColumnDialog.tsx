import { useState } from 'react'
import { api, ApiError } from '../api/http'
import type { FieldDef, FieldType } from '../api/types'
import type { BizItem } from '../biz/BizContext'
import { FIELD_TYPE_LABELS, parseChoices } from '../pages/admin/templateEdit'
import { ConfirmDialog, FormDialog } from '../ui/Dialog'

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
  const [asking, setAsking] = useState(false)

  const base = `/api/projects/${projectId}/templates/${type}/biz-fields`
  const hasChoices = ftype === 'SELECT' || ftype === 'MULTI_SELECT'
  const options = hasChoices ? { ...(field?.options ?? {}), choices: parseChoices(choices) } : (field?.options ?? {})

  const run = async (f: () => Promise<string>): Promise<string | null> => {
    try {
      onDone(await f())
      return null
    } catch (e) {
      return e instanceof ApiError ? e.message : '열을 저장하지 못했습니다. 잠시 뒤 다시 해 보세요.'
    }
  }

  const submit = async () => {
    if (label.trim() === '') return '이름을 입력하세요.'
    if (hasChoices && parseChoices(choices).length === 0) return '선택지를 하나 이상 입력하세요.'
    return run(async () => {
      if (field) {
        await api.patch(`${base}/${field.key}?biz=${biz.id}`, { label: label.trim(), options, required })
        return `'${label.trim()}' 열을 바꿨습니다.`
      }
      await api.post(`${base}?biz=${biz.id}`, { label: label.trim(), type: ftype, options, required })
      return `'${label.trim()}' 열을 추가했습니다.`
    })
  }

  return (
    <FormDialog title={field ? '열 편집' : '열 추가'} note={`${biz.name} 업무에서만 보이는 열입니다.`} submitLabel={field ? '저장' : '추가'}
      onSubmit={submit} onClose={onClose}
      aside={field && <button type="button" className="btn ghost danger" onClick={() => setAsking(true)}>열 삭제</button>}>
      <label className="field"><span>이름</span>
        <input className="inp" aria-label="이름" value={label} maxLength={100} onChange={(e) => setLabel(e.target.value)} />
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
      {asking && field && (
        <ConfirmDialog title={`'${field.label}' 열을 삭제할까요?`} note="이 업무의 목록에서 열이 사라집니다. 이미 적힌 값은 지우지 않고 남겨 둡니다."
          submitLabel="열 삭제" onClose={() => setAsking(false)}
          onConfirm={() => run(async () => {
            await api.del(`${base}/${field.key}?biz=${biz.id}`)
            return `'${field.label}' 열을 삭제했습니다.`
          })} />
      )}
    </FormDialog>
  )
}

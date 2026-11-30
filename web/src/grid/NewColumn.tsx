import { useState } from 'react'
import { ApiError } from '../api/http'
import type { FieldType } from '../api/types'
import { FIELD_TYPE_LABELS, parseChoices } from '../pages/admin/templateEdit'
import { Popup } from '../ui/Popup'
import { columnApi, COLUMN_TYPES } from './columnEdit'

/**
 * The + after the last header: a column's name and type, added for the 업무 chosen (`bizName`) or, with none, for the
 * whole project.
 */
export function NewColumn({ anchor, projectId, type, bizId, bizName, onAdded, onClose }: {
  anchor: DOMRect
  projectId: number
  type: string
  bizId: number | null
  bizName: string | null
  onAdded: (label: string) => void
  onClose: () => void
}) {
  const [label, setLabel] = useState('')
  const [ftype, setFtype] = useState<FieldType>('TEXT')
  const [choices, setChoices] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const hasChoices = ftype === 'SELECT' || ftype === 'MULTI_SELECT'

  const submit = async () => {
    const l = label.trim()
    if (!l) return setError('이름을 입력하세요.')
    const list = parseChoices(choices)
    if (hasChoices && list.length === 0) return setError('선택지를 하나 이상 입력하세요.')
    setBusy(true)
    try {
      await columnApi.add(projectId, type, bizId, l, ftype, list)
      onAdded(l)
    } catch (e) {
      setError(e instanceof ApiError ? e.message : '열을 추가하지 못했습니다. 잠시 뒤 다시 해 보세요.')
      setBusy(false)
    }
  }

  return (
    <Popup label="열 추가" role="dialog" anchor={anchor} align="end" width={260} className="newcol" onClose={() => onClose()}>
      <form className="coledit" onSubmit={(e) => {
        e.preventDefault()
        void submit()
      }}>
        <input className="inp sm" aria-label="열 이름" placeholder="열 이름" value={label} maxLength={100} onChange={(e) => setLabel(e.target.value)} />
        <label className="coltype">
          <span className="meta">형식</span>
          <select className="sel sm" aria-label="형식" value={ftype} onChange={(e) => setFtype(e.target.value as FieldType)}>
            {COLUMN_TYPES.map((t) => <option key={t} value={t}>{FIELD_TYPE_LABELS[t] ?? t}</option>)}
          </select>
        </label>
        {hasChoices && (
          <input className="inp sm" aria-label="선택지" placeholder="선택지 (쉼표로 나눔)" value={choices} onChange={(e) => setChoices(e.target.value)} />
        )}
        <p className="meta">{bizName ? `${bizName} 업무와 그 아래 업무에 보이는 열입니다.` : '프로젝트 전체에 보이는 열입니다.'}</p>
        {error && <p className="ierr" role="alert">{error}</p>}
        <button type="submit" className="btn primary sm" disabled={busy}>추가</button>
      </form>
    </Popup>
  )
}

import { useState } from 'react'
import { ItemPicker } from '../search/ItemPicker'
import { OWNER_TYPES } from './variant'
import type { OwnerRef } from './api'

/** "없음 (업무)": a requirement with no 소속 belongs to its 업무. */
export const NO_OWNER = '없음 (업무)'

/**
 * A requirement's 소속: the 화면 or 업무 규칙 it is written under, found by code or name, or 없음 (업무). `value` null is
 * none; `disabled` shows it only.
 */
export function OwnerPick({ projectId, value, onChange, disabled, label = '소속' }: {
  projectId: number
  value: OwnerRef | null
  onChange: (owner: OwnerRef | null) => void
  disabled?: boolean
  label?: string
}) {
  const [picking, setPicking] = useState(false)
  const [query, setQuery] = useState('')
  if (picking && !disabled) {
    return (
      <span className="opick">
        <ItemPicker projectId={projectId} types={OWNER_TYPES} label={label} listLabel="찾은 화면과 업무 규칙"
          none="일치하는 화면이나 업무 규칙이 없습니다. 다른 코드나 이름으로 찾아 보세요." query={query} onQuery={setQuery}
          onPick={(it) => {
            setPicking(false)
            setQuery('')
            onChange({ id: it.id, type: it.type, code: it.code, name: it.name })
          }} />
        <button type="button" className="btn ghost sm" onClick={() => setPicking(false)}>취소</button>
      </span>
    )
  }
  return (
    <span className="opick">
      {value ? <span><span className="tcode">{value.code}</span> {value.name}</span> : <span className="meta">{NO_OWNER}</span>}
      {!disabled && <button type="button" className="btn ghost sm" onClick={() => setPicking(true)}>{value ? '바꾸기' : '고르기'}</button>}
      {!disabled && value && <button type="button" className="btn ghost sm" onClick={() => onChange(null)}>{NO_OWNER}</button>}
    </span>
  )
}

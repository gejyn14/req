import { useState } from 'react'
import { api, ApiError } from '../api/http'
import type { SameKind } from '../api/types'
import { TextDialog } from '../flow/TextDialog'

/**
 * 같은 내용 모두 확인 on a 영향확인 row: confirms the user's open rows of the same kind of change (the same fields of the
 * same type of item) at once, after saying how many. Only when another row shares the kind. `itemId`: the row's item,
 * which names the project.
 */
export function SameKindAck({ itemId, code, kind, same, onDone }: {
  itemId: number
  code: string
  kind: string | null | undefined
  same: SameKind | null | undefined
  onDone: () => void
}) {
  const [asking, setAsking] = useState(false)
  if (!kind || !same || same.rows < 2) return null
  const confirm = () => api.post(`/api/items/${itemId}/impact/same/ack`, { kind }).then(
    () => {
      onDone()
      return null
    },
    (e: unknown) => (e instanceof ApiError ? e.message : '확인하지 못했습니다.'),
  )
  return (
    <>
      <button type="button" className="btn ghost sm" aria-label={`${code} 같은 내용 모두 확인`} onClick={() => setAsking(true)}>같은 내용 모두 확인</button>
      {asking && (
        <TextDialog title="같은 내용 모두 확인" submitLabel="모두 확인" onSubmit={confirm} onClose={() => setAsking(false)}
          note={`이 변경과 같은 내용의 변경 ${same.rows}건을 모두 확인합니다. 내 항목 ${same.items}개의 영향확인이 사라집니다.`} />
      )}
    </>
  )
}

import { useEffect, useState } from 'react'
import { api, ApiError } from '../api/http'
import type { SameKind } from '../api/types'
import { ConfirmDialog } from '../ui/Dialog'

/** What 모두 확인 would clear, asked when the dialog opens (req.impact.ImpactService.SameRows). */
interface SameRows {
  rows: number
  items: number
  /** The first items' codes, by code. */
  codes: string[]
}

/**
 * 같은 내용 모두 확인 on a 영향확인 row: confirms the user's open rows of the same change (the same fields of the same
 * type of item, changed from and to the same values) at once, after saying how many and naming the items. Only when
 * another row shares the kind. `itemId`: the row's item, which names the project.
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
      {asking && <SameKindDialog itemId={itemId} kind={kind} same={same} onConfirm={confirm} onClose={() => setAsking(false)} />}
    </>
  )
}

function SameKindDialog({ itemId, kind, same, onConfirm, onClose }: {
  itemId: number
  kind: string
  same: SameKind
  onConfirm: () => Promise<string | null>
  onClose: () => void
}) {
  const [rows, setRows] = useState<SameRows | null>(null)
  useEffect(() => {
    let live = true
    api.get<SameRows>(`/api/items/${itemId}/impact/same?kind=${encodeURIComponent(kind)}`).then((r) => live && setRows(r), () => {})
    return () => {
      live = false
    }
  }, [itemId, kind])
  const shown = rows ?? same
  return (
    <ConfirmDialog title="같은 내용 모두 확인" submitLabel="모두 확인" danger={false} onConfirm={onConfirm} onClose={onClose}
      note={`이 변경과 같은 내용의 변경 ${shown.rows}건을 모두 확인합니다. 내 항목 ${shown.items}개의 영향확인이 사라집니다.`}>
      {rows && rows.codes.length > 0 && (
        <ul className="samecodes" aria-label="영향확인이 사라질 내 항목">
          {rows.codes.map((c) => <li key={c} className="tcode">{c}</li>)}
          {rows.items > rows.codes.length && <li className="meta">외 {rows.items - rows.codes.length}개</li>}
        </ul>
      )}
    </ConfirmDialog>
  )
}

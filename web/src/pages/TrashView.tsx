import { useEffect, useState } from 'react'
import { api, ApiError } from '../api/http'
import type { ItemDto, ListPayload } from '../api/types'
import { cellKey, type ListStore } from '../sync/ListStore'
import { seoulText } from '../time'

/**
 * 휴지통: the deleted items of the list's type, read-only, each with 복원 (a `restores` batch through the list's store:
 * the row comes back at its old place with the echo). A restore refused because its code was reused says so on the
 * row.
 */
export function TrashView({ store, label }: { store: ListStore; label: string }) {
  const [items, setItems] = useState<ItemDto[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState<Set<number>>(() => new Set())
  const [refused, setRefused] = useState<Map<number, string>>(() => new Map())
  const [tick, setTick] = useState(0)
  useEffect(() => {
    let live = true
    const parent = store.parent === null ? '' : `&parent=${store.parent}`
    api.get<ListPayload>(`/api/projects/${store.project}/items?type=${encodeURIComponent(store.type)}${parent}&deleted=true`).then(
      (p) => live && setItems(p.items),
      (e) => live && setError(e instanceof ApiError ? e.message : '휴지통을 불러오지 못했습니다.'),
    )
    return () => {
      live = false
    }
  }, [store, tick])

  const restore = (id: number) => {
    const op = store.applyBatch({ restores: [id] })
    setBusy((b) => new Set(b).add(id))
    setRefused((m) => {
      const n = new Map(m)
      n.delete(id)
      return n
    })
    const off = store.onSettled((done) => {
      if (done !== op) return
      off()
      setBusy((b) => {
        const n = new Set(b)
        n.delete(id)
        return n
      })
      const snap = store.getSnapshot()
      const why = snap.rejected.get(cellKey(id, 'code'))?.message ?? (snap.notice?.message && !snap.byId.has(id) ? snap.notice.message : null)
      if (why) setRefused((m) => new Map(m).set(id, why))
      else setTick((n) => n + 1)
    })
  }

  return (
    <div className="trash">
      {error && <p className="error" role="alert">{error}</p>}
      {!items ? <p className="meta">휴지통을 불러오는 중…</p> : items.length === 0 ? <p className="meta">휴지통이 비어 있습니다.</p> : (
        <table className="tbl" aria-label="휴지통">
          <thead>
            <tr><th>{label} 코드</th><th>이름</th><th>상태</th><th>마지막 변경</th><th><span className="sr">복원</span></th></tr>
          </thead>
          <tbody>
            {items.map((it) => (
              <tr key={it.id}>
                <td className="mono">{it.code}</td>
                <td>{it.name}</td>
                <td>{it.status}</td>
                <td className="nowrap">{seoulText(it.updatedAt)}</td>
                <td>
                  <button type="button" className="btn sm" disabled={busy.has(it.id)} onClick={() => restore(it.id)}>복원</button>
                  {refused.has(it.id) && <span className="ierr" role="alert">{refused.get(it.id)}</span>}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  )
}

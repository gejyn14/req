import { useVirtualizer } from '@tanstack/react-virtual'
import { useEffect, useRef, useState } from 'react'
import { api, ApiError } from '../api/http'
import type { ItemDto, ListPayload } from '../api/types'
import type { ListRights } from '../permissions'
import { cellKey, type ListStore } from '../sync/ListStore'
import { seoulText } from '../time'
import { ErrorNote, Loading } from '../ui/State'

/**
 * Every row is one line of this height (app.css keeps it so), so only the rows in view are drawn: thousands can be
 * deleted at once.
 */
const ROW_HEIGHT = 38

/** The last deleted first (a delete sets updatedAt), then the higher id: what was just deleted is at the top. */
const byDeletion = (a: ItemDto, b: ItemDto) => b.updatedAt.localeCompare(a.updatedAt) || b.id - a.id

/**
 * 휴지통: the deleted items of the list's type, read-only, the last deleted first, each the user may edit with 복원 (a
 * `restores` batch through the list's store: the row comes back at its old place with the echo). A restore refused
 * because its code was reused says so on the row. Only the rows in view are drawn.
 */
export function TrashView({ store, label, rights }: { store: ListStore; label: string; rights: ListRights | undefined }) {
  const [items, setItems] = useState<ItemDto[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState<Set<number>>(() => new Set())
  const [refused, setRefused] = useState<Map<number, string>>(() => new Map())
  const [tick, setTick] = useState(0)
  useEffect(() => {
    let live = true
    const parent = store.parent === null ? '' : `&parent=${store.parent}`
    api.get<ListPayload>(`/api/projects/${store.project}/items?type=${encodeURIComponent(store.type)}${parent}&deleted=true`).then(
      (p) => live && setItems([...p.items].sort(byDeletion)),
      (e) => live && setError(e instanceof ApiError ? e.message : '휴지통을 불러오지 못했습니다. 새로 고쳐 보세요.'),
    )
    return () => {
      live = false
    }
  }, [store, tick])

  const restore = (id: number) => {
    const op = store.applyBatch({ restores: [id] })
    if (op === null) return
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

  const scrollRef = useRef<HTMLDivElement>(null)
  const rowV = useVirtualizer({
    count: items?.length ?? 0,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => ROW_HEIGHT,
    overscan: 10,
    // jsdom and the first paint have no size yet: start with a screenful rather than nothing.
    initialRect: { width: 0, height: 600 },
  })
  const drawn = rowV.getVirtualItems()
  const total = rowV.getTotalSize()
  const top = drawn[0]?.start ?? 0
  const bottom = drawn.length ? total - drawn[drawn.length - 1].end : 0

  return (
    <div ref={scrollRef} className="trash">
      {error && <ErrorNote>{error}</ErrorNote>}
      {!items ? <Loading>휴지통을 불러오는 중…</Loading> : items.length === 0 ? <p className="meta">휴지통이 비어 있습니다.</p> : (
        <table className="tbl" aria-label="휴지통" aria-rowcount={items.length + 1}>
          <caption className="meta">{items.length.toLocaleString('ko-KR')}건</caption>
          <thead>
            <tr><th>{label} 코드</th><th>이름</th><th>상태</th><th>마지막 변경</th><th><span className="sr">복원</span></th></tr>
          </thead>
          <tbody>
            {top > 0 && <tr className="spacer" aria-hidden style={{ height: top }} />}
            {drawn.map(({ index }) => items[index]).map((it, i) => (
              <tr key={it.id} style={{ height: ROW_HEIGHT }} aria-rowindex={drawn[i].index + 2}>
                <td className="mono">{it.code}</td>
                <td>{it.name}</td>
                <td>{it.status}</td>
                <td className="nowrap">{seoulText(it.updatedAt)}</td>
                <td>
                  {rights?.restore(it) && (
                    <button type="button" className="btn sm" disabled={busy.has(it.id)} onClick={() => restore(it.id)}>복원</button>
                  )}
                  {refused.has(it.id) && <span className="ierr" role="alert">{refused.get(it.id)}</span>}
                </td>
              </tr>
            ))}
            {bottom > 0 && <tr className="spacer" aria-hidden style={{ height: bottom }} />}
          </tbody>
        </table>
      )}
    </div>
  )
}

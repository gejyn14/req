import { useEffect, useState } from 'react'
import { api, ApiError } from '../api/http'
import type { ItemRef } from '../api/types'
import type { Meta } from '../meta'
import { ErrorNote } from '../ui/State'

/** One of GET /api/items/{id}/links/used (req.link.LinkRepository.UsedBy): what a 산출물 of the requirement uses, and that 산출물's code. */
interface UsedBy {
  item: ItemRef
  via: string
}

/**
 * 같이 이을 산출물: what the requirement's 화면 and 프로그램 use and it does not link yet. A change to the requirement reaches
 * only its own 산출물, so linking these too sends their 담당자 영향확인 as well. All picked at first; one 잇기 links them.
 */
export function UsedTogether({ itemId, projectId, meta, again }: { itemId: number; projectId: number; meta: Meta; again: string }) {
  const [list, setList] = useState<UsedBy[]>([])
  const [left, setLeft] = useState<ReadonlySet<number>>(new Set())
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [tick, setTick] = useState(0)
  useEffect(() => {
    let live = true
    api.get<UsedBy[]>(`/api/items/${itemId}/links/used`).then((l) => live && setList(l), () => live && setList([]))
    return () => {
      live = false
    }
  }, [itemId, again, tick])
  if (list.length === 0) return null
  const picked = list.filter((u) => !left.has(u.item.id))
  const typeLabel = (type: string) => meta.itemTypes.find((t) => t.code === type)?.label ?? type
  const link = async () => {
    setBusy(true)
    setError(null)
    try {
      await api.post(`/api/projects/${projectId}/gaps/link`, { reqId: itemId, itemIds: picked.map((u) => u.item.id) })
      setLeft(new Set())
      setTick((n) => n + 1)
    } catch (e) {
      setError(e instanceof ApiError ? e.message : '연결하지 못했습니다. 잠시 뒤 다시 해 보세요.')
    } finally {
      setBusy(false)
    }
  }
  return (
    <section className="suggest usedtogether" aria-label="같이 이을 산출물">
      <h4>같이 이을 산출물</h4>
      <p className="meta">이은 산출물이 쓰는 프로그램과 테이블입니다. 함께 이어 두면 이 요구사항이 바뀔 때 그 담당자에게도 영향확인이 갑니다.</p>
      <ul className="suggestlist" aria-label="같이 이을 항목">
        {list.map((u) => (
          <li key={u.item.id}>
            <label className="check">
              <input type="checkbox" checked={!left.has(u.item.id)} aria-label={`${u.item.code} 고르기`} onChange={(e) => setLeft((s) => {
                const next = new Set(s)
                if (e.target.checked) next.delete(u.item.id)
                else next.add(u.item.id)
                return next
              })} />
              <span className="pill">{typeLabel(u.item.type)}</span>
              <span className="tcode">{u.item.code}</span>
              <span className="tname">{u.item.name}</span>
              <span className="nmeta">{u.via}에서 사용</span>
            </label>
          </li>
        ))}
      </ul>
      <button type="button" className="btn sm" disabled={busy || picked.length === 0} onClick={() => void link()}>
        고른 {picked.length.toLocaleString('ko-KR')}건 잇기
      </button>
      {error && <ErrorNote>{error}</ErrorNote>}
    </section>
  )
}

import { useEffect, useState } from 'react'
import type { BizItem } from '../biz/BizContext'
import type { Meta } from '../meta'
import { similarApi, type SimilarItem } from './api'

/** How long the composer waits after the last change before it asks (the server reads up to 500 characters each time). */
export const SIMILAR_DELAY = 400
/** Below this many characters the server finds nothing (SearchService.SIMILAR_MIN). */
const SIMILAR_MIN = 3

/** The live requirements like the one being written, asked SIMILAR_DELAY after its name or text last changed; null before any. */
export function useSimilar(projectId: number | undefined, q: { name: string; text: string }, exclude: number | null): SimilarItem[] | null {
  const [items, setItems] = useState<SimilarItem[] | null>(null)
  const { name, text } = q
  useEffect(() => {
    if (projectId === undefined) return
    if ((name + text).replace(/\s/g, '').length < SIMILAR_MIN) {
      setItems(null)
      return
    }
    let live = true
    const t = setTimeout(() => {
      similarApi.similar(projectId, { name, text }, exclude).then((r) => live && setItems(r), () => {})
    }, SIMILAR_DELAY)
    return () => {
      live = false
      clearTimeout(t)
    }
  }, [projectId, name, text, exclude])
  return items
}

/** 비슷한 요구사항 beside the editor: each opens in 상세. It informs only; nothing here stops a save. */
export function SimilarList({ items, meta, bizList, onOpen }: {
  items: SimilarItem[] | null
  meta: Meta | null
  bizList: BizItem[]
  onOpen: (item: SimilarItem) => void
}) {
  const typeLabel = (type: string) => meta?.itemTypes.find((t) => t.code === type)?.label ?? type
  const bizName = (id: number | null) => bizList.find((b) => b.id === id)?.name
  return (
    <aside className="similar" aria-label="비슷한 요구사항">
      <h3>비슷한 요구사항</h3>
      {items === null && <p className="meta">이름이나 내용을 적으면 이미 있는 비슷한 요구사항이 여기 보입니다.</p>}
      {items !== null && items.length === 0 && <p className="meta">비슷한 요구사항이 없습니다.</p>}
      {items !== null && items.length > 0 && (
        <>
          <p className="meta">같은 요구사항이 있으면 새로 쓰지 말고 그 요구사항에 댓글을 남기세요.</p>
          <ul>
            {items.map((s) => (
              <li key={s.id}>
                <button type="button" className="simrow" onClick={() => onOpen(s)}>
                  <span className="pill">{typeLabel(s.type)}</span>
                  <span className="tcode">{s.code}</span>
                  <span className="sname">{s.name}</span>
                  <span className="nmeta">{[s.status, bizName(s.bizId)].filter(Boolean).join(' · ')}</span>
                </button>
              </li>
            ))}
          </ul>
        </>
      )}
    </aside>
  )
}

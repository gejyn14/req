import { useEffect, useState } from 'react'
import { api, ApiError } from '../api/http'
import type { ItemRef } from '../api/types'
import type { LinkOption } from './linkOptions'

export type Why = 'MENTION' | 'NAME' | 'SAME_BIZ' | 'NEIGHBOUR'

/** One of GET /api/items/{id}/link-suggestions (req.search.LinkSuggestion): a likely other end, best first. */
export interface LinkSuggestion {
  item: ItemRef
  score: number
  why: Why[]
}

export const WHY: Record<Why, string> = { MENTION: '본문에서 언급', NAME: '이름이 비슷함', SAME_BIZ: '같은 업무', NEIGHBOUR: '이어진 항목과 연결됨' }

export function suggestionsPath(itemId: number, o: Pick<LinkOption, 'type' | 'dir' | 'otherType'>): string {
  return `/api/items/${itemId}/link-suggestions?${new URLSearchParams({ type: o.type, dir: o.dir, other: o.otherType })}`
}

/**
 * The suggestions for the item and link option, asked again when `again` changes (the item's links); `drop` takes one
 * out at once, before the answer that no longer has it. `list` is null while the first answer for the option is out.
 */
export function useSuggestions(itemId: number, option: LinkOption | undefined, again: string) {
  const [got, setGot] = useState<{ key: string; list: LinkSuggestion[] | null; error: string | null }>({ key: '', list: null, error: null })
  const key = option ? `${itemId}:${option.key}` : ''
  useEffect(() => {
    if (!option) return
    let live = true
    api.get<LinkSuggestion[]>(suggestionsPath(itemId, option)).then(
      (list) => live && setGot({ key, list, error: null }),
      (e) => live && setGot({ key, list: [], error: e instanceof ApiError ? e.message : '추천을 불러오지 못했습니다. 새로 고쳐 보세요.' }),
    )
    return () => {
      live = false
    }
  }, [itemId, key, again])
  const mine = got.key === key ? got : { list: null, error: null }
  return {
    list: mine.list,
    error: mine.error,
    drop: (id: number) => setGot((g) => ({ ...g, list: g.list?.filter((s) => s.item.id !== id) ?? null })),
  }
}

import { variant } from '../ab/variant'
import { api } from '../api/http'
import type { BatchResult, ItemDto, ItemRef, SessionUser } from '../api/types'
import { canCreate } from '../permissions'

/** What one makes from an item in one step, named after it, and how the two are linked (`out`: from the item). */
export interface Quick {
  type: string
  link: string
  out: boolean
  label: string
  name: (item: ItemDto) => string
}

const QUICK: Record<string, Quick> = {
  BIZ_REQ: { type: 'BA_REQ', link: 'REFINES', out: true, label: 'BA 요구사항 만들기', name: (i) => i.name ?? '' },
  PROGRAM: { type: 'UNIT_TEST', link: 'TESTS', out: true, label: '새 단위테스트', name: (i) => `${i.name || i.code} 단위테스트` },
}

/** The one-step make the item offers the user: a BA 요구사항 of a 현업 요구사항, a 단위테스트 of a 프로그램; null for none. */
export function quickFor(item: ItemDto, me: SessionUser | null): Quick | null {
  const q = QUICK[item.type]
  if (!q || me === null || !canCreate(me, q.type, item.bizId)) return null
  return item.type === 'BIZ_REQ' && variant() === 'B' ? { ...q, label: '명세 만들기' } : q
}

/**
 * B: a 명세 made from a 요청 is written where the 요청 is (its 소속 and 화면 요소) and is 신규, as it answers a request.
 */
function fromRequest(item: ItemDto, type: string): Record<string, unknown> {
  if (variant() !== 'B' || item.type !== 'BIZ_REQ' || type !== 'BA_REQ') return {}
  const out: Record<string, unknown> = { origin: 'NEW' }
  if (item.ownerItemId != null) out.ownerItem = item.ownerItemId
  if (item.ownerItemId != null && item.ownerPartId != null) out.ownerPart = item.ownerPartId
  return out
}

/**
 * Makes an item of `type` named `name` in the item's 업무 (its 담당 is its maker) and links the two; the new item, or why
 * not. A link refused leaves the item made, unlinked, and says so.
 */
export async function makeLinked(projectId: number, item: ItemDto, type: string, name: string, link: string, out: boolean): Promise<ItemRef | string> {
  const r = await api.post<BatchResult & { changed: ItemDto[] }>(`/api/projects/${projectId}/batch`,
    { creates: [{ type, values: { ...(item.bizId === null ? { name } : { name, biz: item.bizId }), ...fromRequest(item, type) } }] })
  const made = r.changed.find((d) => d.id === r.createdIds[0])
  if (!made) return r.rejected[0]?.message ?? '새 항목을 만들지 못했습니다. 잠시 뒤 다시 해 보세요.'
  const [fromId, toId] = out ? [item.id, made.id] : [made.id, item.id]
  await api.post('/api/links', { type: link, fromId, toId, attrs: {} })
  return { id: made.id, type: made.type, code: made.code, name: made.name, origin: made.origin, status: made.status, bizId: made.bizId }
}

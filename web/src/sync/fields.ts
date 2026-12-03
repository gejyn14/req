import type { ItemDto } from '../api/types'

const CORE_PROPS: Record<string, keyof ItemDto> = {
  code: 'code', name: 'name', biz: 'bizId', system: 'systemId', origin: 'origin', owner: 'ownerIds', status: 'status',
  ownerItem: 'ownerItemId', ownerSeq: 'ownerSeq', ownerPart: 'ownerPartId',
}
const FIELDS = 'fields.'

/** The value at a field address. */
export function fieldValue(item: ItemDto, field: string): unknown {
  if (field.startsWith(FIELDS)) return item.fields?.[field.slice(FIELDS.length)]
  const p = CORE_PROPS[field]
  return p ? item[p] : undefined
}

/** A copy of the item with one field address set; null clears a template value. */
export function withField(item: ItemDto, field: string, value: unknown): ItemDto {
  if (field.startsWith(FIELDS)) {
    const fields = { ...item.fields }
    const k = field.slice(FIELDS.length)
    if (value === null || value === undefined) delete fields[k]
    else fields[k] = value
    return { ...item, fields }
  }
  if (field === 'owner') {
    // 담당자: a list of user ids, or the names typed while the edit is on its way
    const ids = (value === null || value === undefined || value === '' ? [] : Array.isArray(value) ? value : [value]) as number[]
    return { ...item, ownerIds: ids, ownerId: typeof ids[0] === 'number' ? ids[0] : null }
  }
  const p = CORE_PROPS[field]
  return p ? { ...item, [p]: value } : item
}

/** Blank, the way the server stores it: null, absent, '' and an empty list are all no value. */
export function isBlank(v: unknown): boolean {
  return v === null || v === undefined || v === '' || (Array.isArray(v) && v.length === 0)
}

/** Equal cell values: blanks are equal, lists and rich text bodies by their contents. */
export function sameValue(a: unknown, b: unknown): boolean {
  if (isBlank(a) || isBlank(b)) return isBlank(a) && isBlank(b)
  if (typeof a === 'object' || typeof b === 'object') return JSON.stringify(a) === JSON.stringify(b)
  return a === b
}

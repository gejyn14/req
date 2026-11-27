/** Where an item is drawn: a 테이블 on the 물리 ERD, an 엔터티 on the 논리 ERD, opened on its 업무 with its box in the middle. */
export function erdLink(item: { id: number; type: string }): string | null {
  if (item.type === 'TABLE') return `/erd/physical?focus=${item.id}`
  if (item.type === 'ENTITY') return `/erd/logical?focus=${item.id}`
  return null
}

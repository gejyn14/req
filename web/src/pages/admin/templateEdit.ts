/** How each field type is named in the UI. */
export const FIELD_TYPE_LABELS: Record<string, string> = {
  TEXT: '짧은 글', LONG_TEXT: '긴 글', RICH_TEXT: '서식 있는 글', NUMBER: '숫자', DATE: '날짜', SELECT: '선택', MULTI_SELECT: '다중 선택',
  USER: '사용자', BOOLEAN: '예/아니오', ITEM_REF: '항목 참조',
}

/** Moves the item at `index` one step up (-1) or down (+1); out-of-range moves return the list unchanged. */
export function moveItem<T>(list: T[], index: number, delta: -1 | 1): T[] {
  const to = index + delta
  if (index < 0 || index >= list.length || to < 0 || to >= list.length) return list
  const next = [...list]
  ;[next[index], next[to]] = [next[to], next[index]]
  return next
}

/** One choice per line or comma separated; trimmed, blanks and repeats dropped. */
export function parseChoices(text: string): string[] {
  const out: string[] = []
  for (const part of text.split(/[\n,]/)) {
    const s = part.trim()
    if (s && !out.includes(s)) out.push(s)
  }
  return out
}

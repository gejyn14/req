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

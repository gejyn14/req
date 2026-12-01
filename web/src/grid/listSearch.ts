import type { ItemDto } from '../api/types'
import { cellText, type CellContext } from './cells'
import { ROW_NUM, type ColumnDef } from './columns'

/** What a list's search box keeps: the rows, and for a row kept by its sub rows alone, those sub rows. */
export interface ListFound<T> {
  ids: ReadonlySet<number>
  /** A row that did not match itself but some lines under it did: only those lines show. */
  under: ReadonlyMap<number, readonly T[]>
}

/** The words of a search, each to be found somewhere in a row (any case). */
export function searchWords(q: string): string[] {
  return q.trim().toLowerCase().split(/\s+/).filter(Boolean)
}

const hasAll = (text: string, words: readonly string[]) => words.every((w) => text.includes(w))

/**
 * The rows whose code, name or a shown cell holds every word, and those with a line under them that does (`textOf`
 * gives a line's text). Counts and comparison marks are not searched.
 */
export function searchList<T>(
  words: readonly string[], items: readonly ItemDto[], cols: readonly ColumnDef[], cells: CellContext,
  under: ReadonlyMap<number, readonly T[]> | null, textOf: (t: T) => string,
): ListFound<T> {
  const searched = cols.filter((c) => c.key !== ROW_NUM && c.kind !== 'count' && c.kind !== 'change')
  const ids = new Set<number>()
  const partial = new Map<number, T[]>()
  for (const it of items) {
    const text = [it.code, it.name ?? '', ...searched.map((c) => cellText(c, it, cells))].join('\n').toLowerCase()
    if (hasAll(text, words)) {
      ids.add(it.id)
      continue
    }
    const lines = under?.get(it.id)?.filter((t) => hasAll(textOf(t).toLowerCase(), words))
    if (lines?.length) {
      ids.add(it.id)
      partial.set(it.id, lines)
    }
  }
  return { ids, under: partial }
}

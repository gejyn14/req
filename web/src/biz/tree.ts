/** 업무 as a tree: what is above and below one, from the flat list the server gives in tree order. */

export interface TreeBiz {
  id: number
  name: string
  /** The 업무 it sits under; null or absent at the top. */
  parentId?: number | null
}

/** The screens show 대·중·소; deeper is allowed, with a soft warning. */
export const SHOWN_LEVELS = 3

/** The 업무 and every one under it, as ids. One missing from the list stands alone. */
export function within(list: readonly TreeBiz[], roots: readonly number[]): number[] {
  const under = childrenMap(list)
  const out: number[] = []
  const seen = new Set<number>()
  const todo = [...roots]
  while (todo.length) {
    const id = todo.pop()!
    if (seen.has(id)) continue
    seen.add(id)
    out.push(id)
    for (const c of under.get(id) ?? []) todo.push(c.id)
  }
  return out
}

/** Each 업무's children in list order; the top (and an 업무 whose parent is not in the list) under null. */
export function childrenMap<T extends TreeBiz>(list: readonly T[]): Map<number | null, T[]> {
  const ids = new Set(list.map((b) => b.id))
  const out = new Map<number | null, T[]>()
  for (const b of list) {
    const parent = b.parentId != null && ids.has(b.parentId) ? b.parentId : null
    const arr = out.get(parent)
    if (arr) arr.push(b)
    else out.set(parent, [b])
  }
  return out
}

/** The 업무 from the top down to it; empty when it is not in the list. */
export function pathOf<T extends TreeBiz>(list: readonly T[], id: number | null | undefined): T[] {
  if (id == null) return []
  const byId = new Map(list.map((b) => [b.id, b]))
  const out: T[] = []
  for (let at = byId.get(id); at && !out.includes(at); at = at.parentId == null ? undefined : byId.get(at.parentId)) out.unshift(at)
  return out
}

/** 1 at the top. */
export function depthOf(list: readonly TreeBiz[], id: number): number {
  return pathOf(list, id).length
}

/** "증거금 › 통합증거금 › 증거금 산출". */
export function pathLabel(list: readonly TreeBiz[], id: number | null | undefined): string {
  return pathOf(list, id).map((b) => b.name).join(' › ')
}

/** The name indented by depth, for a flat select. */
export function indented(list: readonly TreeBiz[], b: TreeBiz): string {
  return `${'　'.repeat(Math.max(0, depthOf(list, b.id) - 1))}${b.name}`
}

/** The highest of the ids: those no other id is above. A user's assigned 업무 from the ones they hold. */
export function tops(list: readonly TreeBiz[], ids: readonly number[]): number[] {
  const held = new Set(ids)
  return ids.filter((id) => !pathOf(list, id).slice(0, -1).some((b) => held.has(b.id)) && list.some((b) => b.id === id))
}

/** One line of an outline: its name and, when it says one, its code. */
export interface OutlineNode {
  name: string
  code?: string
  children: OutlineNode[]
}

/** A line's depth: tabs, or two spaces each (four for a tab-width paste reads the same). */
function indentOf(line: string): number {
  const lead = /^[\t ]*/.exec(line)![0]
  let n = 0
  let spaces = 0
  for (const ch of lead) {
    if (ch === '\t') {
      n++
      spaces = 0
    } else if (++spaces === 2) {
      n++
      spaces = 0
    }
  }
  return n
}

/** "MG01 증거금" or "증거금 (MG01)" names its code; a bullet or number in front is dropped. */
function nodeOf(text: string): OutlineNode {
  const t = text.trim().replace(/^([-*•·]|\d+[.)])\s+/, '')
  const paren = /^(.*\S)\s*\(([A-Za-z0-9_-]+)\)$/.exec(t)
  if (paren) return { name: paren[1], code: paren[2], children: [] }
  return { name: t, children: [] }
}

/**
 * An indented text as a tree: tabs or two spaces per level, blank lines skipped. A line deeper than one level under the
 * line before it goes one level under that line.
 */
export function parseOutline(text: string): OutlineNode[] {
  const roots: OutlineNode[] = []
  const stack: { depth: number; node: OutlineNode }[] = []
  for (const line of text.replace(/\r\n?/g, '\n').split('\n')) {
    if (!line.trim()) continue
    const depth = indentOf(line)
    const node = nodeOf(line)
    while (stack.length && stack[stack.length - 1].depth >= depth) stack.pop()
    if (stack.length) stack[stack.length - 1].node.children.push(node)
    else roots.push(node)
    stack.push({ depth, node })
  }
  return roots
}

/** How many 업무 an outline makes. */
export function outlineSize(nodes: readonly OutlineNode[]): number {
  return nodes.reduce((n, x) => n + 1 + outlineSize(x.children), 0)
}

/** How deep an outline goes, 1 for a flat list. */
export function outlineDepth(nodes: readonly OutlineNode[]): number {
  return nodes.reduce((d, x) => Math.max(d, 1 + outlineDepth(x.children)), 0)
}

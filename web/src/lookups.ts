import { api } from './api/http'
import type { ItemDto, ItemLabel, ListPayload } from './api/types'

/** GET /api/users: every user, inactive ones too, so old 담당자 keep their names. */
export interface UserRef {
  id: number
  login: string
  displayName: string
  department: string
  active: boolean
}

export interface SystemRef {
  id: number
  name: string
  sortKey: string
}

let users: Promise<UserRef[]> | null = null
const systems = new Map<number, Promise<SystemRef[]>>()

/** The users, fetched once per page and shared by every grid; a failed fetch is not cached. */
export function loadUsers(): Promise<UserRef[]> {
  if (!users) {
    users = api.get<UserRef[]>('/api/users').catch((e: unknown) => {
      users = null
      throw e
    })
  }
  return users
}

/** The project's 현행 시스템, fetched once per page and project; a failed fetch is not cached. */
export function loadSystems(projectId: number): Promise<SystemRef[]> {
  let p = systems.get(projectId)
  if (!p) {
    p = api.get<SystemRef[]>(`/api/projects/${projectId}/systems`).catch((e: unknown) => {
      systems.delete(projectId)
      throw e
    })
    systems.set(projectId, p)
  }
  return p
}

/** At most this many ids per labels request (the server's limit). */
export const MAX_LABELS = 500

/** A label is asked again after this long (a code changes when a temporary one is replaced, an item is restored). */
export const LABELS_MS = 60_000

interface LabelEntry {
  at: number
  /** null: no live item. */
  label: ItemLabel | null
}

/** By project, then id. */
const labels = new Map<number, Map<number, LabelEntry>>()
const labelLoads = new Map<string, Promise<void>>()

function labelsOf(projectId: number): Map<number, LabelEntry> {
  let m = labels.get(projectId)
  if (!m) {
    m = new Map()
    labels.set(projectId, m)
  }
  return m
}

/**
 * Code and name of these items (ITEM_REF cells, a child's parent), 500 ids to a request. A label is kept for a minute
 * (LABELS_MS), an id with no live item too, then asked again, so a renamed or restored item shows its code by the next
 * time the cells ask. Only the live items are in the result; a failed fetch keeps what was known.
 */
export async function loadLabels(projectId: number, ids: Iterable<number>): Promise<Map<number, ItemLabel>> {
  const want = [...new Set(ids)].filter((id) => Number.isInteger(id) && id > 0)
  const cache = labelsOf(projectId)
  const key = (id: number) => `${projectId}:${id}`
  const now = Date.now()
  const waits: Promise<void>[] = []
  const missing: number[] = []
  for (const id of want) {
    const hit = cache.get(id)
    if (hit && now - hit.at < LABELS_MS) continue
    const p = labelLoads.get(key(id))
    if (p) waits.push(p)
    else missing.push(id)
  }
  for (let i = 0; i < missing.length; i += MAX_LABELS) {
    const chunk = missing.slice(i, i + MAX_LABELS)
    const p = api.get<ItemLabel[]>(`/api/projects/${projectId}/items/refs?ids=${chunk.join(',')}`).then((found) => {
      const at = Date.now()
      const byId = new Map(found.map((l) => [l.id, l]))
      for (const id of chunk) {
        const l = byId.get(id) ?? null
        const old = cache.get(id)?.label
        // The same label object when nothing changed, so the cells that show it do not draw again.
        cache.set(id, { at, label: old && l && sameLabel(old, l) ? old : l })
      }
    }).finally(() => {
      for (const id of chunk) labelLoads.delete(key(id))
    })
    for (const id of chunk) labelLoads.set(key(id), p)
    waits.push(p)
  }
  await Promise.allSettled(waits)
  const out = new Map<number, ItemLabel>()
  for (const id of want) {
    const l = cache.get(id)?.label
    if (l) out.set(id, l)
  }
  return out
}

const sameLabel = (a: ItemLabel, b: ItemLabel) => a.code === b.code && a.name === b.name && a.type === b.type

/**
 * The items a store of this client holds are as new as it gets: each label already asked for takes their code and
 * name with no request, so a code changed here shows at once wherever the item is named.
 */
export function noteItems(projectId: number, byId: ReadonlyMap<number, ItemDto>): void {
  const cache = labels.get(projectId)
  if (!cache) return
  const at = Date.now()
  for (const [id, hit] of cache) {
    const it = byId.get(id)
    if (!it) continue
    const l = { id, type: it.type, code: it.code, name: it.name }
    cache.set(id, { at, label: hit.label && sameLabel(hit.label, l) ? hit.label : l })
  }
}

const TARGETS_MS = 60_000
const targets = new Map<string, { at: number; items: Promise<ItemDto[]> }>()

/**
 * The live items of one type, for picking a link target by code or name (until search exists): loaded over REST once
 * per type and shared, again after a minute so new items show; a failed load is not cached.
 */
export function loadTargets(projectId: number, type: string): Promise<ItemDto[]> {
  const k = `${projectId}:${type}`
  const hit = targets.get(k)
  if (hit && Date.now() - hit.at < TARGETS_MS) return hit.items
  const items = api.get<ListPayload>(`/api/projects/${projectId}/items?type=${encodeURIComponent(type)}`).then((p) => p.items)
  items.catch(() => {
    if (targets.get(k)?.items === items) targets.delete(k)
  })
  targets.set(k, { at: Date.now(), items })
  return items
}

/** Forgets what was loaded, so the next call fetches again. */
export function resetLookups(): void {
  users = null
  systems.clear()
  labels.clear()
  labelLoads.clear()
  targets.clear()
}

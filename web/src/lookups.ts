import { api } from './api/http'
import type { ItemDto, ItemLabel } from './api/types'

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
let usersAt = 0
const usersListeners = new Set<() => void>()
const systems = new Map<number, Promise<SystemRef[]>>()

/** A page left open this long reads the users again when it is looked at: people sign up and get approved meanwhile. */
const USERS_STALE_MS = 5 * 60_000

/** The users, fetched once and shared by every grid until {@link forgetUsers}; a failed fetch is not cached. */
export function loadUsers(): Promise<UserRef[]> {
  if (!users) {
    usersAt = Date.now()
    users = api.get<UserRef[]>('/api/users').catch((e: unknown) => {
      users = null
      throw e
    })
  }
  return users
}

/**
 * Drops the users so the next {@link loadUsers} reads them again, and tells those who show names: on 로그인 and 로그아웃
 * (the page is not reloaded), when an admin adds or changes an account, and when a page open a while is looked at again.
 */
export function forgetUsers(): void {
  users = null
  for (const l of usersListeners) l()
}

/** Calls `listener` after each {@link forgetUsers}; returns the unsubscribe. */
export function onUsersForgotten(listener: () => void): () => void {
  usersListeners.add(listener)
  return () => usersListeners.delete(listener)
}

if (typeof document !== 'undefined') {
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && users && Date.now() - usersAt > USERS_STALE_MS) forgetUsers()
  })
}

/**
 * GET /api/users?q=: up to 20 active users matching login or name. With `itemId`, who wrote on that item comes first,
 * then the people of its 업무.
 */
export const searchUsers = (q: string, itemId?: number) =>
  api.get<UserRef[]>(`/api/users?q=${encodeURIComponent(q)}${itemId === undefined ? '' : `&item=${itemId}`}`)

/** {@link searchUsers} for a 확인요청 on the item: only whom it may ask, so not a 조회 user (req.flow.WorkflowService). */
export const searchAskable = (q: string, itemId: number) =>
  api.get<UserRef[]>(`/api/users?q=${encodeURIComponent(q)}&item=${itemId}&ask=true`)

/**
 * Whether 현행 시스템 tells a project's items apart: only with two or more. Below that the lists, 정보, the 추적표 and
 * 현황 filters and the export leave it out (req.excel.TraceMatrixExporter keeps the same rule).
 */
export const systemsShown = (count: number) => count >= 2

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
/** Told each time a label changes (a body's chips draw from what is known). */
const labelListeners = new Set<() => void>()
const labelsChanged = () => labelListeners.forEach((f) => f())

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
      labelsChanged()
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
  && (a.status ?? null) === (b.status ?? null)

/** What is known of an item's label: undefined, not asked yet; null, no live item. */
export function knownLabel(projectId: number, id: number): ItemLabel | null | undefined {
  return labels.get(projectId)?.get(id)?.label
}

/** `listener` runs whenever a label is learned or changes; returns the remover. */
export function onLabels(listener: () => void): () => void {
  labelListeners.add(listener)
  return () => {
    labelListeners.delete(listener)
  }
}

const asked = new Map<number, Set<number>>()

/**
 * {@link loadLabels} for these ids, together with every other id asked for before the next microtask: the chips of a
 * page draw one by one but cost one request.
 */
export function askLabels(projectId: number, ids: Iterable<number>): void {
  let set = asked.get(projectId)
  if (!set) {
    const mine = new Set<number>()
    asked.set(projectId, (set = mine))
    queueMicrotask(() => {
      asked.delete(projectId)
      // told even when all were known: a chip drawn before its project was known draws now
      void loadLabels(projectId, mine).then(labelsChanged)
    })
  }
  for (const id of ids) set.add(id)
}

/** A label this client just read elsewhere (a picker's hit), known at once. */
export function noteLabel(projectId: number, l: ItemLabel): void {
  const cache = labelsOf(projectId)
  const old = cache.get(l.id)?.label
  const label = old && sameLabel(old, l) ? old : l
  cache.set(l.id, { at: Date.now(), label })
  if (label !== old) labelsChanged()
}

/**
 * The items a store of this client holds are as new as it gets: each label already asked for takes their code and
 * name with no request, so a code changed here shows at once wherever the item is named.
 */
export function noteItems(projectId: number, byId: ReadonlyMap<number, ItemDto>): void {
  const cache = labels.get(projectId)
  if (!cache) return
  const at = Date.now()
  let changed = false
  for (const [id, hit] of cache) {
    const it = byId.get(id)
    if (!it) continue
    const l = { id, type: it.type, code: it.code, name: it.name, status: it.status }
    const label = hit.label && sameLabel(hit.label, l) ? hit.label : l
    changed ||= label !== hit.label
    cache.set(id, { at, label })
  }
  if (changed) labelsChanged()
}

/** By `${projectId}@${at}`, then id: labels as the items stood at an old version's time; null, not there then. They never change. */
const labelsThen = new Map<string, Map<number, ItemLabel | null>>()
const askedThen = new Map<string, Set<number>>()

/** What is known of an item's label at `at` (an ISO instant): undefined, not asked yet; null, not there then. */
export function knownLabelThen(projectId: number, at: string, id: number): ItemLabel | null | undefined {
  return labelsThen.get(`${projectId}@${at}`)?.get(id)
}

/**
 * GET /api/projects/{p}/items/refs?at=: the chips of an old version, as the items stood then, every id asked before the
 * next microtask in one request per 500. Each id is asked once per time; {@link onLabels} tells when they are known.
 */
export function askLabelsThen(projectId: number, at: string, ids: Iterable<number>): void {
  const key = `${projectId}@${at}`
  const known = labelsThen.get(key)
  let set = askedThen.get(key)
  if (!set) {
    const mine = new Set<number>()
    askedThen.set(key, (set = mine))
    queueMicrotask(() => {
      askedThen.delete(key)
      const cache = labelsThen.get(key) ?? new Map<number, ItemLabel | null>()
      labelsThen.set(key, cache)
      const want = [...mine].filter((id) => !cache.has(id))
      for (let i = 0; i < want.length; i += MAX_LABELS) {
        const chunk = want.slice(i, i + MAX_LABELS)
        api.get<ItemLabel[]>(`/api/projects/${projectId}/items/refs?ids=${chunk.join(',')}&at=${encodeURIComponent(at)}`).then((found) => {
          const byId = new Map(found.map((l) => [l.id, l]))
          for (const id of chunk) cache.set(id, byId.get(id) ?? null)
          labelsChanged()
        }, () => {})
      }
    })
  }
  for (const id of ids) if (!known?.has(id)) set.add(id)
}

const namesThen = new Map<string, Promise<Map<number, string>>>()

/**
 * GET /api/users/names?at=: each person's name at `at` where it is on record (one renamed only since is missing: the
 * chip's own label is the name then). Once per time; a failed fetch is not kept.
 */
export function loadNamesThen(at: string): Promise<Map<number, string>> {
  let p = namesThen.get(at)
  if (!p) {
    p = api.get<{ id: number; name: string }[]>(`/api/users/names?at=${encodeURIComponent(at)}`)
      .then((list) => new Map(list.map((n) => [n.id, n.name])))
    p.catch(() => namesThen.delete(at))
    namesThen.set(at, p)
  }
  return p
}

/** Forgets what was loaded, so the next call fetches again. */
export function resetLookups(): void {
  users = null
  systems.clear()
  labels.clear()
  labelLoads.clear()
  asked.clear()
  labelsThen.clear()
  askedThen.clear()
  namesThen.clear()
}

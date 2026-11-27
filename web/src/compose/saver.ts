import { api } from '../api/http'
import type { Batch, BatchResult, ItemDto, Rejection } from '../api/types'
import { createBatch, editsOf, emptyDraft, partAt, type Draft } from './draft'

export interface Saved {
  /** Every part reached the server. */
  ok: boolean
  /** Why a part did not, by its label. */
  errors: string[]
  /** The requirement as the server holds it after this save; null when nothing was sent. */
  item: ItemDto | null
}

type Post = (path: string, body: Batch) => Promise<BatchResult & { changed?: ItemDto[] }>

const why = (r: Rejection) => {
  const label = partAt(r.field)?.label
  return label ? `${label}: ${r.message}` : r.message
}

/**
 * Saves one 현업 요구사항 of the composer through the batch path, as the grid does: the first save creates it at 작성중,
 * each later one sends only the parts that differ from what the server holds. Saves run one after another, so a second
 * one never creates the requirement again or sends an edit the first already did.
 */
export class DraftSaver {
  itemId: number | null
  /** What the server holds, part by part. */
  saved: Draft
  private chain: Promise<unknown> = Promise.resolve()
  private readonly projectId: number
  private readonly post: Post

  constructor(projectId: number, itemId: number | null, saved: Draft, post: Post = (p, b) => api.post(p, b)) {
    this.projectId = projectId
    this.itemId = itemId
    this.saved = saved
    this.post = post
  }

  save(now: Draft): Promise<Saved> {
    const run = this.chain.then(() => this.send(now))
    this.chain = run.catch(() => {})
    return run
  }

  private async send(now: Draft): Promise<Saved> {
    const creating = this.itemId === null
    const batch = creating ? createBatch(now) : { edits: editsOf(this.itemId!, now, this.saved) }
    if (!creating && batch.edits!.length === 0) return { ok: true, errors: [], item: null }
    const r = await this.post(`/api/projects/${this.projectId}/batch`, batch)
    const mine = r.rejected.filter((x) => (creating ? x.createIndex === 0 : x.itemId === this.itemId))
    if (creating) {
      const id = r.createdIds[0] ?? null
      if (id === null) return { ok: false, errors: mine.length ? mine.map(why) : ['요구사항을 만들지 못했습니다. 잠시 뒤 다시 해 보세요.'], item: null }
      this.itemId = id
    }
    // a refused part stays as the server had it, so the next save sends it again
    const base = creating ? emptyDraft(null) : this.saved
    const kept: Draft = { ...now }
    for (const x of mine) {
      const p = partAt(x.field)
      if (p) (kept as unknown as Record<string, unknown>)[p.key] = base[p.key]
    }
    this.saved = kept
    const item = r.changed?.find((i) => i.id === this.itemId) ?? null
    return { ok: mine.length === 0, errors: mine.map(why), item }
  }
}


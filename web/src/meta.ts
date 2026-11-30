import { relabel, variant, type Variant } from './ab/variant'
import { api } from './api/http'
import type { Role } from './api/types'

export type ItemKind = 'REQUIREMENT' | 'DELIVERABLE' | 'CHILD'

export interface ItemTypeMeta {
  code: string
  label: string
  autoPrefix: string
  parent: string | null
  kind: ItemKind
  defaultStatuses: string[]
  /** The status moves only through the item's 진행 actions (현업 and BA 요구사항); its cell is read-only. */
  workflow: boolean
  /** The status only ADMIN or a BA of the item's 업무 moves it into or out of (IT 요건's 확정); null for none. */
  signOff?: string | null
  /**
   * A 산출물's 작성완료 (req.meta.ItemType#done); null for the other kinds. A move into it needs every 필수 칸, a move out of
   * it a reason; 구현 진행 counts the 산출물 at it.
   */
  done?: string | null
  /** DOCUMENT: the co-edited document is what the item says, so it opens on 문서. */
  body: 'FIELDS' | 'DOCUMENT'
}

export interface LinkTypeMeta {
  code: string
  pairs: [string, string][]
  forwardLabel: string
  reverseLabel: string
  lateral: boolean
  maxIncomingPerTarget: number | null
  attrKeys: string[]
}

export interface Meta {
  itemTypes: ItemTypeMeta[]
  linkTypes: LinkTypeMeta[]
  roles: { code: Role; label: string }[]
  fieldTypes: string[]
  build: string
  /** The largest attachment in bytes (req.attachments.max-size). */
  maxAttachmentSize?: number
}

let cached: Promise<Meta> | null = null
const labelled: Partial<Record<Variant, Promise<Meta>>> = {}

/** GET /api/meta once; a failed fetch is not cached. Its labels are the signed-in user's variant's (ab/variant.ts). */
export function loadMeta(): Promise<Meta> {
  if (!cached) {
    cached = api.get<Meta>('/api/meta').catch((e: unknown) => {
      cached = null
      delete labelled.A
      delete labelled.B
      throw e
    })
  }
  const v = variant()
  if (v === 'A') return cached
  return (labelled[v] ??= cached.then((m) => relabel(m, v)))
}

export function resetMetaCache(): void {
  cached = null
  delete labelled.A
  delete labelled.B
}

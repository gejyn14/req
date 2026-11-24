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

/** GET /api/meta once; a failed fetch is not cached. */
export function loadMeta(): Promise<Meta> {
  if (!cached) {
    cached = api.get<Meta>('/api/meta').catch((e: unknown) => {
      cached = null
      throw e
    })
  }
  return cached
}

export function resetMetaCache(): void {
  cached = null
}

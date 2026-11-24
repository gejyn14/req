import type { ItemLabel } from '../api/types'
import type { AttachmentView } from '../attachments/types'

/** One comment (req.comment.CommentView). A deleted one keeps its place with `deleted` set and no body. */
export interface CommentView {
  id: number
  threadId: number
  authorId: number
  body: string | null
  mentions: number[]
  createdAt: string
  editedAt: string | null
  deleted: boolean
  /** Its files not removed, in upload order (none on a deleted comment). */
  attachments: AttachmentView[]
}

/** One thread (req.comment.ThreadView): on the item's row (`field` null) or one of its cells (`field`: its address). */
export interface ThreadView {
  id: number
  item: ItemLabel
  field: string | null
  resolvedAt: string | null
  resolvedBy: number | null
  createdBy: number
  createdAt: string
  /** The latest comment, edit or resolve. */
  lastActivityAt: string
  comments: CommentView[]
}

/** The list panel's filters: 열림, 해결됨, 나를 언급. */
export type PanelFilter = 'open' | 'resolved' | 'mentioned'

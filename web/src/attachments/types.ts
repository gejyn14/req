/**
 * One attachment (req.attachment.AttachmentView): on an item (`itemId`) or on a comment (`commentId`). `contentType` is
 * what the server derived from the name: an image or PDF type, or application/octet-stream for everything else.
 */
export interface AttachmentView {
  id: number
  itemId: number | null
  commentId: number | null
  fileName: string
  contentType: string
  size: number
  uploadedBy: number
  uploadedAt: string
  removedAt: string | null
  removedBy: number | null
}

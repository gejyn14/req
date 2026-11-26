import { api } from '../api/http'
import type { CommentView, PanelFilter, RangeAnchor, ThreadView } from './types'

/** The comment endpoints (req.comment.CommentController). */
export const commentApi = {
  forItem: (itemId: number) => api.get<ThreadView[]>(`/api/items/${itemId}/comments`),
  /** The list panel: the 200 threads with the newest activity. */
  forList: (projectId: number, type: string, filter: PanelFilter) => api.get<ThreadView[]>(
    `/api/projects/${projectId}/threads?type=${encodeURIComponent(type)}&${filter === 'mentioned' ? 'mentioned=me' : `state=${filter}`}`,
  ),
  /** `field` null: a row thread. */
  create: (itemId: number, field: string | null, body: string) => api.post<ThreadView>(`/api/items/${itemId}/comments`, { field, body }),
  /** A thread on a text range of the item's document. */
  createOnRange: (itemId: number, anchor: RangeAnchor, body: string) =>
    api.post<ThreadView>(`/api/items/${itemId}/comments`, { field: null, body, anchor }),
  /** The thread's words were written again elsewhere: its anchor moves there if it is still `from` (409 otherwise). */
  moveAnchor: (threadId: number, from: RangeAnchor, to: RangeAnchor) => api.put<ThreadView>(`/api/threads/${threadId}/anchor`, { from, to }),
  reply: (threadId: number, body: string) => api.post<CommentView>(`/api/threads/${threadId}/comments`, { body }),
  edit: (commentId: number, body: string) => api.patch<CommentView>(`/api/comments/${commentId}`, { body }),
  remove: (commentId: number) => api.del<{ ok: boolean }>(`/api/comments/${commentId}`),
  resolve: (threadId: number) => api.post<ThreadView>(`/api/threads/${threadId}/resolve`),
  reopen: (threadId: number) => api.post<ThreadView>(`/api/threads/${threadId}/reopen`),
}

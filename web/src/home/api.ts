import { api } from '../api/http'
import type { ItemLabel, Progress, Role, Todo, TodoPerson } from '../api/types'

/** A section of 내 할 일 (req.home.Home.Key); which ones a role reads, in order, is the server's Home.LAYOUT. */
export type SectionKey =
  | 'FEEDBACK' | 'CONFIRM' | 'TO_ANSWER' | 'REJECTED' | 'MY_REQS' | 'TO_ANALYZE' | 'REVISION' | 'MY_REQUESTS' | 'RECHECK' | 'MY_ITEMS' | 'UNDOCUMENTED'
  | 'RECENT' | 'REQ_TOTALS'

/** The id of a section on `/`, which `/#<id>` brings into view: `my-items` for MY_ITEMS. */
export const sectionAnchor = (key: SectionKey): string => key.toLowerCase().replaceAll('_', '-')

/**
 * One item of a section: `by` and `at` who did what put it there and when, `note` a reason, who still waits or the last
 * comment's first line. `thread`: the thread a 답할 댓글 row opens, `document` when it is on the item's document.
 * `progress`: a 내 요구사항 진행 row's 진행 줄.
 */
export interface HomeRow {
  item: ItemLabel
  status: string | null
  by: TodoPerson | null
  at: string | null
  note: string | null
  mark: 'NEW' | 'PINNED' | null
  thread?: number | null
  document?: boolean
  progress?: Progress | null
}

/** A count by type, or by type and status. */
export interface HomeGroup {
  type: string
  status: string | null
  count: number
}

/**
 * `count` is all there are; `rows` the first ten (내 요구사항 진행: all of them), `groups` the counts by type or status,
 * `recheck` 영향확인 대기 by source.
 */
export interface HomeSection {
  key: SectionKey
  count: number
  rows: HomeRow[]
  groups: HomeGroup[]
  recheck: Todo['recheck']
}

/** GET /api/projects/{p}/home (req.home.Home). */
export interface Home {
  role: Role
  /** The first-login guide shows, until the user closes it. */
  guide: boolean
  sections: HomeSection[]
}

export interface Marked {
  item: ItemLabel
  status: string | null
  at: string
}

/** GET /api/projects/{p}/marks: the user's 고정 items, then the 최근 본 항목 not pinned, newest first. */
export interface Marks {
  pinned: Marked[]
  recent: Marked[]
}

export const homeApi = {
  /** `biz`: the 업무 picked on the page, each with those under it; none for the server's default (the user's own). */
  home: (projectId: number, biz: readonly number[] = []) =>
    api.get<Home>(`/api/projects/${projectId}/home${biz.length ? `?${biz.map((b) => `biz=${b}`).join('&')}` : ''}`),
  marks: (projectId: number) => api.get<Marks>(`/api/projects/${projectId}/marks`),
  /** 내 요구사항 진행 past the home's first 500: the next ones from `offset`. */
  myRequirements: (projectId: number, offset: number) => api.get<{ rows: HomeRow[] }>(`/api/projects/${projectId}/home/my-reqs?offset=${offset}`),
  /** The item's detail was opened directly, or stayed open a while: first under 최근 본 항목. */
  seen: (itemId: number) => api.post<{ pinned: boolean }>(`/api/items/${itemId}/seen`),
  pinned: (itemId: number) => api.get<{ pinned: boolean }>(`/api/items/${itemId}/pin`),
  pin: (itemId: number, on: boolean) =>
    on ? api.put<{ pinned: boolean }>(`/api/items/${itemId}/pin`, {}) : api.del<{ pinned: boolean }>(`/api/items/${itemId}/pin`),
  /** The first-login guide closed, for this user on every project. */
  closeGuide: () => api.put<void>('/api/me/guide/dismissed', {}),
  /** 안내 다시 보기. */
  showGuide: () => api.del<void>('/api/me/guide/dismissed'),
}

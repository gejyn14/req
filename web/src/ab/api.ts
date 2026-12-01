import { api } from '../api/http'

/** An item named by its code and name (req.owner.OwnerService.Ref). */
export interface OwnerRef {
  id: number
  type: string
  code: string
  name: string | null
}

/**
 * A 명세 (or, among an owner page's `others`, an IT 요건) with its alias, 화면 요소, own 소속 (null: its 업무) and 구분:
 * 신규, 변경 or 현행 (null for an IT 요건). req.owner.OwnerPage.Spec.
 */
export interface SpecRow {
  id: number
  type: string
  code: string
  alias: string | null
  name: string | null
  status: string
  partId: number | null
  ownerItemId: number | null
  ownerType: string | null
  ownerCode: string | null
  ownerName: string | null
  origin: string
  kind: '신규' | '변경' | '현행' | null
}

/** GET /api/projects/{p}/owners/{id}: a 화면 or 업무 규칙 as the place its requirements are written. */
export interface OwnerPageData {
  owner: { id: number; type: string; code: string; name: string | null; bizId: number | null; ownerId: number | null; ownerName: string | null; status: string }
  /** Its 화면 IO 항목 and the 명세 pinned to each. */
  parts: { id: number; code: string; name: string | null; specs: number }[]
  /** The 명세 written under it, by number. */
  specs: SpecRow[]
  /** 이 화면에 영향을 주는 다른 명세: the 명세 and IT 요건 linked to it or its components, written elsewhere. */
  others: SpecRow[]
  /** The 요청 written under it. */
  requests: { id: number; code: string; name: string | null; status: string; partId: number | null }[]
  /** A 화면's 프로세스 and 프로그램 (its 사용 links), 프로세스 first; none for an 업무 규칙. */
  uses: { linkId: number; id: number; type: string; code: string; name: string | null; status: string | null }[]
}

/** GET /api/projects/{p}/items/{id}/belong: one requirement's 소속, alias, 구분, and the components it may be pinned to. */
export interface Belong {
  owner: OwnerRef | null
  part: OwnerRef | null
  alias: string | null
  kind: SpecRow['kind']
  parts: OwnerRef[]
}

/** GET /api/projects/{p}/owners/requirements: a 명세 or 요청 written under a 화면 or 업무 규칙 (req.owner.OwnerService.Under). */
export interface UnderRow {
  id: number
  type: string
  code: string
  alias: string | null
  name: string | null
  status: string | null
  ownerItemId: number
  /** 담당자's name. */
  assignee: string | null
}

export const ownerApi = {
  owned: (projectId: number, type: string) =>
    api.get<{ rows: UnderRow[] }>(`/api/projects/${projectId}/owners/requirements?type=${encodeURIComponent(type)}`),
  page: (projectId: number, ownerId: number) => api.get<OwnerPageData>(`/api/projects/${projectId}/owners/${ownerId}`),
  belong: (projectId: number, itemId: number) => api.get<Belong>(`/api/projects/${projectId}/items/${itemId}/belong`),
  split: (projectId: number, requestId: number) => api.get<{ specs: SpecRow[] }>(`/api/projects/${projectId}/requests/${requestId}/specs`),
  ref: async (projectId: number, id: number): Promise<OwnerRef | null> =>
    (await api.get<OwnerRef[]>(`/api/projects/${projectId}/items/refs?ids=${id}`))[0] ?? null,
}

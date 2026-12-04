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
  bizId: number | null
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

/** A 요청 or IT 요건 of an RFP 요구사항 (req.owner.GoalPage.Row). */
export interface GoalRow {
  id: number
  code: string
  name: string | null
  status: string | null
  bizId: number | null
}

/** GET /api/projects/{p}/goals: an RFP 요구사항 in the cards of the list (req.owner.GoalPage.Card). */
export interface GoalCard {
  id: number
  code: string
  name: string | null
  status: string
  owners: string[]
  specs: number
  /** Its 명세 that are 확인완료. */
  confirmed: number
  requests: number
  its: number
  decks: number
}

/** GET /api/projects/{p}/goals/{id}: an RFP 요구사항 as the home of its work (req.owner.GoalPage). */
export interface GoalPageData {
  goal: { id: number; code: string; name: string | null; status: string; owners: string[] }
  /** Its 명세: hung from it, or refining its 요청. */
  specs: SpecRow[]
  /** The 요청 behind each 명세, by 명세 id. */
  grounds: Record<number, { id: number; code: string }[]>
  requests: GoalRow[]
  its: GoalRow[]
  /** The 업무 규칙 its 명세 are written under or reach; kind 신규 or 변경. */
  rules: { id: number; code: string; name: string | null; kind: string }[]
  /** What its 명세 reach, by type. */
  impact: { type: string; count: number }[]
  /** toConfirm: 명세 whose 확인요청 asks the reader; toRevise: those sent back; openThreads: open threads on its 명세. */
  todo: { toConfirm: number; toRevise: number; openThreads: number }
}

/** GET /api/projects/{p}/biz-home: some 업무 (those under them included) as the place their 원장 is written down (req.owner.BizHome). */
export interface BizHomeData {
  /** The BA and 현업 the 업무 are assigned to; none for the whole project. */
  people: { name: string; role: string }[]
  /** Their 명세 by 구분. */
  kinds: { current: number; changed: number; added: number }
  /** The RFP 요구사항 their 명세 hang from: specs counts those in these 업무, confirmed those 확인완료. */
  goals: { id: number; code: string; name: string | null; specs: number; confirmed: number }[]
  /** Their 명세 that ask a change without an RFP 요구사항. */
  loose: SpecRow[]
  /** Their 화면 and 업무 규칙: specs the 명세 written under each; kind 신규, 변경 or 현행. */
  places: { id: number; type: 'SCREEN' | 'RULE'; code: string; name: string | null; kind: string; specs: number }[]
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
  bizHome: (projectId: number, biz: number[] | null) =>
    api.get<BizHomeData>(`/api/projects/${projectId}/biz-home${biz ? `?biz=${biz.join(',')}` : ''}`),
  goals: (projectId: number) => api.get<GoalCard[]>(`/api/projects/${projectId}/goals`),
  goal: (projectId: number, goalId: number) => api.get<GoalPageData>(`/api/projects/${projectId}/goals/${goalId}`),
  belong: (projectId: number, itemId: number) => api.get<Belong>(`/api/projects/${projectId}/items/${itemId}/belong`),
  split: (projectId: number, requestId: number) => api.get<{ specs: SpecRow[] }>(`/api/projects/${projectId}/requests/${requestId}/specs`),
  ref: async (projectId: number, id: number): Promise<OwnerRef | null> =>
    (await api.get<OwnerRef[]>(`/api/projects/${projectId}/items/refs?ids=${id}`))[0] ?? null,
}

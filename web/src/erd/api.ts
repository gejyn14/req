import { api } from '../api/http'
import type { DiagramNode, ItemDto, ItemLabel, LinkView } from '../api/types'

/** The two ERDs: each a view over one list and its child rows. */
export type ErdKind = 'logical' | 'physical'

export interface ErdSpec {
  type: 'ENTITY' | 'TABLE'
  child: 'ENTITY_ATTR' | 'TABLE_COLUMN'
  title: string
  /** What one box is. */
  noun: string
  other: ErdKind
  /** The child template's field that marks a key row: 식별자 on 속성, PK on 컬럼. */
  keyField: string
}

export const ERD: Record<ErdKind, ErdSpec> = {
  logical: { type: 'ENTITY', child: 'ENTITY_ATTR', title: '논리 ERD', noun: '엔터티', other: 'physical', keyField: 'identifier' },
  physical: { type: 'TABLE', child: 'TABLE_COLUMN', title: '물리 ERD', noun: '테이블', other: 'logical', keyField: 'pk' },
}

export const CARDINALITIES = ['1:1', '1:N', 'N:M'] as const
export type Cardinality = (typeof CARDINALITIES)[number]

/** req.diagram.Diagram: without a name, the 업무 view of its type. */
export interface Diagram {
  id: number
  projectId: number
  type: string
  bizId: number | null
  name: string | null
  version: number
}

/** GET /api/diagrams/{id} (req.diagram.DiagramPayload). */
export interface DiagramPayload {
  diagram: Diagram
  nodes: DiagramNode[]
  items: ItemDto[]
  children: ItemDto[]
  links: LinkView[]
  ends: ItemLabel[]
}

export const diagramApi = {
  named: (project: number, type: string) => api.get<Diagram[]>(`/api/projects/${project}/diagrams?type=${type}`),
  bizView: (project: number, type: string, bizId: number) => api.get<Diagram>(`/api/projects/${project}/diagrams/biz/${bizId}?type=${type}`),
  create: (project: number, type: string, name: string, bizId: number | null) =>
    api.post<Diagram>(`/api/projects/${project}/diagrams`, { type, name, bizId }),
  rename: (id: number, name: string) => api.patch<Diagram>(`/api/diagrams/${id}`, { name }),
  remove: (id: number) => api.del<unknown>(`/api/diagrams/${id}`),
  addBox: (id: number, box: { name: string; code?: string; x: number; y: number }) =>
    api.post<{ item: ItemDto; node: DiagramNode }>(`/api/diagrams/${id}/items`, box),
}

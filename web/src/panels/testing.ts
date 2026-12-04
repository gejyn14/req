import type { ResolvedLink } from '../api/links'
import type { ItemRef } from '../api/types'
import type { Meta } from '../meta'

/** /api/meta as the server builds it (req.meta.LinkType, req.meta.ItemType), for panel tests. */
export const TEST_META: Meta = {
  itemTypes: [
    { code: 'GOAL', label: 'RFP 요구사항', autoPrefix: 'GOAL-', parent: null, kind: 'REQUIREMENT', defaultStatuses: ['진행중', '완료'], workflow: false, body: 'FIELDS' },
    { code: 'BIZ_REQ', label: '현업 요구사항', autoPrefix: 'REQ-H-', parent: null, kind: 'REQUIREMENT', defaultStatuses: ['작성중'], workflow: true, body: 'FIELDS' },
    { code: 'BA_REQ', label: 'BA 요구사항', autoPrefix: 'REQ-B-', parent: null, kind: 'REQUIREMENT', defaultStatuses: ['작성중'], workflow: true, body: 'FIELDS' },
    {
      code: 'IT_REQ', label: 'IT 요건', autoPrefix: 'REQ-IT-', parent: null, kind: 'REQUIREMENT', defaultStatuses: ['작성중', '검토중', '확정'], workflow: false,
      signOff: '확정', body: 'FIELDS',
    },
    { code: 'ENTITY', label: '엔터티', autoPrefix: 'ENT-', parent: null, kind: 'DELIVERABLE', defaultStatuses: ['작성중'], workflow: false, body: 'FIELDS' },
    { code: 'SCREEN', label: '화면', autoPrefix: 'TMP-SCR-', parent: null, kind: 'DELIVERABLE', defaultStatuses: ['작성중', '검토중'], workflow: false, body: 'FIELDS' },
    { code: 'SCREEN_IO', label: '화면 IO 항목', autoPrefix: 'SIO-', parent: 'SCREEN', kind: 'CHILD', defaultStatuses: [], workflow: false, body: 'FIELDS' },
    { code: 'PROCESS', label: '프로세스명세서', autoPrefix: 'PRC-', parent: null, kind: 'DELIVERABLE', defaultStatuses: ['작성중'], workflow: false, body: 'DOCUMENT' },
    { code: 'PROGRAM', label: '프로그램', autoPrefix: 'TMP-PGM-', parent: null, kind: 'DELIVERABLE', defaultStatuses: ['작성중'], workflow: false, body: 'FIELDS' },
    { code: 'INTERFACE', label: '인터페이스', autoPrefix: 'IF-', parent: null, kind: 'DELIVERABLE', defaultStatuses: ['작성중'], workflow: false, body: 'FIELDS' },
    { code: 'TABLE', label: '테이블', autoPrefix: 'TMP-TBL-', parent: null, kind: 'DELIVERABLE', defaultStatuses: ['작성중'], workflow: false, body: 'FIELDS' },
    { code: 'UNIT_TEST', label: '단위테스트 케이스', autoPrefix: 'UT-', parent: null, kind: 'DELIVERABLE', defaultStatuses: ['작성중'], workflow: false, body: 'FIELDS' },
  ],
  linkTypes: [
    { code: 'GOAL_REQ', pairs: [['GOAL', 'BIZ_REQ']], forwardLabel: '현업 요구사항', reverseLabel: 'RFP 요구사항', lateral: false, maxIncomingPerTarget: 1, attrKeys: [] },
    { code: 'REFINES', pairs: [['BIZ_REQ', 'BA_REQ']], forwardLabel: 'BA 요구사항', reverseLabel: '현업 요구사항', lateral: false, maxIncomingPerTarget: null, attrKeys: [] },
    {
      code: 'REQ_ITEM', pairs: [['BA_REQ', 'ENTITY'], ['BA_REQ', 'SCREEN'], ['BA_REQ', 'SCREEN_IO'], ['BA_REQ', 'PROCESS'], ['BA_REQ', 'PROGRAM'], ['BA_REQ', 'TABLE'],
        ['IT_REQ', 'ENTITY'], ['IT_REQ', 'SCREEN'], ['IT_REQ', 'SCREEN_IO'], ['IT_REQ', 'PROCESS'], ['IT_REQ', 'PROGRAM'], ['IT_REQ', 'TABLE']],
      forwardLabel: '산출물', reverseLabel: '관련 요구사항', lateral: false, maxIncomingPerTarget: null, attrKeys: [],
    },
    { code: 'GOAL_IT', pairs: [['GOAL', 'IT_REQ']], forwardLabel: 'IT 요건', reverseLabel: 'RFP 요구사항', lateral: false, maxIncomingPerTarget: 1, attrKeys: [] },
    { code: 'GOAL_BA', pairs: [['GOAL', 'BA_REQ']], forwardLabel: 'BA 요구사항', reverseLabel: 'RFP 요구사항', lateral: false, maxIncomingPerTarget: 1, attrKeys: [] },
    { code: 'IT_BA', pairs: [['IT_REQ', 'BA_REQ']], forwardLabel: '관련 BA 요구사항', reverseLabel: '관련 IT 요건', lateral: false, maxIncomingPerTarget: null, attrKeys: [] },
    {
      code: 'USES', pairs: [['SCREEN', 'PROGRAM'], ['PROGRAM', 'PROGRAM'], ['PROGRAM', 'TABLE'], ['PROGRAM', 'INTERFACE']],
      forwardLabel: '사용', reverseLabel: '사용처', lateral: false, maxIncomingPerTarget: null, attrKeys: ['crud'],
    },
    { code: 'TESTS', pairs: [['SCREEN', 'UNIT_TEST'], ['PROGRAM', 'UNIT_TEST'], ['TABLE', 'UNIT_TEST']], forwardLabel: '단위테스트', reverseLabel: '테스트 대상', lateral: false, maxIncomingPerTarget: null, attrKeys: [] },
    { code: 'DESCRIBES', pairs: [['PROCESS', 'PROGRAM']], forwardLabel: '구현 프로그램', reverseLabel: '프로세스명세서', lateral: false, maxIncomingPerTarget: null, attrKeys: [] },
    { code: 'ERD_REL', pairs: [['ENTITY', 'ENTITY'], ['TABLE', 'TABLE']], forwardLabel: '관계', reverseLabel: '관계', lateral: true, maxIncomingPerTarget: null, attrKeys: ['cardinality', 'label'] },
  ],
  roles: [],
  fieldTypes: [],
  build: 'dev',
}

export function ref(id: number, type: string, code: string, over: Partial<ItemRef> = {}): ItemRef {
  return { id, type, code, name: `${code} 이름`, origin: 'CURRENT', status: '작성중', bizId: null, ...over }
}

export function link(id: number, type: string, from: ItemRef, to: ItemRef, attrs: Record<string, unknown> = {}): ResolvedLink {
  return { id, type, from, to, attrs }
}

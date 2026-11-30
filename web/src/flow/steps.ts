import type { FlowAction } from '../api/types'
import { ACTIONS } from './notes'

/** The actions that move a requirement on: the first of them is the answer expected, the primary button. */
export const FORWARD: ReadonlySet<FlowAction> = new Set(['SUBMIT', 'RESUBMIT', 'START_ANALYSIS', 'REQUEST_CONFIRM', 'CONFIRM'])

/** The labels of the actions that send a requirement back (반려, 보완요청, 회수, …). */
const BACK = new Set(Object.entries(ACTIONS).flatMap(([action, label]) => (FORWARD.has(action as FlowAction) ? [] : [label])))

export interface Steps {
  /** The way forward, in the type's order: 작성중 → 확인요청 → 확인완료. */
  line: string[]
  /** The statuses an action that does not move it on leaves it at (보완요청, 반려): the other way out of the line's end. */
  back: string[]
}

/**
 * A workflow type's statuses (ItemTypeMeta.defaultStatuses, in order) as steps: a status named after an action that
 * sends the requirement back is a branch beside the end of the line, the rest is the line. 현업 요구사항: 작성중 → 제출 →
 * 분석중 → 반영완료 / 반려; BA 요구사항: 작성중 → 확인요청 → 확인완료 / 보완요청.
 */
export function statusSteps(statuses: readonly string[]): Steps {
  return { line: statuses.filter((s) => !BACK.has(s)), back: statuses.filter((s) => BACK.has(s)) }
}

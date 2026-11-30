import { DELETE, deletedLinks, proposalText } from '../analysis/api'
import type { FlowAction, HistoryEntry } from '../api/types'
import { josa } from '../josa'

/** Each action's label, as req.flow.Action names it. */
export const ACTIONS: Record<FlowAction, string> = {
  SUBMIT: '제출', WITHDRAW: '회수', START_ANALYSIS: '분석 시작', REJECT: '반려', RESUBMIT: '재제출',
  REQUEST_CONFIRM: '확인요청', CANCEL_REQUEST: '요청 취소', CONFIRM: '확인', ASK_REVISION: '보완요청', UNCONFIRM: '확인 취소',
}

/** req.flow.Auto: the automatic transitions. */
const AUTO: Record<string, string> = {
  REFINES_ADDED: 'BA 요구사항 연결',
  ALL_CONFIRMED: '모두 확인',
  CHANGES_REQUESTED: '보완요청 받음',
  CONTENT_CHANGED: '내용 변경',
  ROLLUP: '연결된 요구사항 상태',
}

const REASONS: Record<string, string> = { REQUEST: '확인요청', CONTENT_CHANGED: '내용 변경' }
/** The cause of a change an AI tool made through AI 연결 (req.mcp.McpTools.CAUSE). */
export const MCP_CAUSE = 'MCP'

const ANSWERS: Record<string, string> = { CONFIRMED: '확인', REVISION: '보완요청', WAITING: '확인 취소' }

/**
 * What moved a workflow status or wrote an event: the action a person took, or 자동 · its rule; a 현행 분석 run's label for
 * what it wrote (`ANALYSIS:<run>:<label>`), 제안 적용 for a proposal a person applied (`PROPOSAL:<run>:<label>`); null for
 * any other row, and for a change made through AI 연결 (`MCP`), which keeps its own 작업 with an AI mark beside it.
 */
export function causeLabel(cause: string | null | undefined): string | null {
  if (!cause || cause === MCP_CAUSE) return null
  const analysis = /^(ANALYSIS|PROPOSAL):\d+:(.*)$/s.exec(cause)
  if (analysis) return analysis[1] === 'ANALYSIS' ? analysis[2] : `제안 적용 · ${analysis[2]}`
  if (cause.startsWith('AUTO:')) {
    const rule = cause.slice('AUTO:'.length)
    return `자동 · ${AUTO[rule] ?? rule}`
  }
  return ACTIONS[cause as FlowAction] ?? cause
}

/** An EVENT row in the 이력 table's 작업, 항목 and 새 값 cells. */
export interface EventNote {
  op: string
  field: string
  text: string
  /** The field the event is about, when it is one (a dismissed proposal's): 항목 shows its label. */
  address?: string
}

type Obj = Record<string, unknown>
const obj = (v: unknown): Obj | null => (v !== null && typeof v === 'object' && !Array.isArray(v) ? (v as Obj) : null)

/**
 * An EVENT row (req.item.HistoryEvent) in words: a round opened (`round`), an answer given or answers cleared by a
 * content change (`answer`), 영향확인 cleared (`impact`, with the codes of the changes it was for), a 현행 분석's items
 * confirmed (`review`, with the run), a proposal dismissed (`proposal`, with its field and value), a status a roll-up
 * rule set (`rollup`: what held, and the status; req.flow.Rollup). `names`: user id to
 * name; an unknown one reads 사용자 <id>. Null for a row that is not an event.
 */
export function eventNote(h: HistoryEntry, names: ReadonlyMap<number, string>): EventNote | null {
  if (h.op !== 'EVENT') return null
  const who = (id: unknown) => names.get(Number(id)) ?? `사용자 ${String(id)}`
  const list = (ids: unknown) => (Array.isArray(ids) ? ids.map(who).join(', ') : '')
  const now = obj(h.newValue)
  const was = obj(h.oldValue)
  if (h.field === 'round' && now) {
    return { op: '확인요청', field: `${now.round}차 확인`, text: `${REASONS[String(now.reason)] ?? now.reason} · 확인할 사람: ${list(now.recipients)}` }
  }
  if (h.field === 'answer' && now) {
    return { op: '답변', field: `${now.round}차 확인`, text: `${who(now.user)} ${ANSWERS[String(now.answer)] ?? now.answer}` }
  }
  if (h.field === 'answer' && was) {
    return { op: '답변 초기화', field: `${was.round}차 확인`, text: `내용이 바뀌어 다시 확인할 사람: ${list(was.users)}` }
  }
  if (h.field === 'impact' && was) {
    return { op: '영향확인', field: '영향', text: `확인: ${Array.isArray(was.sources) ? was.sources.join(', ') : ''}` }
  }
  if (h.field === 'rollup' && now) {
    const to = String(now.to)
    return { op: '자동 · 상태', field: '상태', text: `${String(now.why)} ${to}${josa(to, '으로/로')} 바꿨습니다.` }
  }
  if (h.field === 'review' && now) {
    return { op: '검토 완료', field: '현행 분석', text: String(now.run ?? '') }
  }
  if (h.field === 'proposal' && was) {
    const f = String(was.field)
    const links = deletedLinks(f)
    if (f === DELETE) return { op: '삭제 제안 그대로 두기', field: '현행 분석', text: proposalText(was.value) }
    if (links !== null) return { op: '삭제 제안 그대로 두기', field: links, text: proposalText(was.value), address: links }
    return { op: '제안 무시', field: f, text: proposalText(was.value), address: f }
  }
  if (h.field === 'alias') {
    const text = (v: unknown) => (typeof v === 'string' ? v : '없음')
    return { op: '소속 변경', field: '소속 번호', text: `${text(h.oldValue)} → ${text(h.newValue)}` }
  }
  if (h.field === 'not_applicable') {
    if (now) return { op: '해당 없음', field: '누락 점검', text: was ? `${String(now.reason)} (이전 사유: ${String(was.reason)})` : String(now.reason) }
    if (was) return { op: '누락으로 되돌리기', field: '누락 점검', text: `이전 사유: ${String(was.reason)}` }
  }
  return { op: '진행', field: h.field ?? '', text: '' }
}

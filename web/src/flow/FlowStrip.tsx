import { useState } from 'react'
import { Link } from 'react-router'
import type { FlowRejection, FlowRound, FlowView, ImpactView, ItemDto } from '../api/types'
import { HelpMark } from '../help/HelpLink'
import { seoulText } from '../time'
import { TextDialog } from './TextDialog'
import { useFlow } from './useFlow'

type ActionView = FlowView['actions'][number]

export interface FlowStripProps {
  item: ItemDto
  /** The item's type has a workflow (현업 and BA 요구사항): its status and actions show here, not in the header. */
  workflow: boolean
  /** ListStore.watchFlow of the store that holds the item. */
  watch?: (cb: (itemId: number) => void) => () => void
  /** Changes when what decides who a 확인요청 asks changes (the item's REFINES links): the view loads again. */
  again: string
}

/**
 * 진행, under the detail header. For a 현업 or BA 요구사항: its status, the actions the user may take now (one refused is
 * disabled with the reason as its title), and the latest confirmation round with each recipient's answer; 반려 and
 * 보완요청 ask for a text first, which becomes a comment on the row. For any item: its open 영향확인 flags, each the
 * change that raised it, and 확인 to clear them for a user who may.
 */
export function FlowStrip({ item, workflow, watch, again }: FlowStripProps) {
  const flow = useFlow(item.id, item.version, watch, again)
  const [asking, setAsking] = useState<ActionView | null>(null)
  const { view, error, busy } = flow
  return (
    <section className="flowstrip" aria-label="진행">
      {workflow && (
        <div className="flowrow">
          <span className="tstatus" aria-label="상태">{view?.status ?? item.status ?? ''}</span>
          {view?.actions.map((a) => (
            <button key={a.action} type="button" className="btn sm" disabled={a.refusal !== null || busy !== null}
              title={a.refusal ?? undefined} onClick={() => (a.needsText ? setAsking(a) : void flow.act(a.action))}>
              {a.label}
            </button>
          ))}
          <HelpMark at="detail-flow" what="진행" />
        </div>
      )}
      {workflow && view?.rejection && <RejectionLine rejection={view.rejection} />}
      {workflow && view?.round && <RoundLine round={view.round} />}
      {view && view.impact.reasons.length > 0 && <ImpactLine impact={view.impact} busy={busy !== null} onAck={flow.acknowledge} />}
      {error && !asking && <p className="error" role="alert">{error}</p>}
      {asking && (
        <TextDialog title={asking.label} label={asking.action === 'REJECT' ? '반려 사유' : '보완할 내용'}
          note="이 내용은 이 요구사항의 댓글로 남습니다." submitLabel={asking.label}
          onSubmit={(text) => flow.act(asking.action, text)} onClose={() => setAsking(null)} />
      )}
    </section>
  )
}

/** Why a 현업 요구사항 came back: who rejected it, when, and the reason, so what to fix shows where 재제출 is. */
function RejectionLine({ rejection }: { rejection: FlowRejection }) {
  return (
    <div className="flowreject" role="group" aria-label="반려 사유">
      <span className="meta">반려 · {rejection.by.name} · {seoulText(rejection.at).slice(0, 10)}</span>
      <p>{rejection.reason}</p>
    </div>
  )
}

/** The latest round: its number, why it opened, who asked, how it ended, and each recipient's answer. */
function RoundLine({ round }: { round: FlowRound }) {
  return (
    <div className="flowround" aria-label="확인 회차">
      <span className="meta">
        {round.seq}차 {round.reasonLabel} · {round.requestedBy.name} · {round.open ? '진행 중' : round.outcomeLabel}
      </span>
      <ul className="flowrecips">
        {round.recipients.map((r) => (
          <li key={r.user.id} className={`recip ${r.answer === null ? 'waiting' : r.answer.toLowerCase()}${r.active ? '' : ' gone'}`}>
            {r.user.name} <b>{r.answerLabel}</b>{!r.active && ' (비활성)'}
          </li>
        ))}
      </ul>
    </div>
  )
}

/** 영향확인 필요: each change that flagged the item (its code, to its 변경 이력; who made it; when in MM-DD HH:mm), newest first. */
function ImpactLine({ impact, busy, onAck }: { impact: ImpactView; busy: boolean; onAck: () => void }) {
  return (
    <div className="flowimpact" role="group" aria-label="영향확인 필요">
      <span className="tstatus impact">영향확인 필요</span>
      <ul className="flowrecips">
        {impact.reasons.map((r) => (
          <li key={r.source.id} className="recip" title={r.source.name ?? undefined}>
            <Link to={`/items/${r.source.id}?tab=history`}>{r.source.code}</Link> · {r.by.name} · {seoulText(r.at).slice(5)}
          </li>
        ))}
      </ul>
      {impact.canAck && <button type="button" className="btn sm" disabled={busy} onClick={onAck}>확인</button>}
    </div>
  )
}

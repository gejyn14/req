import { useState } from 'react'
import type { FlowRound, FlowView, ItemDto } from '../api/types'
import { TextDialog } from './TextDialog'
import { useFlow } from './useFlow'

type ActionView = FlowView['actions'][number]

export interface FlowStripProps {
  item: ItemDto
  /** ListStore.watchFlow of the store that holds the item. */
  watch?: (cb: (itemId: number) => void) => () => void
  /** Changes when what decides who a 확인요청 asks changes (the item's REFINES links): the view loads again. */
  again: string
}

/**
 * 진행, under the detail header of a 현업 or BA 요구사항: its status, the actions the user may take now (one refused is
 * disabled with the reason as its title), and the latest confirmation round with each recipient's answer. 반려 and
 * 보완요청 ask for a text first, which becomes a comment on the row.
 */
export function FlowStrip({ item, watch, again }: FlowStripProps) {
  const flow = useFlow(item.id, item.version, watch, again)
  const [asking, setAsking] = useState<ActionView | null>(null)
  const { view, error, busy } = flow
  return (
    <section className="flowstrip" aria-label="진행">
      <div className="flowrow">
        <span className="tstatus" aria-label="상태">{view?.status ?? item.status ?? ''}</span>
        {view?.actions.map((a) => (
          <button key={a.action} type="button" className="btn sm" disabled={a.refusal !== null || busy !== null}
            title={a.refusal ?? undefined} onClick={() => (a.needsText ? setAsking(a) : void flow.act(a.action))}>
            {a.label}
          </button>
        ))}
      </div>
      {view?.round && <RoundLine round={view.round} />}
      {error && !asking && <p className="error" role="alert">{error}</p>}
      {asking && (
        <TextDialog title={asking.label} label={asking.action === 'REJECT' ? '반려 사유' : '보완할 내용'}
          note="이 내용은 이 요구사항의 댓글로 남습니다." submitLabel={asking.label}
          onSubmit={(text) => flow.act(asking.action, text)} onClose={() => setAsking(null)} />
      )}
    </section>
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

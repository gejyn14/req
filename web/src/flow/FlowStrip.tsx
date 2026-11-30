import { ChevronDown, ChevronUp } from 'lucide-react'
import { useId, useState } from 'react'
import { Link } from 'react-router'
import type { FlowOrigin, FlowRound, FlowView, ImpactView, ItemDto } from '../api/types'
import { HelpMark } from '../help/HelpLink'
import { RichBody } from '../richtext/RichBody'
import { docOf, textOf } from '../richtext/value'
import type { Person as LinePerson } from './progress'
import { ReasonSentence } from './ImpactReason'
import { ASK_TITLE, ProgressLine } from './ProgressLine'
import { BuildLine, buildFigure } from './BuildLine'
import { Recipients, type Person } from './Recipients'
import { SameKindAck } from '../inbox/SameKindAck'
import { ErrorNote } from '../ui/State'
import { TextDialog } from './TextDialog'
import { FORWARD, statusSteps } from './steps'
import { useFlow } from './useFlow'

type ActionView = FlowView['actions'][number]

/**
 * The actions asked once before they are taken: those that take a text; 확인, which hands the text on; and 확인요청,
 * whose recipients and 한마디 are chosen first.
 */
const asks = (a: ActionView) => a.needsText || a.action === 'CONFIRM' || a.action === 'REQUEST_CONFIRM'
export const CONFIRM_NOTE = 'BA 요구사항을 이대로 받아들입니다. BA가 고치거나 다음 일을 하기 전에는 확인 취소로 되돌릴 수 있습니다.'

export interface FlowStripProps {
  item: ItemDto
  /** The item's type has a workflow (현업 and BA 요구사항): its status and actions show here, not in the header. */
  workflow: boolean
  /** The type's statuses in order (ItemTypeMeta.defaultStatuses): the status shows as one of its steps. */
  statuses?: readonly string[]
  /** ListStore.watchFlow of the store that holds the item. */
  watch?: (cb: (itemId: number) => void) => () => void
  /** Changes when what decides who a 확인요청 asks changes (the item's REFINES links): the view loads again. */
  again: string
  /** A person of the 진행 줄 pressed: ask them in a comment on the item. */
  onMention?: (p: LinePerson) => void
}

/**
 * 진행, under the detail header. For a 현업 or BA 요구사항: its status among its type's steps, the actions the user may
 * take now (one refused is disabled, the reason written beside it); for a 현업 요구사항 its 진행 줄 (where it is, who
 * has it, a 반려's reason), for a BA 요구사항 the latest confirmation round with each recipient's answer; 반려 and 보완요청
 * ask for a text first, which becomes a comment on the row. For a BA 요구사항 or IT 요건, its 구현 진행. For any item: its
 * open 영향확인 flags, each the change that raised it, and 확인 to clear them for a user who may.
 */
export function FlowStrip({ item, workflow, statuses, watch, again, onMention }: FlowStripProps) {
  const flow = useFlow(item.id, item.version, watch, again)
  const why = useId()
  const [asking, setAsking] = useState<ActionView | null>(null)
  const { view, error, busy } = flow
  const actions = workflow ? view?.actions ?? [] : []
  const lead = actions.findIndex((a) => FORWARD.has(a.action))
  const refused = actions.filter((a) => a.refusal !== null)
  // A recipient answering a 확인요청: the BA's text to read, then the question, then the two answers under it.
  const answering = actions.some((a) => a.action === 'CONFIRM')
  // Nothing here for this user to press when the item is first shown: one line, 펼치기 for the rest (14). It stays as it
  // was when the view changes after (an answer just given, another's), and opens when a button comes.
  const mine = actions.length > 0 || (view?.impact.reasons.length ?? 0) > 0
  const [fold, setFold] = useState<{ id: number; folded: boolean } | null>(null)
  if (workflow && view && view.itemId === item.id && fold?.id !== item.id) setFold({ id: item.id, folded: !mine })
  // folding a strip with nothing more than its status line would hide nothing
  const more = !!view && (!!view.round || !!view.build || (view.origins?.length ?? 0) > 0)
  const foldable = workflow && view !== null && !mine && more
  const folded = foldable && fold?.id === item.id && fold.folded
  const toggle = foldable && (
    <button type="button" className="linkbtn flowfold" aria-expanded={!folded} onClick={() => setFold({ id: item.id, folded: !folded })}>
      {folded ? '펼치기' : '접기'}{folded ? <ChevronDown /> : <ChevronUp />}
    </button>
  )
  const progress = workflow && view?.progress && (
    <ProgressLine progress={view.progress} className={`flowprogress${view.progress.status === '반려' ? ' rejected' : ''}`}
      person={(p) => (onMention
        ? <button type="button" className="linkbtn" title={ASK_TITLE(p)} onClick={() => onMention(p)}>{p.name}</button>
        : p.name)} />
  )
  if (folded && view) {
    return (
      <section className="flowstrip folded" aria-label="진행">
        <div className="flowrow">
          <span className="meta">상태</span>
          <StatusSteps status={view.status ?? item.status ?? ''} statuses={statuses} />
          {foldedLine(view) && <span className="meta flowsum">· {foldedLine(view)}</span>}
          <HelpMark at="detail-flow" what="진행" />
          {toggle}
        </div>
        {/* a 현업 요구사항's 진행 줄 is one sentence, and where it is and who has it is what its writer comes for */}
        {progress}
        {error && <ErrorNote>{error}</ErrorNote>}
      </section>
    )
  }
  return (
    <section className="flowstrip" aria-label="진행">
      {workflow && (
        <div className="flowrow">
          <span className="meta">상태</span>
          <StatusSteps status={view?.status ?? item.status ?? ''} statuses={statuses} />
          <HelpMark at="detail-flow" what="진행" />
          {toggle}
        </div>
      )}
      {progress}
      {workflow && view?.origins && view.origins.length > 0 && <Origins origins={view.origins} />}
      {answering && (
        <section className="flowread" aria-label="BA가 정리한 내용">
          <p className="flowlabel">BA가 정리한 내용</p>
          <RichBody doc={docOf(item.fields.content)} text={textOf(item.fields.content)} label="BA가 정리한 내용" editable={false} />
        </section>
      )}
      {workflow && view?.round && <RoundLine round={view.round} changed={view.round.open ? view.changed ?? [] : []} />}
      {actions.length > 0 && (
        <div className={answering ? 'flowacts ask' : 'flowacts'} role="group" aria-label={answering ? '원하신 내용과 맞나요?' : '할 일'}>
          {answering && <p className="flowq" aria-hidden>원하신 내용과 맞나요?</p>}
          <div className="flowbtns">
            {actions.map((a, i) => (
              <button key={a.action} type="button" className={i === lead ? 'btn primary' : 'btn'} disabled={a.refusal !== null || busy !== null}
                aria-describedby={a.refusal === null ? undefined : `${why}-${a.action}`}
                onClick={() => (asks(a) ? setAsking(a) : void flow.act(a.action))}>
                {a.label}
              </button>
            ))}
            {/* why a button is greyed, beside it in words: a title alone is seen only by one who hovers it */}
            {refused.map((a) => (
              <span key={a.action} id={`${why}-${a.action}`} className="flowwhy">{refused.length > 1 && `${a.label}: `}{a.refusal}</span>
            ))}
          </div>
          {answering && actions.some((a) => a.action === 'ASK_REVISION') && <p className="meta">보완요청은 무엇이 다른지 적어 BA에게 돌려보냅니다.</p>}
        </div>
      )}
      {view?.build && <BuildLine build={view.build} />}
      {view && view.impact.reasons.length > 0 && (
        <ImpactLine itemId={item.id} impact={view.impact} busy={busy !== null} onAck={flow.acknowledge} onSame={flow.reload} />
      )}
      {error && !asking && <ErrorNote>{error}</ErrorNote>}
      {asking?.action === 'REQUEST_CONFIRM' && view && (
        <RequestDialog view={view} label={asking.label} onSubmit={(text, to) => flow.act('REQUEST_CONFIRM', text, to)}
          onClose={() => setAsking(null)} />
      )}
      {asking && !asking.needsText && asking.action !== 'REQUEST_CONFIRM' && (
        <TextDialog title={`${asking.label}할까요?`} note={CONFIRM_NOTE} submitLabel={asking.label}
          onSubmit={async () => {
            await flow.act(asking.action) // a refusal shows in the strip, with the view it came with
            return null
          }} onClose={() => setAsking(null)} />
      )}
      {asking?.needsText && (
        <TextDialog title={asking.label} label={asking.action === 'REJECT' ? '반려 사유' : '보완할 내용'}
          note={asking.action === 'REJECT' ? '적은 사유는 댓글로 남고 요구사항을 쓴 사람에게 알림이 갑니다.' : '적은 내용은 댓글로 남고 BA에게 알림이 갑니다.'}
          submitLabel={asking.label}
          onSubmit={(text) => flow.act(asking.action, text)} onClose={() => setAsking(null)} />
      )}
    </section>
  )
}

/**
 * 상태 among its type's steps (statusSteps): the way forward, then after a slash where an action sends it back; the step
 * it is at is marked and named 상태. A status not among them, or a type whose statuses are not known, shows alone.
 */
function StatusSteps({ status, statuses }: { status: string; statuses: readonly string[] | undefined }) {
  const { line, back } = statusSteps(statuses ?? [])
  const current = <span className="flowstate" aria-label="상태">{status}</span>
  if (!line.includes(status) && !back.includes(status)) return current
  const step = (s: string, sep: string | null, side: boolean) => (
    <li key={s} className={side ? 'flowback' : undefined} aria-current={s === status ? 'step' : undefined}>
      {sep && <span className="flowsep" aria-hidden>{sep}</span>}
      {s === status ? current : s}
    </li>
  )
  return (
    <ol className="flowsteps" aria-label="단계">
      {line.map((s, i) => step(s, i === 0 ? null : '→', false))}
      {back.map((s) => step(s, '/', true))}
    </ol>
  )
}

/** 진행 folded to a line: the latest round and who it waits on, and the 구현 진행 ("1차 · 최현업 대기 · 구현 0/3"). */
function foldedLine(view: FlowView): string {
  const parts: string[] = []
  if (view.round) parts.push(`${view.round.seq}차 ${view.round.recipients.map((r) => `${r.user.name} ${r.answerLabel}`).join(', ')}`.trim())
  if (view.build && view.build.total > 0) parts.push(`구현 ${buildFigure(view.build)}`)
  return parts.join(' · ')
}

/** The 현업 요구사항 a BA 요구사항 refines, as written, for the one asked to confirm it to read beside the BA's text. */
function Origins({ origins }: { origins: FlowOrigin[] }) {
  return (
    <section className="floworigins" aria-label="원래 현업 요구사항">
      {origins.map((o) => (
        <details key={o.id} open={origins.length === 1}>
          <summary><span className="meta">원래 현업 요구사항</span> <Link to={`/items/${o.id}`}>{o.code}</Link> {o.name}</summary>
          <RichBody doc={docOf(o.content)} text={textOf(o.content)} label={`${o.code} 요구 내용`} editable={false} />
        </details>
      ))}
    </section>
  )
}

/**
 * 확인요청 asked once: whom it asks (the writers of what the item refines, to leave out or add to), from round 2 the parts
 * changed since round 1, and an optional 한마디 the recipients read with it.
 */
function RequestDialog({ view, label, onSubmit, onClose }: {
  view: FlowView
  label: string
  onSubmit: (text: string, recipients: number[]) => Promise<string | null>
  onClose: () => void
}) {
  const [to, setTo] = useState<Person[]>(view.ask?.recipients ?? [])
  const changed = view.changed ?? []
  return (
    <TextDialog title={label} label="한마디" optional note="받는 사람에게 알림이 갑니다. 한마디는 확인 화면과 알림에 함께 보입니다."
      submitLabel={label} onClose={onClose}
      onSubmit={(text) => (to.length === 0 ? Promise.resolve('받는 사람을 한 명 이상 넣으세요.') : onSubmit(text, to.map((p) => p.id)))}>
      <Recipients itemId={view.itemId} value={to} onChange={setTo} />
      {changed.length > 0 && <p className="meta" aria-label="1차 뒤로 바뀐 칸">1차 뒤로 바뀐 칸: {changed.join(', ')}</p>}
    </TextDialog>
  )
}

/** Who opened a round, and why when it is not a 확인요청 pressed: a change to the item opens the next round itself. */
const opener = (round: FlowRound) =>
  round.reason === 'CONTENT_CHANGED' ? `${round.requestedBy.name}님이 내용을 바꿔 다시 묻습니다.` : `${round.requestedBy.name}님이 요청했습니다.`

/**
 * The latest round: its number, why it opened, who asked, how it ended, and each recipient's answer; the BA's 한마디, and
 * while it is open from round 2 on, the parts changed since round 1.
 */
function RoundLine({ round, changed }: { round: FlowRound; changed: string[] }) {
  return (
    <div className="flowround" aria-label="확인 회차">
      <span className="meta">
        {round.seq}차 확인요청입니다. {opener(round)} {round.open ? '답을 기다립니다.' : `결과는 ${round.outcomeLabel}입니다.`}
      </span>
      {round.note && <p className="roundnote" aria-label="한마디">{round.note}</p>}
      {changed.length > 0 && <span className="meta" aria-label="1차 뒤로 바뀐 칸">1차 뒤로 바뀐 칸: {changed.join(', ')}</span>}
      <ul className="flowrecips">
        {round.recipients.map((r) => (
          <li key={r.user.id} className={`recip ${r.answer === null ? 'waiting' : r.answer.toLowerCase()}${r.left ? ' gone' : ''}`}>
            {r.user.name} <b>{r.answerLabel}</b>{r.left && ` (${r.left})`}
          </li>
        ))}
      </ul>
    </div>
  )
}

/**
 * 영향확인 필요: each change that flagged the item (its code, to its 변경 이력; who made it; when in MM-DD HH:mm), newest
 * first, with 같은 내용 모두 확인 where the user has other rows of its kind, and 영향확인 완료 (not 확인: that is the 현업's answer).
 */
function ImpactLine({ itemId, impact, busy, onAck, onSame }: {
  itemId: number
  impact: ImpactView
  busy: boolean
  onAck: () => void
  onSame: () => void
}) {
  return (
    <div className="flowimpact" role="group" aria-label="영향확인 필요">
      <span className="tstatus impact">영향확인 필요</span>
      <ul className="flowrecips">
        {impact.reasons.map((r) => (
          <li key={r.source.id} className="recip" title={r.source.name ?? undefined}>
            <ReasonSentence r={r} code={<Link to={`/items/${r.source.id}?tab=history`}>{r.source.code}</Link>} />
            {r.same && r.same.rows > 1 && <> <SameKindAck itemId={itemId} code={r.source.code} kind={r.kind} same={r.same} onDone={onSame} /></>}
          </li>
        ))}
      </ul>
      {impact.canAck && <button type="button" className="btn sm" disabled={busy} onClick={onAck}>영향확인 완료</button>}
    </div>
  )
}

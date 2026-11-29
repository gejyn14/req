import type { ItemLabel, Todo } from '../api/types'
import { seoulText } from '../time'
import { SameKindAck } from './SameKindAck'

/**
 * 영향확인 대기 by the change that flagged the user's items; 영향확인 완료 clears that change's flags on them (named so: a 현업's
 * 확인 is their answer to a BA, another act), 같은 내용 모두 확인
 * those of every change of its kind (`onSame` after). Bell and 내 할 일. The change opens on its 변경 이력 ('history'),
 * each item on its page.
 */
/** What the button says it does: the items it clears, all seen. */
export function done(count: number): string {
  return `${count > 1 ? `${count}개 ` : ''}다 봤음 · 영향확인 완료`
}

export function RecheckGroups({ groups, onOpen, onAck, onSame }: {
  groups: Todo['recheck']
  onOpen: (item: ItemLabel, tab?: 'history') => void
  onAck: (sourceId: number) => void
  onSame: () => void
}) {
  return groups.map((g) => (
    <section key={g.source.id} className="recheck" role="group" aria-label={`${g.source.code} 변경`}>
      <div className="rhead">
        <button type="button" className="linkbtn" onClick={() => onOpen(g.source, 'history')}>
          <span className="tcode">{g.source.code}</span> {g.source.name}
        </button>
        <span className="nmeta">{g.by.name} 변경 · {seoulText(g.at)}</span>
        <div className="grow" />
        <span className="rcount">내 항목 {g.count}개</span>
        <SameKindAck itemId={g.source.id} code={g.source.code} kind={g.kind} same={g.same} onDone={onSame} />
        <button type="button" className="btn sm" onClick={() => onAck(g.source.id)}>{done(g.count)}</button>
      </div>
      {g.summary && <p className="rchanges">{g.summary}</p>}
      <ul className="ritems">
        {g.items.map((i) => (
          <li key={i.id}>
            <button type="button" className="linkbtn" onClick={() => onOpen(i)}>
              <span className="tcode">{i.code}</span> {i.name}
            </button>
          </li>
        ))}
        {g.count > g.items.length && <li className="nmeta">외 {g.count - g.items.length}개</li>}
      </ul>
    </section>
  ))
}

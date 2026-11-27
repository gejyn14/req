import type { ItemLabel, Todo } from '../api/types'
import { seoulText } from '../time'
import { SameKindAck } from './SameKindAck'

/**
 * 영향확인 대기 by the change that flagged the user's items; 확인 clears that change's flags on them, 같은 내용 모두 확인
 * those of every change of its kind (`onSame` after). Bell and 내 할 일. The change opens on its 변경 이력 ('history'),
 * each item on its page.
 */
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
        <button type="button" className="btn sm" onClick={() => onAck(g.source.id)}>확인</button>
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

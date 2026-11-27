import { Fragment, type ReactNode } from 'react'
import { Link } from 'react-router'
import { mentionToken } from '../comments/mentions'
import { progressLine, type Person, type Progress } from './progress'

/** What a person in the line says when pointed at: they are asked in writing, on the 요구사항, not by phone. */
export const ASK_TITLE = (p: Person) => `${p.name}님을 부르는 댓글을 이 요구사항에 씁니다`

/** The 댓글 composer's first text: the person, @-named. */
export const mentionText = (p: Person) => `${mentionToken(p.id, p.name)} `

/** The 진행 줄 of a 현업 요구사항, with each person as `person` draws them. */
export function ProgressLine({ progress, person, className }: { progress: Progress; person: (p: Person) => ReactNode; className?: string }) {
  return (
    <div className={className} role="group" aria-label="진행 줄">
      {progressLine(progress).map((part, i) => <Fragment key={i}>{typeof part === 'string' ? part : person(part.person)}</Fragment>)}
    </div>
  )
}

/** A person of the line elsewhere than on the item: a link to the item, on 댓글 with them @-named. */
export function AskLink({ itemId, person }: { itemId: number; person: Person }) {
  return (
    <Link to={`/items/${itemId}`} state={{ comment: { field: null, key: itemId, initial: mentionText(person) } }} title={ASK_TITLE(person)}>
      {person.name}
    </Link>
  )
}

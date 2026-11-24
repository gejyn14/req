import { Fragment } from 'react'
import { segments } from './mentions'

/**
 * A comment body as plain text (never HTML), each mention a chip with the user's current name from the users lookup:
 * the name written inside the token is never shown.
 */
export function MentionText({ body, users }: { body: string; users: ReadonlyMap<number, string> }) {
  return (
    <>
      {segments(body).map((s, i) => 'userId' in s
        ? <span key={i} className="mention" data-user={s.userId}>@{users.get(s.userId) ?? `#${s.userId}`}</span>
        : <Fragment key={i}>{s.text}</Fragment>)}
    </>
  )
}

import { Fragment } from 'react'
import { useProjectId } from '../biz/BizContext'
import { ItemChip } from './ItemChip'
import { segments } from './mentions'

/**
 * A comment body as plain text (never HTML), each mention a chip: a person with their current name from the users
 * lookup, an item with its live code, name and status. The text written inside a token is never what shows.
 * `links`: item chips open their item.
 */
export function MentionText({ body, users, projectId, links = false }: {
  body: string
  users: ReadonlyMap<number, string>
  /** Without it, the app's current project. */
  projectId?: number | null
  links?: boolean
}) {
  const appProject = useProjectId()
  const project = projectId ?? appProject
  return (
    <>
      {segments(body).map((s, i) => 'userId' in s
        ? <span key={i} className="mention" data-user={s.userId}>@{users.get(s.userId) ?? `#${s.userId}`}</span>
        : 'itemId' in s ? <ItemChip key={i} projectId={project} id={s.itemId} label={s.label} link={links} />
        : <Fragment key={i}>{s.text}</Fragment>)}
    </>
  )
}

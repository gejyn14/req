import { useEffect, useState } from 'react'
import { Link, useParams } from 'react-router'
import { api, ApiError } from '../api/http'
import type { LinkedNote } from '../api/types'
import { seoulText } from '../time'
import { ErrorNote } from '../ui/State'

/** /notes/:id — what a 연결 알림 holds: the links one person changed, by the item each landed on, each end opening its item. */
export function LinkedNotePage() {
  const { id = '' } = useParams()
  return <NoteBody key={id} id={id} />
}

function NoteBody({ id }: { id: string }) {
  const [note, setNote] = useState<LinkedNote | null>(null)
  const [error, setError] = useState<string | null>(null)
  useEffect(() => {
    api.get<LinkedNote>(`/api/notifications/${encodeURIComponent(id)}/links`).then(setNote,
      (e) => setError(e instanceof ApiError ? e.message : '알림을 불러오지 못했습니다.'))
  }, [id])
  if (error) return <ErrorNote className="page">{error}</ErrorNote>
  if (!note) return null
  return (
    <div className="page notepage">
      <h2>{note.summary}</h2>
      <p className="meta">{seoulText(note.at)}</p>
      {note.groups.map((g) => (
        <section key={g.item.id} className="hsec">
          <h3><Link to={`/items/${g.item.id}`}>{g.item.code}</Link> {g.item.name}</h3>
          <ul className="notelinks">
            {g.lines.map((l, i) => (
              <li key={i}>
                {l.what}: {l.other ? <><Link to={`/items/${l.other.id}`}>{l.other.code}</Link> {l.other.name}</> : <>{l.code} (삭제됨)</>}
              </li>
            ))}
          </ul>
        </section>
      ))}
      {note.more > 0 && <p className="meta">외 {note.more}건은 각 항목의 변경 이력에 있습니다.</p>}
    </div>
  )
}

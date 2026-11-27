import { useEffect, useState } from 'react'
import { searchAskable, type UserRef } from '../lookups'

export interface Person {
  id: number
  name: string
}

/**
 * Whom a 확인요청 asks: the people chosen, each with a button to leave them out, and a search to add another active user
 * who is not a 조회 user (who wrote on the item first). Enter picks the first found instead of sending the dialog.
 */
export function Recipients({ itemId, value, onChange }: { itemId: number; value: Person[]; onChange: (people: Person[]) => void }) {
  const [q, setQ] = useState('')
  const [found, setFound] = useState<UserRef[]>([])
  useEffect(() => {
    const text = q.trim()
    if (!text) {
      setFound([])
      return
    }
    let live = true
    const t = setTimeout(() => {
      searchAskable(text, itemId).then((r) => live && setFound(r), () => live && setFound([]))
    }, 250)
    return () => {
      live = false
      clearTimeout(t)
    }
  }, [q, itemId])
  const choices = found.filter((u) => !value.some((v) => v.id === u.id))
  const add = (u: UserRef) => {
    onChange([...value, { id: u.id, name: u.displayName }])
    setQ('')
  }
  return (
    <fieldset className="recipients">
      <legend>받는 사람</legend>
      {value.length === 0 ? <p className="meta">받는 사람이 없습니다. 찾아서 넣으세요.</p> : (
        <ul className="flowrecips">
          {value.map((p) => (
            <li key={p.id} className="recip">
              {p.name}
              <button type="button" className="chipx" aria-label={`${p.name} 빼기`} onClick={() => onChange(value.filter((v) => v.id !== p.id))}>×</button>
            </li>
          ))}
        </ul>
      )}
      <input type="search" className="inp" aria-label="받는 사람 찾기" placeholder="이름이나 아이디로 찾기" value={q} autoComplete="off"
        spellCheck={false} onChange={(e) => setQ(e.target.value)}
        onKeyDown={(e) => {
          if (e.key !== 'Enter' || e.nativeEvent.isComposing) return
          e.preventDefault()
          if (choices[0]) add(choices[0])
        }} />
      {choices.length > 0 && (
        <ul className="recipfound" aria-label="찾은 사람">
          {choices.map((u) => (
            <li key={u.id}>
              <button type="button" className="btn sm" onClick={() => add(u)}>{u.displayName} <span className="meta">{u.login}</span></button>
            </li>
          ))}
        </ul>
      )}
    </fieldset>
  )
}

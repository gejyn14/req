import { useState } from 'react'
import { ApiError } from '../api/http'
import type { ItemDto, ItemRef } from '../api/types'
import { ErrorNote } from '../ui/State'
import type { Quick } from './makeLinked'
import { makeLinked } from './makeLinked'

/**
 * F15: the next item in the chain made from here in one step (named after the item, in its 업무, linked, its 담당 the
 * maker) and opened, rather than made in its own list and linked by code.
 */
export function QuickMake({ projectId, item, quick, onMade }: { projectId: number; item: ItemDto; quick: Quick; onMade: (made: ItemRef) => void }) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const make = async () => {
    setBusy(true)
    setError(null)
    try {
      const made = await makeLinked(projectId, item, quick.type, quick.name(item), quick.link, quick.out)
      if (typeof made === 'string') setError(made)
      else onMade(made)
    } catch (e) {
      setError(e instanceof ApiError ? e.message : '요청을 처리하지 못했습니다. 잠시 뒤 다시 해 보세요.')
    } finally {
      setBusy(false)
    }
  }
  return (
    <>
      <button type="button" className="btn sm" disabled={busy} title="이 항목의 이름과 업무로 만들어 잇고, 담당자를 나로 하고 엽니다"
        onClick={() => void make()}>{quick.label}</button>
      {error && <ErrorNote>{error}</ErrorNote>}
    </>
  )
}

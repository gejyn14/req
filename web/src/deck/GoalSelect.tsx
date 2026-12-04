import { useEffect, useState } from 'react'
import { deckApi, type GoalRef } from './api'

/** A 추진 과제 to put a 기획서 under, or 과제 없음. Shows the current one even before the list arrives. */
export function GoalSelect({ projectId, value, current, disabled, onChange }: {
  projectId: number
  value: number | null
  current?: GoalRef | null
  disabled?: boolean
  onChange: (goalId: number | null) => void
}) {
  const [goals, setGoals] = useState<GoalRef[] | null>(null)
  useEffect(() => {
    let live = true
    deckApi.goals(projectId).then((g) => live && setGoals(g), () => live && setGoals([]))
    return () => {
      live = false
    }
  }, [projectId])
  const options = goals ?? (current ? [current] : [])
  return (
    <select className="sel" aria-label="추진 과제" value={value ?? ''} disabled={disabled}
      onChange={(e) => onChange(e.target.value === '' ? null : Number(e.target.value))}>
      <option value="">과제 없음</option>
      {options.map((g) => <option key={g.id} value={g.id}>{g.name}</option>)}
    </select>
  )
}

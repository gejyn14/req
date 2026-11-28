import { useState, type KeyboardEvent } from 'react'
import type { BizItem } from '../biz/BizContext'
import { toggleBiz } from './model'

/**
 * The 업무 a report counts: 전체, or any number of them, each a toggle. One Tab stop however many 업무 there are:
 * ← → Home End move along it, Enter or Space toggles.
 */
export function BizPicker({ bizList, chosen, onChange }: { bizList: BizItem[]; chosen: number[]; onChange: (biz: number[]) => void }) {
  const order = bizList.map((b) => b.id)
  const [at, setAt] = useState<number | null>(null)
  const first = chosen.length === 0 ? 0 : Math.max(0, order.indexOf(chosen[0]) + 1)
  const stop = at !== null && at <= order.length ? at : first
  const move = (e: KeyboardEvent<HTMLDivElement>) => {
    if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key) || e.altKey || e.ctrlKey || e.metaKey) return
    const buttons = [...e.currentTarget.querySelectorAll<HTMLButtonElement>(':scope > button')]
    const i = Math.max(0, buttons.indexOf(document.activeElement as HTMLButtonElement))
    const next = e.key === 'Home' ? 0 : e.key === 'End' ? buttons.length - 1
      : Math.min(buttons.length - 1, Math.max(0, i + (e.key === 'ArrowRight' ? 1 : -1)))
    e.preventDefault()
    setAt(next)
    buttons[next].focus()
  }
  return (
    <div className="bizpick" role="toolbar" aria-label="업무" onKeyDown={move}>
      <button type="button" className="btn sm" aria-pressed={chosen.length === 0} tabIndex={stop === 0 ? 0 : -1}
        onFocus={() => setAt(0)} onClick={() => onChange([])}>전체</button>
      {bizList.map((b, i) => (
        <button key={b.id} type="button" className="btn sm" aria-pressed={chosen.includes(b.id)} tabIndex={stop === i + 1 ? 0 : -1}
          onFocus={() => setAt(i + 1)} onClick={() => onChange(toggleBiz(chosen, b.id, order))}>
          {b.name}
        </button>
      ))}
    </div>
  )
}

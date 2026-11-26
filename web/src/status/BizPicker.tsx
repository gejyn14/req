import type { BizItem } from '../biz/BizContext'
import { toggleBiz } from './model'

/** The 업무 a report counts: 전체, or any number of them, each a toggle. */
export function BizPicker({ bizList, chosen, onChange }: { bizList: BizItem[]; chosen: number[]; onChange: (biz: number[]) => void }) {
  const order = bizList.map((b) => b.id)
  return (
    <div className="bizpick" role="group" aria-label="업무">
      <button type="button" className="btn sm" aria-pressed={chosen.length === 0} onClick={() => onChange([])}>전체</button>
      {bizList.map((b) => (
        <button key={b.id} type="button" className="btn sm" aria-pressed={chosen.includes(b.id)} onClick={() => onChange(toggleBiz(chosen, b.id, order))}>
          {b.name}
        </button>
      ))}
    </div>
  )
}

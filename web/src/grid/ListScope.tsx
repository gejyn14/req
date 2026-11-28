import { UserRound } from 'lucide-react'
import { useCallback, useMemo } from 'react'
import { useAddressParams } from '../address'
import { scopeOf, withScope, type ListScope } from './listLink'

/** The list's scope from the address, and a change of it in place (no new history entry). */
export function useListScope(): [ListScope, (change: Partial<ListScope>) => void] {
  const [params, write] = useAddressParams()
  // Keyed by the scope's own params, so another param of the address changing keeps the same object.
  const key = withScope(new URLSearchParams(), scopeOf(params)).toString()
  const scope = useMemo(() => scopeOf(new URLSearchParams(key)), [key])
  const set = useCallback((change: Partial<ListScope>) => write((p) => withScope(p, change), { replace: true }), [write])
  return [scope, set]
}

/** How the chips name a scope's 업무, 현행 시스템 and 누락 kind. */
export interface ScopeNames {
  biz: (id: number | null) => string
  system: (id: number) => string
  gap: string | null
  /** The parent's code. */
  parent?: (id: number) => string
}

/** What a scope narrows the list to, in the chips' words (an export's file name and first row say the same). */
export function scopeConditions(scope: ListScope, names?: ScopeNames): string[] {
  const out: string[] = []
  const biz = scope.biz === 'all' ? '전체' : scope.biz?.map((b) => names?.biz(b) ?? String(b)).join(', ')
  if (scope.status) out.push(`상태 ${scope.status}`)
  if (biz) out.push(`업무 ${biz}`)
  if (scope.origin) out.push(`구분 ${scope.origin}`)
  if (scope.system !== null) out.push(`현행 시스템 ${names?.system(scope.system) ?? scope.system}`)
  if (scope.gap) out.push(names?.gap ?? '누락 점검')
  if (scope.parent !== null) out.push(`상위 항목 ${names?.parent?.(scope.parent) ?? scope.parent}`)
  if (scope.mine) out.push('내 것만')
  return out
}

function Chip({ label, why, onClear }: { label: string; why: string; onClear: () => void }) {
  return (
    <button type="button" className="scopechip" aria-label={`${label} 조건 지우기`} title={`${why} 보기를 저장해도 이 조건은 들어가지 않습니다.`} onClick={onClear}>
      {label} ✕
    </button>
  )
}

/** 내 것만, and what a link set while it holds: a click takes that part off. */
export function ScopeButtons({ scope, onScope, names }: {
  scope: ListScope
  onScope: (change: Partial<ListScope>) => void
  names?: ScopeNames
}) {
  const biz = scope.biz === 'all' ? '전체' : scope.biz?.map((b) => names?.biz(b) ?? String(b)).join(', ')
  return (
    <>
      {scope.status && <Chip label={`상태 ${scope.status}`} why="내 할 일이나 현황에서 넘어온 조건입니다." onClear={() => onScope({ status: null })} />}
      {biz && <Chip label={`업무 ${biz}`} why="현황에서 넘어온 조건입니다. 위의 업무 선택 대신 씁니다." onClear={() => onScope({ biz: null })} />}
      {scope.origin && <Chip label={`구분 ${scope.origin}`} why="현황에서 넘어온 조건입니다." onClear={() => onScope({ origin: null })} />}
      {scope.system !== null && (
        <Chip label={`현행 시스템 ${names?.system(scope.system) ?? scope.system}`} why="현황에서 넘어온 조건입니다." onClear={() => onScope({ system: null })} />
      )}
      {scope.gap && (
        <Chip label={names?.gap ?? '누락 점검'} why="현황에서 넘어온 조건입니다. 목록을 열었을 때 센 행만 보입니다." onClear={() => onScope({ gap: null })} />
      )}
      {scope.parent !== null && (
        <Chip label={`상위 항목 ${names?.parent?.(scope.parent) ?? scope.parent}`} why="문서의 IO 항목 표에서 넘어온 조건입니다." onClear={() => onScope({ parent: null })} />
      )}
      <button type="button" className="btn scopebtn" aria-pressed={scope.mine} title="내가 담당자이거나 만든 행만"
        onClick={() => onScope({ mine: !scope.mine })}><UserRound />내 것만</button>
    </>
  )
}

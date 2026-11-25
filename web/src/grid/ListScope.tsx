import { useCallback, useMemo } from 'react'
import { useSearchParams } from 'react-router'
import { scopeOf, withScope, type ListScope } from './listLink'

/** The list's scope from the address, and a change of it in place (no new history entry). */
export function useListScope(): [ListScope, (change: Partial<ListScope>) => void] {
  const [params, setParams] = useSearchParams()
  const { mine, status } = scopeOf(params)
  const scope = useMemo(() => ({ mine, status }), [mine, status])
  const set = useCallback((change: Partial<ListScope>) => setParams((p) => withScope(p, change), { replace: true }), [setParams])
  return [scope, set]
}

/** 내 것만, and the status a link set while it holds: a click takes that off. */
export function ScopeButtons({ scope, onScope }: { scope: ListScope; onScope: (change: Partial<ListScope>) => void }) {
  return (
    <>
      {scope.status && (
        <button type="button" className="scopechip" aria-label={`상태 ${scope.status} 조건 지우기`}
          title="내 할 일에서 연 조건입니다. 보기에 저장되지 않습니다." onClick={() => onScope({ status: null })}>
          상태 {scope.status} ✕
        </button>
      )}
      <button type="button" className="btn scopebtn" aria-pressed={scope.mine} title="내가 담당자이거나 만든 행만"
        onClick={() => onScope({ mine: !scope.mine })}>내 것만</button>
    </>
  )
}

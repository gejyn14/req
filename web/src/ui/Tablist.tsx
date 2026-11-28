import type { KeyboardEvent, ReactNode } from 'react'

/**
 * The one tab set: one Tab stop (the chosen tab), ← → Home End move between tabs, Enter or Space opens one. Opening
 * waits for the key because a tab changes the address or loads its content.
 */
export function Tablist({ label, className = 'dtabs', after, children }: {
  label: string
  className?: string
  /** Beside the tabs but not one of them (a help mark): outside the tablist, which may hold only tabs. */
  after?: ReactNode
  children: ReactNode
}) {
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key) || e.altKey || e.ctrlKey || e.metaKey) return
    const tabs = [...e.currentTarget.querySelectorAll<HTMLElement>('[role=tab]')]
    const i = tabs.indexOf(document.activeElement as HTMLElement)
    if (i < 0) return
    e.preventDefault()
    const n = tabs.length
    const next = e.key === 'Home' ? 0 : e.key === 'End' ? n - 1 : (i + (e.key === 'ArrowRight' ? 1 : n - 1)) % n
    tabs[next].focus()
  }
  if (!after) return <div className={className} role="tablist" aria-label={label} onKeyDown={onKeyDown}>{children}</div>
  return (
    <div className={className}>
      <div className="tabset" role="tablist" aria-label={label} onKeyDown={onKeyDown}>{children}</div>
      {after}
    </div>
  )
}

/** A tab's own attributes: only the chosen one is a Tab stop. */
export const tab = (selected: boolean) => ({ role: 'tab' as const, 'aria-selected': selected, tabIndex: selected ? 0 : -1 })

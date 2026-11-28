import type { ReactNode } from 'react'

/** The one loading line: grey, not announced (a screen reader hears what arrives, not the wait). */
export function Loading({ children = '불러오는 중…', className }: { children?: ReactNode; className?: string }) {
  return <p className={className ? `meta loading ${className}` : 'meta loading'}>{children}</p>
}

/**
 * The one error line: red, announced once when it appears. `inline` sits in a row of controls or a chip; `polite` waits
 * for the screen reader to finish, for a refusal that can come while the user types (a cell's edit).
 */
export function ErrorNote({ children, className, inline, polite }: { children: ReactNode; className?: string; inline?: boolean; polite?: boolean }) {
  const Tag = inline ? 'span' : 'p'
  return <Tag className={className ? `error ${className}` : 'error'} role={polite ? 'status' : 'alert'}>{children}</Tag>
}

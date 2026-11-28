import type { ReactNode } from 'react'

/** The one loading line: grey, not announced (a screen reader hears what arrives, not the wait). */
export function Loading({ children = '불러오는 중…', className }: { children?: ReactNode; className?: string }) {
  return <p className={className ? `meta loading ${className}` : 'meta loading'}>{children}</p>
}

/** The one error line: red, announced once when it appears. */
export function ErrorNote({ children, className }: { children: ReactNode; className?: string }) {
  return <p className={className ? `error ${className}` : 'error'} role="alert">{children}</p>
}

import { NavLink } from 'react-router'

/** Pages that share one menu entry (논리 and 물리 ERD, 현황 and 주간 보고), as links above the page's title. */
export function PageTabs({ label, pages }: { label: string; pages: { to: string; label: string }[] }) {
  return (
    <nav className="pagetabs" aria-label={label}>
      {pages.map((p) => <NavLink key={p.to} to={p.to} end>{p.label}</NavLink>)}
    </nav>
  )
}

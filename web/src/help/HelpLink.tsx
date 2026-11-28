import { CircleHelp } from 'lucide-react'
import { Link, useLocation } from 'react-router'
import { helpLink } from './sections'

/** ? in the top bar: 도움말 at the section of the page the user is on. */
export function HelpLink() {
  const { pathname } = useLocation()
  return <Link className="btn ghost sm helplink" to={helpLink(pathname)} aria-label="도움말" title="도움말"><CircleHelp /></Link>
}

/** A small ? beside a part of a screen (`what`), opening its part of 도움말. */
export function HelpMark({ at, what }: { at: string; what: string }) {
  return <Link className="helpmark" to={`/help#${at}`} aria-label={`${what} 도움말`} title={`${what} 도움말`}>?</Link>
}

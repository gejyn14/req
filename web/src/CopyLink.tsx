import { useEffect, useRef, useState, type ReactNode } from 'react'
import { platform } from './platform'

/** The address another user opens to see the same thing: this server, and the path with its conditions. */
export const absoluteUrl = (path: string) => new URL(path, window.location.origin).toString()

/**
 * 링크 복사: puts the address of `path()` on the clipboard, read at the click so it holds the conditions shown then. The
 * outcome shows beside the button, in the element screen readers announce; the button stays enabled so a failure can be
 * retried.
 */
export function CopyLink({ path, label = '링크 복사', icon, what, className = 'btn sm' }: {
  path: () => string
  label?: string
  /** Shown instead of the label, which stays the button's name and tooltip. */
  icon?: ReactNode
  /** What the link opens, for the button's title. */
  what: string
  className?: string
}) {
  const [said, setSaid] = useState('')
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined)
  useEffect(() => () => clearTimeout(timer.current), [])

  const copy = () => {
    clearTimeout(timer.current)
    setSaid('')
    platform.writeClipboardText(absoluteUrl(path())).then(() => setSaid('복사했습니다.'), () => setSaid('복사하지 못했습니다.')).finally(() => {
      timer.current = setTimeout(() => setSaid(''), 2000)
    })
  }

  return (
    <span className="copylink">
      <button type="button" className={className} aria-label={icon ? label : undefined} title={`${what} 주소를 복사합니다. 받은 사람도 같은 조건으로 봅니다.`}
        onClick={copy}>{icon ?? label}</button>
      <span className="copytip" role="status" data-shown={said ? '' : undefined}>{said}</span>
    </span>
  )
}

import { ChevronDown } from 'lucide-react'
import { Fragment, useRef, useState } from 'react'
import { Link } from 'react-router'
import { Popup } from '../ui/Popup'

export interface FileAction {
  label: string
  /** After the name, dimmed: what it makes or reads. */
  hint?: string
  /** What it does, in a sentence: the item's tooltip. */
  title: string
  /** A page to go to, or a thing to do. */
  to?: string
  run?: () => void
  disabled?: boolean
}

/**
 * 파일: a list's occasional work with files, behind one button: 내보내기 (엑셀, 문서, 문서로 보기) and 가져오기. Groups with
 * nothing the user may do are left out, and with nothing at all there is no button.
 */
export function FileMenu({ groups }: { groups: { label: string; actions: FileAction[] }[] }) {
  const shown = groups.filter((g) => g.actions.length > 0)
  const [open, setOpen] = useState(false)
  const button = useRef<HTMLButtonElement>(null)
  if (shown.length === 0) return null
  const close = () => setOpen(false)
  return (
    <>
      <button ref={button} type="button" className="btn" aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen(!open)}>
        파일<ChevronDown />
      </button>
      {open && button.current && (
        <Popup label="파일" role="menu" anchor={button.current} align="end" width={300} trigger={button.current} className="colmenu"
          onClose={close}>
          {shown.map((g, i) => (
            <Fragment key={g.label}>
              {i > 0 && <div className="msep" role="separator" />}
              <div className="mgroup" role="presentation">{g.label}</div>
              {g.actions.map((a) => {
                const body = <span>{a.label}{a.hint && <span className="mhint"> · {a.hint}</span>}</span>
                return a.to && !a.disabled ? (
                  <Link key={a.label} role="menuitem" className="mitem" to={a.to} aria-label={a.label} title={a.title} onClick={close}>{body}</Link>
                ) : (
                  <button key={a.label} type="button" role="menuitem" className="mitem" aria-label={a.label} title={a.title}
                    aria-disabled={a.disabled || undefined} onClick={() => {
                      if (a.disabled) return
                      close()
                      a.run?.()
                    }}>{body}</button>
                )
              })}
            </Fragment>
          ))}
        </Popup>
      )}
    </>
  )
}

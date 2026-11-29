import { Check, ChevronDown } from 'lucide-react'
import { useRef, useState } from 'react'
import { Popup } from '../ui/Popup'

export interface ViewToggle {
  label: string
  /** After the name, dimmed: what it does to the list. */
  hint: string
  /** What it does, in a sentence: the item's tooltip. */
  title: string
  on: boolean
  toggle: () => void
}

/**
 * 보기: how the list is looked at (기준선 비교, 영향확인 필요), behind one button as 파일 is, each item checked while on.
 * While any is on the button is drawn pressed with the number on, so a filtered or compared list says so. With nothing
 * the user may turn on there is no button.
 */
export function ViewMenu({ toggles }: { toggles: ViewToggle[] }) {
  const [open, setOpen] = useState(false)
  const button = useRef<HTMLButtonElement>(null)
  if (toggles.length === 0) return null
  const on = toggles.filter((t) => t.on)
  const close = () => setOpen(false)
  return (
    <>
      <button ref={button} type="button" className={on.length > 0 ? 'btn viewbtn on' : 'btn viewbtn'} aria-haspopup="menu" aria-expanded={open}
        title={on.length > 0 ? `${on.map((t) => t.label).join(', ')}가 켜져 있습니다.` : `${toggles.map((t) => t.label).join(', ')}를 켜고 끕니다.`}
        onClick={() => setOpen(!open)}>
        보기{on.length > 0 && <span className="viewcount" aria-hidden="true">{on.length}</span>}<ChevronDown />
      </button>
      {open && button.current && (
        <Popup label="보기" role="menu" anchor={button.current} width={260} trigger={button.current} className="colmenu" onClose={close}>
          {toggles.map((t) => (
            <button key={t.label} type="button" role="menuitemcheckbox" aria-checked={t.on} className={t.on ? 'mitem mcheck on' : 'mitem mcheck'}
              aria-label={t.label} title={t.title} onClick={() => {
                close()
                t.toggle()
              }}>
              <span>{t.on ? <Check aria-hidden="true" /> : <span className="mchecknone" />}<span>{t.label}<span className="mhint"> · {t.hint}</span></span></span>
            </button>
          ))}
        </Popup>
      )}
    </>
  )
}

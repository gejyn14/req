import { Check, ChevronDown } from 'lucide-react'
import { useRef, useState } from 'react'
import { josa } from '../josa'
import { Popup } from '../ui/Popup'

export interface FilterToggle {
  label: string
  /** After the name, dimmed: what it does to the list. */
  hint: string
  /** What it does, in a sentence: the item's tooltip. */
  title: string
  on: boolean
  toggle: () => void
  /** A line above it: the next kind of thing (기준선 비교 after the row filters). */
  sep?: boolean
}

/**
 * 필터: which rows the list shows (내 요청, 영향확인 필요, AI 검토 전, 삭제된 항목) and 기준선 비교, behind one button as
 * 파일 is, each item checked while on. While any is on the button is drawn pressed with the number on, so a filtered or
 * compared list says so. With nothing the user may turn on there is no button.
 */
export function FilterMenu({ toggles }: { toggles: FilterToggle[] }) {
  const [open, setOpen] = useState(false)
  const button = useRef<HTMLButtonElement>(null)
  if (toggles.length === 0) return null
  const on = toggles.filter((t) => t.on)
  const onNames = on.map((t) => t.label).join(', ')
  const allNames = toggles.map((t) => t.label).join(', ')
  const close = () => setOpen(false)
  return (
    <>
      <button ref={button} type="button" className={on.length > 0 ? 'btn viewbtn on' : 'btn viewbtn'} aria-haspopup="menu" aria-expanded={open}
        title={on.length > 0 ? `${onNames}${josa(onNames, '이/가')} 켜져 있습니다.` : `${allNames}${josa(allNames, '을/를')} 켜고 끕니다.`}
        onClick={() => setOpen(!open)}>
        필터{on.length > 0 && <span className="viewcount" aria-hidden="true">{on.length}</span>}<ChevronDown />
      </button>
      {open && button.current && (
        <Popup label="필터" role="menu" anchor={button.current} width={260} trigger={button.current} className="colmenu" onClose={close}>
          {toggles.map((t) => [
            t.sep && <div key={`${t.label}:sep`} className="msep" role="separator" />,
            <button key={t.label} type="button" role="menuitemcheckbox" aria-checked={t.on} className={t.on ? 'mitem mcheck on' : 'mitem mcheck'}
              aria-label={t.label} title={t.title} onClick={() => {
                close()
                t.toggle()
              }}>
              <span>{t.on ? <Check aria-hidden="true" /> : <span className="mchecknone" />}<span>{t.label}<span className="mhint"> · {t.hint}</span></span></span>
            </button>,
          ])}
        </Popup>
      )}
    </>
  )
}

import { useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { keymap, matches } from '../keymap'

export type PopupClose = 'escape' | 'outside' | 'away'

export interface PopupProps {
  /** Its accessible name. */
  label: string
  /** menu: commands the arrow keys move through; dialog: a panel of its own that the page keeps working beside. */
  role: 'menu' | 'dialog'
  /** What it opens under: a header cell's rect or the button that opened it. It goes up when there is no room below. */
  anchor: DOMRect | HTMLElement
  /** end: its right edge on the anchor's (the top bar's bell). */
  align?: 'start' | 'end'
  width: number
  /** The button that opened it: a press on it is not outside (its own click closes), and Esc gives it the focus. */
  trigger?: HTMLElement | null
  /** After Esc, a press outside it, or the focus moving away from it. */
  onClose: (how: PopupClose) => void
  className?: string
  children: ReactNode
}

const ITEMS = ['[role=menuitem]', '[role=menuitemcheckbox]']
const ITEM = ITEMS.join(', ')
const FIRST_ITEM = ITEMS.map((s) => `${s}:not([aria-disabled=true])`).join(', ')
const FOCUSABLE = 'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'

/**
 * The one menu and popover of the app: under its anchor, the focus inside it once it opens, closed by Esc (the focus
 * back where it was), by a press outside, or by Tab moving away. In a menu the arrow keys, Home and End move between items.
 */
export function Popup({ label, role, anchor, align = 'start', width, trigger, onClose, className, children }: PopupProps) {
  const ref = useRef<HTMLDivElement>(null)
  const rect = anchor instanceof HTMLElement ? anchor.getBoundingClientRect() : anchor
  const [pos, setPos] = useState({ left: rect.left, top: rect.bottom + 2 })
  const closed = useRef(onClose)
  closed.current = onClose

  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    const r = anchor instanceof HTMLElement ? anchor.getBoundingClientRect() : anchor
    const h = el.offsetHeight
    const want = align === 'end' ? r.right - width : r.left
    const left = Math.max(4, Math.min(want, window.innerWidth - width - 8))
    const below = r.bottom + 2
    const top = below + h > window.innerHeight - 4 ? Math.max(4, r.top - h - 2) : below
    setPos({ left, top })
  }, [anchor, align, width, role])

  useLayoutEffect(() => {
    const el = ref.current!
    const opener = trigger ?? (document.activeElement instanceof HTMLElement && document.activeElement !== document.body ? document.activeElement : null)
    el.querySelector<HTMLElement>(role === 'menu' ? FIRST_ITEM : FOCUSABLE)?.focus()
    const down = (e: PointerEvent) => {
      const t = e.target as Node
      if (!el.contains(t) && !trigger?.contains(t)) closed.current('outside')
    }
    document.addEventListener('pointerdown', down, true)
    return () => {
      document.removeEventListener('pointerdown', down, true)
      // Closed with the focus inside: it goes back to what had it, once React has removed the popup.
      queueMicrotask(() => {
        if ((document.activeElement === document.body || document.activeElement === null) && opener?.isConnected) opener.focus({ preventScroll: true })
      })
    }
  }, [])

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (matches(e.nativeEvent, keymap.dialogClose)) {
      e.preventDefault()
      e.stopPropagation()
      closed.current('escape')
      return
    }
    if (role !== 'menu' || !['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(e.key)) return
    e.preventDefault()
    const items = [...(ref.current?.querySelectorAll<HTMLElement>(ITEM) ?? [])]
    const i = items.indexOf(document.activeElement as HTMLElement)
    const n = items.length
    const next = e.key === 'Home' ? 0 : e.key === 'End' ? n - 1 : (i + (e.key === 'ArrowDown' ? 1 : n - 1) + n) % n
    items[next]?.focus()
  }

  const style: CSSProperties = { left: pos.left, top: pos.top, width }
  return createPortal(
    <div ref={ref} className={className ? `popup ${className}` : 'popup'} role={role} aria-label={label} style={style} onKeyDown={onKeyDown}
      onBlur={(e) => {
        const to = e.relatedTarget as Node | null
        if (to && !e.currentTarget.contains(to) && !trigger?.contains(to)) closed.current('away')
      }}>
      {children}
    </div>,
    document.body,
  )
}

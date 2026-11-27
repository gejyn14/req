import { useEffect, useRef } from 'react'
import type { ItemDto } from '../api/types'
import type { CellEdit } from '../sync/ListStore'
import { cellText, rawValue, type CellContext } from './cells'
import type { ColumnDef } from './columns'

/**
 * How a cell is edited. Text kinds edit inside the grid's sink textarea; choice kinds use the sink as the filter of a
 * dropdown, so Korean IME input filters choices too; a rich text body opens the editor in a dialog.
 */
export type EditorKind = 'text' | 'longtext' | 'choice' | 'multi' | 'rich'

export function editorKind(col: ColumnDef): EditorKind {
  switch (col.fieldType) {
    case 'LONG_TEXT':
      return 'longtext'
    case 'RICH_TEXT':
      return 'rich'
    case 'SELECT':
    case 'BOOLEAN':
      return 'choice'
    case 'MULTI_SELECT':
      return 'multi'
    default:
      return 'text'
  }
}

export const isChoiceKind = (k: EditorKind) => k === 'choice' || k === 'multi'

const BOOL_CHOICES = ['예', '아니오']

export function choicesFor(col: ColumnDef, ctx: CellContext): string[] {
  if (col.key === 'biz') return ctx.bizList.map((b) => b.name)
  if (col.fieldType === 'BOOLEAN') return BOOL_CHOICES
  return col.choices ?? []
}

export function filterChoices(choices: string[], text: string): string[] {
  const q = text.trim().toLowerCase()
  return q ? choices.filter((c) => c.toLowerCase().includes(q)) : choices
}

/** The text a text editor starts from (F2, Enter, double-click); typing over a cell starts from the typed key instead. */
export function editText(col: ColumnDef, item: ItemDto): string {
  const v = rawValue(col, item)
  return v === null || v === undefined ? '' : String(v)
}

/** The labels currently chosen in a choice cell. */
export function currentChoices(col: ColumnDef, item: ItemDto, ctx: CellContext): string[] {
  const v = rawValue(col, item)
  if (Array.isArray(v)) return v.map(String)
  const t = cellText(col, item, ctx)
  return t ? [t] : []
}

/** Text the user may have typed for a lookup column (owner, system, USER, ITEM_REF): the shown name, not the id. */
export function lookupText(col: ColumnDef, item: ItemDto, ctx: CellContext): string {
  return cellText(col, item, ctx)
}

const usesLookupText = (col: ColumnDef) =>
  col.key === 'owner' || col.key === 'system' || col.fieldType === 'USER' || col.fieldType === 'ITEM_REF' || col.kind === 'link'

export function initialText(col: ColumnDef, item: ItemDto, ctx: CellContext): string {
  return usesLookupText(col) ? lookupText(col, item, ctx) : editText(col, item)
}

/**
 * The edit to send for what the user entered, or null when nothing changed. `value` is what the server's coercion
 * accepts (biz by code, BOOLEAN as true/false); `local` is what the cell shows until the echo replaces it.
 */
export function toEdit(col: ColumnDef, item: ItemDto, ctx: CellContext, input: { text: string; initial: string } | { picked: string[] }): CellEdit | null {
  const base = { itemId: item.id, field: col.key }
  if ('text' in input) {
    if (input.text === input.initial) return null
    const t = input.text.replace(/\r\n?/g, '\n').trim()
    return { ...base, value: input.text, local: t === '' ? null : t }
  }
  const before = currentChoices(col, item, ctx)
  if (editorKind(col) === 'multi') {
    const order = choicesFor(col, ctx)
    const picked = order.filter((c) => input.picked.includes(c))
    if (picked.length === before.length && picked.every((p, i) => p === before[i])) return null
    const v = picked.length ? picked : null
    return { ...base, value: v, local: v }
  }
  const choice = input.picked[0]
  if (choice === undefined || choice === before[0]) return null
  if (col.key === 'biz') {
    const biz = ctx.bizList.find((b) => b.name === choice)
    return biz ? { ...base, value: biz.code, local: biz.id } : null
  }
  if (col.fieldType === 'BOOLEAN') return { ...base, value: choice === '예', local: choice === '예' }
  return { ...base, value: choice, local: choice }
}

export interface ChoiceListProps {
  choices: string[]
  highlighted: number
  checked: string[]
  multi: boolean
  style: React.CSSProperties
  onPick: (choice: string) => void
  onHover: (index: number) => void
}

/** The dropdown of a SELECT, MULTI_SELECT, BOOLEAN or 업무 cell; it never takes focus from the sink. */
export function ChoiceList({ choices, highlighted, checked, multi, style, onPick, onHover }: ChoiceListProps) {
  const ref = useRef<HTMLUListElement>(null)
  useEffect(() => {
    ref.current?.children[highlighted]?.scrollIntoView({ block: 'nearest' })
  }, [highlighted])
  return (
    <ul ref={ref} className="gchoices" role="listbox" aria-multiselectable={multi || undefined} style={style}
      onMouseDown={(e) => e.preventDefault()}>
      {choices.length === 0 && <li className="empty">일치하는 선택지가 없습니다.</li>}
      {choices.map((c, i) => (
        <li key={c} role="option" aria-selected={checked.includes(c)} className={i === highlighted ? 'hi' : undefined}
          onMouseEnter={() => onHover(i)} onClick={() => onPick(c)}>
          {multi && <span className="box" aria-hidden="true">{checked.includes(c) ? '☑' : '☐'}</span>}
          {c}
        </li>
      ))}
    </ul>
  )
}

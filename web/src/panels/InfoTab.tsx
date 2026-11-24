import { useEffect, useRef, useState } from 'react'
import type { ItemDto } from '../api/types'
import { cellText, type CellContext } from '../grid/cells'
import { isImeKey } from '../keymap'
import { choicesFor, currentChoices, editorKind, initialText, toEdit } from '../grid/CellEditor'
import { ROW_NUM, type ColumnDef } from '../grid/columns'
import { cellKey, type CellEdit, type CellError } from '../sync/ListStore'

export interface InfoTabProps {
  item: ItemDto
  columns: ColumnDef[]
  ctx: CellContext
  pending: ReadonlyMap<string, unknown>
  rejected: ReadonlyMap<string, CellError>
  /** The list store's applyBatch: the same write path as the grid. */
  onEdit: (edit: CellEdit) => void
}

/** 정보: every value column of the item as a form; each change is one edit through the list store. */
export function InfoTab({ item, columns, ctx, pending, rejected, onEdit }: InfoTabProps) {
  const shown = columns.filter((c) => c.key !== ROW_NUM && c.kind !== 'link' && c.kind !== 'count')
  return (
    <form className="infoform" aria-label="정보" onSubmit={(e) => e.preventDefault()}>
      {shown.map((col) => {
        const k = cellKey(item.id, col.key)
        return (
          <Field key={col.key} col={col} item={item} ctx={ctx} pending={pending.has(k)} error={rejected.get(k)?.message ?? null}
            onEdit={onEdit} />
        )
      })}
    </form>
  )
}

interface FieldProps {
  col: ColumnDef
  item: ItemDto
  ctx: CellContext
  pending: boolean
  error: string | null
  onEdit: (edit: CellEdit) => void
}

function Field(p: FieldProps) {
  const { col, pending, error } = p
  const kind = editorKind(col)
  const control = col.readOnly
    ? <input className="inp" aria-label={col.label} readOnly value={cellText(col, p.item, p.ctx)} />
    : kind === 'choice'
      ? <ChoiceField {...p} />
      : kind === 'multi'
        ? <MultiField {...p} />
        : <TextField {...p} long={kind === 'longtext'} />
  return (
    <div className={`ifield${pending ? ' pending' : ''}${error ? ' rejected' : ''}${col.kind === 'field' && col.fieldType === 'LONG_TEXT' ? ' wide' : ''}`}>
      {kind === 'multi' && !col.readOnly ? control : (
        <label>
          <span className="ilabel">{col.label}{col.required && <span className="req" aria-hidden="true"> *</span>}</span>
          {control}
        </label>
      )}
      {error && <span className="ierr" role="alert">{error}</span>}
    </div>
  )
}

/** A text value: sent on Enter (Mod+Enter in long text) or when it loses focus; Esc puts the value back. */
function TextField({ col, item, ctx, error, onEdit, long }: FieldProps & { long: boolean }) {
  const value = initialText(col, item, ctx)
  const [draft, setDraft] = useState(value)
  const editing = useRef(false)
  useEffect(() => {
    if (!editing.current) setDraft(value) // others' edits show unless the user is typing here
  }, [value])
  const commit = () => {
    editing.current = false
    const edit = toEdit(col, item, ctx, { text: draft, initial: value })
    if (edit) onEdit(edit)
  }
  const onKeyDown = (e: React.KeyboardEvent) => {
    if (isImeKey(e)) return
    if (e.key === 'Escape' && editing.current) { // a second Esc goes on to the panel
      e.preventDefault()
      e.stopPropagation()
      editing.current = false
      setDraft(value)
    } else if (e.key === 'Enter' && (!long || e.ctrlKey || e.metaKey)) {
      e.preventDefault()
      commit()
    }
  }
  const common = {
    className: 'inp',
    'aria-label': col.label,
    'aria-invalid': error ? true : undefined,
    value: draft,
    onChange: (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => {
      editing.current = true
      setDraft(e.target.value)
    },
    onBlur: () => {
      if (editing.current) commit()
    },
    onKeyDown,
  }
  return long ? <textarea rows={4} {...common} /> : <input {...common} />
}

/** SELECT, BOOLEAN and 업무: a select; the blank choice clears the value. */
function ChoiceField({ col, item, ctx, error, onEdit }: FieldProps) {
  const current = currentChoices(col, item, ctx)[0] ?? ''
  const choices = choicesFor(col, ctx)
  return (
    <select className="sel" aria-label={col.label} aria-invalid={error ? true : undefined} value={current}
      onChange={(e) => {
        const v = e.target.value
        if (v === '') {
          if (current !== '') onEdit({ itemId: item.id, field: col.key, value: null, local: null })
          return
        }
        const edit = toEdit(col, item, ctx, { picked: [v] })
        if (edit) onEdit(edit)
      }}>
      <option value="">(비어 있음)</option>
      {current !== '' && !choices.includes(current) && <option value={current}>{current}</option>}
      {choices.map((c) => <option key={c} value={c}>{c}</option>)}
    </select>
  )
}

/** MULTI_SELECT: one checkbox per choice; each toggle sends the whole set. */
function MultiField({ col, item, ctx, onEdit }: FieldProps) {
  const current = currentChoices(col, item, ctx)
  return (
    <fieldset className="imulti" aria-label={col.label}>
      <legend className="ilabel">{col.label}</legend>
      {choicesFor(col, ctx).map((c) => (
        <label key={c} className="icheck">
          <input type="checkbox" checked={current.includes(c)} onChange={(e) => {
            const next = e.target.checked ? [...current, c] : current.filter((x) => x !== c)
            const edit = toEdit(col, item, ctx, { picked: next })
            if (edit) onEdit(edit)
          }} />
          {c}
        </label>
      ))}
    </fieldset>
  )
}

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { AI_MARK } from '../analysis/api'
import type { ItemDto, SessionUser } from '../api/types'
import { attachmentApi } from '../attachments/api'
import { BizCombo } from '../biz/BizCombo'
import { LeaveDoneDialog, leavesDone } from '../flow/LeaveDoneDialog'
import { cellText, rawValue, type CellContext } from '../grid/cells'
import { isImeKey } from '../keymap'
import { choicesFor, currentChoices, editorKind, initialText, toEdit } from '../grid/CellEditor'
import { ROW_NUM, type ColumnDef } from '../grid/columns'
import { canEditCell, closedBySignOff, SIGNED_OFF } from '../permissions'
import { platform } from '../platform'
import { RichBody } from '../richtext/RichBody'
import { docOf, IDLE_COMMIT_MS, richValue } from '../richtext/value'
import { cellKey, type CellEdit, type CellError } from '../sync/ListStore'

export interface InfoTabProps {
  item: ItemDto
  columns: ColumnDef[]
  ctx: CellContext
  pending: ReadonlyMap<string, unknown>
  rejected: ReadonlyMap<string, CellError>
  /** The signed-in user (null: not known yet): a field they may not change shows read-only. */
  me: SessionUser | null
  /** The list store's applyBatch: the same write path as the grid. */
  onEdit: (edit: CellEdit) => void
  /** The fields a 현행 분석 wrote, not reviewed yet, that still hold its value: marked AI beside their label. */
  ai?: ReadonlySet<string>
  /** The type's sign-off status (ItemTypeMeta.signOff): at it, the item's fields are closed to all but those who sign off. */
  signOff?: string | null
}

/**
 * 정보: every value column of the item as a form; each change is one edit through the list store. A 산출물's 상태 moved
 * out of 작성완료 waits for its reason (LeaveDoneDialog), as in the grid.
 */
export function InfoTab({ item, columns, ctx, pending, rejected, me, onEdit, ai, signOff }: InfoTabProps) {
  const shown = columns.filter((c) => c.key !== ROW_NUM && c.kind !== 'link' && c.kind !== 'count')
  const closed = me !== null && closedBySignOff(me, item, signOff)
  const [leaving, setLeaving] = useState<{ edit: CellEdit; done: string } | null>(null)
  const edit = (e: CellEdit) => {
    const done = columns.find((c) => c.key === e.field)?.done
    if (done && leavesDone(done, item.status, e.value)) setLeaving({ edit: e, done })
    else onEdit(e)
  }
  const editable = (col: ColumnDef) => !col.readOnly && me !== null && canEditCell(me, item, col.key, signOff) && !(closed && col.key === 'status')
  // A field the user may not fill and nobody has: named in one line, not an empty box each. A body says 내용 없음 itself.
  const blank = me === null ? [] : shown.filter((c) => !editable(c) && editorKind(c) !== 'rich' && cellText(c, item, ctx).trim() === ''
    && !pending.has(cellKey(item.id, c.key)))
  return (
    <form className="infoform" aria-label="정보" onSubmit={(e) => e.preventDefault()}>
      {closed && <p className="meta wide" role="note">{SIGNED_OFF}</p>}
      {shown.filter((c) => !blank.includes(c)).map((col) => {
        const k = cellKey(item.id, col.key)
        return (
          <Field key={col.key} col={col} item={item} ctx={ctx} pending={pending.has(k)} error={rejected.get(k)?.message ?? null}
            editable={editable(col)} onEdit={edit} ai={ai?.has(col.key) === true} />
        )
      })}
      {blank.length > 0 && <p className="meta wide" aria-label="비어 있는 칸">비어 있음: {blank.map((c) => c.label).join(' · ')}</p>}
      {leaving && (
        <LeaveDoneDialog done={leaving.done} to={String(leaving.edit.value)} onClose={() => setLeaving(null)} onSubmit={(reason) => {
          onEdit({ ...leaving.edit, reason })
          return Promise.resolve(null)
        }} />
      )}
    </form>
  )
}

interface FieldProps {
  col: ColumnDef
  item: ItemDto
  ctx: CellContext
  pending: boolean
  error: string | null
  editable: boolean
  onEdit: (edit: CellEdit) => void
  ai: boolean
}

function Field(p: FieldProps) {
  const { col, pending, error, editable } = p
  const [save, setSave] = useState<TextSave>(null)
  const kind = editorKind(col)
  if (kind === 'rich') return <RichField {...p} />
  const shown = cellText(col, p.item, p.ctx)
  const control = !editable
    ? kind === 'longtext'
      ? <textarea className="inp" rows={4} aria-label={col.label} aria-describedby={helpId(col, p.item)} readOnly value={shown} />
      : <input className="inp" aria-label={col.label} aria-describedby={helpId(col, p.item)} readOnly value={shown} />
    : col.key === 'biz'
      ? <BizField {...p} />
    : kind === 'choice'
      ? <ChoiceField {...p} />
      : kind === 'multi'
        ? <MultiField {...p} />
        : <TextField {...p} long={kind === 'longtext'} onSave={setSave} />
  const saved = editable && !error && save ? save === 'typing' || pending ? '보내는 중…' : '저장됨' : null
  return (
    <div className={`ifield${pending ? ' pending' : ''}${error ? ' rejected' : ''}${col.kind === 'field' && col.fieldType === 'LONG_TEXT' ? ' wide' : ''}`}>
      {kind === 'multi' && editable ? control : (
        <label>
          <span className="ilabel" title={col.hint}>
            {col.label}{col.required && <span className="req" aria-hidden="true"> *</span>}{p.ai && <AiTag />}
            {saved && <span className="isaved" role="status">{saved}</span>}
          </span>
          {control}
        </label>
      )}
      <HelpCaption col={col} item={p.item} />
      {error && <span className="ierr" role="alert">{error}</span>}
    </div>
  )
}

/** The id of a field's 칸 설명 caption, for aria-describedby; undefined when the field has none. */
function helpId(col: ColumnDef, item: ItemDto): string | undefined {
  return col.help ? `fhelp-${item.id}-${col.key}` : undefined
}

/** 칸 설명: the template field's help, under its input. */
function HelpCaption({ col, item }: { col: ColumnDef; item: ItemDto }) {
  return col.help ? <span className="fhelp" id={helpId(col, item)}>{col.help}</span> : null
}

/**
 * A rich text body, saved when typing stops for a second, when it loses focus, on Mod+Enter and as the page is hidden,
 * Esc putting it back; others' edits show unless the user has changes of their own. Beside its label, as in the 문서 tab:
 * 보내는 중… until what was typed is stored, then 저장됨. Pictures go up as the item's files, so only those who may
 * change what the item says (canRewrite, which is what makes this cell editable) add them, and a row not yet saved
 * takes none.
 */
function RichField({ col, item, ctx, pending, error, editable, onEdit, ai }: FieldProps) {
  const value = rawValue(col, item)
  const doc = useMemo(() => docOf(value), [value])
  const [note, setNote] = useState<string | null>(null)
  const [typing, setTyping] = useState(false)
  const upload = editable && item.id > 0 ? (file: File) => attachmentApi.toItem(item.id, file).then((a) => a.id) : undefined
  return (
    <div className={`ifield wide${pending ? ' pending' : ''}${error ? ' rejected' : ''}`}>
      <span className="ilabel">
        {col.label}{col.required && <span className="req" aria-hidden="true"> *</span>}{ai && <AiTag />}
        {editable && !error && <span className="isaved" role="status">{typing || pending ? '보내는 중…' : '저장됨'}</span>}
      </span>
      <RichBody key={item.id} doc={doc} text={cellText(col, item, ctx)} label={col.label} editable={editable} hold={!!error} upload={upload}
        onError={setNote} onDirty={setTyping} onCommit={(d) => {
          setNote(null)
          onEdit({ itemId: item.id, field: col.key, value: richValue(d) })
        }} />
      <HelpCaption col={col} item={item} />
      {error && <span className="ierr" role="alert">{error}</span>}
      {note && <span className="ierr" role="status">{note}</span>}
    </div>
  )
}

/** Beside a text field's label once the user typed in it this visit: still on its way (typing), or sent. */
type TextSave = 'typing' | 'sent' | null

/** What was typed in a text field and not sent yet, with the item and the value it was typed over. */
interface Typed {
  item: ItemDto
  initial: string
  text: string
}

/**
 * A text or number value. What is typed goes out a second after typing stops, on Enter (Mod+Enter in long text), when
 * the field loses focus and when it goes away without a blur: another item in the panel, Back, a closed or reloaded tab.
 * Esc puts the value back.
 */
function TextField({ col, item, ctx, error, onEdit, long, onSave }: FieldProps & { long: boolean; onSave: (s: TextSave) => void }) {
  const value = initialText(col, item, ctx)
  const [draft, setDraft] = useState(value)
  const typed = useRef<Typed | null>(null)
  const idle = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const latest = useRef({ col, ctx, onEdit, onSave })
  latest.current = { col, ctx, onEdit, onSave }
  const commit = useCallback(() => {
    clearTimeout(idle.current)
    const t = typed.current
    if (!t) return
    typed.current = null
    const { col: c, ctx: cx, onEdit: send, onSave: say } = latest.current
    const edit = toEdit(c, t.item, cx, { text: t.text, initial: t.initial })
    if (edit) send(edit)
    say(edit ? 'sent' : null)
  }, [])
  useEffect(() => {
    if (!typed.current) setDraft(value) // others' edits show unless the user is typing here
  }, [value, item.id])
  useEffect(() => () => {
    commit()
    latest.current.onSave(null)
  }, [item.id, commit])
  useEffect(() => {
    const hidden = () => document.visibilityState === 'hidden' && commit()
    const offLeave = platform.onBeforeUnload(() => {
      if (!typed.current) return false
      commit()
      return true
    })
    window.addEventListener('pagehide', commit)
    document.addEventListener('visibilitychange', hidden)
    return () => {
      offLeave()
      window.removeEventListener('pagehide', commit)
      document.removeEventListener('visibilitychange', hidden)
    }
  }, [commit])
  const onKeyDown = (e: React.KeyboardEvent) => {
    if (isImeKey(e)) return
    if (e.key === 'Escape' && typed.current) { // a second Esc goes on to the panel
      e.preventDefault()
      e.stopPropagation()
      clearTimeout(idle.current)
      typed.current = null
      setDraft(value)
      onSave(null)
    } else if (e.key === 'Enter' && (!long || e.ctrlKey || e.metaKey)) {
      e.preventDefault()
      commit()
    }
  }
  const common = {
    className: 'inp',
    'aria-label': col.label,
    'aria-describedby': helpId(col, item),
    'aria-invalid': error ? true : undefined,
    value: draft,
    onChange: (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => {
      const text = e.target.value
      typed.current = { item: typed.current?.item ?? item, initial: typed.current?.initial ?? value, text }
      setDraft(text)
      onSave('typing')
      clearTimeout(idle.current)
      idle.current = setTimeout(commit, IDLE_COMMIT_MS)
    },
    onBlur: commit,
    onKeyDown,
  }
  return long ? <textarea rows={4} {...common} /> : <input {...common} />
}

/** SELECT, BOOLEAN and 업무: a select; the blank choice clears the value. */
function ChoiceField({ col, item, ctx, error, onEdit }: FieldProps) {
  const current = currentChoices(col, item, ctx)[0] ?? ''
  const choices = choicesFor(col, ctx)
  return (
    <select className="sel" aria-label={col.label} aria-describedby={helpId(col, item)} aria-invalid={error ? true : undefined} value={current}
      onChange={(e) => {
        const v = e.target.value
        if (v === '') {
          if (current !== '') onEdit({ itemId: item.id, field: col.key, value: null, local: null })
          return
        }
        const edit = toEdit(col, item, ctx, { picked: [v] })
        if (edit) onEdit(edit)
      }}>
      <option value="">(빈 값)</option>
      {current !== '' && !choices.includes(current) && <option value={current}>{current}</option>}
      {choices.map((c) => <option key={c} value={c}>{c}</option>)}
    </select>
  )
}

/** 업무: typed to narrow the tree, or to add one (BizCombo); the blank choice clears it. */
function BizField({ col, item, ctx, error, onEdit }: FieldProps) {
  const value = typeof item.bizId === 'number' ? item.bizId : null
  return (
    <BizCombo bizList={ctx.bizList} value={value} label={col.label} empty="(빈 값)" invalid={!!error} describedBy={helpId(col, item)}
      onChange={(id, b) => onEdit(id === null || !b
        ? { itemId: item.id, field: col.key, value: null, local: null }
        : { itemId: item.id, field: col.key, value: b.code, local: b.id })} />
  )
}

/** MULTI_SELECT: one checkbox per choice; each toggle sends the whole set. */
function MultiField({ col, item, ctx, onEdit, ai }: FieldProps) {
  const current = currentChoices(col, item, ctx)
  return (
    <fieldset className="imulti" aria-label={col.label} aria-describedby={helpId(col, item)}>
      <legend className="ilabel">{col.label}{ai && <AiTag />}</legend>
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

/** A field the 현행 분석 wrote and no one has changed or reviewed since. */
function AiTag() {
  return <span className="aifield" title={AI_MARK} aria-label={AI_MARK}>AI</span>
}

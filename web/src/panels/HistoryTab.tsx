import { useEffect, useMemo, useState } from 'react'
import { api, ApiError } from '../api/http'
import type { BatchResult, HistoryEntry, ItemDto, SessionUser } from '../api/types'
import { cellText, type CellContext } from '../grid/cells'
import { ROW_NUM, type ColumnDef } from '../grid/columns'
import type { Meta } from '../meta'
import { RichBody } from '../richtext/RichBody'
import { docOf, isRichValue } from '../richtext/value'
import { canEditCell } from '../permissions'
import { causeLabel, eventNote, MCP_CAUSE } from '../flow/notes'
import { fieldValue, withField } from '../sync/ListStore'
import { fromSeoulLocal, seoulText, toSeoulLocal } from '../time'
import { ErrorNote, Loading } from '../ui/State'
import { useRefs } from '../useLookups'

const OPS: Record<HistoryEntry['op'], string> = { CREATE: '생성', UPDATE: '수정', DELETE: '삭제', RESTORE: '복원', MOVE: '이동', EVENT: '진행' }
const CORE = new Set(['code', 'name', 'biz', 'system', 'origin', 'owner', 'status'])

/** A requirement's 소속 cells (B): shown by their own names; no 되돌리기, as a 소속 brings its own number. */
const BELONGING: Record<string, string> = { ownerItem: '소속', ownerPart: '화면 요소', ownerSeq: '소속 번호' }
const errorText = (e: unknown) => (e instanceof ApiError ? e.message : '요청을 처리하지 못했습니다. 잠시 뒤 다시 해 보세요.')

/**
 * The `{id, fileName}` an attachment row (field `attachments`) holds, with `commentId` for a comment's file: as the new
 * value of an add, the old of a remove.
 */
function fileOf(v: unknown): { id: number; fileName: string; commentId?: number } | null {
  return v !== null && typeof v === 'object' && 'fileName' in v ? (v as { id: number; fileName: string; commentId?: number }) : null
}

/** 첨부, or 댓글 첨부 for a comment's file. */
function fileKind(h: HistoryEntry): string {
  return fileOf(h.newValue ?? h.oldValue)?.commentId != null ? '댓글 첨부' : '첨부'
}

/**
 * What each attachment row (field `attachments`) did, by history id: 첨부 추가, 첨부 삭제, or 첨부 복원 (an add of a file an
 * older row removed); 댓글 첨부 … for a comment's file. `rows`: newest first.
 */
export function attachmentOps(rows: HistoryEntry[]): Map<number, string> {
  const out = new Map<number, string>()
  const removed = new Set<number>()
  for (let i = rows.length - 1; i >= 0; i--) {
    const h = rows[i]
    if (h.field !== 'attachments') continue
    const added = fileOf(h.newValue)
    const kind = fileKind(h)
    if (added) {
      out.set(h.id, `${kind} ${removed.has(added.id) ? '복원' : '추가'}`)
    } else {
      out.set(h.id, `${kind} 삭제`)
      const gone = fileOf(h.oldValue)
      if (gone) removed.add(gone.id)
    }
  }
  return out
}

/** A link row (field `link.<TYPE>`) says what happened to the link; the rest, the operation. */
/** A document row's value (req.doc.DocService.saveReadable): its length, and who wrote since the last row. */
function documentText(v: unknown, ctx: CellContext): string {
  const o = v as { chars?: number; people?: number[] }
  const chars = `${(o.chars ?? 0).toLocaleString('ko-KR')}자`
  const people = (o.people ?? []).map((id) => ctx.users.get(id) ?? `#${id}`)
  return people.length ? `${chars} · ${people.join(', ')}` : chars
}

function opLabel(h: HistoryEntry): string {
  if (!h.field?.startsWith('link.')) return OPS[h.op] ?? h.op
  if (h.oldValue == null) return '연결'
  if (h.newValue == null) return '연결 해제'
  return '연결 속성'
}

/** Whether 되돌리기 applies: a value change of the item itself (not a link or an attachment). */
export function restorable(h: HistoryEntry): h is HistoryEntry & { field: string } {
  return h.op === 'UPDATE' && h.field !== null && (CORE.has(h.field) || h.field.startsWith('fields.'))
}

export interface HistoryTabProps {
  item: ItemDto
  columns: ColumnDef[]
  ctx: CellContext
  meta: Meta
  /** The signed-in user (null: not known yet): 되돌리기 only on a field they may change now. */
  me: SessionUser | null
  /** ListStore.watchAttachments: attachment changes leave the item's version as it was, so they load the rows again here. */
  watch?: (cb: (itemId: number) => void) => () => void
  /** The item's project: the codes of the 소속 its rows name. */
  projectId?: number
}

/**
 * 이력: every change of the item, newest first, each value change with 되돌리기 (POST /api/history/{id}/restore: the
 * old value goes back as a new change, so it shows as a new row); 이 시점 보기 shows the item as it stood at a time.
 */
export function HistoryTab({ item, columns, ctx, meta, me, watch, projectId }: HistoryTabProps) {
  const [rows, setRows] = useState<HistoryEntry[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [tick, setTick] = useState(0)
  useEffect(() => watch?.((id) => {
    if (id === item.id) setTick((n) => n + 1)
  }), [watch, item.id])
  const fileOps = useMemo(() => attachmentOps(rows ?? []), [rows])
  const ownerIds = useMemo(() => [...new Set((rows ?? []).filter((h) => h.field === 'ownerItem' || h.field === 'ownerPart')
    .flatMap((h) => [h.oldValue, h.newValue]).filter((v): v is number => typeof v === 'number'))], [rows])
  const owners = useRefs(projectId, ownerIds)
  // Again whenever the item changes (its version), so a 되돌리기 shows its own row.
  useEffect(() => {
    let live = true
    api.get<HistoryEntry[]>(`/api/items/${item.id}/history`).then(
      (list) => live && setRows([...list].reverse()),
      (e) => live && setError(errorText(e)),
    )
    return () => {
      live = false
    }
  }, [item.id, item.version, tick])

  const restore = async (h: HistoryEntry) => {
    setError(null)
    try {
      const r = await api.post<BatchResult>(`/api/history/${h.id}/restore`)
      if (r.rejected.length) setError(r.rejected[0].message)
    } catch (e) {
      setError(errorText(e))
    }
  }

  const colOf = (field: string) => columns.find((c) => c.key === field)
  const fieldLabel = (h: HistoryEntry): string => {
    if (!h.field) return ''
    if (h.field.startsWith('link.')) {
      const lt = meta.linkTypes.find((t) => t.code === h.field!.slice('link.'.length))
      return `연결 · ${lt?.forwardLabel ?? h.field.slice(5)}`
    }
    if (h.field === 'origin') return '구분'
    if (BELONGING[h.field]) return BELONGING[h.field]
    if (h.field === 'system') return '현행 시스템' // its column is left out below two systems
    if (h.field === 'attachments') return fileKind(h)
    if (h.field === 'document') return '문서'
    return colOf(h.field)?.label ?? h.field
  }
  const valueText = (h: HistoryEntry, v: unknown): string => {
    if (v === null || v === undefined) return ''
    if (h.field?.startsWith('link.') && typeof v === 'object') {
      const o = v as { code?: string; attrs?: Record<string, unknown> }
      const a = o.attrs ? Object.entries(o.attrs).filter(([, x]) => x !== '' && x !== null).map(([k, x]) => (k === 'note' ? `메모: ${String(x)}` : String(x))).join(' ') : ''
      return a ? `${o.code ?? ''} (${a})` : o.code ?? ''
    }
    if (h.op === 'MOVE' || !h.field) return ''
    if (h.field === 'attachments') return fileOf(v)?.fileName ?? ''
    if (h.field === 'document') return documentText(v, ctx)
    if (h.field === 'origin') return v === 'NEW' ? '신규' : '현행'
    if (h.field === 'ownerItem' || h.field === 'ownerPart') return typeof v === 'number' ? owners.get(v)?.code ?? `#${v}` : String(v)
    if (h.field === 'ownerSeq') return String(v)
    if (h.field === 'system') return typeof v === 'number' ? ctx.systems.get(v) ?? String(v) : String(v)
    const col = colOf(h.field)
    if (!col) return isRichValue(v) ? v.text : typeof v === 'object' ? JSON.stringify(v) : String(v)
    return cellText(col, withField(item, h.field, v), ctx)
  }

  return (
    <div className="historytab">
      <AsOf item={item} columns={columns} ctx={ctx} />
      {error && <ErrorNote>{error}</ErrorNote>}
      {!rows ? <Loading>이력을 불러오는 중…</Loading> : (
        <table className="tbl htable" aria-label="변경 이력">
          <thead>
            <tr><th>일시</th><th>사용자</th><th>작업</th><th>항목</th><th>이전 값</th><th>새 값</th><th><span className="sr">되돌리기</span></th></tr>
          </thead>
          <tbody>
            {rows.map((h) => {
              const note = eventNote(h, ctx.users)
              return (
                <tr key={h.id}>
                  <td className="nowrap">{seoulText(h.changedAt)}</td>
                  <td>{h.changedByName}</td>
                  <td>{note?.op ?? causeLabel(h.cause) ?? fileOps.get(h.id) ?? opLabel(h)}{h.cause === MCP_CAUSE && <span className="meta" title="AI 연결(MCP)로 바꿨습니다"> · AI</span>}</td>
                  <td>{note ? (note.address ? fieldLabel({ ...h, field: note.address }) : note.field) : fieldLabel(h)}</td>
                  <td className="hval">{note ? '' : valueText(h, h.oldValue)}</td>
                  <td className="hval">{note ? note.text : valueText(h, h.newValue)}</td>
                  <td>
                    {restorable(h) && !colOf(h.field)?.readOnly && me !== null && canEditCell(me, item, h.field) && (
                      <button type="button" className="btn ghost sm" onClick={() => void restore(h)}>되돌리기</button>
                    )}
                  </td>
                </tr>
              )
            })}
          </tbody>
        </table>
      )}
    </div>
  )
}

/** 이 시점 보기: the item's values at a Seoul time, read-only (GET /as-of). */
function AsOf({ item, columns, ctx }: { item: ItemDto; columns: ColumnDef[]; ctx: CellContext }) {
  const [at, setAt] = useState(() => toSeoulLocal(new Date()))
  const [shown, setShown] = useState<{ at: string; iso: string; item: ItemDto } | null>(null)
  const [error, setError] = useState<string | null>(null)
  const show = async () => {
    const iso = fromSeoulLocal(at)
    if (!iso) {
      setError('시점을 입력하세요.')
      return
    }
    setError(null)
    try {
      setShown({ at, iso, item: await api.get<ItemDto>(`/api/items/${item.id}/as-of?at=${encodeURIComponent(iso)}`) })
    } catch (e) {
      setShown(null)
      setError(errorText(e))
    }
  }
  const cols = columns.filter((c) => c.key !== ROW_NUM && c.kind !== 'link' && c.kind !== 'count')
  return (
    <div className="asof">
      <div className="tabbar">
        <label className="depth">
          시점
          <input type="datetime-local" className="inp" aria-label="시점" value={at} onChange={(e) => setAt(e.target.value)} />
        </label>
        <button type="button" className="btn sm" onClick={() => void show()}>이 시점 보기</button>
        {shown && <button type="button" className="btn ghost sm" onClick={() => setShown(null)}>닫기</button>}
      </div>
      {error && <ErrorNote>{error}</ErrorNote>}
      {shown && (
        <section className="asofvals" aria-label="이 시점의 값">
          <p className="meta">{shown.at.replace('T', ' ')} 기준 (읽기 전용)</p>
          <dl>
            {cols.map((c) => (
              <div key={c.key}>
                <dt>{c.label}</dt>
                <dd>{c.fieldType === 'RICH_TEXT' && docOf(fieldValue(shown.item, c.key))
                  // its chips name items and people as they were then
                  ? <RichBody doc={docOf(fieldValue(shown.item, c.key))} text={cellText(c, shown.item, ctx)} label={c.label} editable={false}
                    asOf={shown.iso} />
                  : cellText(c, shown.item, ctx) || '(빈 값)'}</dd>
              </div>
            ))}
          </dl>
        </section>
      )}
    </div>
  )
}

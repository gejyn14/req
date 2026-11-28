import { useEffect, useState } from 'react'
import { api } from '../api/http'
import type { ItemDto } from '../api/types'
import type { BizItem } from '../biz/BizContext'
import { cellText, type CellContext } from '../grid/cells'
import { tableColumns, type ColumnDef } from '../grid/columns'
import { listLink } from '../grid/listLink'
import type { Meta } from '../meta'
import { useChildList } from '../panels/useChildList'
import { platform } from '../platform'
import type { IoTable as IoTableText } from '../richtext/markdown'
import type { SocketLike } from '../sync/SyncSocket'
import { ErrorNote, Loading } from '../ui/State'

export interface IoViewProps {
  /** The 화면 whose IO 항목 show. */
  screenId: number
  /** The document's own item: the 화면 itself unless the view names another. */
  own: ItemDto
  socket: SocketLike | null
  projectId: number
  meta: Meta
  bizList: BizItem[]
  /** The rows as drawn, each time they change: what the document's markdown writes for this view. */
  onTable?: (screenId: number, table: IoTableText) => void
}

/**
 * A document's IO view as the 문서 tab draws it: the 화면's IO 항목, read-only, over the same live list 하위 항목 edits, so
 * a row changed anywhere redraws here; 목록에서 보기 opens the flat list of just these rows.
 */
export function IoView({ screenId, own, ...rest }: IoViewProps) {
  const [other, setOther] = useState<ItemDto | null>(null)
  const [gone, setGone] = useState(false)
  useEffect(() => {
    if (screenId === own.id) return
    let live = true
    api.get<ItemDto>(`/api/items/${screenId}`).then((it) => live && setOther(it), () => live && setGone(true))
    return () => {
      live = false
    }
  }, [screenId, own.id])
  const screen = screenId === own.id ? own : other
  if (gone) return <p className="meta">IO 항목을 볼 화면이 없습니다.</p>
  if (!screen) return <Loading>IO 항목을 불러오는 중…</Loading>
  return <Rows screen={screen} {...rest} />
}

function Rows({ screen, socket, projectId, meta, bizList, onTable }: Omit<IoViewProps, 'screenId' | 'own'> & { screen: ItemDto }) {
  const childType = meta.itemTypes.find((t) => t.parent === screen.type)
  if (!childType) return <p className="meta">IO 항목이 없는 항목입니다.</p>
  return <Live screen={screen} socket={socket} projectId={projectId} meta={meta} bizList={bizList} childType={childType} onTable={onTable} />
}

function Live({ screen, childType, socket, projectId, meta, bizList, onTable }: Omit<IoViewProps, 'screenId' | 'own'> & {
  screen: ItemDto; childType: Meta['itemTypes'][number]
}) {
  const { snap, columns, ctx } = useChildList({ socket, projectId, childType, parent: screen, meta, bizList })
  useEffect(() => {
    if (onTable && snap?.loaded && columns && ctx) onTable(screen.id, ioTableOf(snap.items, columns, ctx))
  }, [onTable, snap, columns, ctx, screen.id])
  const link = listLink(childType.code, { biz: [screen.bizId], parent: screen.id })
  const head = (
    <div className="rtiohead" contentEditable={false}>
      <span>{screen.code} {childType.label}{snap?.loaded ? ` ${snap.items.length.toLocaleString('ko-KR')}건` : ''}</span>
      <a href={link} onClick={(e) => {
        e.preventDefault() // the document stays open: the list opens beside it
        platform.openWindow(link)
      }}>목록에서 보기</a>
    </div>
  )
  if (!snap?.loaded || !columns || !ctx) return <>{head}<Loading>IO 항목을 불러오는 중…</Loading></>
  return (
    <>
      {head}
      {snap.error && <ErrorNote>{snap.error}</ErrorNote>}
      <IoTable label={childType.label} rows={snap.items} cols={tableColumns(columns)} ctx={ctx} />
    </>
  )
}

/** The rows as the IO view shows them, as text: what the document's markdown writes for the view. */
export function ioTableOf(rows: readonly ItemDto[], columns: ColumnDef[], ctx: CellContext): IoTableText {
  const cols = tableColumns(columns)
  return { columns: cols.map((c) => c.label), rows: rows.map((r) => cols.map((c) => cellText(c, r, ctx))) }
}

/** The rows as a plain table with the list's columns: what the IO view shows, and what 개발 명세 and exports print. */
export function IoTable({ label, rows, cols, ctx }: { label: string; rows: ItemDto[]; cols: ColumnDef[]; ctx: CellContext }) {
  return (
    <table className="tbl rtiotable" aria-label={label}>
      <thead>
        <tr>{cols.map((c) => <th key={c.key} scope="col">{c.label}</th>)}</tr>
      </thead>
      <tbody>
        {rows.length === 0 && (
          <tr><td colSpan={cols.length} className="meta">아직 IO 항목이 없습니다.</td></tr>
        )}
        {rows.map((r) => (
          <tr key={r.id}>
            {cols.map((c) => <td key={c.key} className={c.key === 'code' ? 'tcode' : undefined}>{cellText(c, r, ctx)}</td>)}
          </tr>
        ))}
      </tbody>
    </table>
  )
}

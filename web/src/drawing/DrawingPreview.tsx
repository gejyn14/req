import { useEffect, useMemo, useSyncExternalStore } from 'react'
import { useNavigate } from 'react-router'
import type * as Y from 'yjs'
import type { ItemDto } from '../api/types'
import type { BizItem } from '../biz/BizContext'
import type { Meta } from '../meta'
import { useChildList } from '../panels/useChildList'
import type { SocketLike } from '../sync/SyncSocket'
import { Drawing, drawingElements, shown } from './model'
import { Stage } from './Stage'

export interface DrawingPreviewProps {
  /** The Y.Doc the document's editor is bound to: the live one, or a version's. */
  doc: Y.Doc | null
  screen: ItemDto
  socket: SocketLike | null
  projectId: number
  meta: Meta
  bizList: BizItem[]
}

/**
 * The 화면's drawing inside its 화면설계서: read-only, scaled down to the page width, live as the drawing and the IO
 * 항목 change. A click opens the 그림 tab.
 */
export function DrawingPreview(props: DrawingPreviewProps) {
  const childType = props.meta.itemTypes.find((t) => t.parent === props.screen.type)
  if (!childType || !props.doc) return <p className="meta">화면 그림: 화면의 그림 탭에서 봅니다.</p>
  return <Live {...props} doc={props.doc} childType={childType} />
}

function Live({ doc, screen, socket, projectId, meta, bizList, childType }: DrawingPreviewProps & { doc: Y.Doc; childType: Meta['itemTypes'][number] }) {
  const navigate = useNavigate()
  const drawing = useMemo(() => new Drawing(doc), [doc])
  useEffect(() => () => drawing.destroy(), [drawing])
  const elements = useSyncExternalStore(drawing.subscribe, drawing.elements)
  const { snap } = useChildList({ socket, projectId, childType, parent: screen, meta, bizList })
  const views = useMemo(() => (snap ? shown(elements, snap.byId) : []), [elements, snap])
  return <Stage screen={screen} views={views} open={() => navigate(`/items/${screen.id}?tab=drawing`)} />
}

/**
 * The drawing as a 기준선 keeps it: the elements of its Y.Doc, the bound ones drawn with the IO 항목 rows as they were.
 * It neither changes nor opens anything.
 */
export function FrozenDrawing({ doc, screen, rows }: { doc: Y.Doc; screen: ItemDto; rows: ReadonlyMap<number, ItemDto> }) {
  const views = useMemo(() => shown(drawingElements(doc), rows), [doc, rows])
  return <Stage screen={screen} views={views} open={null} />
}

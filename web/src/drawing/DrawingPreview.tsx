import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { useNavigate } from 'react-router'
import type * as Y from 'yjs'
import type { ItemDto } from '../api/types'
import type { BizItem } from '../biz/BizContext'
import type { Meta } from '../meta'
import { useChildList } from '../panels/useChildList'
import type { SocketLike } from '../sync/SyncSocket'
import { Drawing, drawingElements, shown, type Shown } from './model'
import { Widget } from './Widget'
import './drawing.css'

const PAD = 16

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

/** The drawing scaled down to the width it has; `open` (the 그림 tab) on a click, or null for none. */
function Stage({ screen, views, open }: { screen: ItemDto; views: Shown[]; open: (() => void) | null }) {
  const stage = useRef<HTMLDivElement>(null)
  const [width, setWidth] = useState(0)
  useEffect(() => {
    const el = stage.current
    if (!el || typeof ResizeObserver === 'undefined') return
    const ro = new ResizeObserver(() => setWidth(el.clientWidth))
    ro.observe(el)
    return () => ro.disconnect()
  }, [])

  const left = Math.min(...views.map((v) => v.el.x))
  const top = Math.min(...views.map((v) => v.el.y))
  const w = Math.max(...views.map((v) => v.el.x + v.el.w)) - left + PAD * 2
  const h = Math.max(...views.map((v) => v.el.y + v.el.h)) - top + PAD * 2
  const scale = width > 0 && views.length ? Math.min(1, width / w) : 1

  return (
    <div className="drawpreview" contentEditable={false}>
      <div className="rtiohead">
        <span>{screen.code} 화면 그림{views.length ? ` · 요소 ${views.length}개` : ''}</span>
        {open && (
          <a href={`/items/${screen.id}?tab=drawing`} onClick={(e) => {
            e.preventDefault()
            open()
          }}>그림 탭에서 열기</a>
        )}
      </div>
      <div ref={stage} className="dwstage" title={open ? '누르면 그림 탭에서 엽니다' : undefined} onClick={open ?? undefined}
        style={{ height: views.length ? h * scale : undefined }}>
        {views.length === 0 ? <p className="meta">{open ? '아직 그린 것이 없습니다. 그림 탭에서 그립니다.' : '그린 것이 없습니다.'}</p> : (
          <div className="dwinner" style={{ width: w, height: h, transform: `scale(${scale})` }}>
            {views.map((v) => (
              <div key={v.el.id} className="dwat" style={{ left: v.el.x - left + PAD, top: v.el.y - top + PAD, width: v.el.w, height: v.el.h }}>
                <Widget {...v} />
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  )
}

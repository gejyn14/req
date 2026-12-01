import { useEffect, useMemo, useRef, useState } from 'react'
import type { ItemDto } from '../api/types'
import { shown, type Element, type Shown } from './model'
import { Widget } from './Widget'
import './drawing.css'

const PAD = 16

/**
 * The drawing as the 문서 tab last sent it with the readable copy (the 개발 명세): its elements, the bound ones drawn with
 * the IO 항목 rows the page has. Read-only.
 */
export function StoredDrawing({ elements, screen, rows }: {
  elements: readonly Element[]
  screen: ItemDto
  rows: ReadonlyMap<number, ItemDto>
}) {
  const views = useMemo(() => shown(elements, rows), [elements, rows])
  return <Stage screen={screen} views={views} />
}

/** The drawing scaled down to the width it has. */
export function Stage({ screen, views }: { screen: ItemDto; views: Shown[] }) {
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
      </div>
      <div ref={stage} className="dwstage"
        style={{ height: views.length ? h * scale : undefined }}>
        {views.length === 0 ? <p className="meta">그린 것이 없습니다.</p> : (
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

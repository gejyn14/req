import { useEffect, useMemo, useRef, useState } from 'react'
import type { ItemDto } from '../api/types'
import { shown, type Element, type Shown } from './model'
import { Widget } from './Widget'
import './drawing.css'

const PAD = 16

/**
 * The drawing as the 문서 tab last sent it with the readable copy (the 개발 명세): its elements, the bound ones drawn with
 * the IO 항목 rows the page has. Read-only; a click opens the 그림 tab.
 */
export function StoredDrawing({ elements, screen, rows, open }: {
  elements: readonly Element[]
  screen: ItemDto
  rows: ReadonlyMap<number, ItemDto>
  open: () => void
}) {
  const views = useMemo(() => shown(elements, rows), [elements, rows])
  return <Stage screen={screen} views={views} open={open} />
}

/** The drawing scaled down to the width it has; `open` (the 그림 tab) on a click, or null for none. */
export function Stage({ screen, views, open }: { screen: ItemDto; views: Shown[]; open: (() => void) | null }) {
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

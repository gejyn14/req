import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, type DragEvent, type KeyboardEvent } from 'react'
import * as Y from 'yjs'
import type { ItemDto, SessionUser } from '../api/types'
import { attachmentApi } from '../attachments/api'
import type { BizItem } from '../biz/BizContext'
import { Canvas, type BoxAt, type BoxFrame, type CanvasBox, type CanvasHandle, type CanvasHistory } from '../canvas/Canvas'
import type { XY } from '../canvas/geometry'
import type { Move } from '../canvas/history'
import { useMarkdownOut } from '../doc/docMarkdown'
import { DocProvider, docUrl, type DocSnapshot } from '../doc/DocProvider'
import { ioTableOf } from '../doc/IoView'
import { isImeKey, keymap, matches, type KeyAction } from '../keymap'
import type { Meta } from '../meta'
import type { MarkdownOut } from '../richtext/markdown'
import { InfoTab } from '../panels/InfoTab'
import { useChildList, type ChildList } from '../panels/useChildList'
import { useSync } from '../sync/SyncContext'
import type { SocketLike } from '../sync/SyncSocket'
import { ErrorNote, Loading } from '../ui/State'
import {
  aligned, BOUND_KINDS, Drawing, FREE_KINDS, isBound, KINDS, newElement, placedRows, shown, type Align, type BoundKind, type Draft,
  type Element, type FreeElement, type Kind, type Restack, type Shown,
} from './model'
import { Widget } from './Widget'
import './drawing.css'

/** Places and sizes snap to this; a nudge moves this far. */
const GRID = 10
const HUE = '#868e96'
const DRAG_TYPE = 'application/x-req-drawing'
/** What a free element's text is called in the side form. */
const TEXT_LABEL: Record<FreeElement['kind'], string> = { button: '버튼 이름', text: '글', box: '상자 이름', table: '표 열 (쉼표로 나눔)', image: '그림 설명' }

export interface DrawingTabProps {
  item: ItemDto
  me: SessionUser | null
  meta: Meta
  projectId: number
  bizList: BizItem[]
  /** The list socket; the app's own when left out. */
  socket?: SocketLike | null
}

/**
 * 그림: a drawing of the 화면 kept in its document's Y.Doc beside the 화면설계서 text, edited by several people at once.
 * Each input, 선택, 체크, 날짜 and 출력 is one of the 화면's IO 항목 rows and says only what the row says; placing one
 * makes the row through the list, and the side form edits the row through the list. Boxes, text, buttons, tables and
 * pictures stand alone. Others' selections and drags show with their names.
 */
export function DrawingTab(props: DrawingTabProps) {
  const appSocket = useSync()
  const socket = props.socket === undefined ? appSocket : props.socket
  const childType = props.meta.itemTypes.find((t) => t.parent === props.item.type)
  if (!childType) return <p className="meta">IO 항목이 없는 항목이라 그림을 그릴 수 없습니다.</p>
  return <WithRows {...props} socket={socket} childType={childType} />
}

function WithRows({ item, me, meta, projectId, bizList, socket, childType }: DrawingTabProps & { childType: Meta['itemTypes'][number] }) {
  const list = useChildList({ socket: socket ?? null, projectId, childType, parent: item, meta, bizList })
  // Asked for the readable copy, this tab writes the 화면설계서's IO view from the rows it already has.
  const { out, onTable } = useMarkdownOut(projectId, item.id)
  const { snap, columns, ctx } = list
  useEffect(() => {
    if (snap?.loaded && columns && ctx) onTable(item.id, ioTableOf(snap.items, columns, ctx))
  }, [onTable, snap, columns, ctx, item.id])
  const [round, setRound] = useState(0)
  const [notice, setNotice] = useState<string | null>(null)
  const denied = useCallback((reason: string) => {
    setNotice(`${reason} 저장된 그림으로 다시 열었습니다.`)
    setRound((r) => r + 1)
  }, [])
  return <Session key={`${item.id}:${round}`} item={item} me={me} list={list} notice={notice} out={out} onDenied={denied} />
}

interface Opened {
  provider: DocProvider
  drawing: Drawing
}

function Session({ item, me, list, notice, out, onDenied }: { item: ItemDto; me: SessionUser | null; list: ChildList; notice: string | null;
  out: () => MarkdownOut; onDenied: (reason: string) => void }) {
  const [opened, setOpened] = useState<Opened | null>(null)
  const denied = useRef(onDenied)
  denied.current = onDenied
  const outRef = useRef(out)
  outRef.current = out
  useEffect(() => {
    const doc = new Y.Doc()
    const provider = new DocProvider({ url: docUrl(item.id), doc, markdown: () => outRef.current(), onDenied: (r) => denied.current(r) })
    const drawing = new Drawing(doc)
    setOpened({ provider, drawing })
    const away = () => provider.leave()
    window.addEventListener('pagehide', away)
    return () => {
      window.removeEventListener('pagehide', away)
      drawing.destroy()
      provider.destroy()
      doc.destroy()
    }
  }, [item.id])
  if (!opened) return <p className="meta">그림을 여는 중…</p>
  return <Live {...opened} item={item} me={me} list={list} notice={notice} />
}

function statusText(s: DocSnapshot): string {
  switch (s.status) {
    case 'connecting':
      return '그림을 여는 중…'
    case 'syncing':
      return '다시 연결하는 중…'
    case 'offline':
      return s.canWrite ? '연결 끊김. 고친 내용은 다시 연결되면 보냅니다.' : '연결 끊김.'
    case 'gone':
      return '그림을 찾을 수 없습니다. 항목이 삭제되었을 수 있습니다.'
    case 'ended':
      return '로그인이 끝났습니다. 다시 로그인하세요.'
    case 'live':
      if (s.reconnected) return '다시 연결됨'
      if (!s.canWrite) return '읽기 전용'
      return s.unsaved > 0 ? '보내는 중…' : '저장됨'
  }
}

interface Who {
  name: string
  color: string
}

/** What this user tells the others through the document's awareness: what they have chosen and what they are dragging. */
interface Presence {
  sel: number[]
  drag: Record<string, [number, number]> | null
}

/** Others' choices and drags, by element id, from the awareness they send (checked: another client wrote it). */
function useOthers(provider: DocProvider): { people: Who[]; movers: Map<number, Who>; drags: Map<number, XY> } {
  const read = useCallback(() => {
    const people = new Map<string, Who>()
    const movers = new Map<number, Who>()
    const drags = new Map<number, XY>()
    provider.awareness.getStates().forEach((state, client) => {
      if (client === provider.doc.clientID) return
      const u = (state as { user?: { name?: unknown; color?: unknown; id?: unknown } }).user
      if (!u || typeof u.name !== 'string' || !u.name) return
      const who = { name: u.name, color: typeof u.color === 'string' ? u.color : HUE }
      people.set(String(u.id ?? u.name), who)
      const d = (state as { drawing?: { sel?: unknown; drag?: unknown } }).drawing
      if (Array.isArray(d?.sel)) for (const id of d.sel) if (typeof id === 'number') movers.set(id, who)
      if (d?.drag && typeof d.drag === 'object') {
        for (const [id, at] of Object.entries(d.drag as Record<string, unknown>)) {
          if (!Array.isArray(at) || typeof at[0] !== 'number' || typeof at[1] !== 'number') continue
          drags.set(Number(id), { x: at[0], y: at[1] })
          movers.set(Number(id), who)
        }
      }
    })
    return { people: [...people.values()], movers, drags }
  }, [provider])
  const [others, setOthers] = useState(read)
  useEffect(() => {
    const changed = () => setOthers(read())
    provider.awareness.on('change', changed)
    return () => provider.awareness.off('change', changed)
  }, [provider, read])
  return others
}

/** A widget waiting for its new row: drawn from the row the list shows until the server gives the row its id. */
interface Waiting {
  kind: BoundKind
  x: number
  y: number
  /** Its intent in the drawing (Drawing.intend), swapped for the widget once the row has its id. */
  intent: number
}

/** What Mod+C took, so Mod+V can put copies in this or another 화면's drawing. */
interface Copied {
  draft: Draft
  /** A bound element's row as it was: the copy gets a new row with these values. */
  values: Record<string, unknown> | null
}
let clipboard: { items: Copied[]; pasted: number } | null = null

const snap = (v: number) => Math.round(v / GRID) * GRID

/** The next free `<label> n` name among the rows. */
/**
 * A pasted widget's new row: the copied row's name and its plain field values, as batch addresses. People, item
 * references and rich text are left for the person to fill, since they point at things a copy should not share.
 */
function copied(row: ItemDto): Record<string, unknown> {
  const values: Record<string, unknown> = { name: row.name }
  for (const [k, v] of Object.entries(row.fields)) {
    if (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean') values[`fields.${k}`] = v
  }
  return values
}

function nextName(label: string, rows: readonly ItemDto[]): string {
  const re = new RegExp(`^${label} (\\d+)$`)
  let n = 0
  for (const r of rows) {
    const m = re.exec(r.name ?? '')
    if (m) n = Math.max(n, Number(m[1]))
  }
  return `${label} ${n + 1}`
}

/** A place near `at` that no element already starts at, so repeated clicks do not stack widgets on one spot. */
function freeSpot(at: XY, h: number, elements: readonly Element[]): XY {
  let { x, y } = { x: snap(at.x), y: snap(at.y) }
  for (let i = 0; i < 50 && elements.some((e) => e.x === x && e.y === y); i++) y += snap(h + GRID)
  return { x, y }
}

function Live({ provider, drawing, item, me, list, notice }: Opened & { item: ItemDto; me: SessionUser | null; list: ChildList;
  notice: string | null }) {
  const status = useSyncExternalStore(provider.subscribe, provider.getSnapshot)
  const elements = useSyncExternalStore(drawing.subscribe, drawing.elements)
  const { store, snap: rowsSnap } = list
  const rows = rowsSnap?.byId
  const { people, movers, drags } = useOthers(provider)
  const handle = useRef<CanvasHandle>(null)
  const [chosen, setChosen] = useState<number[]>([])
  const [waiting, setWaiting] = useState<ReadonlyMap<number, Waiting>>(new Map())
  const waitingRef = useRef(waiting)
  waitingRef.current = waiting
  const [, setStack] = useState(0)
  const started = status.status !== 'connecting'
  const editable = started && status.canWrite && status.status !== 'gone' && status.status !== 'ended'

  const presence = useRef<Presence>({ sel: [], drag: null })
  const announce = useCallback((p: Partial<Presence>) => {
    presence.current = { ...presence.current, ...p }
    provider.awareness.setLocalStateField('drawing', presence.current)
  }, [provider])
  useEffect(() => {
    provider.awareness.setLocalStateField('user', { name: me?.displayName ?? '', color: HUE })
  }, [provider, me])

  // A second widget of one row is never drawn, so nobody could take it off: a writer removes it as soon as it is seen.
  const live = status.status === 'live'
  useEffect(() => {
    if (live && editable) drawing.dedupe()
  }, [drawing, elements, live, editable])

  useEffect(() => {
    const bump = () => setStack((n) => n + 1)
    drawing.undo.on('stack-item-added', bump)
    drawing.undo.on('stack-item-popped', bump)
    return () => {
      drawing.undo.off('stack-item-added', bump)
      drawing.undo.off('stack-item-popped', bump)
    }
  }, [drawing])

  // A widget placed before its row had an id goes on the drawing once the server answers with it.
  useEffect(() => store?.onTempMapped((temp, real) => {
    const w = waitingRef.current.get(temp)
    if (!w) return
    setWaiting((m) => {
      const next = new Map(m)
      next.delete(temp)
      return next
    })
    if (real === null) return drawing.drop(w.intent)
    const id = drawing.fulfil(w.intent, newElement(w.kind, w, { item: real }))
    handle.current?.choose([id])
  }), [store, drawing])

  // A widget whose row was made after its tab closed (an intent left behind) gets its place back, once per opening.
  const settled = useRef(false)
  const rowsLoaded = !!rowsSnap?.loaded
  useEffect(() => {
    if (settled.current || !live || !editable || !rowsLoaded || !rowsSnap) return
    settled.current = true
    drawing.settle(rowsSnap.items, new Set([...waitingRef.current.values()].map((w) => w.intent)))
  }, [drawing, live, editable, rowsLoaded, rowsSnap])

  const center = (h: number): XY => {
    const c = handle.current?.center() ?? { x: 0, y: 0 }
    return freeSpot({ x: c.x - 120, y: c.y - h / 2 }, h, elements)
  }

  const placeKind = (kind: Kind, at?: XY) => {
    if (!editable) return
    const spec = KINDS[kind]
    const where = at ?? center(spec.h)
    if (!isBound(kind)) {
      const [id] = drawing.add([newElement(kind, where)])
      handle.current?.choose([id])
      return
    }
    if (!store || !rowsSnap) return
    const name = nextName(spec.label, rowsSnap.items)
    const intent = drawing.intend(kind as BoundKind, where, name)
    const op = store.applyBatch({ creates: [{ values: { name, 'fields.io': spec.io } }] })
    const temp = op ? store.tempIdsOf(op)[0] : undefined
    if (temp !== undefined) setWaiting((m) => new Map(m).set(temp, { kind, ...where, intent }))
    else drawing.drop(intent)
  }

  const placeRow = (row: ItemDto, at?: XY) => {
    if (!editable) return
    const kind: BoundKind = row.fields.io === '출력' ? 'output' : 'input'
    const [id] = drawing.add([newElement(kind, at ?? center(KINDS[kind].h), { item: row.id })])
    handle.current?.choose([id])
  }

  // ---- what the canvas draws

  const views = useMemo(() => {
    const out = rows ? shown(elements, rows) : elements.filter((e) => !('item' in e)).map((el) => ({ el, row: null }))
    if (rows) {
      let z = elements.length ? elements[elements.length - 1].z : 0
      for (const [temp, w] of waiting) {
        const row = rows.get(temp)
        if (row) out.push({ el: { ...newElement(w.kind, w, { item: temp }), id: temp, z: ++z } as Element, row })
      }
    }
    return out
  }, [elements, rows, waiting])

  const cache = useRef(new Map<number, CanvasBox<Shown>>())
  const boxes = useMemo(() => {
    const next = new Map<number, CanvasBox<Shown>>()
    const out = views.map((v) => {
      const at = drags.get(v.el.id)
      const mover = movers.get(v.el.id) ?? null
      const prev = cache.current.get(v.el.id)
      const box = prev && sameView(prev, v, at, mover) ? prev : {
        id: v.el.id, x: at?.x ?? v.el.x, y: at?.y ?? v.el.y, width: v.el.w, height: v.el.h, z: v.el.z, data: v, mover,
      }
      next.set(v.el.id, box)
      return box
    })
    cache.current = next
    return out
  }, [views, drags, movers])

  const renderBox = useCallback(({ data }: { data: Shown }) => <Widget {...data} />, [])
  const renderLine = useCallback(() => null, [])
  const history = useMemo<CanvasHistory>(() => ({ undo: () => drawing.undo.undo(), redo: () => drawing.undo.redo() }), [drawing])

  const onMoving = useCallback((at: BoxAt[], end: boolean) => {
    announce({ drag: end ? null : Object.fromEntries(at.filter((b) => b.itemId > 0).map((b) => [b.itemId, [b.x, b.y]])) })
  }, [announce])
  const onMoved = useCallback((moves: Move[]) => {
    drawing.setFrames(moves.filter((m) => m.id > 0).map((m) => ({ id: m.id, x: m.to.x, y: m.to.y })))
    const theirs = moves.filter((m) => m.id < 0)
    if (theirs.length) {
      setWaiting((w) => {
        const next = new Map(w)
        for (const m of theirs) {
          const was = next.get(m.id)
          if (was) next.set(m.id, { ...was, ...m.to })
        }
        return next
      })
    }
  }, [drawing])
  const onResized = useCallback((frames: BoxFrame[]) => {
    drawing.setFrames(frames.filter((f) => f.id > 0).map((f) => ({ id: f.id, x: f.x, y: f.y, w: f.width, h: f.height })))
  }, [drawing])
  const takeOff = useCallback((ids: readonly number[]) => {
    drawing.remove(ids.filter((id) => id > 0))
    setChosen([])
  }, [drawing])
  const onSelect = useCallback((ids: number[]) => {
    setChosen(ids)
    announce({ sel: ids.filter((id) => id > 0) })
  }, [announce])

  // ---- keys and tools on the chosen elements

  const chosenEls = chosen.map((id) => drawing.byId(id)).filter((e): e is Element => e !== undefined)

  const restack = (how: Restack) => drawing.restack(chosen, how)
  const align = (how: Align) => {
    if (chosenEls.length > 1) drawing.setFrames(aligned(chosenEls, how))
  }

  const copy = () => {
    if (!chosenEls.length) return
    clipboard = {
      pasted: 0,
      items: chosenEls.map((e) => {
        const { id: _id, z: _z, ...draft } = e
        const row = 'item' in e ? rows?.get(e.item) : null
        return { draft, values: row ? copied(row) : null }
      }),
    }
  }

  const paste = () => {
    if (!clipboard || !editable) return
    const shift = GRID * 2 * ++clipboard.pasted
    const moved = (d: Draft): Draft => ({ ...d, x: d.x + shift, y: d.y + shift })
    const free = clipboard.items.filter((c) => !('item' in c.draft))
    const bound = clipboard.items.filter((c) => 'item' in c.draft && c.values)
    const ids = drawing.add(free.map((c) => moved(c.draft)))
    if (bound.length && store) {
      const drafts = bound.map((c) => moved(c.draft))
      const intents = drafts.map((d, i) => drawing.intend(d.kind as BoundKind, d, String(bound[i].values!.name ?? '')))
      const op = store.applyBatch({ creates: bound.map((c) => ({ values: c.values! })) })
      const temps = op ? store.tempIdsOf(op) : []
      intents.slice(temps.length).forEach((i) => drawing.drop(i))
      setWaiting((m) => {
        const next = new Map(m)
        temps.forEach((t, i) => next.set(t, { kind: drafts[i].kind as BoundKind, x: drafts[i].x, y: drafts[i].y, intent: intents[i] }))
        return next
      })
    }
    handle.current?.choose(ids)
  }

  const KEYS: [KeyAction, () => void][] = [
    ['copy', copy], ['paste', paste],
    ['bringForward', () => restack('forward')], ['sendBackward', () => restack('backward')],
    ['bringToFront', () => restack('front')], ['sendToBack', () => restack('back')],
    ['alignLeft', () => align('left')], ['alignRight', () => align('right')], ['alignTop', () => align('top')], ['alignBottom', () => align('bottom')],
  ]
  const onKeyDown = (e: KeyboardEvent) => {
    if (!editable || isImeKey(e) || (e.target as HTMLElement).closest('input, textarea, select, [contenteditable="true"]')) return
    const hit = KEYS.find(([k]) => matches(e.nativeEvent, keymap[k]))
    if (!hit) return
    e.preventDefault()
    hit[1]()
  }

  // ---- drag from the palette

  const onDragOver = (e: DragEvent) => {
    if (editable && e.dataTransfer.types.includes(DRAG_TYPE)) e.preventDefault()
  }
  const onDrop = (e: DragEvent) => {
    const raw = e.dataTransfer.getData(DRAG_TYPE)
    if (!raw || !handle.current) return
    e.preventDefault()
    const p = handle.current.at(e.clientX, e.clientY)
    const at = { x: snap(p.x), y: snap(p.y) }
    const what = JSON.parse(raw) as { kind?: Kind; row?: number }
    if (what.kind && what.kind in KINDS) placeKind(what.kind, at)
    const row = what.row !== undefined ? rows?.get(what.row) : undefined
    if (row) placeRow(row, at)
  }

  const placed = placedRows(elements)
  const unplaced = (rowsSnap?.items ?? []).filter((r) => r.id > 0 && !placed.has(r.id))
  const one = chosenEls.length === 1 ? chosenEls[0] : null

  return (
    <div className="drawtab" onKeyDown={onKeyDown}>
      <div className="docbar">
        <span className="docstatus" role="status" aria-live="polite">{statusText(status)}</span>
        {people.length > 0 && (
          <span className="docpeople" aria-label="함께 보는 사람">
            {people.map((p) => <span key={p.name} className="docperson" style={{ borderColor: p.color }}>{p.name}</span>)}
          </span>
        )}
        <div className="grow" />
        {editable && (
          <div className="drawtools" role="toolbar" aria-label="그림 도구">
            <button type="button" className="btn ghost sm" disabled={!drawing.undo.canUndo()} onClick={() => drawing.undo.undo()}>되돌리기</button>
            <button type="button" className="btn ghost sm" disabled={!drawing.undo.canRedo()} onClick={() => drawing.undo.redo()}>다시 하기</button>
            <span className="rtsep" />
            {([['left', '왼쪽'], ['center', '가운데'], ['right', '오른쪽'], ['top', '위'], ['middle', '중간'], ['bottom', '아래']] as [Align, string][]).map(([a, t]) => (
              <button key={a} type="button" className="btn ghost sm" disabled={chosenEls.length < 2} onClick={() => align(a)}>{`${t} 맞춤`}</button>
            ))}
            <span className="rtsep" />
            {([['front', '맨 앞으로'], ['forward', '앞으로'], ['backward', '뒤로'], ['back', '맨 뒤로']] as [Restack, string][]).map(([h, t]) => (
              <button key={h} type="button" className="btn ghost sm" disabled={!chosenEls.length} onClick={() => restack(h)}>{t}</button>
            ))}
          </div>
        )}
        <button type="button" className="btn ghost sm" onClick={() => handle.current?.fit()}>전체 보기</button>
      </div>
      {notice && <p className="meta" role="status">{notice}</p>}
      {rowsSnap?.notice && <ErrorNote>{rowsSnap.notice.message}</ErrorNote>}
      {status.status === 'gone' ? null : (
        <div className="drawbody">
          {editable && <Palette unplaced={unplaced} onKind={(k) => placeKind(k)} onRow={(r) => placeRow(r)} />}
          <div className="drawcanvas" onDragOver={onDragOver} onDrop={onDrop}>
            {started && rowsSnap ? (
              <Canvas<Shown, null> label="화면 그림" boxes={boxes} lines={[]} renderBox={renderBox} renderLine={renderLine} editable={editable}
                resizable grid={GRID} stacked settled history={history} handleRef={handle} onMoving={onMoving} onMoved={onMoved}
                onResized={onResized} onRemove={takeOff} onSelect={onSelect} />
            ) : <p className="meta">그림을 여는 중…</p>}
            {started && rowsSnap && boxes.length === 0 && <p className="meta draw-empty">왼쪽에서 요소를 눌러 넣거나 끌어다 놓으세요.</p>}
          </div>
          <aside className="drawside" aria-label="고른 요소">
            {one ? (
              <SideForm el={one} editable={editable} list={list} me={me} itemId={item.id} drawing={drawing} onTakeOff={() => takeOff([one.id])} />
            ) : (
              <p className="meta">{chosenEls.length > 1 ? `${chosenEls.length}개를 골랐습니다. 위의 맞춤으로 줄을 맞춥니다.` : '요소를 고르면 여기서 고칩니다.'}</p>
            )}
            {chosenEls.length > 1 && editable && (
              <button type="button" className="btn sm" onClick={() => takeOff(chosen)}>그림에서 빼기</button>
            )}
          </aside>
        </div>
      )}
    </div>
  )
}

function sameView(prev: CanvasBox<Shown>, v: Shown, at: XY | undefined, mover: Who | null): boolean {
  const a = prev.data.el
  const b = v.el
  return prev.data.row === v.row && (prev.mover ?? null) === mover && prev.x === (at?.x ?? b.x) && prev.y === (at?.y ?? b.y)
    && a.w === b.w && a.h === b.h && a.z === b.z && a.kind === b.kind
    && ('item' in a ? 'item' in b && a.item === b.item : !('item' in b) && a.text === b.text && a.picture === b.picture)
}

function Palette({ unplaced, onKind, onRow }: { unplaced: ItemDto[]; onKind: (k: Kind) => void; onRow: (r: ItemDto) => void }) {
  const drag = (what: object) => (e: DragEvent) => {
    e.dataTransfer.setData(DRAG_TYPE, JSON.stringify(what))
    e.dataTransfer.effectAllowed = 'copy'
  }
  const kindButton = (k: Kind) => (
    <button key={k} type="button" className={`drawkind dk-${k}`} draggable onDragStart={drag({ kind: k })} onClick={() => onKind(k)}
      title={isBound(k) ? `${KINDS[k].label}: IO 항목을 하나 만듭니다. 누르면 가운데에, 끌면 놓은 자리에 들어갑니다.` : '누르면 가운데에, 끌면 놓은 자리에 들어갑니다.'}>
      {KINDS[k].label}
    </button>
  )
  return (
    <aside className="drawpalette" aria-label="그림 요소">
      <h4>IO 항목이 되는 것</h4>
      <div className="drawkinds">{BOUND_KINDS.map(kindButton)}</div>
      <h4>그림만</h4>
      <div className="drawkinds">{FREE_KINDS.map(kindButton)}</div>
      <h4>그림에 없는 IO 항목</h4>
      {unplaced.length === 0 ? <p className="meta">모두 그림에 있습니다.</p> : (
        <ul className="drawrows">
          {unplaced.map((r) => (
            <li key={r.id}>
              <button type="button" draggable onDragStart={drag({ row: r.id })} onClick={() => onRow(r)} title="누르거나 끌어서 그림에 놓습니다">
                <span className="tcode">{r.code}</span> {r.name}
              </button>
            </li>
          ))}
        </ul>
      )}
    </aside>
  )
}

function SideForm({ el, editable, list, me, itemId, drawing, onTakeOff }: { el: Element; editable: boolean; list: ChildList; me: SessionUser | null;
  itemId: number; drawing: Drawing; onTakeOff: () => void }) {
  return (
    <>
      <h4>{KINDS[el.kind].label}</h4>
      {'item' in el ? <RowForm item={el.item} list={list} me={me} /> : <FreeForm el={el} editable={editable} itemId={itemId} drawing={drawing} />}
      {editable && (
        <button type="button" className="btn sm" onClick={onTakeOff} title="IO 항목은 목록에 남습니다">그림에서 빼기</button>
      )}
    </>
  )
}

/** The row behind a bound widget, edited as 정보 edits it: through the list, with its rights, history and 영향확인. */
function RowForm({ item, list, me }: { item: number; list: ChildList; me: SessionUser | null }) {
  const { store, snap, columns, ctx } = list
  const row = snap?.byId.get(item)
  if (!store || !snap || !columns || !ctx || !row) return <Loading />
  if (row.id < 0) return <p className="meta">IO 항목을 만드는 중…</p>
  return <InfoTab item={row} columns={columns} ctx={ctx} pending={snap.pending} rejected={snap.rejected} me={me}
    onEdit={(edit) => store.applyBatch({ edits: [edit] })} />
}

function FreeForm({ el, editable, itemId, drawing }: { el: FreeElement; editable: boolean; itemId: number; drawing: Drawing }) {
  const [draft, setDraft] = useState(el.text)
  const [note, setNote] = useState<string | null>(null)
  const typing = useRef(false)
  useEffect(() => {
    if (!typing.current) setDraft(el.text)
  }, [el.text])
  const commit = () => {
    typing.current = false
    if (draft !== el.text) drawing.setText(el.id, draft)
  }
  const label = TEXT_LABEL[el.kind]
  return (
    <form className="infoform" onSubmit={(e) => e.preventDefault()}>
      <div className="ifield">
        <label>
          <span className="ilabel">{label}</span>
          <input className="inp" aria-label={label} value={draft} readOnly={!editable}
            onChange={(e) => {
              typing.current = true
              setDraft(e.target.value)
            }}
            onBlur={commit}
            onKeyDown={(e) => {
              if (isImeKey(e) || e.key !== 'Enter') return
              e.preventDefault()
              commit()
            }} />
        </label>
      </div>
      {el.kind === 'image' && editable && (
        <div className="ifield">
          <label>
            <span className="ilabel">그림 파일</span>
            <input type="file" accept="image/*" aria-label="그림 파일" onChange={(e) => {
              const file = e.target.files?.[0]
              e.target.value = ''
              if (!file) return
              setNote('올리는 중…')
              attachmentApi.toItem(itemId, file).then((a) => {
                drawing.setPicture(el.id, a.id)
                setNote(null)
              }, (err: unknown) => setNote(err instanceof Error ? err.message : '그림을 올리지 못했습니다. 잠시 뒤 다시 해 보세요.'))
            }} />
          </label>
          {note && <span className="meta" role="status">{note}</span>}
        </div>
      )}
    </form>
  )
}

import {
  applyNodeChanges, Controls, getViewportForBounds, Handle, MiniMap, NodeResizer, Position, ReactFlow, ReactFlowProvider, useInternalNode,
  useReactFlow, type Edge, type EdgeChange, type EdgeProps, type InternalNode, type Node, type NodeChange, type NodeProps,
  type OnSelectionChangeParams,
} from '@xyflow/react'
import '@xyflow/react/dist/style.css'
import {
  createContext, useCallback, useContext, useEffect, useImperativeHandle, useMemo, useRef, useState, type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent, type ReactNode, type Ref,
} from 'react'
import { isImeKey, keymap, matches } from '../keymap'
import { bounds, linkEnds, type LinkEnds, type Rect, type XY } from './geometry'
import { MoveHistory, type Move } from './history'
import './canvas.css'

/** One box: the item it shows (`id`), where it sits, and what the page draws in it. */
export interface CanvasBox<D> {
  id: number
  x: number
  y: number
  /** A size of its own (a widget); without one the box sizes itself to what it shows. */
  width?: number
  height?: number
  /** Higher draws over lower. */
  z?: number
  data: D
  /** Someone else is dragging it, or has it chosen: drawn in their color, with their name. */
  mover?: { name: string; color: string } | null
}

/** A line between two boxes. */
export interface CanvasLine<L> {
  id: string
  from: number
  to: number
  data: L
  /** What a screen reader says for it. */
  label?: string
  /** This user may change it: with {@link CanvasProps.onLineOpen} it can be chosen. */
  changeable?: boolean
}

export interface BoxRenderProps<D> {
  data: D
  selected: boolean
}

export interface LineRenderProps<L> {
  data: L
  ends: LinkEnds
  selected: boolean
}

/** A box at a place, as the canvas reports a drag in progress. */
export interface BoxAt {
  itemId: number
  x: number
  y: number
}

/** A box resized by its handles, where it is and how big now. */
export interface BoxFrame {
  id: number
  x: number
  y: number
  width: number
  height: number
}

/** The page's own undo, when more than moves can be taken back: [undo] and [redo] go to it. */
export interface CanvasHistory {
  undo(): void
  redo(): void
}

export interface CanvasHandle {
  /** Moves boxes as one step [undo] takes back (자동 정렬); reported through onMoved like a drag. */
  move(moves: readonly Move[]): void
  undo(): void
  redo(): void
  fit(): void
  /** Brings the box into view and chooses it. */
  focus(id: number): void
  /** Chooses these boxes, and no others, where they are. */
  choose(ids: readonly number[]): void
  /** The middle of what is in view, in canvas units: where a new box goes. */
  center(): XY
  /** Each drawn box's size. */
  sizes(): Map<number, { width: number; height: number }>
  /** A point of the screen (a drop) in canvas units. */
  at(clientX: number, clientY: number): XY
}

export interface CanvasProps<D, L> {
  /** The canvas's accessible name. */
  label: string
  boxes: readonly CanvasBox<D>[]
  lines: readonly CanvasLine<L>[]
  renderBox: (p: BoxRenderProps<D>) => ReactNode
  renderLine: (p: LineRenderProps<L>) => ReactNode
  /** Boxes can be dragged, nudged and taken off. */
  editable: boolean
  /** A box can be dragged onto another from its connector to join them. */
  connectable?: boolean
  /** A chosen box sized by `width`/`height` shows handles to resize it; {@link onResized} reports the new size. */
  resizable?: boolean
  /** Places and sizes snap to this many points. */
  grid?: number
  /** Boxes keep their `z` order when chosen, instead of coming to the front. */
  stacked?: boolean
  /** Takes over [undo] and [redo]; the canvas then keeps no history of its own. */
  history?: CanvasHistory
  /** The box to show and choose once the boxes are drawn; otherwise every box is fitted in view. */
  initialFocus?: number | null
  /**
   * The boxes are all there from the first render. Empty then, the view is left as it is, so the first box put in later
   * stays where it was put instead of the view jumping to it.
   */
  settled?: boolean
  /** A drag or nudge in progress, at most every 50 ms, and once more when it ends (`end`). */
  onMoving?: (boxes: BoxAt[], end: boolean) => void
  /** Boxes moved and let go: a drag, a nudge, [undo], [redo] or {@link CanvasHandle.move}. */
  onMoved: (moves: Move[]) => void
  onResized?: (frames: BoxFrame[]) => void
  onConnect?: (from: number, to: number) => void
  /** [removeBoxes] on the chosen boxes. */
  onRemove?: (ids: number[]) => void
  /** [openLine] or a double click on a chosen line; only a changeable line can be chosen. */
  onLineOpen?: (id: string) => void
  /** [removeLine] on the chosen line. */
  onLineRemove?: (id: string) => void
  onSelect?: (ids: number[]) => void
  /** A double click on a box. */
  onOpen?: (id: number) => void
  onHistory?: (h: { canUndo: boolean; canRedo: boolean }) => void
  /** Once, when the first boxes are in view. */
  onDrawn?: () => void
  handleRef?: Ref<CanvasHandle>
}

type BoxNode = Node<{ box: CanvasBox<unknown> }, 'box'>
type LineEdge = Edge<{ line: CanvasLine<unknown> }, 'line'>

interface Renderers {
  renderBox: (p: BoxRenderProps<unknown>) => ReactNode
  renderLine: (p: LineRenderProps<unknown>) => ReactNode
  connectable: boolean
  resizable: boolean
  hold: (id: string, on: boolean) => void
  resized: (frame: BoxFrame) => void
}

const RenderContext = createContext<Renderers | null>(null)

const NUDGE = 10
const NUDGE_FINE = 1
/** Arrow presses closer together than this are one move. */
const NUDGE_SETTLE_MS = 400
const MOVING_EVERY_MS = 50
/** Past this many boxes only those in view are drawn. */
const MANY_BOXES = 150
const MIN_ZOOM = 0.05
const MIN_SIDE = 8
/** The size taken for a box not drawn yet. */
const GUESS = { width: 240, height: 160 }

const LABELS = {
  'node.a11yDescription.default': '상자를 고르려면 Enter나 Space를 누르세요. 화살표 키로 옮깁니다.',
  'node.a11yDescription.keyboardDisabled': '상자를 고르려면 Enter나 Space를 누르세요.',
  'edge.a11yDescription.default': '연결선을 고치려면 Enter를 누르세요.',
  'controls.ariaLabel': '보기 조절',
  'controls.zoomIn.ariaLabel': '확대',
  'controls.zoomOut.ariaLabel': '축소',
  'controls.fitView.ariaLabel': '전체 보기',
  'controls.interactive.ariaLabel': '잠금',
  'minimap.ariaLabel': '미니맵',
  'handle.ariaLabel': '연결점',
}

const NODE_TYPES = { box: BoxView }
const EDGE_TYPES = { line: LineView }

function rectOf(n: InternalNode | undefined): Rect | null {
  if (!n?.measured.width || !n.measured.height) return null
  const p = n.internals.positionAbsolute
  return { x: p.x, y: p.y, width: n.measured.width, height: n.measured.height }
}

function BoxView({ id, data, selected }: NodeProps<BoxNode>) {
  const r = useContext(RenderContext)!
  const { box } = data
  return (
    <div className={`cbox${selected ? ' sel' : ''}${box.mover ? ' moving' : ''}`}
      style={box.mover ? ({ '--mover': box.mover.color } as CSSProperties) : undefined}>
      {box.mover && <span className="cbox-mover">{box.mover.name}</span>}
      {r.resizable && box.width !== undefined && (
        <NodeResizer isVisible={selected} minWidth={MIN_SIDE} minHeight={MIN_SIDE} lineClassName="cbox-rline" handleClassName="cbox-rhandle"
          onResizeStart={() => r.hold(id, true)}
          onResizeEnd={(_, p) => {
            r.hold(id, false)
            r.resized({ id: box.id, x: p.x, y: p.y, width: p.width, height: p.height })
          }} />
      )}
      {r.renderBox({ data: box.data, selected })}
      <Handle type="source" position={Position.Right} id="out" className="cbox-out" isConnectable={r.connectable} title="끌어서 다른 상자에 놓으면 연결합니다" />
      <Handle type="target" position={Position.Left} id="in" className="cbox-in" isConnectable={r.connectable} isConnectableStart={false} />
    </div>
  )
}

function LineView({ source, target, data, selected }: EdgeProps<LineEdge>) {
  const r = useContext(RenderContext)!
  const a = rectOf(useInternalNode(source))
  const b = rectOf(useInternalNode(target))
  if (!a || !b || !data) return null
  return <>{r.renderLine({ data: data.line.data, ends: linkEnds(a, b), selected: !!selected })}</>
}

/** The nodes for the boxes, each node kept as it was when its box is (so only changed boxes draw again). */
function syncNodes(prev: BoxNode[], boxes: readonly CanvasBox<unknown>[], held: ReadonlySet<string>, editable: boolean): BoxNode[] {
  const old = new Map(prev.map((n) => [n.id, n]))
  let same = prev.length === boxes.length
  const next = boxes.map((b, i): BoxNode => {
    const id = String(b.id)
    const p = old.get(id)
    if (p && p.data.box === b && p.draggable === editable
      && (held.has(id) || (p.position.x === b.x && p.position.y === b.y && p.width === b.width && p.height === b.height))) {
      if (prev[i] !== p) same = false
      return p
    }
    same = false
    const hold = p && held.has(id)
    const position = hold ? p.position : { x: b.x, y: b.y }
    const size = hold ? { width: p.width, height: p.height } : { width: b.width, height: b.height }
    return { ...p, id, type: 'box', position, ...size, zIndex: b.z, data: { box: b }, draggable: editable }
  })
  return same ? prev : next
}

/**
 * The drawing surface ERDs and screen drawings share, knowing nothing of what the boxes show: choosing (click, Shift+drag
 * a frame, Ctrl or ⌘ + click to add), dragging, [nudge] and [nudgeFine], [undo] and [redo] of this user's moves, zoom, fit
 * ([fitView]), a minimap, and joining two boxes by dragging one's connector onto the other. Where boxes sit comes from
 * the page (its Board); the canvas holds a box only while this user moves it, and reports every move through onMoved.
 */
export function Canvas<D, L>(props: CanvasProps<D, L>) {
  return (
    <ReactFlowProvider>
      <CanvasInner {...(props as unknown as CanvasProps<unknown, unknown>)} />
    </ReactFlowProvider>
  )
}

function CanvasInner(props: CanvasProps<unknown, unknown>) {
  const {
    boxes, lines, editable, connectable = false, resizable = false, grid, stacked = false, label, renderBox, renderLine, initialFocus, settled = false, handleRef,
  } = props
  const rf = useReactFlow<BoxNode, LineEdge>()
  const wrap = useRef<HTMLDivElement>(null)
  const latest = useRef(props)
  latest.current = props
  const [nodes, setNodes] = useState<BoxNode[]>([])
  const nodesRef = useRef(nodes)
  nodesRef.current = nodes
  /** Boxes this user is moving: their place here wins over what the page says until the move is let go. */
  const held = useRef(new Set<string>())
  const [history] = useState(() => new MoveHistory())
  const [connecting, setConnecting] = useState(false)
  const [chosenLine, setChosenLine] = useState<string | null>(null)
  const lineActions = !!props.onLineOpen

  useEffect(() => {
    setNodes((prev) => syncNodes(prev, boxes, held.current, editable))
  }, [boxes, editable])

  const edges = useMemo<LineEdge[]>(
    () => lines.map((l) => {
      const choosable = lineActions && !!l.changeable
      return {
        id: l.id, source: String(l.from), target: String(l.to), type: 'line', data: { line: l }, selectable: choosable, focusable: choosable,
        selected: choosable && l.id === chosenLine, ariaLabel: l.label, ariaRole: choosable ? 'button' : 'img',
      }
    }),
    [lines, lineActions, chosenLine],
  )
  const onEdgesChange = useCallback((changes: EdgeChange<LineEdge>[]) => {
    for (const c of changes) if (c.type === 'select') setChosenLine((cur) => (c.selected ? c.id : cur === c.id ? null : cur))
  }, [])
  /** The line a key acts on: the focused one, else the chosen one, if this user may change it. */
  const lineFor = useCallback((target: EventTarget): string | null => {
    const focused = (target as Element).closest?.('.react-flow__edge')?.getAttribute('data-id') ?? chosenLine
    return latest.current.lines.some((l) => l.id === focused && l.changeable) ? focused : null
  }, [chosenLine])

  const hold = useCallback((id: string, on: boolean) => {
    if (on) held.current.add(id)
    else held.current.delete(id)
  }, [])
  const resized = useCallback((f: BoxFrame) => latest.current.onResized?.([f]), [])
  const renderers = useMemo<Renderers>(
    () => ({ renderBox, renderLine, connectable, resizable: resizable && editable, hold, resized }),
    [renderBox, renderLine, connectable, resizable, editable, hold, resized],
  )

  const reportHistory = useCallback(() => latest.current.onHistory?.({ canUndo: history.canUndo, canRedo: history.canRedo }), [history])

  const place = useCallback((at: ReadonlyMap<string, XY>) => {
    setNodes((ns) => ns.map((n) => (at.has(n.id) ? { ...n, position: at.get(n.id)! } : n)))
  }, [])

  /** Shows the moves, records them unless they replay history, and reports them. */
  const commit = useCallback((moves: readonly Move[], record: boolean) => {
    if (moves.length === 0) return
    place(new Map(moves.map((m) => [String(m.id), m.to])))
    if (record && !latest.current.history) history.record(moves)
    latest.current.onMoved([...moves])
    reportHistory()
  }, [history, place, reportHistory])

  // ---- drag

  const dragFrom = useRef(new Map<string, XY>())
  const lastMoving = useRef(0)
  const moving = useCallback((ns: readonly Node[], end: boolean) => {
    const now = Date.now()
    if (!end && now - lastMoving.current < MOVING_EVERY_MS) return
    lastMoving.current = now
    latest.current.onMoving?.(ns.map((n) => ({ itemId: Number(n.id), x: n.position.x, y: n.position.y })), end)
  }, [])

  const onNodeDragStart = useCallback((_: unknown, __: Node, ns: Node[]) => {
    for (const n of ns) {
      held.current.add(n.id)
      dragFrom.current.set(n.id, { ...n.position })
    }
  }, [])
  const onNodeDrag = useCallback((_: unknown, __: Node, ns: Node[]) => moving(ns, false), [moving])
  const onNodeDragStop = useCallback((_: unknown, __: Node, ns: Node[]) => {
    const moves: Move[] = []
    for (const n of ns) {
      const from = dragFrom.current.get(n.id)
      dragFrom.current.delete(n.id)
      held.current.delete(n.id)
      if (from && (from.x !== n.position.x || from.y !== n.position.y)) moves.push({ id: Number(n.id), from, to: { ...n.position } })
    }
    if (moves.length) moving(ns, true)
    commit(moves, true)
  }, [commit, moving])

  // ---- keyboard

  const nudgeFrom = useRef<Map<string, XY> | null>(null)
  const nudgeTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const settleNudge = useCallback(() => {
    nudgeTimer.current = null
    const from = nudgeFrom.current
    nudgeFrom.current = null
    if (!from) return
    const now = new Map(nodesRef.current.map((n) => [n.id, n]))
    const moves: Move[] = []
    for (const [id, f] of from) {
      held.current.delete(id)
      const n = now.get(id)
      if (n && (n.position.x !== f.x || n.position.y !== f.y)) moves.push({ id: Number(id), from: f, to: { ...n.position } })
    }
    if (moves.length) latest.current.onMoving?.(moves.map((m) => ({ itemId: m.id, ...m.to })), true)
    commit(moves, true)
  }, [commit])
  useEffect(() => () => {
    if (nudgeTimer.current) clearTimeout(nudgeTimer.current)
  }, [])

  const nudge = useCallback((dx: number, dy: number) => {
    const chosen = nodesRef.current.filter((n) => n.selected)
    if (chosen.length === 0) return
    nudgeFrom.current ??= new Map()
    const to = new Map<string, XY>()
    for (const n of chosen) {
      if (!nudgeFrom.current.has(n.id)) nudgeFrom.current.set(n.id, { ...n.position })
      held.current.add(n.id)
      to.set(n.id, { x: n.position.x + dx, y: n.position.y + dy })
    }
    place(to)
    latest.current.onMoving?.([...to].map(([id, p]) => ({ itemId: Number(id), ...p })), false)
    if (nudgeTimer.current) clearTimeout(nudgeTimer.current)
    nudgeTimer.current = setTimeout(settleNudge, NUDGE_SETTLE_MS)
  }, [place, settleNudge])

  const undo = useCallback(() => {
    if (nudgeTimer.current) {
      clearTimeout(nudgeTimer.current)
      settleNudge()
    }
    const own = latest.current.history
    if (own) return own.undo()
    const m = history.undo()
    if (m) commit(m, false)
  }, [commit, history, settleNudge])
  const redo = useCallback(() => {
    const own = latest.current.history
    if (own) return own.redo()
    const m = history.redo()
    if (m) commit(m, false)
  }, [commit, history])

  const onKeyDown = useCallback((e: ReactKeyboardEvent) => {
    if (isImeKey(e) || (e.target as HTMLElement).closest('input, textarea, select, button')) return
    const k = e.nativeEvent
    const arrow = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[e.key]
    const line = lineActions ? lineFor(e.target) : null
    if (line !== null && matches(k, keymap.openLine)) {
      latest.current.onLineOpen?.(line)
    } else if (line !== null && matches(k, keymap.removeLine)) {
      latest.current.onLineRemove?.(line)
    } else if (editable && arrow && (matches(k, keymap.nudge) || matches(k, keymap.nudgeFine))) {
      const step = matches(k, keymap.nudgeFine) ? NUDGE_FINE : NUDGE
      nudge(arrow[0] * step, arrow[1] * step)
    } else if (editable && matches(k, keymap.undo)) {
      undo()
    } else if (editable && matches(k, keymap.redo)) {
      redo()
    } else if (matches(k, keymap.selectAll)) {
      setNodes((ns) => ns.map((n) => (n.selected ? n : { ...n, selected: true })))
    } else if (matches(k, keymap.fitView)) {
      void rf.fitView({ duration: 200 })
    } else if (editable && matches(k, keymap.removeBoxes)) {
      const ids = nodesRef.current.filter((n) => n.selected).map((n) => Number(n.id))
      if (ids.length) latest.current.onRemove?.(ids)
    } else {
      return
    }
    e.preventDefault()
    e.stopPropagation()
  }, [editable, lineActions, lineFor, nudge, redo, rf, undo])

  // ---- view

  // Fitted once from the stored places, not after every box is measured: past MANY_BOXES only boxes in view ever are.
  const fitted = useRef(false)
  /** A box focus() was asked for before that first fit, which centers it instead of initialFocus. */
  const asked = useRef<number | null>(null)
  useEffect(() => {
    if (fitted.current) return
    if (settled && boxes.length === 0) {
      fitted.current = true
      return
    }
    if (nodes.length === 0 || !rf.viewportInitialized) return
    fitted.current = true
    const size = (n: BoxNode) => ({ width: n.width ?? n.measured?.width ?? GUESS.width, height: n.height ?? n.measured?.height ?? GUESS.height })
    const want = asked.current ?? initialFocus
    const at = want != null ? nodes.find((n) => n.id === String(want)) : undefined
    if (at) {
      setNodes((ns) => ns.map((n) => (n.selected === (n === at) ? n : { ...n, selected: n === at })))
      const s = size(at)
      void rf.setCenter(at.position.x + s.width / 2, at.position.y + s.height / 2, { zoom: 1 })
    } else {
      const box = bounds(nodes.map((n) => ({ ...n.position, ...size(n) })))!
      const r = wrap.current?.getBoundingClientRect()
      void rf.setViewport(getViewportForBounds(box, r?.width ?? 0, r?.height ?? 0, MIN_ZOOM, 1, 0.1))
    }
    latest.current.onDrawn?.()
  }, [initialFocus, nodes, rf, settled, boxes])

  useImperativeHandle(handleRef, (): CanvasHandle => ({
    move: (moves) => commit(moves, true),
    undo,
    redo,
    fit: () => void rf.fitView({ duration: 200, maxZoom: 1 }),
    focus: (id) => {
      if (!fitted.current) {
        asked.current = id
        return
      }
      const key = String(id)
      setNodes((ns) => ns.map((n) => (n.selected === (n.id === key) ? n : { ...n, selected: n.id === key })))
      void rf.fitView({ nodes: [{ id: key }], duration: 200, maxZoom: 1 })
    },
    choose: (ids) => {
      const keys = new Set(ids.map(String))
      setNodes((ns) => ns.map((n) => (n.selected === keys.has(n.id) ? n : { ...n, selected: keys.has(n.id) })))
    },
    center: () => {
      const r = wrap.current?.getBoundingClientRect()
      if (!r) return { x: 0, y: 0 }
      return rf.screenToFlowPosition({ x: r.left + r.width / 2, y: r.top + r.height / 2 })
    },
    sizes: () => {
      const out = new Map<number, { width: number; height: number }>()
      for (const n of rf.getNodes()) if (n.measured?.width && n.measured.height) out.set(Number(n.id), { width: n.measured.width, height: n.measured.height })
      return out
    },
    at: (clientX, clientY) => rf.screenToFlowPosition({ x: clientX, y: clientY }),
  }), [commit, redo, rf, undo])

  const onNodesChange = useCallback((changes: NodeChange<BoxNode>[]) => setNodes((ns) => applyNodeChanges(changes, ns)), [])
  const onSelectionChange = useCallback(({ nodes: chosen }: OnSelectionChangeParams) => {
    latest.current.onSelect?.(chosen.map((n) => Number(n.id)))
  }, [])

  return (
    <div ref={wrap} className={`ccanvas${connecting ? ' connecting' : ''}`} role="region" aria-label={label} tabIndex={0} onKeyDown={onKeyDown}>
      <RenderContext.Provider value={renderers}>
        <ReactFlow<BoxNode, LineEdge>
          nodes={nodes}
          edges={edges}
          nodeTypes={NODE_TYPES}
          edgeTypes={EDGE_TYPES}
          onNodesChange={onNodesChange}
          onEdgesChange={onEdgesChange}
          onEdgeDoubleClick={(_, edge) => {
            if (edge.selectable) latest.current.onLineOpen?.(edge.id)
          }}
          onNodeDragStart={onNodeDragStart}
          onNodeDrag={onNodeDrag}
          onNodeDragStop={onNodeDragStop}
          onSelectionChange={onSelectionChange}
          onNodeDoubleClick={(_, n) => latest.current.onOpen?.(Number(n.id))}
          onConnectStart={() => setConnecting(true)}
          onConnectEnd={() => setConnecting(false)}
          onConnect={(c) => {
            if (c.source !== c.target) latest.current.onConnect?.(Number(c.source), Number(c.target))
          }}
          onlyRenderVisibleElements={boxes.length > MANY_BOXES}
          snapToGrid={grid !== undefined}
          snapGrid={grid !== undefined ? [grid, grid] : undefined}
          elevateNodesOnSelect={!stacked}
          nodesDraggable={editable}
          nodesConnectable={connectable}
          edgesFocusable={false}
          deleteKeyCode={null}
          disableKeyboardA11y
          zoomOnDoubleClick={false}
          minZoom={MIN_ZOOM}
          maxZoom={2}
          ariaLabelConfig={LABELS}
          proOptions={{ hideAttribution: true }}
        >
          <Controls showInteractive={false} position="bottom-left" />
          <MiniMap pannable zoomable position="bottom-right" />
        </ReactFlow>
      </RenderContext.Provider>
    </div>
  )
}

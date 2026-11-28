import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { Navigate, useNavigate, useParams } from 'react-router'
import { useAddressParams } from '../address'
import { api } from '../api/http'
import type { ResolvedLink } from '../api/links'
import type { ItemDto, LinkSet, ListPayload } from '../api/types'
import { useAuth } from '../auth/AuthContext'
import { useBiz } from '../biz/BizContext'
import { Canvas, type CanvasBox, type CanvasHandle, type CanvasLine } from '../canvas/Canvas'
import type { XY } from '../canvas/geometry'
import type { Move } from '../canvas/history'
import { layoutAll, placeNew, type Pair as LayoutPair } from '../canvas/layout'
import { canCreate, canEdit } from '../permissions'
import { useNotify, useSync } from '../sync/SyncContext'
import { searchProject } from '../search/api'
import { namesCode } from '../search/code'
import { diagramApi, ERD, type Cardinality, type Diagram, type ErdKind } from './api'
import { DiagramStore, type DiagramSnapshot, type DiagramSocket } from './DiagramStore'
import { ConfirmDialog } from '../ui/Dialog'
import { PageTabs } from '../ui/PageTabs'
import { ErrorNote, Loading } from '../ui/State'
import { AddBoxDialog, ConnectDialog, NameDialog, PickItemsDialog, reason, RelationDialog, type Pair, type ProgramPick } from './dialogs'
import { BOX_WIDTH, EntityBox, estimateHeight, RelationLine, relationName, type BoxData, type MapEnd, type RelData } from './parts'
import './erd.css'

const EMPTY: DiagramSnapshot = {
  diagram: null, items: [], byId: new Map(), children: new Map(), links: [], board: { nodes: new Map(), remote: new Map() },
  loaded: false, live: false, error: null, deleted: false, reads: 0,
}
const noSubscribe = () => () => {}
const emptySnapshot = () => EMPTY
const NO_ROWS: ItemDto[] = []
const NO_MAPS: MapEnd[] = []
/** An item without a place waits this long for the place its maker is storing before it is laid out here. */
const PLACE_WAIT_MS = 250

type Dialog =
  | { t: 'connect'; pair: Pair }
  | { t: 'relation'; link: ResolvedLink }
  | { t: 'unrelate'; link: ResolvedLink }
  | { t: 'add' }
  | { t: 'pick' }
  | { t: 'new' }
  | { t: 'rename' }
  | { t: 'delete' }

/** What a box is called: a 테이블 by its physical name, a 엔터티 by its name. */
const nameOf = (i: ItemDto | undefined, kind: ErdKind) => (i ? (kind === 'physical' ? i.code : i.name || i.code) : '')
const sameMaps = (a: readonly MapEnd[], b: readonly MapEnd[]) =>
  a.length === b.length && a.every((m, k) => m.id === b[k].id && m.code === b[k].code && m.name === b[k].name)
const num = (v: string | null) => (v !== null && /^\d+$/.test(v) ? Number(v) : null)
/** The named diagrams with `d` as it is now, or without it; by name as the server lists them. */
const listed = (list: readonly Diagram[], d: Diagram, deleted: boolean) =>
  [...list.filter((x) => x.id !== d.id), ...(deleted ? [] : [d])].sort((a, b) => (a.name ?? '').localeCompare(b.name ?? '', 'ko') || a.id! - b.id!)

/** /erd/logical and /erd/physical: the 엔터티 or 테이블 list drawn as boxes and lines, live. */
export function ErdPage({ socket }: { socket?: DiagramSocket | null }) {
  const { kind } = useParams()
  if (kind !== 'logical' && kind !== 'physical') return <Navigate to="/erd/logical" replace />
  return <ErdView key={kind} kind={kind} injected={socket} />
}

function ErdView({ kind, injected }: { kind: ErdKind; injected?: DiagramSocket | null }) {
  const spec = ERD[kind]
  const shared = useSync()
  const socket = injected ?? shared
  const { user } = useAuth()
  const { project, bizList, bizId: listBiz } = useBiz()
  const [params, write] = useAddressParams()
  const navigate = useNavigate()
  const notify = useNotify()
  const projectId = project?.id

  const named = num(params.get('d'))
  const focus = num(params.get('focus'))
  const bizParam = num(params.get('biz'))

  // ---- which diagram: a named one, the 업무 of the item to show, the 업무 chosen, or the user's first

  const [focusBiz, setFocusBiz] = useState<{ id: number; biz: number | null } | null>(null)
  const needFocusBiz = focus !== null && named === null && bizParam === null
  useEffect(() => {
    if (!needFocusBiz || focus === null) return
    let live = true
    api.get<ItemDto>(`/api/items/${focus}`).then((i) => live && setFocusBiz({ id: focus, biz: i.bizId }), () => live && setFocusBiz({ id: focus, biz: null }))
    return () => {
      live = false
    }
  }, [needFocusBiz, focus])
  const waiting = needFocusBiz && focusBiz?.id !== focus
  const firstBiz = listBiz ?? user?.bizIds.find((b) => bizList.some((x) => x.id === b)) ?? bizList[0]?.id ?? null
  const biz = named !== null ? null : bizParam ?? (needFocusBiz ? focusBiz?.biz ?? firstBiz : firstBiz)

  // A 업무 view's id: null while nobody has arranged it, so it is read by its 업무 and nothing is stored.
  const [bizDiagram, setBizDiagram] = useState<{ key: string; id: number | null } | null>(null)
  const [openError, setOpenError] = useState<string | null>(null)
  const bizKey = `${spec.type}|${biz}`
  useEffect(() => {
    if (projectId === undefined || named !== null || biz === null || waiting) return
    let live = true
    setOpenError(null)
    diagramApi.bizView(projectId, spec.type, biz).then(
      (d) => live && setBizDiagram({ key: `${spec.type}|${biz}`, id: d.id }),
      (e: unknown) => live && setOpenError(reason(e, '다이어그램을 열지 못했습니다. 새로 고쳐 보세요.')),
    )
    return () => {
      live = false
    }
  }, [projectId, named, biz, waiting, spec.type])
  const opened = named !== null || bizDiagram?.key === bizKey
  const diagramId = named ?? (bizDiagram?.key === bizKey ? bizDiagram.id : null)
  const viewBiz = named === null ? biz : null

  const [namedList, setNamedList] = useState<Diagram[]>([])
  const reloadNamed = useCallback(() => {
    if (projectId !== undefined) diagramApi.named(projectId, spec.type).then(setNamedList, () => {})
  }, [projectId, spec.type])
  const putNamed = useCallback((d: Diagram, deleted = false) => setNamedList((list) => listed(list, d, deleted)), [])
  useEffect(() => {
    if (!socket || projectId === undefined) return
    return socket.on('diagrams', (m) => {
      if (m.project === projectId && m.type === spec.type && m.diagram.name !== null) putNamed(m.diagram, !!m.deleted)
    })
  }, [socket, projectId, spec.type, putNamed])

  // ---- the diagram, live

  const [store, setStore] = useState<DiagramStore | null>(null)
  useEffect(() => {
    if (!socket || projectId === undefined || !opened) return
    const s = new DiagramStore({
      project: projectId, type: spec.type, childType: spec.child, otherType: ERD[spec.other].type, diagramId, bizId: viewBiz, socket, api,
      onError: notify,
    })
    setStore(s)
    void s.load()
    return () => {
      s.dispose()
      setStore(null)
    }
  }, [socket, projectId, opened, diagramId, viewBiz, spec.type, spec.child, spec.other, notify])
  const snap = useSyncExternalStore(store?.subscribe ?? noSubscribe, store?.getSnapshot ?? emptySnapshot)
  const diagram = snap.diagram
  const canArrange = !!user && !!diagram && canCreate(user, spec.type, diagram.bizId)
  // Diagrams made while the socket was away (or before it followed the list) come with the next full list.
  useEffect(() => {
    if (snap.live || !store) reloadNamed()
  }, [snap.live, store, reloadNamed])

  // Someone stored this 업무 view's row: from now on it is followed by id.
  useEffect(() => {
    if (named !== null || diagramId !== null || !diagram || diagram.id === null) return
    if (diagram.type === spec.type && diagram.bizId === biz && diagram.name === null) setBizDiagram({ key: bizKey, id: diagram.id })
  }, [named, diagramId, diagram, spec.type, biz, bizKey])
  const storing = useRef<Promise<number> | null>(null)
  /** The id to write to: a 업무 view nobody has stored gets its row first. */
  const storeView = useCallback((): Promise<number> => {
    if (diagramId !== null) return Promise.resolve(diagramId)
    if (projectId === undefined || biz === null) return Promise.reject(new Error('다이어그램을 아직 불러오는 중입니다.'))
    storing.current ??= diagramApi.storeBiz(projectId, spec.type, biz).then((d) => {
      setBizDiagram({ key: `${spec.type}|${biz}`, id: d.id })
      return d.id
    }).finally(() => {
      storing.current = null
    })
    return storing.current
  }, [diagramId, projectId, biz, spec.type])

  const onMap = useCallback((id: number) => navigate(`/erd/${spec.other}?focus=${id}`), [navigate, spec.other])
  /** A code asked for while the view loads, answered once it has. */
  const findWaiting = useRef<{ code: string; done: (found: boolean) => void } | null>(null)
  /** A box of this view is chosen where it is; another 업무's opens that 업무's view on it. False: no such code. */
  const findCode = useCallback(async (code: string): Promise<boolean> => {
    if (!snap.loaded && !snap.error && !openError) {
      findWaiting.current?.done(false)
      return new Promise<boolean>((done) => (findWaiting.current = { code, done }))
    }
    const same = (c: string) => namesCode(code, c)
    const here = snap.items.find((i) => same(i.code))
    if (here) {
      handle.current?.focus(here.id)
      return true
    }
    if (projectId === undefined) return false
    const r = await searchProject(projectId, code, { types: [spec.type], limit: 5, comments: false })
    const hit = r.items.find((h) => same(h.item.code))
    if (hit) navigate(`/erd/${kind}?focus=${hit.item.id}`)
    return !!hit
  }, [snap.loaded, snap.error, openError, snap.items, projectId, spec.type, navigate, kind])
  useEffect(() => {
    const w = findWaiting.current
    if (!w || (!snap.loaded && !snap.error && !openError)) return
    findWaiting.current = null
    findCode(w.code).then(w.done, () => w.done(false))
  }, [snap.loaded, snap.error, openError, findCode])
  const mapsOf = useMemo(() => {
    const out = new Map<number, MapEnd[]>()
    for (const l of snap.links) {
      if (l.type !== 'MAPS') continue
      const [mine, other] = spec.type === 'ENTITY' ? [l.from, l.to] : [l.to, l.from]
      if (!snap.byId.has(mine.id)) continue
      let list = out.get(mine.id)
      if (!list) out.set(mine.id, (list = []))
      list.push({ id: other.id, code: other.code, name: other.name })
    }
    return out
  }, [snap.links, snap.byId, spec.type])

  // Boxes nobody can store a place for (no right to arrange) are laid out here only.
  const [fallback, setFallback] = useState<ReadonlyMap<number, XY>>(new Map())
  const cache = useRef(new Map<number, CanvasBox<BoxData>>())
  const boxes = useMemo(() => {
    const prev = cache.current
    const next = new Map<number, CanvasBox<BoxData>>()
    const out: CanvasBox<BoxData>[] = []
    for (const item of snap.items) {
      const r = snap.board.remote.get(item.id)
      const n = snap.board.nodes.get(item.id) ?? fallback.get(item.id)
      if (!r && !n) continue
      const x = r ? r.x : n!.x
      const y = r ? r.y : n!.y
      const rows = snap.children.get(item.id) ?? NO_ROWS
      const maps = mapsOf.get(item.id) ?? NO_MAPS
      const mover = r ? { name: r.name, color: r.color } : null
      const p = prev.get(item.id)
      const same = p && p.x === x && p.y === y && p.data.item === item && p.data.rows === rows && sameMaps(p.data.maps, maps)
        && p.data.onMap === onMap && p.mover?.name === mover?.name && p.mover?.color === mover?.color
      const b = same ? p : { id: item.id, x, y, mover, data: { kind, item, rows, maps, keyField: spec.keyField, onMap } }
      next.set(item.id, b)
      out.push(b)
    }
    cache.current = next
    return out
  }, [snap, fallback, mapsOf, onMap, kind, spec.keyField])

  // 관계 rights are the link's: either end the user may edit (req.link.LinkService).
  const lines = useMemo(() => {
    const shown = new Set(boxes.map((b) => b.id))
    const mayEdit = (id: number) => {
      const i = snap.byId.get(id)
      return !!user && !!i && canEdit(user, i.type, i.bizId, i.createdBy)
    }
    return snap.links
      .filter((l) => l.type === 'ERD_REL' && shown.has(l.from.id) && shown.has(l.to.id))
      .map((l): CanvasLine<RelData> => {
        const data: RelData = {
          from: nameOf(snap.byId.get(l.from.id), kind), to: nameOf(snap.byId.get(l.to.id), kind),
          cardinality: String(l.attrs.cardinality ?? ''), label: String(l.attrs.label ?? ''),
        }
        return { id: String(l.id), from: l.from.id, to: l.to.id, data, label: relationName(data), changeable: mayEdit(l.from.id) || mayEdit(l.to.id) }
      })
  }, [boxes, snap.links, snap.byId, kind, user])

  // ---- placing what has no place: laid out once, and stored when the user may

  const tried = useRef(new Set<number>())
  const placeTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  useEffect(() => () => {
    if (placeTimer.current) clearTimeout(placeTimer.current)
    placeTimer.current = null
  }, [store])
  useEffect(() => {
    if (!store || !snap.loaded || placeTimer.current) return
    if (!snap.items.some((i) => !snap.board.nodes.has(i.id) && !tried.current.has(i.id))) return
    placeTimer.current = setTimeout(() => {
      placeTimer.current = null
      const now = store.getSnapshot()
      const fresh = now.items.filter((i) => !now.board.nodes.has(i.id) && !tried.current.has(i.id))
      if (fresh.length === 0) return
      const height = (i: ItemDto) => estimateHeight(now.children.get(i.id)?.length ?? 0, 0)
      const placed = now.items.flatMap((i) => {
        const n = now.board.nodes.get(i.id)
        return n ? [{ x: n.x, y: n.y, width: BOX_WIDTH, height: height(i) }] : []
      })
      const pairs: LayoutPair[] = now.links.filter((l) => l.type === 'ERD_REL').map((l) => ({ from: l.from.id, to: l.to.id }))
      const at = placeNew(placed, fresh.map((i) => ({ id: i.id, width: BOX_WIDTH, height: height(i) })), pairs)
      const here = () => {
        fresh.forEach((i) => tried.current.add(i.id))
        setFallback((f) => new Map([...f, ...at]))
      }
      if (canArrange && store.board.id === null) {
        // the stored view that replaces this store places them
        storeView().catch((e: unknown) => {
          here()
          notify(reason(e, '다이어그램을 저장하지 못했습니다. 잠시 뒤 다시 해 보세요.'))
        })
        return
      }
      if (!canArrange) return here()
      fresh.forEach((i) => tried.current.add(i.id))
      store.board.place([...at].map(([itemId, p]) => ({ itemId, x: p.x, y: p.y, hidden: false })))
    }, PLACE_WAIT_MS)
  }, [store, snap, canArrange, storeView, notify])

  // ---- canvas

  const handle = useRef<CanvasHandle>(null)
  const [selected, setSelected] = useState<number[]>([])
  const [history, setHistory] = useState({ canUndo: false, canRedo: false })
  const [dialog, setDialog] = useState<Dialog | null>(null)
  useEffect(() => {
    setSelected([])
    setHistory({ canUndo: false, canRedo: false })
  }, [diagramId])

  const onMoving = useCallback((moving: { itemId: number; x: number; y: number }[], end: boolean) => store?.board.drag(moving, end), [store])
  const onMoved = useCallback((moves: Move[]) => {
    store?.board.place(moves.map((m) => ({ itemId: m.id, x: m.to.x, y: m.to.y, hidden: false })))
  }, [store])
  const pairOf = useCallback((from: number, to: number): Pair => {
    const byId = store?.getSnapshot().byId
    return { from: { id: from, name: nameOf(byId?.get(from), kind) }, to: { id: to, name: nameOf(byId?.get(to), kind) } }
  }, [store, kind])
  const onConnect = useCallback((from: number, to: number) => setDialog({ t: 'connect', pair: pairOf(from, to) }), [pairOf])
  const onRemove = useCallback((ids: number[]) => {
    if (!store) return
    const nodes = store.getSnapshot().board.nodes
    store.board.place(ids.flatMap((id) => {
      const n = nodes.get(id)
      return n ? [{ itemId: id, x: n.x, y: n.y, hidden: true }] : []
    }))
    notify(`${ids.length}개를 다이어그램에서 뺐습니다. ${spec.noun} 목록에는 그대로 있습니다.`)
  }, [store, notify, spec.noun])
  const onOpen = useCallback((id: number) => navigate(`/items/${id}`), [navigate])
  const relation = useCallback((id: string) => store?.getSnapshot().links.find((l) => String(l.id) === id && l.type === 'ERD_REL'), [store])
  const onLineOpen = useCallback((id: string) => {
    const link = relation(id)
    if (link) setDialog({ t: 'relation', link })
  }, [relation])
  const onLineRemove = useCallback((id: string) => {
    const link = relation(id)
    if (link) setDialog({ t: 'unrelate', link })
  }, [relation])

  const arrange = () => {
    const h = handle.current
    if (!h) return
    const sizes = h.sizes()
    const at = layoutAll(
      boxes.map((b) => ({ id: b.id, ...(sizes.get(b.id) ?? { width: BOX_WIDTH, height: estimateHeight(b.data.rows.length, b.data.maps.length) }) })),
      lines.map((l) => ({ from: l.from, to: l.to })),
    )
    const moves = boxes.flatMap((b): Move[] => {
      const p = at.get(b.id)
      return p && (p.x !== b.x || p.y !== b.y) ? [{ id: b.id, from: { x: b.x, y: b.y }, to: p }] : []
    })
    if (moves.length === 0) return
    h.move(moves)
    requestAnimationFrame(() => h.fit())
    notify('자동 정렬했습니다. 되돌리기를 누르면 돌아갑니다.')
  }

  // ---- writes through the lists' own paths

  const makeRel = async (from: number, to: number, cardinality: Cardinality, label: string) => {
    try {
      await api.post('/api/links', { type: 'ERD_REL', fromId: from, toId: to, attrs: label ? { cardinality, label } : { cardinality } })
      return null
    } catch (e) {
      return reason(e, '관계를 만들지 못했습니다. 잠시 뒤 다시 해 보세요.')
    }
  }
  const saveRel = async (link: ResolvedLink, cardinality: Cardinality, label: string) => {
    try {
      await api.patch(`/api/links/${link.id}`, { attrs: label ? { cardinality, label } : { cardinality } })
      return null
    } catch (e) {
      return reason(e, '관계를 고치지 못했습니다. 잠시 뒤 다시 해 보세요.')
    }
  }
  const deleteRel = async (link: ResolvedLink) => {
    try {
      await api.del(`/api/links/${link.id}`)
      return null
    } catch (e) {
      return reason(e, '관계를 삭제하지 못했습니다. 잠시 뒤 다시 해 보세요.')
    }
  }
  const addBox = async (name: string, code: string) => {
    if (!store) return '다이어그램을 아직 불러오는 중입니다.'
    const c = handle.current?.center() ?? { x: 0, y: 0 }
    const spot = freeSpot(store.getSnapshot(), { x: Math.round(c.x - BOX_WIDTH / 2), y: Math.round(c.y - 40) })
    try {
      const id = await storeView()
      const r = await diagramApi.addBox(id, { name, code: code || undefined, ...spot })
      tried.current.add(r.item.id)
      if (store.board.id === id) {
        store.addLocal(r.item)
        store.board.load([r.node])
      }
      return null
    } catch (e) {
      return reason(e, `${spec.noun}을 추가하지 못했습니다. 잠시 뒤 다시 해 보세요.`)
    }
  }
  const loadPick = useCallback(async () => {
    if (!store || projectId === undefined) return []
    const p = await api.get<ListPayload>(`/api/projects/${projectId}/items?type=${spec.type}`)
    const s = store.getSnapshot()
    return p.items.filter((i) => !s.byId.has(i.id) && (s.diagram?.name !== null || i.bizId === s.diagram.bizId))
  }, [store, projectId, spec.type])
  /**
   * Where boxes go: laid out among themselves as 자동 정렬 lays them out, right of the other boxes, each at the larger of
   * the size its rows make and the size it is drawn at (a 데이터 타입 that wraps makes a box taller).
   */
  const placeFor = useCallback((ids: readonly number[], s: DiagramSnapshot) => {
    const fresh = new Set(ids)
    const drawn = handle.current?.sizes()
    const height = (id: number) => Math.max(estimateHeight(s.children.get(id)?.length ?? 0, mapsOf.get(id)?.length ?? 0), drawn?.get(id)?.height ?? 0)
    const placed = boxes.filter((b) => !fresh.has(b.id)).map((b) => ({ x: b.x, y: b.y, width: BOX_WIDTH, height: height(b.id) }))
    const pairs = s.links.filter((l) => l.type === 'ERD_REL').map((l) => ({ from: l.from.id, to: l.to.id }))
    return placeNew(placed, ids.map((id) => ({ id, width: BOX_WIDTH, height: height(id) })), pairs)
  }, [boxes, mapsOf])
  const placeNow = useRef(placeFor)
  placeNow.current = placeFor
  /** Boxes just put in, waiting for the read that brings their rows: then placed again once drawn and measured. */
  const settling = useRef<{ ids: number[]; after: number } | null>(null)
  useEffect(() => {
    const s = settling.current
    if (!s || !store || snap.reads <= s.after) return
    settling.current = null
    if (!canArrange) return
    // the rows draw on this read; the canvas measures them in the frame after
    requestAnimationFrame(() => requestAnimationFrame(() => {
      const now = store.getSnapshot()
      const ids = s.ids.filter((id) => now.byId.has(id) && now.board.nodes.has(id))
      if (ids.length === 0 || store.board.id === null) return
      const at = placeNow.current(ids, now)
      store.board.place(ids.flatMap((id) => {
        const n = now.board.nodes.get(id)!
        const p = at.get(id)
        return p && (p.x !== n.x || p.y !== n.y) ? [{ itemId: id, x: p.x, y: p.y, hidden: false }] : []
      }))
      requestAnimationFrame(() => handle.current?.fit())
    }))
  }, [snap, store, canArrange])
  const pick = async (items: ItemDto[]) => {
    if (!store) return null
    items.forEach((i) => tried.current.add(i.id))
    const at = placeFor(items.map((i) => i.id), store.getSnapshot())
    const placed = items.map((i) => ({ itemId: i.id, ...(at.get(i.id) ?? { x: 0, y: 0 }), hidden: false }))
    if (store.board.id === null) {
      try {
        await api.put(`/api/diagrams/${await storeView()}/nodes`, { nodes: placed })
        return null
      } catch (e) {
        return reason(e, '항목을 넣지 못했습니다. 잠시 뒤 다시 해 보세요.')
      }
    }
    settling.current = { ids: items.map((i) => i.id), after: store.getSnapshot().reads }
    store.board.place(placed)
    store.include(items)
    return null
  }
  /** The 테이블 a 프로그램 uses, by its code (USES links from it). */
  const programTables = useCallback(async (code: string): Promise<ProgramPick | string> => {
    if (projectId === undefined) return '프로젝트를 아직 불러오는 중입니다.'
    const r = await searchProject(projectId, code, { types: ['PROGRAM'], limit: 5, comments: false })
    const hit = r.items.find((h) => namesCode(code, h.item.code))
    if (!hit) return `프로그램에 없는 코드입니다: ${code}`
    const set = await api.get<LinkSet>(`/api/items/${hit.item.id}/links`)
    const tables = new Set(set.ends.filter((e) => e.type === spec.type).map((e) => e.id))
    const ids = [...new Set(set.links.filter((l) => l.type === 'USES' && l.fromId === hit.item.id && tables.has(l.toId)).map((l) => l.toId))]
    const on = store?.getSnapshot().byId
    return { code: hit.item.code, ids, on: ids.filter((id) => on?.has(id)).length }
  }, [projectId, spec.type, store])

  const goTo = (next: Record<string, string>) => write(() => new URLSearchParams(next))
  const createNamed = async (name: string) => {
    if (projectId === undefined) return null
    try {
      const d = await diagramApi.create(projectId, spec.type, name, diagram?.bizId ?? biz)
      putNamed(d)
      goTo({ d: String(d.id) })
      return null
    } catch (e) {
      return reason(e, '다이어그램을 만들지 못했습니다. 잠시 뒤 다시 해 보세요.')
    }
  }
  const renameNamed = async (name: string) => {
    if (named === null) return null
    try {
      putNamed(await diagramApi.rename(named, name))
      return null
    } catch (e) {
      return reason(e, '이름을 바꾸지 못했습니다. 잠시 뒤 다시 해 보세요.')
    }
  }
  const deleteNamed = async () => {
    if (named === null) return null
    try {
      await diagramApi.remove(named)
      setNamedList((list) => list.filter((d) => d.id !== named))
      goTo(diagram?.bizId ? { biz: String(diagram.bizId) } : {})
      return null
    } catch (e) {
      return reason(e, '다이어그램을 삭제하지 못했습니다. 잠시 뒤 다시 해 보세요.')
    }
  }

  const view = named !== null ? `d${named}` : biz !== null ? `b${biz}` : ''
  const choose = (v: string) => goTo(v.startsWith('d') ? { d: v.slice(1) } : { biz: v.slice(1) })
  const canMakeNamed = !!user && canCreate(user, spec.type, diagram?.bizId ?? biz)
  // Boxes move only once the view is stored; a writer's first opening stores it before anything is shown.
  const placeable = canArrange && store?.board.id != null
  const namedHere = named !== null && diagram?.name
  const [drawnView, setDrawnView] = useState<string | null>(null)
  const onDrawn = useCallback(() => {
    markDrawn()
    setDrawnView(view)
  }, [view])
  const noBiz = !openError && biz === null && named === null && bizList.length === 0 && !!project
  const loading = drawnView !== view && !noBiz && !openError && !snap.error && !snap.deleted && !(snap.loaded && snap.items.length === 0)

  return (
    <section className="page erdpage">
      <PageTabs label="ERD" pages={[{ to: '/erd/logical', label: '논리 ERD' }, { to: '/erd/physical', label: '물리 ERD' }]} />
      <header className="listhead erdhead">
        <h2>{spec.title}</h2>
        <select className="sel sm" aria-label="보기" value={view} onChange={(e) => choose(e.target.value)}>
          {view === '' && <option value="">업무를 고르세요</option>}
          <optgroup label="업무별">
            {bizList.map((b) => <option key={b.id} value={`b${b.id}`}>{b.name}</option>)}
          </optgroup>
          {namedList.length > 0 && (
            <optgroup label="주제별 다이어그램">
              {namedList.map((d) => <option key={d.id} value={`d${d.id}`}>{d.name}</option>)}
            </optgroup>
          )}
        </select>
        {canMakeNamed && <button type="button" className="btn sm ghost" onClick={() => setDialog({ t: 'new' })}>새 다이어그램</button>}
        {namedHere && canArrange && (
          <>
            <button type="button" className="btn sm ghost" onClick={() => setDialog({ t: 'rename' })}>이름 바꾸기</button>
            <button type="button" className="btn sm ghost" onClick={() => setDialog({ t: 'delete' })}>삭제</button>
          </>
        )}
        {store && snap.loaded && !snap.live && <span className="connstate" role="status">연결이 끊겨 다른 사람의 변경이 늦게 보입니다.</span>}
        <span className="meta">{spec.noun} {snap.items.length.toLocaleString('ko-KR')}개</span>
        <CodeFind noun={spec.noun} onFind={findCode} />
        <div className="grow" />
        {canArrange && (
          <div className="erdtools" role="toolbar" aria-label="다이어그램 도구">
            <button type="button" className="btn sm" onClick={() => setDialog({ t: 'add' })}>{spec.noun} 추가</button>
            <button type="button" className="btn sm" onClick={() => setDialog({ t: 'pick' })}>항목 넣기</button>
            <button type="button" className="btn sm" disabled={selected.length !== 2} title="상자 두 개를 고르고 누릅니다"
              onClick={() => setDialog({ t: 'connect', pair: pairOf(selected[0], selected[1]) })}>관계 맺기</button>
            <button type="button" className="btn sm" disabled={boxes.length < 2 || !placeable} onClick={arrange}>자동 정렬</button>
            <button type="button" className="btn sm ghost" disabled={!history.canUndo} onClick={() => handle.current?.undo()}>되돌리기</button>
            <button type="button" className="btn sm ghost" disabled={!history.canRedo} onClick={() => handle.current?.redo()}>다시 하기</button>
          </div>
        )}
      </header>
      {(openError || snap.error) && <ErrorNote>{openError ?? snap.error}</ErrorNote>}
      {snap.deleted && named !== null && <p className="meta">이 다이어그램은 삭제되었습니다. 위쪽에서 다른 보기를 고르세요.</p>}
      {noBiz && <p className="meta">업무가 없습니다.</p>}
      <div className="erdbody">
        {opened && (
          <Canvas<BoxData, RelData>
            key={view}
            label={`${spec.title} 다이어그램`}
            boxes={boxes}
            lines={lines}
            renderBox={renderBox}
            renderLine={RelationLine}
            editable={placeable}
            connectable={canArrange}
            initialFocus={focus}
            onMoving={onMoving}
            onMoved={onMoved}
            onConnect={onConnect}
            onRemove={onRemove}
            onLineOpen={onLineOpen}
            onLineRemove={onLineRemove}
            onSelect={setSelected}
            onOpen={onOpen}
            onHistory={setHistory}
            onDrawn={onDrawn}
            handleRef={handle}
          />
        )}
        {loading && <Loading className="erd-loading" />}
        {snap.loaded && snap.items.length === 0 && !snap.error && (
          <p className="meta erd-empty">{canArrange ? `${spec.noun} 추가를 누르거나 ${spec.noun} 목록에 행을 추가하면 여기에 나옵니다.` : `${spec.noun}이 없습니다.`}</p>
        )}
      </div>
      {dialog?.t === 'connect' && <ConnectDialog pair={dialog.pair} onMake={makeRel} onClose={() => setDialog(null)} />}
      {dialog?.t === 'relation' && (
        <RelationDialog pair={pairOf(dialog.link.from.id, dialog.link.to.id)} cardinality={String(dialog.link.attrs.cardinality ?? '')}
          label={String(dialog.link.attrs.label ?? '')} onSave={(c, l) => saveRel(dialog.link, c, l)} onDelete={() => deleteRel(dialog.link)}
          onClose={() => setDialog(null)} />
      )}
      {dialog?.t === 'unrelate' && (
        <ConfirmDialog title={`'${pairOf(dialog.link.from.id, dialog.link.to.id).from.name} → ${pairOf(dialog.link.from.id, dialog.link.to.id).to.name}' 관계를 삭제할까요?`}
          note={`${spec.noun} 목록의 연결에서도 지워집니다. 이력에는 남습니다.`} submitLabel="삭제" onConfirm={() => deleteRel(dialog.link)}
          onClose={() => setDialog(null)} />
      )}
      {dialog?.t === 'add' && <AddBoxDialog physical={kind === 'physical'} noun={spec.noun} onAdd={addBox} onClose={() => setDialog(null)} />}
      {dialog?.t === 'pick' && (
        <PickItemsDialog noun={spec.noun} load={loadPick} onPick={pick} program={kind === 'physical' ? programTables : undefined}
          onClose={() => setDialog(null)} />
      )}
      {dialog?.t === 'new' && <NameDialog title="새 다이어그램" initial="" submitLabel="만들기" onSave={createNamed} onClose={() => setDialog(null)} />}
      {dialog?.t === 'rename' && <NameDialog title="이름 바꾸기" initial={diagram?.name ?? ''} submitLabel="바꾸기" onSave={renameNamed} onClose={() => setDialog(null)} />}
      {dialog?.t === 'delete' && (
        <ConfirmDialog title={`'${diagram?.name ?? ''}' 다이어그램을 삭제할까요?`} note={`상자의 위치만 지워집니다. ${spec.noun}과 관계는 목록에 그대로 있습니다.`}
          submitLabel="삭제" onConfirm={deleteNamed} onClose={() => setDialog(null)} />
      )}
    </section>
  )
}

/** The first place right of `want` that no box's top left corner is near, so a new box does not land on another. */
function freeSpot(snap: DiagramSnapshot, want: XY): XY {
  const taken = [...snap.board.nodes.values()].filter((n) => !n.hidden)
  let at = want
  for (let k = 0; k < 50 && taken.some((n) => Math.abs(n.x - at.x) < BOX_WIDTH && Math.abs(n.y - at.y) < 60); k++) {
    at = { x: at.x + BOX_WIDTH + 40, y: at.y }
  }
  return at
}

/** Navigation start to the first boxes on screen, for the perf check (docs/perf/phase4.md). */
function markDrawn() {
  if (performance.getEntriesByName('erd:first-render').length === 0) {
    requestAnimationFrame(() => setTimeout(() => performance.mark('erd:first-render'), 0))
  }
}

function renderBox({ data }: { data: BoxData }) {
  return <EntityBox {...data} />
}

/** 코드로 찾기: Enter goes to the box of that code; a code nobody has says so beside the box. */
function CodeFind({ noun, onFind }: { noun: string; onFind: (code: string) => Promise<boolean> }) {
  const [code, setCode] = useState('')
  const [missing, setMissing] = useState<string | null>(null)
  const go = () => {
    const c = code.trim()
    if (!c) return
    onFind(c).then((found) => setMissing(found ? null : c), () => setMissing(c))
  }
  return (
    <>
      <input type="search" className="inp sm erdfind" aria-label="코드로 찾기" placeholder="코드로 찾기" value={code}
        onChange={(e) => {
          setCode(e.target.value)
          setMissing(null)
        }}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && !e.nativeEvent.isComposing) go()
        }} />
      <span className="meta" role="status">{missing && `${noun}에 없는 코드입니다: ${missing}`}</span>
    </>
  )
}

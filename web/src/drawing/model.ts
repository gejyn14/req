import * as Y from 'yjs'
import type { ItemDto } from '../api/types'

/** The root type of the 화면's Y.Doc that holds its drawing, beside the document's text. */
export const DRAWING = 'drawing'

export type BoundKind = 'input' | 'select' | 'check' | 'date' | 'output'
export type FreeKind = 'button' | 'box' | 'text' | 'table' | 'image'
export type Kind = BoundKind | FreeKind

export interface Frame {
  x: number
  y: number
  w: number
  h: number
  /** Higher draws over lower; ties go by id. */
  z: number
}

/** A widget of one IO 항목 row: everything it says is the row's. */
export interface BoundElement extends Frame {
  id: number
  kind: BoundKind
  item: number
}

/** An element no row stands behind. `picture`: an attachment of the 화면, for 그림. */
export interface FreeElement extends Frame {
  id: number
  kind: FreeKind
  text: string
  picture: number | null
}

export type Element = BoundElement | FreeElement

/** An element before it is added: the drawing gives it its id and puts it on top. */
export type Draft = Omit<BoundElement, 'id' | 'z'> | Omit<FreeElement, 'id' | 'z'>

export interface KindSpec {
  label: string
  w: number
  h: number
  /** Bound kinds only: the 입출력 a row made by placing one gets. */
  io?: '입력' | '출력'
  /** Free kinds: the text a new one starts with. */
  text?: string
}

/** Every kind, in palette order. The palette, the widget and the side form read this; nothing else branches on kind. */
export const KINDS: Record<Kind, KindSpec> = {
  input: { label: '입력칸', w: 240, h: 32, io: '입력' },
  select: { label: '선택', w: 240, h: 32, io: '입력' },
  check: { label: '체크', w: 160, h: 24, io: '입력' },
  date: { label: '날짜', w: 200, h: 32, io: '입력' },
  output: { label: '출력', w: 240, h: 32, io: '출력' },
  button: { label: '버튼', w: 96, h: 32, text: '버튼' },
  box: { label: '상자', w: 360, h: 220, text: '' },
  text: { label: '글', w: 160, h: 24, text: '글' },
  table: { label: '표', w: 480, h: 150, text: '열 1, 열 2, 열 3' },
  image: { label: '그림', w: 240, h: 160, text: '' },
}

export const isBound = (kind: Kind): kind is BoundKind => KINDS[kind].io !== undefined
export const BOUND_KINDS = (Object.keys(KINDS) as Kind[]).filter(isBound)
export const FREE_KINDS = (Object.keys(KINDS) as Kind[]).filter((k): k is FreeKind => !isBound(k))

/** The smallest a side may be resized to. */
export const MIN_SIDE = 8

/** A new element of the kind at a place, at its kind's size; a bound one needs its row. */
export function newElement(kind: Kind, at: { x: number; y: number }, bound?: { item: number }): Draft {
  const spec = KINDS[kind]
  const frame = { x: at.x, y: at.y, w: spec.w, h: spec.h }
  if (isBound(kind)) {
    if (!bound) throw new Error(`${kind} needs its row`)
    return { kind, item: bound.item, ...frame }
  }
  return { kind, text: spec.text ?? '', picture: null, ...frame }
}

export type FramePatch = { id: number } & Partial<Omit<Frame, 'z'>>
export type Restack = 'front' | 'back' | 'forward' | 'backward'
export type Align = 'left' | 'center' | 'right' | 'top' | 'middle' | 'bottom'

const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v)
const positiveId = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v > 0

/** What another client wrote, as an element, or null when it is not one (an older or a broken client). */
function parse(key: string, m: unknown): Element | null {
  if (!(m instanceof Y.Map) || !/^[1-9]\d{0,15}$/.test(key)) return null
  const id = Number(key)
  const kind = m.get('kind')
  const x = m.get('x'), y = m.get('y'), w = m.get('w'), h = m.get('h'), z = m.get('z')
  if (!positiveId(id) || typeof kind !== 'string' || !(kind in KINDS)) return null
  if (!finite(x) || !finite(y) || !finite(w) || !finite(h) || !finite(z) || w <= 0 || h <= 0) return null
  const frame = { x, y, w, h, z }
  if (isBound(kind as Kind)) {
    const item = m.get('item')
    return positiveId(item) ? { id, kind: kind as BoundKind, item, ...frame } : null
  }
  const text = m.get('text')
  const picture = m.get('picture') ?? null
  if (typeof text !== 'string' || (picture !== null && !positiveId(picture))) return null
  return { id, kind: kind as FreeKind, text, picture, ...frame }
}

/** Every element of the drawing in `doc`, bottom first: what {@link Drawing.elements} reads, with no UndoManager. */
export function drawingElements(doc: Y.Doc): Element[] {
  const out: Element[] = []
  doc.getMap<Y.Map<unknown>>(DRAWING).forEach((m, key) => {
    const e = parse(key, m)
    if (e) out.push(e)
  })
  return out.sort(byStack)
}

function byStack(a: Element, b: Element): number {
  return a.z - b.z || a.id - b.id
}

/** Each row's widget: of two elements naming one row (placed by two people at once), the lower id. */
function owners(elements: readonly Element[]): Map<number, number> {
  const owner = new Map<number, number>()
  for (const e of elements) if ('item' in e && (owner.get(e.item) ?? Infinity) > e.id) owner.set(e.item, e.id)
  return owner
}

/** The origin of {@link Drawing.dedupe}'s writes: no one's undo takes a cleanup back. */
const CLEANUP = Symbol('drawing cleanup')

/**
 * A bound widget placed before its row exists (F1): written down beside the drawing, then, once the row's id is known,
 * swapped for the widget in one change. A tab closed between the two leaves the intent, and the next writer to open
 * the drawing settles it ({@link Drawing.settle}).
 */
export interface Intent {
  id: number
  kind: BoundKind
  x: number
  y: number
  /** The new row's name: unique among the 화면's rows when it was placed (nextName, or a pasted row's). */
  name: string
}

const INTENTS = 'drawingIntents'

function newId(): number {
  return Math.floor(Math.random() * (Number.MAX_SAFE_INTEGER - 1)) + 1
}

/**
 * The drawing of one 화면, over its Y.Doc's `drawing` map: each element a nested Y.Map, so two people changing
 * different fields of one element (one moves it, one resizes it) both keep their change. Every write is one
 * transaction of this user's origin; `undo` takes back this user's own, one action at a time.
 */
export class Drawing {
  readonly map: Y.Map<Y.Map<unknown>>
  readonly undo: Y.UndoManager
  private readonly intentMap: Y.Map<Y.Map<unknown>>
  private cache: Element[] | null = null
  private readonly listeners = new Set<() => void>()

  constructor(readonly doc: Y.Doc) {
    this.map = doc.getMap<Y.Map<unknown>>(DRAWING)
    this.intentMap = doc.getMap<Y.Map<unknown>>(INTENTS)
    this.undo = new Y.UndoManager(this.map, { trackedOrigins: new Set([this]), captureTimeout: 0 })
    this.map.observeDeep(this.changed)
  }

  private changed = () => {
    this.cache = null
    this.listeners.forEach((l) => l())
  }

  subscribe = (cb: () => void) => {
    this.listeners.add(cb)
    return () => void this.listeners.delete(cb)
  }

  /** Every element, bottom first. The same array until the drawing changes. */
  elements = (): Element[] => (this.cache ??= drawingElements(this.doc))

  byId(id: number): Element | undefined {
    return this.elements().find((e) => e.id === id)
  }

  private top(): number {
    const els = this.elements()
    return els.length ? els[els.length - 1].z : 0
  }

  /** Adds the drafts on top, in order; their new ids. */
  add(drafts: readonly Draft[]): number[] {
    const ids: number[] = []
    let z = this.top()
    this.doc.transact(() => {
      for (const d of drafts) {
        const id = newId()
        const m = new Y.Map<unknown>()
        for (const [k, v] of Object.entries({ ...d, z: ++z })) m.set(k, v)
        this.map.set(String(id), m)
        ids.push(id)
      }
    }, this)
    return ids
  }

  /** Moves and resizes; fields left out or already so are not written. */
  setFrames(patches: readonly FramePatch[]): void {
    this.write(patches.map(({ id, ...f }) => ({ id, fields: f })))
  }

  setText(id: number, text: string): void {
    this.write([{ id, fields: { text } }])
  }

  setPicture(id: number, picture: number | null): void {
    this.write([{ id, fields: { picture } }])
  }

  private write(changes: readonly { id: number; fields: Record<string, unknown> }[]): void {
    this.doc.transact(() => {
      for (const { id, fields } of changes) {
        const m = this.map.get(String(id))
        if (!m) continue
        for (const [k, v] of Object.entries(fields)) if (v !== undefined && m.get(k) !== v) m.set(k, v)
      }
    }, this)
  }

  remove(ids: readonly number[]): void {
    this.doc.transact(() => {
      for (const id of ids) this.map.delete(String(id))
    }, this)
  }

  /** The widgets placed whose rows had no id yet when they were last written. */
  intents(): Intent[] {
    const out: Intent[] = []
    this.intentMap.forEach((m, key) => {
      const kind = m.get('kind'), x = m.get('x'), y = m.get('y'), name = m.get('name')
      if (positiveId(Number(key)) && typeof kind === 'string' && isBound(kind as Kind) && finite(x) && finite(y) && typeof name === 'string') {
        out.push({ id: Number(key), kind: kind as BoundKind, x, y, name })
      }
    })
    return out
  }

  /** Writes down a bound widget whose row is being made; its id, for {@link fulfil} or {@link drop}. */
  intend(kind: BoundKind, at: { x: number; y: number }, name: string): number {
    const id = newId()
    this.doc.transact(() => {
      const m = new Y.Map<unknown>()
      for (const [k, v] of Object.entries({ kind, x: at.x, y: at.y, name })) m.set(k, v)
      this.intentMap.set(String(id), m)
    }, CLEANUP)
    return id
  }

  /** The intent's row has its id: the widget goes on the drawing (this user's to undo) and the intent off, in one change. */
  fulfil(intent: number, draft: Draft): number {
    let id = 0
    this.doc.transact(() => {
      ;[id] = this.add([draft])
      this.intentMap.delete(String(intent))
    }, this)
    return id
  }

  /** The intent's row was refused: nothing to place. */
  drop(intent: number): void {
    if (this.intentMap.has(String(intent))) this.doc.transact(() => this.intentMap.delete(String(intent)), CLEANUP)
  }

  /**
   * On opening the drawing: each intent but those of this tab's rows still being made (`mine`) is settled in one change
   * no one undoes. A row of its name that no widget shows gets the widget where it was placed; with none (the row was
   * never made, or the tab closed first), the intent goes. Two writers settling at once may both place one: dedupe keeps
   * the lower. False when there was none.
   */
  settle(rows: readonly ItemDto[], mine: ReadonlySet<number>): boolean {
    const open = this.intents().filter((i) => !mine.has(i.id))
    if (!open.length) return false
    const placed = placedRows(this.elements())
    const free = new Map<string, ItemDto>()
    for (const r of rows) if (!placed.has(r.id) && r.name && !free.has(r.name)) free.set(r.name, r)
    this.doc.transact(() => {
      let z = this.top()
      for (const i of open) {
        const row = free.get(i.name)
        if (row) {
          free.delete(i.name)
          const m = new Y.Map<unknown>()
          for (const [k, v] of Object.entries({ ...newElement(i.kind, i, { item: row.id }), z: ++z })) m.set(k, v)
          this.map.set(String(newId()), m)
        }
        this.intentMap.delete(String(i.id))
      }
    }, CLEANUP)
    return true
  }

  /**
   * Removes every element whose row a lower element names, in one transaction. Each writer removes the same ones, so
   * two tabs cleaning at once end with the same drawing. False when there was none.
   */
  dedupe(): boolean {
    const owner = owners(this.elements())
    const extra = this.elements().filter((e) => 'item' in e && owner.get(e.item) !== e.id)
    if (!extra.length) return false
    this.doc.transact(() => {
      for (const e of extra) this.map.delete(String(e.id))
    }, CLEANUP)
    return true
  }

  /** To the front or back of everything, or one step up or down past the next element not chosen. */
  restack(ids: readonly number[], how: Restack): void {
    const chosen = new Set(ids)
    const els = this.elements()
    if (!els.some((e) => chosen.has(e.id))) return
    let order: Element[]
    if (how === 'front' || how === 'back') {
      const picked = els.filter((e) => chosen.has(e.id))
      const rest = els.filter((e) => !chosen.has(e.id))
      order = how === 'front' ? [...rest, ...picked] : [...picked, ...rest]
    } else {
      order = [...els]
      const up = how === 'forward'
      for (let i = up ? order.length - 2 : 1; up ? i >= 0 : i < order.length; i += up ? -1 : 1) {
        const j = up ? i + 1 : i - 1
        if (chosen.has(order[i].id) && !chosen.has(order[j].id)) [order[i], order[j]] = [order[j], order[i]]
      }
    }
    this.doc.transact(() => {
      order.forEach((e, i) => {
        const m = this.map.get(String(e.id))
        if (m && m.get('z') !== i + 1) m.set('z', i + 1)
      })
    }, this)
  }

  destroy(): void {
    this.map.unobserveDeep(this.changed)
    this.undo.destroy()
    this.listeners.clear()
  }
}

/** An element as drawn: a bound one with its row. */
export interface Shown {
  el: Element
  row: ItemDto | null
}

/**
 * What the drawing shows: free elements, and each bound one whose row is live in the 화면's IO list. A row two
 * elements name (placed by two people at once) shows once, by the lower id.
 */
export function shown(elements: readonly Element[], rows: ReadonlyMap<number, ItemDto>): Shown[] {
  const owner = owners(elements)
  const out: Shown[] = []
  for (const e of elements) {
    if (!('item' in e)) out.push({ el: e, row: null })
    else if (owner.get(e.item) === e.id && rows.has(e.item)) out.push({ el: e, row: rows.get(e.item)! })
  }
  return out
}

/** The rows some element names, live or not. */
export function placedRows(elements: readonly Element[]): Set<number> {
  return new Set(elements.flatMap((e) => ('item' in e ? [e.item] : [])))
}

type Box = { id: number; x: number; y: number; w: number; h: number }

/** Where each chosen box goes to line up with the edge or middle of what they all span. */
export function aligned(boxes: readonly Box[], how: Align): ({ id: number; x: number } | { id: number; y: number })[] {
  const left = Math.min(...boxes.map((b) => b.x))
  const right = Math.max(...boxes.map((b) => b.x + b.w))
  const top = Math.min(...boxes.map((b) => b.y))
  const bottom = Math.max(...boxes.map((b) => b.y + b.h))
  return boxes.map((b) => {
    switch (how) {
      case 'left': return { id: b.id, x: left }
      case 'right': return { id: b.id, x: right - b.w }
      case 'center': return { id: b.id, x: (left + right) / 2 - b.w / 2 }
      case 'top': return { id: b.id, y: top }
      case 'bottom': return { id: b.id, y: bottom - b.h }
      case 'middle': return { id: b.id, y: (top + bottom) / 2 - b.h / 2 }
    }
  })
}

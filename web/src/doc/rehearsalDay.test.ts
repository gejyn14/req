import { getSchema } from '@tiptap/core'
import { prosemirrorJSONToYXmlFragment } from '@tiptap/y-tiptap'
import { describe, expect, it, vi } from 'vitest'
import * as Y from 'yjs'
import { BOUND_KINDS, Drawing, FREE_KINDS, newElement } from '../drawing/model'
import { richExtensions } from '../richtext/extensions'
import { fromMarkdown, type MarkdownOut } from '../richtext/markdown'
import type { RichNode } from '../richtext/value'
import { FIELD, readableCopy } from './readable'

/**
 * The documents of the launch rehearsal (LoadTest day1, docs/perf/phase4.md 출시 시험 (R1)), made with the web app's own
 * Yjs, schema, readable copy and markdown reader, so the server stores and relays what browsers would send:
 *
 * - each document's content as its owner writes it at setup (one update) and its readable copy;
 * - the day of the 40 hot documents: who sits in which seat when, every keystroke, @chip, range comment, reply,
 *   resolve, paragraph join, version restore and markdown import, in time order, each update as Yjs made it;
 * - the day of the 20 drawings: two editors each, every move, resize and added element;
 * - whole states at checkpoints, for answering compaction, and readable copies along the way.
 *
 * Every typist's change is made on one Y.Doc per document with that typist's client id, so the plan is one history
 * that every replay reproduces exactly. Run it only for the rehearsal:
 * `R1_WORLD=world.json R1_PLAN=plan.bin npx vitest run src/doc/rehearsalDay.test.ts` (the world is LoadTest's
 * `--world`). Without R1_WORLD it is skipped.
 */

interface Person { login: string; id: number; name: string }
interface WorldDoc {
  id: number
  type: 'SCREEN' | 'PROCESS'
  index: number
  biz: number
  owner: string
  ownerId: number
  name: string
  code: string
  io?: number[]
  seats?: number
}
interface World { project: number; durationS: number; people: Person[]; docs: WorldDoc[]; items: { id: number; label: string }[] }

type Span = [number, number]
type Event = (string | number)[]

const env = (globalThis as unknown as { process: { env: Record<string, string | undefined> } }).process.env

const START_MS = 150_000
const KEY_MS = 300
const CHECKPOINT_EVERY = 1_000
const GAP_MS = 50_000
const WORDS = ['증거금', '한도', '초과', '시', '담당자에게', '알림을', '보낸다', '화면에서', '조회', '버튼을', '누르면', '목록이', '나온다', '계좌별',
  '잔고를', '확인하고', '정산', '결과를', '저장한다']
const SENTENCES = [
  '조회 조건을 넣고 조회 버튼을 누르면 계좌별 증거금 내역이 목록으로 나온다.',
  '증거금이 한도를 넘으면 담당자에게 알림을 보내고 처리 이력을 남긴다.',
  '일일 정산이 끝나면 결과를 저장하고 마감 여부를 표시한다.',
  '입력한 기준일이 영업일이 아니면 직전 영업일로 바꾸어 조회한다.',
  '권한이 없는 사용자는 금액 칸을 볼 수 없고 수정 버튼이 보이지 않는다.',
  '엑셀로 내려받을 때는 화면에 보이는 열만 같은 순서로 내보낸다.',
  '계좌번호는 앞의 세 자리를 지점 코드로 읽고 나머지는 가려서 보여 준다.',
  '처리 중 오류가 나면 이미 저장한 내용은 되돌리고 오류 내용을 알려 준다.',
]
const MARKDOWN_IMPORT = [
  '## 가져온 회의 메모', '', '- 증거금 한도 초과 시 알림 대상을 다시 정한다.', '- 일일 정산 결과는 다음 날 아침에 확인한다.', '',
  '| 항목 | 값 | 비고 |', '|---|---|---|', '| 기준일 | 영업일 | 직전 영업일로 바꾼다 |', '| 한도 | 계좌별 | 지점 승인 |', '',
  '결정한 내용은 화면 설계서에 반영한다.',
].join('\n')

function rng(seed: number): () => number {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

const b64 = (u: Uint8Array) => {
  let s = ''
  for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode(...u.subarray(i, i + 0x8000))
  return btoa(s)
}

/** The plan's bytes: every update and state, referred to from the JSON as [offset, length]. */
class Blob {
  readonly parts: Uint8Array[] = []
  size = 0
  put(u: Uint8Array): Span {
    const at: Span = [this.size, u.length]
    this.parts.push(u)
    this.size += u.length
    return at
  }
}

const schema = getSchema(richExtensions({ shared: true, document: true }))
const out: MarkdownOut = {
  itemUrl: (id) => `https://req.local/items/${id}`,
  itemText: (_id, label) => label ?? '',
  userName: (_id, label) => label ?? '',
  ioTable: () => null,
}
const readable = (doc: Y.Doc) => JSON.stringify(readableCopy(doc, out))

const text = (t: string): RichNode => ({ type: 'text', text: t })
const para = (...content: RichNode[]): RichNode => ({ type: 'paragraph', content })
const heading = (level: number, t: string): RichNode => ({ type: 'heading', attrs: { level }, content: [text(t)] })
const userChip = (p: Person): RichNode => ({ type: 'userMention', attrs: { id: p.id, label: p.name } })
const itemChip = (i: { id: number; label: string }): RichNode => ({ type: 'itemMention', attrs: { id: i.id, label: i.label } })
const cell = (header: boolean, t: string): RichNode => ({ type: header ? 'tableHeader' : 'tableCell', content: [para(text(t))] })
const table = (rows: string[][]): RichNode => ({
  type: 'table',
  content: rows.map((r, i) => ({ type: 'tableRow', content: r.map((c) => cell(i === 0, c)) })),
})

/** A document as its owner would have written it before launch. */
function content(d: WorldDoc, w: World, people: Person[], r: () => number): RichNode {
  const sentence = () => SENTENCES[Math.floor(r() * SENTENCES.length)]
  const paragraphs = (n: number) => Array.from({ length: n }, () => para(text(`${sentence()} ${sentence()}`)))
  const pick = <T,>(xs: T[]) => xs[Math.floor(r() * xs.length)]
  const sections = 3 + Math.floor(r() * 3)
  const blocks: RichNode[] = [heading(1, `${d.code} ${d.name}`)]
  const titles = ['개요', '처리 흐름', '입출력', '예외 처리', '비고']
  for (let s = 0; s < sections; s++) {
    blocks.push(heading(2, `${s + 1}. ${titles[s]}`))
    if (s === 0) {
      blocks.push(para(text('담당: '), userChip(pick(people)), text(', 검토: '), userChip(pick(people)), text('.')))
      blocks.push(para(text('관련 프로그램: '), itemChip(pick(w.items)), text(', '), itemChip(pick(w.items)), text('.')))
    }
    blocks.push(...paragraphs(6 + Math.floor(r() * 5)))
    if (s === 1) {
      blocks.push(d.type === 'SCREEN'
        ? table([['항목', '설명', '필수', '비고'], ...Array.from({ length: 5 }, (_, i) => [`항목 ${i + 1}`, sentence(), i % 2 ? '예' : '아니오', '-'])])
        : table([['단계', '처리', '담당', '관련 화면'], ...Array.from({ length: 5 }, (_, i) => [`${i + 1}`, sentence(), '업무 담당', `SCR-${i}`])]))
    }
    if (s === 2 && d.type === 'SCREEN') blocks.push({ type: 'screenIo', attrs: { screen: d.id } }, { type: 'screenDrawing' })
  }
  return { type: 'doc', content: blocks }
}

function write(doc: Y.Doc, json: RichNode) {
  doc.transact(() => prosemirrorJSONToYXmlFragment(schema, json, doc.getXmlFragment(FIELD)))
}

/** The 그림 of a drawing 화면: a widget for each IO 항목 in three columns, and as many free elements beside them. */
function drawing(doc: Y.Doc, io: number[]) {
  const d = new Drawing(doc)
  d.add([
    ...io.map((item, i) => newElement(BOUND_KINDS[i % BOUND_KINDS.length], { x: 40 + 300 * (i % 3), y: 40 + 50 * Math.floor(i / 3) }, { item })),
    ...io.map((_, i) => newElement(FREE_KINDS[i % FREE_KINDS.length], { x: 1000 + 200 * (i % 4), y: 40 + 180 * Math.floor(i / 4) })),
  ])
}

/** Collects the one update a change makes. */
function capture(doc: Y.Doc, change: () => void): Uint8Array | null {
  let got: Uint8Array | null = null
  const take = (u: Uint8Array) => {
    got = got ? Y.mergeUpdates([got, u]) : u
  }
  doc.on('update', take)
  change()
  doc.off('update', take)
  return got
}

/** One document's history: its events in time order, the states and readable copies along it. */
class History {
  readonly events: Event[] = []
  readonly checkpoints: { step: number; state: Span; vector: Span }[] = []
  readonly readables: [number, string][] = []
  step = 0
  lastAt = -Infinity
  constructor(readonly doc: Y.Doc, readonly blob: Blob, readonly text: boolean) {}

  /** A change by `client` at `t`, as one update; false when it changed nothing. */
  change(t: number, client: number, ev: (span: Span) => Event, change: () => void): boolean {
    if (t - this.lastAt >= GAP_MS && this.step > 0) this.checkpoint()
    this.doc.clientID = client
    const u = capture(this.doc, change)
    if (!u) return false
    this.events.push(ev(this.blob.put(u)))
    this.step++
    this.lastAt = t
    if (this.step % CHECKPOINT_EVERY === 0) this.checkpoint()
    return true
  }

  note(e: Event) {
    this.events.push(e)
  }

  checkpoint() {
    const last = this.checkpoints[this.checkpoints.length - 1]
    if (last?.step === this.step) return
    this.checkpoints.push({ step: this.step, state: this.blob.put(Y.encodeStateAsUpdate(this.doc)), vector: this.blob.put(Y.encodeStateVector(this.doc)) })
    if (this.text) this.readableNow()
  }

  readableNow() {
    const last = this.readables[this.readables.length - 1]
    if (last?.[0] === this.step) return
    this.readables.push([this.step, readable(this.doc)])
  }
}

/** A min-heap of what happens next, by time. */
class Queue {
  private readonly h: { t: number; n: number; run: (t: number) => void }[] = []
  private n = 0
  at(t: number, run: (t: number) => void) {
    const h = this.h
    h.push({ t, n: this.n++, run })
    let i = h.length - 1
    while (i > 0) {
      const p = (i - 1) >> 1
      if (h[p].t < h[i].t || (h[p].t === h[i].t && h[p].n < h[i].n)) break
      ;[h[p], h[i]] = [h[i], h[p]]
      i = p
    }
  }
  drain(until: number) {
    const h = this.h
    while (h.length) {
      const top = h[0]
      if (top.t > until) return
      const last = h.pop()!
      if (h.length) {
        h[0] = last
        let i = 0
        for (;;) {
          const l = 2 * i + 1, r = l + 1
          let m = i
          if (l < h.length && (h[l].t < h[m].t || (h[l].t === h[m].t && h[l].n < h[m].n))) m = l
          if (r < h.length && (h[r].t < h[m].t || (h[r].t === h[m].t && h[r].n < h[m].n))) m = r
          if (m === i) break
          ;[h[m], h[i]] = [h[i], h[m]]
          i = m
        }
      }
      top.run(top.t)
    }
  }
}

interface Hot { d: WorldDoc; doc: Y.Doc; base: Y.Doc; history: History; seats: (string | null)[]; threads: number; ordinal: number }
interface Session {
  hot: Hot
  seat: number
  client: number
  el: Y.XmlElement | null
  txt: Y.XmlText | null
  typed: number
  keys: number
  line: string
  end: number
  thread: { n: number; quote: string; el: Y.XmlElement } | null
}

function generate(w: World) {
  vi.spyOn(Math, 'random').mockImplementation(rng(7))
  const r = rng(42)
  const blob = new Blob()
  const byLogin = new Map(w.people.map((p) => [p.login, p]))
  const ofBiz = (b: number) => w.people.filter((p) => /^d1(ba|dev)\d{3}$/.test(p.login) && Number(p.login.slice(-3)) % 10 === b)
  const docs: { id: number; base: Span; vector: Span; readable: string }[] = []
  const bases = new Map<number, Y.Doc>()
  for (const d of w.docs) {
    const doc = new Y.Doc()
    doc.clientID = 1_000_000 + (d.type === 'SCREEN' ? 0 : 1_000) + d.index
    write(doc, content(d, w, ofBiz(d.biz), r))
    if (d.io) drawing(doc, d.io)
    bases.set(d.id, doc)
    docs.push({ id: d.id, base: blob.put(Y.encodeStateAsUpdate(doc)), vector: blob.put(Y.encodeStateVector(doc)), readable: readable(doc) })
  }

  const until = w.durationS * 1000
  const q = new Queue()
  const hots: Hot[] = w.docs.filter((d) => d.seats).map((d, ordinal) => {
    const doc = new Y.Doc()
    Y.applyUpdate(doc, Y.encodeStateAsUpdate(bases.get(d.id)!))
    return { d, doc, base: bases.get(d.id)!, history: new History(doc, blob, true), seats: new Array(d.seats!).fill(null), threads: 0, ordinal }
  })
  for (const h of hots) h.history.readables.push([0, docs.find((x) => x.id === h.d.id)!.readable])
  let sessions = 0
  const seated = (h: Hot, not: string) => h.seats.filter((s): s is string => s !== null && s !== not)

  /** A new paragraph after a random paragraph of the document, or after the session's own. */
  const newParagraph = (s: Session) => {
    const frag = s.hot.doc.getXmlFragment(FIELD)
    let at = s.el && !s.el._item?.deleted ? frag.toArray().indexOf(s.el) + 1 : 0
    if (at <= 0) {
      const paras = frag.toArray().map((n, i) => [n, i] as const).filter(([n]) => n instanceof Y.XmlElement && n.nodeName === 'paragraph')
      at = paras.length ? paras[Math.floor(r() * paras.length)][1] + 1 : frag.length
    }
    const el = new Y.XmlElement('paragraph')
    const txt = new Y.XmlText()
    el.insert(0, [txt])
    frag.insert(at, [el])
    s.el = el
    s.txt = txt
    s.typed = 0
  }

  const typist = (login: string, b: number) => {
    const mine = hots.filter((h) => h.d.biz === b)
    const sit = (t: number) => {
      if (t > until) return
      const open = mine.filter((h) => h.seats.includes(null))
      if (!open.length) return q.at(t + 10_000, sit)
      const fewest = Math.min(...open.map((h) => h.seats.filter(Boolean).length))
      const choices = open.filter((h) => h.seats.filter(Boolean).length === fewest)
      const hot = choices[Math.floor(r() * choices.length)]
      const seat = hot.seats.indexOf(null)
      hot.seats[seat] = login
      const s: Session = { hot, seat, client: 2_000_000 + sessions++, el: null, txt: null, typed: 0, keys: 0, line: '',
        end: t + 120_000 + r() * 180_000, thread: null }
      hot.history.note([t, 'sit', seat, login, s.client])
      plan(s, t)
      q.at(t + 500 + r() * 2_000, (t2) => burst(s, t2))
    }
    q.at(START_MS + r() * 30_000, sit)

    /** What the session will do besides typing, decided when it sits down. */
    const plan = (s: Session, t: number) => {
      const len = s.end - t
      if (r() < 0.3) q.at(t + r() * len, (t2) => chip(s, t2))
      if (r() < 0.5) q.at(t + 20_000 + r() * Math.max(0, len - 60_000), (t2) => comment(s, t2))
      if (r() < 0.2) q.at(t + r() * len, (t2) => versions(s, t2, r() < 1 / 3))
      if (r() < 0.1) q.at(t + r() * len, (t2) => importMarkdown(s, t2))
    }

    const here = (s: Session) => s.hot.seats[s.seat] === login

    const burst = (s: Session, t: number) => {
      if (!here(s)) return
      if (t >= s.end) {
        s.hot.seats[s.seat] = null
        s.hot.history.note([t, 'leave', s.seat])
        q.at(t + 20_000 + r() * 40_000, sit)
        return
      }
      let left = 10 + Math.floor(r() * 31)
      const key = (t2: number) => {
        if (!here(s)) return
        if (left-- <= 0 || t2 >= s.end) return q.at(t2 + 2_000 + r() * 6_000, (t3) => burst(s, t3))
        type(s, t2)
        q.at(t2 + KEY_MS / 2 + r() * KEY_MS, key)
      }
      key(t)
    }

    const type = (s: Session, t: number) => {
      const h = s.hot.history
      const live = s.el && !s.el._item?.deleted && s.txt && !s.txt._item?.deleted
      s.keys++
      h.change(t, s.client, (u) => [t, 'key', s.seat, u[0], u[1]], () => {
        if (!live || s.typed >= 70) newParagraph(s)
        else if (s.keys % 23 === 0 && s.txt!.length > 0) {
          s.txt!.delete(s.txt!.length - 1, 1)
          s.typed--
        } else {
          if (!s.line) s.line = WORDS[Math.floor(r() * WORDS.length)] + ' '
          s.txt!.insert(s.txt!.length, s.line[0])
          s.line = s.line.slice(1)
          s.typed++
        }
      })
    }

    const chip = (s: Session, t: number) => {
      if (!here(s) || !s.el || s.el._item?.deleted) return
      const others = ofBiz(b).filter((p) => p.login !== login)
      const who = others[Math.floor(r() * others.length)]
      const changed = s.hot.history.change(t, s.client, (u) => [t, 'chip', s.seat, u[0], u[1], who.id], () => {
        const m = new Y.XmlElement('userMention')
        m.setAttribute('id', who.id as unknown as string)
        m.setAttribute('label', who.name)
        const after = new Y.XmlText()
        s.el!.insert(s.el!.length, [m, after])
        s.txt = after
      })
      if (changed) s.hot.history.readableNow()
    }

    const comment = (s: Session, t: number) => {
      if (!here(s) || !s.txt || s.txt._item?.deleted) return
      const words = s.txt.toString()
      const from = Math.max(0, words.length - 12)
      const quote = words.slice(from)
      if (!quote.trim()) return
      const n = s.hot.threads++
      const start = b64(Y.encodeRelativePosition(Y.createRelativePositionFromTypeIndex(s.txt, from, 0)))
      const end = b64(Y.encodeRelativePosition(Y.createRelativePositionFromTypeIndex(s.txt, words.length, -1)))
      const co = seated(s.hot, login)
      const mention = co.length && r() < 1 / 3 ? byLogin.get(co[Math.floor(r() * co.length)])!.id : 0
      s.hot.history.note([t, 'comment', s.seat, n, start, end, quote, mention])
      s.thread = { n, quote, el: s.el! }
      if (r() < 0.7) {
        q.at(t + 10_000 + r() * 50_000, (t2) => {
          const others = seated(s.hot, login)
          if (!others.length) return
          const replier = others[Math.floor(r() * others.length)]
          s.hot.history.note([t2, 'reply', s.hot.seats.indexOf(replier), n, 0])
        })
      }
      if (r() < 1 / 3) q.at(t + 30_000 + r() * 60_000, (t2) => here(s) && s.hot.history.note([t2, 'resolve', s.seat, n]))
      if (r() < 2 / 7) q.at(t + 5_000 + r() * 15_000, (t2) => join(s, t2))
    }

    /** Backspace at the start of the commented paragraph: it joins the one before, and the thread is moved to its words. */
    const join = (s: Session, t: number) => {
      const th = s.thread
      if (!here(s) || !th || th.el !== s.el || !s.el || s.el._item?.deleted || s.el.length !== 1 || !(s.el.get(0) instanceof Y.XmlText)) return
      const frag = s.hot.doc.getXmlFragment(FIELD)
      const at = frag.toArray().indexOf(s.el)
      const prev = at > 0 ? frag.get(at - 1) : null
      if (!(prev instanceof Y.XmlElement) || prev.nodeName !== 'paragraph' || !(prev.get(prev.length - 1) instanceof Y.XmlText)) return
      const into = prev.get(prev.length - 1) as Y.XmlText
      const moved = (s.el.get(0) as Y.XmlText).toString()
      let anchor: [string, string] | null = null
      const changed = s.hot.history.change(t, s.client, (u) => [t, 'join', s.seat, u[0], u[1], th.n, ...(anchor ?? ['', '']), th.quote], () => {
        into.insert(into.length, moved)
        frag.delete(at, 1)
        const found = into.toString().lastIndexOf(th.quote)
        if (found >= 0) {
          anchor = [b64(Y.encodeRelativePosition(Y.createRelativePositionFromTypeIndex(into, found, 0))),
            b64(Y.encodeRelativePosition(Y.createRelativePositionFromTypeIndex(into, found + th.quote.length, -1)))]
        }
      })
      if (!changed) return
      s.el = prev
      s.txt = into
      s.thread = null
      s.hot.history.readableNow()
    }

    /** 버전 기록 opened; with `restore`, the document's first version (its setup content) put back. */
    const versions = (s: Session, t: number, restore: boolean) => {
      if (!here(s)) return
      if (!restore) return s.hot.history.note([t, 'versions', s.seat])
      const frag = s.hot.doc.getXmlFragment(FIELD)
      const changed = s.hot.history.change(t, s.client, (u) => [t, 'restore', s.seat, u[0], u[1]], () => {
        frag.delete(0, frag.length)
        frag.insert(0, s.hot.base.getXmlFragment(FIELD).toArray().map((n) => (n as Y.XmlElement).clone()))
      })
      if (changed) s.hot.history.readableNow()
    }

    const importMarkdown = (s: Session, t: number) => {
      if (!here(s)) return
      const tmp = new Y.Doc()
      prosemirrorJSONToYXmlFragment(schema, fromMarkdown(MARKDOWN_IMPORT, { itemOf: () => null, users: [], picture: () => null }), tmp.getXmlFragment('x'))
      const frag = s.hot.doc.getXmlFragment(FIELD)
      const changed = s.hot.history.change(t, s.client, (u) => [t, 'import', s.seat, u[0], u[1]], () => {
        frag.insert(frag.length, tmp.getXmlFragment('x').toArray().map((n) => (n as Y.XmlElement).clone()))
      })
      if (changed) s.hot.history.readableNow()
    }
  }
  for (let b = 0; b < 10; b++) {
    for (let k = 0; k < 5; k++) {
      typist(`d1ba${String(50 + b + 10 * k).padStart(3, '0')}`, b)
      typist(`d1dev${String(100 + b + 10 * k).padStart(3, '0')}`, b)
    }
  }

  const drawings = w.docs.filter((d) => d.io).map((d, ordinal) => {
    const doc = new Y.Doc()
    Y.applyUpdate(doc, Y.encodeStateAsUpdate(bases.get(d.id)!))
    const history = new History(doc, blob, false)
    const model = new Drawing(doc)
    const editors = [50 + d.biz + 20 * (d.index >= 10 ? 1 : 0), 60 + d.biz + 20 * (d.index >= 10 ? 1 : 0)].map((n) => `d1dev${String(n).padStart(3, '0')}`)
    editors.forEach((login, seat) => {
      const client = 3_000_000 + ordinal * 10 + seat
      q.at(START_MS + r() * 60_000, (t) => {
        history.note([t, 'sit', seat, login, client])
        const act = (t2: number) => {
          if (t2 > until) return
          if (r() < 1 / 40) {
            history.change(t2, client, (u) => [t2, 'add', seat, u[0], u[1]], () => {
              model.add([newElement(FREE_KINDS[Math.floor(r() * 3)], { x: 1000 + r() * 600, y: 40 + r() * 1400 })])
            })
          } else {
            const els = model.elements()
            const e = els[Math.floor(r() * els.length)]
            const patch = r() < 1 / 8 ? { id: e.id, w: Math.max(40, e.w + Math.round((r() - 0.5) * 80)) }
              : { id: e.id, x: Math.max(0, e.x + Math.round((r() - 0.5) * 120)), y: Math.max(0, e.y + Math.round((r() - 0.5) * 120)) }
            history.change(t2, client, (u) => [t2, 'move', seat, u[0], u[1], e.id], () => model.setFrames([patch]))
          }
          q.at(t2 + 3_000 + r() * 3_000, act)
        }
        q.at(t + 1_000 + r() * 3_000, act)
      })
    })
    return { d, history }
  })

  q.drain(until)
  for (const h of hots) h.history.checkpoint()
  for (const dr of drawings) dr.history.checkpoint()
  vi.restoreAllMocks()

  const header = {
    durationS: w.durationS,
    docs,
    hot: hots.map((h) => ({ id: h.d.id, seats: h.d.seats, events: h.history.events, checkpoints: h.history.checkpoints, readables: h.history.readables })),
    drawings: drawings.map(({ d, history }) => ({ id: d.id, events: history.events, checkpoints: history.checkpoints })),
  }
  return { header, blob }
}

describe.skipIf(!env.R1_WORLD)('the rehearsal day', () => {
  it('writes the plan', async () => {
    const nodeFs = 'node:fs'
    const fs = (await import(/* @vite-ignore */ nodeFs)) as {
      readFileSync(p: string, e: 'utf8'): string
      writeFileSync(p: string, d: Uint8Array): void
    }
    const w = JSON.parse(fs.readFileSync(env.R1_WORLD!, 'utf8')) as World
    const { header, blob } = generate(w)
    const json = new TextEncoder().encode(JSON.stringify(header))
    const file = new Uint8Array(8 + json.length + blob.size)
    file.set(new TextEncoder().encode('RDY1'), 0)
    new DataView(file.buffer).setUint32(4, json.length)
    file.set(json, 8)
    let at = 8 + json.length
    for (const p of blob.parts) {
      file.set(p, at)
      at += p.length
    }
    fs.writeFileSync(env.R1_PLAN!, file)
    const keys = header.hot.reduce((n, h) => n + h.events.filter((e) => e[1] === 'key').length, 0)
    console.log(`plan: ${header.docs.length} documents, ${header.hot.length} hot (${keys} keystrokes), ${header.drawings.length} drawings, ${(file.length / 1e6).toFixed(1)} MB`)
    expect(header.hot.length).toBe(40)
  }, 900_000)
})

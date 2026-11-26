// @vitest-environment node
import * as decoding from 'lib0/decoding'
import * as encoding from 'lib0/encoding'
import { describe, expect, it } from 'vitest'
import * as authProtocol from 'y-protocols/auth'
import * as awarenessProtocol from 'y-protocols/awareness'
import * as syncProtocol from 'y-protocols/sync'
import * as Y from 'yjs'
import committed from '../../../server/src/test/resources/doc/yjs.json?raw'

/**
 * Byte fixtures made by real Yjs and y-protocols, for the server's tests (req.doc.YUpdateTest, YProtocolTest): the
 * server reads Yjs updates and y-websocket messages without Yjs, and these say what it must read. Everything is
 * deterministic (fixed client ids, a seeded generator), so a run makes the same bytes; this test fails when the
 * committed file differs. `npx vitest run -u src/doc/yjsFixtures.test.ts` writes it again.
 */

type Ranges = Record<string, [number, number][]>

interface UpdateCase {
  name: string
  update: string
  /** Per client, the clock ranges of its structs, skips left out (merged, sorted). */
  structs: Ranges
  /** Per client, the clock ranges it deletes (merged, sorted). */
  deletes: Ranges
  /** Y.encodeStateVectorFromUpdate. */
  stateVector: Record<string, number>
}

function b64(u: Uint8Array): string {
  let s = ''
  for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode(...u.subarray(i, i + 0x8000))
  return btoa(s)
}

const unb64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0))

function merge(ranges: [number, number][]): [number, number][] {
  const sorted = [...ranges].sort((a, b) => a[0] - b[0])
  const out: [number, number][] = []
  for (const [s, e] of sorted) {
    const last = out[out.length - 1]
    if (last && s <= last[1]) last[1] = Math.max(last[1], e)
    else out.push([s, e])
  }
  return out
}

function sortedRanges(m: Map<number, [number, number][]>): Ranges {
  const out: Ranges = {}
  for (const k of [...m.keys()].sort((a, b) => a - b)) out[String(k)] = merge(m.get(k)!)
  return out
}

/** What Yjs itself reads from the update. */
function expected(name: string, update: Uint8Array): UpdateCase {
  const { structs, ds } = Y.decodeUpdate(update)
  const byClient = new Map<number, [number, number][]>()
  for (const s of structs) {
    if (s instanceof Y.Skip) continue
    const list = byClient.get(s.id.client) ?? []
    list.push([s.id.clock, s.id.clock + s.length])
    byClient.set(s.id.client, list)
  }
  const dels = new Map<number, [number, number][]>()
  for (const [client, items] of ds.clients) {
    if (items.length) dels.set(client, items.map((d) => [d.clock, d.clock + d.len] as [number, number]))
  }
  const sv: Record<string, number> = {}
  for (const [k, v] of [...Y.decodeStateVector(Y.encodeStateVectorFromUpdate(update))].sort((a, b) => a[0] - b[0])) sv[String(k)] = v
  return { name, update: b64(update), structs: sortedRanges(byClient), deletes: sortedRanges(dels), stateVector: sv }
}

function docOf(clientID: number, gc = true): Y.Doc {
  const d = new Y.Doc({ gc })
  d.clientID = clientID
  return d
}

/** The update one change makes (null: it changed nothing). */
function attempt(doc: Y.Doc, change: () => void): Uint8Array | null {
  const got: Uint8Array[] = []
  const on = (u: Uint8Array, origin: unknown) => {
    if (origin !== 'remote') got.push(u)
  }
  doc.on('update', on)
  doc.transact(change)
  doc.off('update', on)
  if (got.length > 1) throw new Error(`expected one update, got ${got.length}`)
  return got[0] ?? null
}

function capture(doc: Y.Doc, change: () => void): Uint8Array {
  const u = attempt(doc, change)
  if (!u) throw new Error('the change made no update')
  return u
}

/** A deterministic generator (mulberry32). */
function rng(seed: number) {
  let a = seed >>> 0
  const next = () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
  return { next, int: (lo: number, hi: number) => lo + Math.floor(next() * (hi - lo + 1)), pick: <T>(xs: T[]) => xs[Math.floor(next() * xs.length)] }
}

/** A legacy ContentJSON item, as Yjs before ContentAny wrote it: an array root 'old' holding "a" and 1. */
function legacyJsonUpdate(): Uint8Array {
  const e = encoding.createEncoder()
  encoding.writeVarUint(e, 1) // clients
  encoding.writeVarUint(e, 1) // structs
  encoding.writeVarUint(e, 7) // client
  encoding.writeVarUint(e, 0) // clock
  encoding.writeUint8(e, 2) // ContentJSON, no origins: parent info follows
  encoding.writeVarUint(e, 1) // parent is a root type by key
  encoding.writeVarString(e, 'old')
  encoding.writeVarUint(e, 2)
  encoding.writeVarString(e, '"a"')
  encoding.writeVarString(e, '1')
  encoding.writeVarUint(e, 0) // delete set
  return encoding.toUint8Array(e)
}

function namedCases(): UpdateCase[] {
  const out: UpdateCase[] = []
  const a = docOf(1)
  const t = a.getText('t')
  out.push(expected('text insert', capture(a, () => t.insert(0, 'hello'))))
  out.push(expected('text insert with a format', capture(a, () => t.insert(5, ' world', { bold: true }))))
  out.push(expected('text delete only', capture(a, () => t.delete(1, 2))))
  out.push(expected('korean and an emoji (utf-16 lengths)', capture(a, () => t.insert(0, '안녕하세요 😀 ok'))))
  out.push(expected('embed', capture(a, () => t.insertEmbed(2, { image: 'attachment:1' }))))
  out.push(expected('format a range', capture(a, () => t.format(0, 3, { italic: true }))))

  const m = a.getMap('m')
  out.push(expected('map of any values', capture(a, () => {
    m.set('n', -42)
    m.set('big', 2 ** 40)
    m.set('f', 1.5)
    m.set('f32', 0.25)
    m.set('s', '문자열')
    m.set('b', true)
    m.set('nil', null)
    m.set('obj', { a: [1, 'x', false, { deep: [null, 2.75] }], bytes: new Uint8Array([1, 2, 3]) })
  })))
  out.push(expected('map key replaced and deleted', capture(a, () => {
    m.set('n', 7)
    m.delete('s')
  })))

  const arr = a.getArray<unknown>('arr')
  out.push(expected('array of binary and any', capture(a, () => arr.insert(0, [new Uint8Array([9, 8]), 'x', 3, { k: 'v' }]))))
  out.push(expected('array delete', capture(a, () => arr.delete(1, 2))))
  out.push(expected('subdocument', capture(a, () => m.set('sub', new Y.Doc({ guid: 'sub-guid' })))))

  const frag = a.getXmlFragment('prosemirror')
  out.push(expected('prosemirror-like elements', capture(a, () => {
    const h = new Y.XmlElement('heading')
    h.setAttribute('level', 2 as unknown as string)
    h.insert(0, [new Y.XmlText('제목')])
    const p = new Y.XmlElement('paragraph')
    const x = new Y.XmlText()
    x.insert(0, 'bold', { bold: {} })
    x.insert(4, ' and plain')
    p.insert(0, [x])
    const img = new Y.XmlElement('image')
    img.setAttribute('src', 'attachment:12')
    frag.insert(0, [h, p, img, new Y.XmlHook('hook') as unknown as Y.XmlElement])
  })))
  out.push(expected('typing into a paragraph', capture(a, () => ((frag.get(1) as Y.XmlElement).get(0) as Y.XmlText).insert(14, '!'))))
  out.push(expected('a block removed', capture(a, () => frag.delete(0, 1))))

  out.push(expected('whole state with gc structs', Y.encodeStateAsUpdate(a)))
  const noGc = docOf(1, false)
  Y.applyUpdate(noGc, Y.encodeStateAsUpdate(a), 'remote')
  out.push(expected('whole state of a doc that keeps deleted content', Y.encodeStateAsUpdate(noGc)))

  const big = docOf(4294967295)
  out.push(expected('largest client id', capture(big, () => big.getText('t').insert(0, 'x'.repeat(300)))))
  out.push(expected('empty update', Y.encodeStateAsUpdate(new Y.Doc())))

  const legacy = legacyJsonUpdate()
  const check = new Y.Doc()
  Y.applyUpdate(check, legacy)
  if (JSON.stringify(check.getArray('old').toJSON()) !== '["a",1]') throw new Error('the hand-made legacy update is not what Yjs reads')
  out.push(expected('legacy ContentJSON', legacy))

  const s = docOf(3)
  const st = s.getText('t')
  const u1 = capture(s, () => st.insert(0, 'abc'))
  capture(s, () => st.insert(3, 'def'))
  const u3 = capture(s, () => st.insert(6, 'ghi'))
  out.push(expected('merged with a gap (a skip)', Y.mergeUpdates([u1, u3])))
  out.push(expected('a diff against a state vector', Y.encodeStateAsUpdate(s, Y.encodeStateVector(docWith(u1)))))
  return out
}

function docWith(...updates: Uint8Array[]): Y.Doc {
  const d = new Y.Doc()
  for (const u of updates) Y.applyUpdate(d, u)
  return d
}

/** Three clients editing the same text, map, array and fragment, now and then trading updates. */
function randomCorpus(seed: number, steps: number) {
  const r = rng(seed)
  const docs = [docOf(101), docOf(202), docOf(4294967295)]
  const log: Uint8Array[] = []
  const seen = docs.map(() => 0)
  const words = ['가', '나다', '요구사항', 'abc', ' ', '😀', '화면 설계', 'x', '\n']
  for (let i = 0; i < steps; i++) {
    const k = r.int(0, docs.length - 1)
    const d = docs[k]
    if (r.next() < 0.2) {
      for (let j = seen[k]; j < log.length; j++) Y.applyUpdate(d, log[j], 'remote')
      seen[k] = log.length
      continue
    }
    const t = d.getText('t')
    const frag = d.getXmlFragment('prosemirror')
    const op = r.int(0, 7)
    const u = attempt(d, () => {
      switch (op) {
        case 0: t.insert(r.int(0, t.length), r.pick(words), r.next() < 0.3 ? { bold: true } : undefined); break
        case 1: if (t.length > 0) { const at = r.int(0, t.length - 1); t.delete(at, r.int(1, Math.min(4, t.length - at))) } else t.insert(0, 'z'); break
        case 2: if (t.length > 1) t.format(0, r.int(1, t.length), { italic: r.next() < 0.5 ? true : null }); else t.insert(0, 'y'); break
        case 3: d.getMap('m').set(r.pick(['a', 'b', 'c']), r.pick<unknown>([r.int(-5, 5), 'v', { x: [1, 2] }, null, 3.5])); break
        case 4: { const a = d.getArray<number>('arr'); if (a.length && r.next() < 0.4) a.delete(r.int(0, a.length - 1), 1); else a.insert(r.int(0, a.length), [r.int(0, 99)]) } break
        case 5: { const p = new Y.XmlElement(r.pick(['paragraph', 'heading'])); p.insert(0, [new Y.XmlText(r.pick(words))]); frag.insert(r.int(0, frag.length), [p]) } break
        case 6: if (frag.length) frag.delete(r.int(0, frag.length - 1), 1); else frag.insert(0, [new Y.XmlElement('paragraph')]); break
        default: if (frag.length) { const el = frag.get(r.int(0, frag.length - 1)) as Y.XmlElement; el.setAttribute('level', String(r.int(1, 3))) } else d.getMap('m').set('x', 1)
      }
    })
    if (!u) continue
    log.push(u)
    if (seen[k] === log.length - 1) seen[k] = log.length
  }
  for (const d of docs) for (const u of log) Y.applyUpdate(d, u, 'remote')
  const states = docs.map((d) => d.getText('t').toString() + JSON.stringify(d.getMap('m').toJSON()) + d.getXmlFragment('prosemirror').toString())
  if (new Set(states).size !== 1) throw new Error('the corpus did not converge')
  return { docs, log }
}

/** A log, a snapshot that covers it, and snapshots that each miss something it holds. */
function compaction() {
  const a = docOf(11)
  const b = docOf(22)
  const log: Uint8Array[] = []
  const send = (from: Y.Doc, to: Y.Doc, u: Uint8Array) => {
    log.push(u)
    Y.applyUpdate(to, u, 'remote')
    return from
  }
  send(a, b, capture(a, () => a.getText('t').insert(0, '첫 문단입니다.')))
  send(b, a, capture(b, () => b.getText('t').insert(0, '앞에 ')))
  send(a, b, capture(a, () => a.getMap('m').set('k', 1)))
  const lacksInsert = Y.encodeStateAsUpdate(a) // before b's next insert reaches a
  const bInsert = capture(b, () => b.getText('t').insert(3, '끼움'))
  send(b, a, bInsert)
  const beforeDelete = Y.encodeStateAsUpdate(a)
  const beforeDeleteSv = Y.encodeStateVector(a)
  const del = capture(b, () => b.getText('t').delete(0, 2))
  log.push(del)
  const lacksDelete = beforeDelete // a never got b's delete: same clocks, one delete fewer
  Y.applyUpdate(a, del, 'remote')
  const snapshot = Y.encodeStateAsUpdate(a)
  const stateVector = Y.encodeStateVector(a)
  const next = capture(a, () => a.getText('t').insert(0, '다음 '))
  return {
    log: log.map(b64),
    snapshot: b64(snapshot),
    stateVector: b64(stateVector),
    lacksInsert: b64(lacksInsert),
    lacksDelete: b64(lacksDelete),
    lacksDeleteStateVector: b64(beforeDeleteSv),
    // one more change after the log, and the whole state with it: a second snapshot
    next: b64(next),
    nextSnapshot: b64(Y.encodeStateAsUpdate(a)),
    nextStateVector: b64(Y.encodeStateVector(a)),
  }
}

function frame(write: (e: encoding.Encoder) => void): string {
  const e = encoding.createEncoder()
  write(e)
  return b64(encoding.toUint8Array(e))
}

/** y-websocket messages as y-protocols writes them, with what each carries. */
function messages() {
  const d = docOf(5)
  const update = capture(d, () => d.getText('t').insert(0, 'hi'))
  const sv = Y.encodeStateVector(d)
  const aw = new awarenessProtocol.Awareness(d)
  const state = { user: { name: '김민준', color: '#d9480f' }, cursor: { anchor: { a: 1 }, head: null } }
  aw.setLocalState(state)
  const awUpdate = awarenessProtocol.encodeAwarenessUpdate(aw, [d.clientID])
  const awClock = aw.meta.get(d.clientID)!.clock
  aw.setLocalState(null)
  const awRemoved = awarenessProtocol.encodeAwarenessUpdate(aw, [d.clientID])
  const removedClock = aw.meta.get(d.clientID)!.clock
  aw.destroy()
  const serverSv = new Map<number, number>([[3, 7], [4294967295, 300], [101, 1]])
  const svEncoder = encoding.createEncoder()
  encoding.writeVarUint(svEncoder, serverSv.size)
  for (const [client, clock] of [...serverSv].sort((x, y) => y[0] - x[0])) {
    encoding.writeVarUint(svEncoder, client)
    encoding.writeVarUint(svEncoder, clock)
  }
  const encodedServerSv = encoding.toUint8Array(svEncoder)
  const check = Y.decodeStateVector(encodedServerSv)
  if (check.get(4294967295) !== 300) throw new Error('state vector encoding')
  return {
    syncStep1: { bytes: frame((e) => { encoding.writeVarUint(e, 0); syncProtocol.writeSyncStep1(e, d) }), payload: b64(sv) },
    syncStep2: { bytes: frame((e) => { encoding.writeVarUint(e, 0); syncProtocol.writeSyncStep2(e, d, new Uint8Array([0])) }), payload: b64(Y.encodeStateAsUpdate(d)) },
    update: { bytes: frame((e) => { encoding.writeVarUint(e, 0); syncProtocol.writeUpdate(e, update) }), payload: b64(update) },
    awareness: {
      bytes: frame((e) => { encoding.writeVarUint(e, 1); encoding.writeVarUint8Array(e, awUpdate) }),
      payload: b64(awUpdate),
      entries: [{ client: d.clientID, clock: awClock, state: JSON.stringify(state) }],
    },
    awarenessRemoved: {
      bytes: frame((e) => { encoding.writeVarUint(e, 1); encoding.writeVarUint8Array(e, awRemoved) }),
      entries: [{ client: d.clientID, clock: removedClock, state: 'null' }],
    },
    permissionDenied: { bytes: frame((e) => { encoding.writeVarUint(e, 2); authProtocol.writePermissionDenied(e, '읽기 전용입니다.') }), reason: '읽기 전용입니다.' },
    queryAwareness: { bytes: frame((e) => encoding.writeVarUint(e, 3)) },
    serverSyncStep1: {
      stateVector: Object.fromEntries([...serverSv].map(([k, v]) => [String(k), v])),
      bytes: frame((e) => { encoding.writeVarUint(e, 0); encoding.writeVarUint(e, syncProtocol.messageYjsSyncStep1); encoding.writeVarUint8Array(e, encodedServerSv) }),
    },
  }
}

function fixtures() {
  const { docs, log } = randomCorpus(20261126, 400)
  const random = log.map((u, i) => expected(`random ${i}`, u))
  const merged = [expected('random merged 0..199', Y.mergeUpdates(log.slice(0, 200))),
    expected('random merged every third', Y.mergeUpdates(log.filter((_, i) => i % 3 === 0))),
    expected('random whole state', Y.encodeStateAsUpdate(docs[0])),
    expected('random diff against half', Y.diffUpdate(Y.mergeUpdates(log), Y.encodeStateVectorFromUpdate(Y.mergeUpdates(log.slice(0, 200)))))]
  return { generatedBy: 'web/src/doc/yjsFixtures.test.ts', updates: [...namedCases(), ...random, ...merged], compaction: compaction(), messages: messages() }
}

describe('the Yjs byte fixtures', () => {
  it('are what Yjs and y-protocols make now', async () => {
    await expect(JSON.stringify(fixtures(), null, 1) + '\n').toMatchFileSnapshot('../../../server/src/test/resources/doc/yjs.json')
  })

  it('read back as y-protocols reads them', () => {
    const f = JSON.parse(committed) as ReturnType<typeof fixtures>
    const dec = decoding.createDecoder(unb64(f.messages.permissionDenied.bytes))
    expect(decoding.readVarUint(dec)).toBe(2)
    let reason = ''
    authProtocol.readAuthMessage(dec, new Y.Doc(), (_y, r) => { reason = r })
    expect(reason).toBe(f.messages.permissionDenied.reason)
  })
})

// Real Yjs updates for the document load test (LoadTest doc): each typist's keystrokes into a document shaped as the
// editor shapes it (paragraph elements holding text in the fragment "default"), the merged state at checkpoints for
// answering compaction, and the readable copy of the end state.
//
//   node loadtest/doc/generate.mjs <out.bin> [typists=50] [steps=1000] [checkpointEvery=50]
//   node loadtest/doc/generate.mjs --apply <join.bin>   (how long a browser takes to apply a recorded join)
//
// Uses the web app's yjs and lib0 (web/node_modules); run `npm ci` in web first.
import { readFileSync, writeFileSync } from 'node:fs'

const modules = new URL('../../web/node_modules/', import.meta.url)
const Y = await import(new URL('yjs/dist/yjs.mjs', modules))
const decoding = await import(new URL('lib0/decoding.js', modules))

if (process.argv[2] === '--apply') {
  apply(process.argv[3])
} else {
  generate(process.argv[2], Number(process.argv[3] ?? 50), Number(process.argv[4] ?? 1000), Number(process.argv[5] ?? 50))
}

function generate(out, typists, steps, every) {
  if (!out || steps % every !== 0) throw new Error('usage: generate.mjs <out.bin> [typists] [steps] [checkpointEvery dividing steps]')
  const words = ['증거금', '한도', '초과', '시', '담당자에게', '알림을', '보낸다', '화면에서', '조회', '버튼을', '누르면', '목록이', '나온다']
  const streams = []
  for (let t = 0; t < typists; t++) {
    const doc = new Y.Doc()
    doc.clientID = 100_000 + t
    const updates = []
    doc.on('update', (u) => updates.push(u))
    const fragment = doc.getXmlFragment('default')
    let para = null
    let text = null
    const newParagraph = () => {
      const p = new Y.XmlElement('paragraph')
      const x = new Y.XmlText()
      p.insert(0, [x])
      if (para) fragment.insertAfter(para, [p])
      else fragment.insert(0, [p])
      para = p
      text = x
    }
    let line = ''
    let word = 0
    let typed = 0
    for (let s = 0; s < steps; s++) {
      if (s === 0 || typed >= 70) {
        newParagraph()
        typed = 0
        continue
      }
      if (s % 23 === 0 && text.length > 0) {
        text.delete(text.length - 1, 1) // a backspace now and then
        typed--
        continue
      }
      if (line === '') line = words[(t + word++) % words.length] + ' '
      text.insert(text.length, line[0])
      line = line.slice(1)
      typed++
    }
    if (updates.length !== steps) throw new Error(`typist ${t}: ${updates.length} updates for ${steps} steps`)
    streams.push({ client: doc.clientID, updates })
  }

  // what a browser uploads for compaction: its doc's whole state, as DocProvider sends it
  const checkpoints = []
  const end = new Y.Doc()
  for (let c = 0; c < steps / every; c++) {
    Y.transact(end, () => {
      for (const s of streams) for (const u of s.updates.slice(c * every, (c + 1) * every)) Y.applyUpdate(end, u)
    })
    checkpoints.push({ state: Y.encodeStateAsUpdate(end), sv: Y.encodeStateVector(end) })
  }
  const merged = checkpoints.at(-1).state
  const content = end.getXmlFragment('default').toArray().map((p) => {
    const s = p.toArray().map((x) => x.toString()).join('')
    return s ? { type: 'paragraph', content: [{ type: 'text', text: s }] } : { type: 'paragraph' }
  })
  const readable = JSON.stringify({ doc: { type: 'doc', content } })

  const parts = []
  const int = (n) => {
    const b = Buffer.alloc(4)
    b.writeInt32BE(n)
    parts.push(b)
  }
  const bytes = (u) => {
    int(u.length)
    parts.push(Buffer.from(u))
  }
  parts.push(Buffer.from('YDL1'))
  int(typists)
  int(steps)
  int(every)
  for (const s of streams) {
    int(s.client)
    s.updates.forEach(bytes)
  }
  for (const c of checkpoints) {
    bytes(c.state)
    bytes(c.sv)
  }
  bytes(Buffer.from(readable, 'utf8'))
  writeFileSync(out, Buffer.concat(parts))
  const updateBytes = streams.reduce((n, s) => n + s.updates.reduce((m, u) => m + u.length, 0), 0)
  console.log(`${typists} typists x ${steps} updates (${updateBytes} bytes, mean ${(updateBytes / typists / steps).toFixed(1)}), `
    + `${checkpoints.length} checkpoints, end state ${merged.length} bytes, readable ${readable.length} chars`)
}

/** A recorded join (LoadTest doc --dump): frames as [int length][bytes]; applies its updates as DocProvider does. */
function apply(file) {
  const buf = readFileSync(file)
  const updates = []
  for (let at = 0; at < buf.length;) {
    const len = buf.readInt32BE(at)
    const d = decoding.createDecoder(new Uint8Array(buf.buffer, buf.byteOffset + at + 4, len))
    at += 4 + len
    while (decoding.hasContent(d)) {
      const type = decoding.readVarUint(d)
      if (type === 0) {
        const step = decoding.readVarUint(d)
        const data = decoding.readVarUint8Array(d)
        if (step !== 0) updates.push(data)
      } else if (type === 1) {
        decoding.readVarUint8Array(d)
      } else if (type === 100) {
        decoding.readVarUint(d)
        decoding.readVarUint(d)
      } else {
        throw new Error(`unexpected message ${type} in a join`)
      }
    }
  }
  const runs = []
  let doc
  for (let i = 0; i < 5; i++) {
    doc = new Y.Doc()
    const t0 = performance.now()
    Y.transact(doc, () => {
      for (const u of updates) Y.applyUpdate(doc, u)
    })
    runs.push(performance.now() - t0)
  }
  const paragraphs = doc.getXmlFragment('default').toArray()
  const chars = paragraphs.reduce((n, p) => n + p.toArray().reduce((m, x) => m + x.length, 0), 0)
  const pending = doc.store.pendingStructs ? 'with structs still pending' : 'nothing pending'
  console.log(`${updates.length} updates applied in ${runs.map((r) => r.toFixed(0)).join(', ')} ms: `
    + `${paragraphs.length} paragraphs, ${chars} characters, ${pending}`)
}

import { describe, expect, it } from 'vitest'
import { crc32, makeZip, readZip } from './zip'

const utf8 = (s: string) => new TextEncoder().encode(s)
const text = (b: Uint8Array) => new TextDecoder().decode(b)

async function deflateRaw(data: Uint8Array): Promise<Uint8Array> {
  const stream = new ReadableStream<BufferSource>({
    start(c) {
      c.enqueue(data as BufferSource)
      c.close()
    },
  }).pipeThrough(new CompressionStream('deflate-raw'))
  return new Uint8Array(await new Response(stream).arrayBuffer())
}

/** A zip as another tool writes it: names in the bytes given, deflated or stored, the UTF-8 flag only when asked. */
function otherZip(entries: { name: Uint8Array; data: Uint8Array; packed: Uint8Array; method: 0 | 8; utf8: boolean }[]): Uint8Array {
  const parts: Uint8Array[] = []
  const central: Uint8Array[] = []
  let offset = 0
  for (const e of entries) {
    const flags = e.utf8 ? 0x0800 : 0
    const local = new DataView(new ArrayBuffer(30))
    local.setUint32(0, 0x04034b50, true)
    local.setUint16(4, 20, true)
    local.setUint16(6, flags, true)
    local.setUint16(8, e.method, true)
    local.setUint32(14, crc32(e.data), true)
    local.setUint32(18, e.packed.length, true)
    local.setUint32(22, e.data.length, true)
    local.setUint16(26, e.name.length, true)
    parts.push(new Uint8Array(local.buffer), e.name, e.packed)
    const c = new DataView(new ArrayBuffer(46))
    c.setUint32(0, 0x02014b50, true)
    c.setUint16(4, 20, true)
    c.setUint16(6, 20, true)
    c.setUint16(8, flags, true)
    c.setUint16(10, e.method, true)
    c.setUint32(16, crc32(e.data), true)
    c.setUint32(20, e.packed.length, true)
    c.setUint32(24, e.data.length, true)
    c.setUint16(28, e.name.length, true)
    c.setUint32(42, offset, true)
    central.push(new Uint8Array(c.buffer), e.name)
    offset += 30 + e.name.length + e.packed.length
  }
  const size = central.reduce((n, b) => n + b.length, 0)
  const end = new DataView(new ArrayBuffer(22))
  end.setUint32(0, 0x06054b50, true)
  end.setUint16(8, entries.length, true)
  end.setUint16(10, entries.length, true)
  end.setUint32(12, size, true)
  end.setUint32(16, offset, true)
  const all = [...parts, ...central, new Uint8Array(end.buffer)]
  const out = new Uint8Array(all.reduce((n, b) => n + b.length, 0))
  let at = 0
  for (const b of all) {
    out.set(b, at)
    at += b.length
  }
  return out
}

describe('zip', () => {
  it('crc32 is the zip one', () => {
    expect(crc32(utf8('123456789'))).toBe(0xcbf43926)
  })

  it('what it writes, it reads back: Korean names, a folder, bytes as they were', async () => {
    const png = new Uint8Array([137, 80, 78, 71, 0, 255, 1, 2])
    const blob = makeZip([{ name: 'SCR-0001 주문 등록.md', data: utf8('# 주문 등록\n') }, { name: 'images/21.png', data: png }])
    const back = await readZip(new Uint8Array(await blob.arrayBuffer()))
    expect(back.map((e) => e.name)).toEqual(['SCR-0001 주문 등록.md', 'images/21.png'])
    expect(text(back[0].data)).toBe('# 주문 등록\n')
    expect(back[1].data).toEqual(png)
  })

  it('reads a deflated entry, and a Korean name written without the UTF-8 flag (Windows) as EUC-KR', async () => {
    const md = utf8('## 기능\n'.repeat(50))
    const euckr = new Uint8Array([0xc8, 0xad, 0xb8, 0xe9, 0x2e, 0x6d, 0x64]) // 화면.md
    const zip = otherZip([
      { name: euckr, data: md, packed: await deflateRaw(md), method: 8, utf8: false },
      { name: utf8('images/'), data: new Uint8Array(), packed: new Uint8Array(), method: 0, utf8: true },
      { name: utf8('images/그림.png'), data: new Uint8Array([1, 2, 3]), packed: new Uint8Array([1, 2, 3]), method: 0, utf8: true },
    ])
    const back = await readZip(zip)
    expect(back.map((e) => e.name)).toEqual(['화면.md', 'images/그림.png'])
    expect([...back[0].data]).toEqual([...md])
  })

  it('a file that is not a zip, or a damaged one, says so', async () => {
    await expect(readZip(utf8('# 그냥 글'))).rejects.toThrow('zip 파일을 읽지 못했습니다.')
    const good = new Uint8Array(await makeZip([{ name: 'a.md', data: utf8('a') }]).arrayBuffer())
    const bad = good.slice()
    bad[30 + 4] ^= 0xff // the content no longer matches its CRC
    await expect(readZip(bad)).rejects.toThrow('zip 파일을 읽지 못했습니다.')
  })
})

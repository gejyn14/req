/** A file in a zip: its path inside (folders by `/`) and its bytes. */
export interface ZipEntry {
  name: string
  data: Uint8Array
}

const LOCAL = 0x04034b50
const CENTRAL = 0x02014b50
const END = 0x06054b50
const UTF8_NAMES = 0x0800
const FAIL = 'zip 파일을 읽지 못했습니다.'

let table: Uint32Array | null = null

export function crc32(data: Uint8Array): number {
  if (!table) {
    table = new Uint32Array(256)
    for (let n = 0; n < 256; n++) {
      let c = n
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
      table[n] = c >>> 0
    }
  }
  let c = 0xffffffff
  for (let i = 0; i < data.length; i++) c = table[(c ^ data[i]) & 0xff] ^ (c >>> 8)
  return (c ^ 0xffffffff) >>> 0
}

/** A zip of the files as they are (stored: the pictures in it are compressed already), names in UTF-8. */
export function makeZip(entries: ZipEntry[], at = new Date()): Blob {
  const time = (at.getHours() << 11) | (at.getMinutes() << 5) | (at.getSeconds() >> 1)
  const date = ((Math.max(1980, at.getFullYear()) - 1980) << 9) | ((at.getMonth() + 1) << 5) | at.getDate()
  const parts: Uint8Array[] = []
  const central: Uint8Array[] = []
  let offset = 0
  for (const e of entries) {
    const name = new TextEncoder().encode(e.name)
    const crc = crc32(e.data)
    const local = new DataView(new ArrayBuffer(30))
    local.setUint32(0, LOCAL, true)
    local.setUint16(4, 20, true)
    local.setUint16(6, UTF8_NAMES, true)
    local.setUint16(10, time, true)
    local.setUint16(12, date, true)
    local.setUint32(14, crc, true)
    local.setUint32(18, e.data.length, true)
    local.setUint32(22, e.data.length, true)
    local.setUint16(26, name.length, true)
    parts.push(new Uint8Array(local.buffer), name, e.data)
    const c = new DataView(new ArrayBuffer(46))
    c.setUint32(0, CENTRAL, true)
    c.setUint16(4, 20, true)
    c.setUint16(6, 20, true)
    c.setUint16(8, UTF8_NAMES, true)
    c.setUint16(12, time, true)
    c.setUint16(14, date, true)
    c.setUint32(16, crc, true)
    c.setUint32(20, e.data.length, true)
    c.setUint32(24, e.data.length, true)
    c.setUint16(28, name.length, true)
    c.setUint32(42, offset, true)
    central.push(new Uint8Array(c.buffer), name)
    offset += 30 + name.length + e.data.length
  }
  const size = central.reduce((n, b) => n + b.length, 0)
  const end = new DataView(new ArrayBuffer(22))
  end.setUint32(0, END, true)
  end.setUint16(8, entries.length, true)
  end.setUint16(10, entries.length, true)
  end.setUint32(12, size, true)
  end.setUint32(16, offset, true)
  return new Blob([...parts, ...central, new Uint8Array(end.buffer)].map((b) => b as BlobPart), { type: 'application/zip' })
}

/**
 * The files of a zip (folders left out), stored or deflated. A name without the UTF-8 flag that is not UTF-8 is read
 * as EUC-KR, as Windows writes Korean names. Throws `zip 파일을 읽지 못했습니다.` on anything else.
 */
export async function readZip(bytes: Uint8Array): Promise<ZipEntry[]> {
  try {
    return await read(bytes)
  } catch {
    throw new Error(FAIL)
  }
}

async function read(bytes: Uint8Array): Promise<ZipEntry[]> {
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  let end = -1
  for (let i = bytes.length - 22; i >= Math.max(0, bytes.length - 22 - 65535); i--) {
    if (v.getUint32(i, true) === END) {
      end = i
      break
    }
  }
  if (end < 0) throw new Error('no end record')
  const count = v.getUint16(end + 10, true)
  let at = v.getUint32(end + 16, true)
  const out: ZipEntry[] = []
  for (let n = 0; n < count; n++) {
    if (v.getUint32(at, true) !== CENTRAL) throw new Error('bad central record')
    const flags = v.getUint16(at + 8, true)
    const method = v.getUint16(at + 10, true)
    const crc = v.getUint32(at + 16, true)
    const packed = v.getUint32(at + 20, true)
    const size = v.getUint32(at + 24, true)
    const nameLen = v.getUint16(at + 28, true)
    const extraLen = v.getUint16(at + 30, true)
    const commentLen = v.getUint16(at + 32, true)
    const local = v.getUint32(at + 42, true)
    const name = nameOf(bytes.subarray(at + 46, at + 46 + nameLen), (flags & UTF8_NAMES) !== 0)
    at += 46 + nameLen + extraLen + commentLen
    if (name.endsWith('/')) continue
    if (flags & 1) throw new Error('encrypted')
    if (v.getUint32(local, true) !== LOCAL) throw new Error('bad local record')
    const start = local + 30 + v.getUint16(local + 26, true) + v.getUint16(local + 28, true)
    const raw = bytes.subarray(start, start + packed)
    if (raw.length !== packed) throw new Error('cut short')
    const data = method === 0 ? raw.slice() : method === 8 ? await inflate(raw) : null
    if (!data || data.length !== size || crc32(data) !== crc) throw new Error('bad entry')
    out.push({ name, data })
  }
  return out
}

function nameOf(raw: Uint8Array, utf8: boolean): string {
  if (utf8) return new TextDecoder().decode(raw)
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(raw)
  } catch {
    return new TextDecoder('euc-kr').decode(raw)
  }
}

async function inflate(raw: Uint8Array): Promise<Uint8Array> {
  const stream = new ReadableStream<BufferSource>({
    start(c) {
      c.enqueue(raw as BufferSource)
      c.close()
    },
  }).pipeThrough(new DecompressionStream('deflate-raw'))
  return new Uint8Array(await new Response(stream).arrayBuffer())
}

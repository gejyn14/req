import { crc32, inflateRawSync } from 'node:zlib'

/**
 * Just enough of xlsx for an e2e to change cells of a file the app exported, as a person would in Excel: read the zip,
 * put new text in cells found by a header label and a value in their row, write the zip again (entries stored).
 */

function unzip(buf: Buffer): Map<string, Buffer> {
  let end = buf.length - 22
  while (end >= 0 && buf.readUInt32LE(end) !== 0x06054b50) end--
  if (end < 0) throw new Error('not a zip')
  const count = buf.readUInt16LE(end + 10)
  let at = buf.readUInt32LE(end + 16)
  const out = new Map<string, Buffer>()
  for (let i = 0; i < count; i++) {
    const method = buf.readUInt16LE(at + 10)
    const size = buf.readUInt32LE(at + 20)
    const nameLen = buf.readUInt16LE(at + 28)
    const skip = nameLen + buf.readUInt16LE(at + 30) + buf.readUInt16LE(at + 32)
    const local = buf.readUInt32LE(at + 42)
    const name = buf.toString('utf8', at + 46, at + 46 + nameLen)
    const from = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28)
    const data = buf.subarray(from, from + size)
    out.set(name, method === 0 ? Buffer.from(data) : inflateRawSync(data))
    at += 46 + skip
  }
  return out
}

function zip(files: Map<string, Buffer>): Buffer {
  const DATE = ((2026 - 1980) << 9) | (1 << 5) | 1
  const parts: Buffer[] = []
  const central: Buffer[] = []
  let offset = 0
  for (const [name, data] of files) {
    const n = Buffer.from(name, 'utf8')
    const crc = crc32(data)
    const local = Buffer.alloc(30)
    local.writeUInt32LE(0x04034b50, 0)
    local.writeUInt16LE(20, 4)
    local.writeUInt16LE(0x0800, 6) // names in UTF-8
    local.writeUInt16LE(DATE, 12)
    local.writeUInt32LE(crc, 14)
    local.writeUInt32LE(data.length, 18)
    local.writeUInt32LE(data.length, 22)
    local.writeUInt16LE(n.length, 26)
    parts.push(local, n, data)
    const c = Buffer.alloc(46)
    c.writeUInt32LE(0x02014b50, 0)
    c.writeUInt16LE(20, 4)
    c.writeUInt16LE(20, 6)
    c.writeUInt16LE(0x0800, 8)
    c.writeUInt16LE(DATE, 14)
    c.writeUInt32LE(crc, 16)
    c.writeUInt32LE(data.length, 20)
    c.writeUInt32LE(data.length, 24)
    c.writeUInt16LE(n.length, 28)
    c.writeUInt32LE(offset, 42)
    central.push(c, n)
    offset += 30 + n.length + data.length
  }
  const dir = Buffer.concat(central)
  const end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50, 0)
  end.writeUInt16LE(files.size, 8)
  end.writeUInt16LE(files.size, 10)
  end.writeUInt32LE(dir.length, 12)
  end.writeUInt32LE(offset, 16)
  return Buffer.concat([...parts, dir, end])
}

const unescape = (s: string) => s.replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
  .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(Number(d)))
  .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&')
const escape = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
const texts = (xml: string) => [...xml.matchAll(/<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g)].map((m) => unescape(m[1])).join('')

/** One cell to change: in the column whose header reads `column`, on the row that has a cell reading `row`. */
export interface CellEdit {
  row: string
  column: string
  text: string
}

/** The workbook with the first sheet's cells changed. */
export function withCells(xlsx: Buffer, edits: CellEdit[]): Buffer {
  const files = unzip(xlsx)
  const path = 'xl/worksheets/sheet1.xml'
  let sheet = files.get(path)!.toString('utf8')
  const shared = files.has('xl/sharedStrings.xml')
    ? [...files.get('xl/sharedStrings.xml')!.toString('utf8').matchAll(/<si>([\s\S]*?)<\/si>/g)].map((m) => texts(m[1]))
    : []
  const cells = [...sheet.matchAll(/<c r="([A-Z]+)(\d+)"([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)].map((m) => {
    const inner = m[4] ?? ''
    const text = /t="s"/.test(m[3]) ? shared[Number(/<v>(\d+)<\/v>/.exec(inner)?.[1])] ?? ''
      : /t="inlineStr"/.test(m[3]) ? texts(inner) : unescape(/<v>([\s\S]*?)<\/v>/.exec(inner)?.[1] ?? '')
    return { whole: m[0], col: m[1], row: m[2], text }
  })
  for (const e of edits) {
    const head = cells.find((c) => c.text === e.column)
    const at = cells.find((c) => c.text === e.row)
    if (!head || !at) throw new Error(`no cell for ${e.row} / ${e.column}`)
    const cell = cells.find((c) => c.col === head.col && c.row === at.row)
    if (!cell) throw new Error(`no ${head.col}${at.row} to change`)
    sheet = sheet.replace(cell.whole, `<c r="${cell.col}${cell.row}" t="inlineStr"><is><t>${escape(e.text)}</t></is></c>`)
  }
  files.set(path, Buffer.from(sheet, 'utf8'))
  return zip(files)
}

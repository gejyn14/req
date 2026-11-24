/**
 * Excel's text clipboard. Rows end with \r\n or \n, cells are separated by \t. A cell that starts with `"` and whose
 * closing `"` ends the cell is quoted: it may hold tabs and line breaks, and `""` inside it is one `"`. A quote that does
 * not close a whole cell is plain text (Excel copies `5" floppy` as is). One trailing line break is dropped.
 */
export function parseTsv(text: string): string[][] {
  const s = text.endsWith('\r\n') ? text.slice(0, -2) : text.endsWith('\n') ? text.slice(0, -1) : text
  const rows: string[][] = []
  let row: string[] = []
  let i = 0
  for (;;) {
    let cell: string
    const quoted = s[i] === '"' ? readQuoted(s, i) : null
    if (quoted) {
      cell = quoted.value
      i = quoted.next
    } else {
      let j = i
      while (j < s.length && s[j] !== '\t' && s[j] !== '\n' && !(s[j] === '\r' && s[j + 1] === '\n')) j++
      cell = s.slice(i, j)
      i = j
    }
    row.push(cell)
    if (i >= s.length) break
    if (s[i] === '\t') {
      i++
      continue
    }
    i += s[i] === '\r' ? 2 : 1 // a row break
    rows.push(row)
    row = []
  }
  rows.push(row)
  return rows
}

/** The quoted cell at `i`, or null when its closing quote is missing or does not end the cell. */
function readQuoted(s: string, i: number): { value: string; next: number } | null {
  let value = ''
  let j = i + 1
  while (j < s.length) {
    if (s[j] !== '"') {
      value += s[j++]
      continue
    }
    if (s[j + 1] === '"') {
      value += '"'
      j += 2
      continue
    }
    const after = s[j + 1]
    const ends = after === undefined || after === '\t' || after === '\n' || (after === '\r' && s[j + 2] === '\n')
    return ends ? { value, next: j + 1 } : null
  }
  return null
}

/** Cells holding a tab, a line break or `"` are quoted with `"` doubled; rows are joined with \r\n. */
export function toTsv(rows: string[][]): string {
  return rows.map((r) => r.map(quote).join('\t')).join('\r\n')
}

function quote(cell: string): string {
  return /[\t\r\n"]/.test(cell) ? `"${cell.replace(/"/g, '""')}"` : cell
}

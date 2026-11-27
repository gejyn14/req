// Every Korean string a person can see: web text, attributes and literals, the server's messages and Excel names, the help.
// Run `node scripts/ui-strings.ts [out.tsv]` from web/ for the table; glossary.test.ts reads the same rows.
import { readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import ts from 'typescript'

export type Kind = 'jsx' | 'attr' | 'literal' | 'template' | 'java' | 'sql'

export interface UiString {
  file: string
  line: number
  kind: Kind
  /** The JSX attribute or object key the string is given to, when there is one (aria-label, title, label, text, …). */
  slot: string
  text: string
}

const HANGUL = /[ㄱ-ㆎ가-힣]/
const ENTITIES: Record<string, string> = { lsquo: '‘', rsquo: '’', ldquo: '“', rdquo: '”', nbsp: ' ', amp: '&', lt: '<', gt: '>', middot: '·', hellip: '…' }
const repo = join(import.meta.dirname, '..', '..')

function walk(dir: string, keep: (f: string) => boolean): string[] {
  const out: string[] = []
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name)
    if (e.isDirectory()) out.push(...walk(p, keep))
    else if (keep(p)) out.push(p)
  }
  return out.sort()
}

function slotOf(node: ts.Node): string {
  for (let p = node.parent; p; p = p.parent) {
    if (ts.isJsxAttribute(p)) return p.name.getText()
    if (ts.isPropertyAssignment(p)) return p.name.getText().replace(/^['"]|['"]$/g, '')
    if (ts.isCallExpression(p)) return p.expression.getText().split('.').pop() ?? ''
    if (ts.isVariableDeclaration(p)) return p.name.getText()
    if (ts.isJsxElement(p) || ts.isJsxSelfClosingElement(p) || ts.isBlock(p) || ts.isSourceFile(p)) return ''
  }
  return ''
}

function inType(node: ts.Node): boolean {
  for (let p = node.parent; p; p = p.parent) {
    if (ts.isTypeNode(p) && !ts.isLiteralTypeNode(node.parent)) return true
    if (ts.isLiteralTypeNode(p)) return true
    if (ts.isImportDeclaration(p) || ts.isExportDeclaration(p)) return true
    if (ts.isExpression(p) || ts.isStatement(p)) return false
  }
  return false
}

export function webStrings(): UiString[] {
  const src = join(repo, 'web', 'src')
  const files = walk(src, (f) => /\.tsx?$/.test(f) && !/\.test\.tsx?$/.test(f) && !f.endsWith('.d.ts'))
  const rows: UiString[] = []
  for (const f of files) {
    const text = readFileSync(f, 'utf8')
    if (!HANGUL.test(text)) continue
    const sf = ts.createSourceFile(f, text, ts.ScriptTarget.Latest, true, f.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS)
    const file = relative(repo, f)
    const add = (node: ts.Node, kind: Kind, s: string) => {
      if (!HANGUL.test(s)) return
      const line = sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1
      rows.push({ file, line, kind, slot: slotOf(node), text: s.replace(/\s+/g, ' ').trim() })
    }
    const visit = (node: ts.Node) => {
      if (ts.isJsxText(node)) add(node, 'jsx', node.text.replace(/&(\w+);/g, (m, e: string) => ENTITIES[e] ?? m))
      else if ((ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) && !inType(node)) {
        add(node, ts.isJsxAttribute(node.parent) ? 'attr' : 'literal', node.text)
      } else if (ts.isTemplateExpression(node)) {
        add(node, 'template', node.head.text + node.templateSpans.map((s) => '{' + s.expression.getText(sf) + '}' + s.literal.text).join(''))
        node.templateSpans.forEach((s) => visit(s.expression))
        return
      }
      ts.forEachChild(node, visit)
    }
    visit(sf)
  }
  return rows
}

/** Java string literals and text blocks outside comments, with the source line as the slot for context. The dev seed is left out. */
export function javaStrings(): UiString[] {
  const files = walk(join(repo, 'server', 'src', 'main', 'java'), (f) => f.endsWith('.java') && !f.includes('/req/dev/'))
  const rows: UiString[] = []
  for (const f of files) {
    const s = readFileSync(f, 'utf8')
    if (!HANGUL.test(s)) continue
    const file = relative(repo, f)
    const lines = s.split('\n')
    let i = 0
    let line = 1
    const take = (start: number, body: string) => {
      if (!HANGUL.test(body)) return
      const src = lines[start - 1].trim()
      if (/^\s*(log|LOG)\./.test(src) || /\blog\.(info|warn|debug|error|trace)\(/.test(src)) return
      rows.push({ file, line: start, kind: 'java', slot: src.slice(0, 80), text: body.replace(/\s+/g, ' ').trim() })
    }
    while (i < s.length) {
      const c = s[i]
      if (c === '\n') { line++; i++; continue }
      if (c === '/' && s[i + 1] === '/') { while (i < s.length && s[i] !== '\n') i++; continue }
      if (c === '/' && s[i + 1] === '*') {
        const end = s.indexOf('*/', i + 2)
        const stop = end < 0 ? s.length : end + 2
        for (let k = i; k < stop; k++) if (s[k] === '\n') line++
        i = stop
        continue
      }
      if (c === "'") { i += s[i + 1] === '\\' ? 4 : 3; continue }
      if (c === '"' && s.startsWith('"""', i)) {
        const start = line
        const end = s.indexOf('"""', i + 3)
        const body = s.slice(i + 3, end)
        for (const k of body) if (k === '\n') line++
        take(start, body)
        i = end + 3
        continue
      }
      if (c === '"') {
        let j = i + 1
        let body = ''
        while (j < s.length && s[j] !== '"') {
          if (s[j] === '\\') { body += s[j + 1] === 'n' ? '\n' : s[j + 1]; j += 2 } else body += s[j++]
        }
        take(line, body)
        i = j + 1
        continue
      }
      i++
    }
  }
  return rows
}

/** Seeded names in migrations (template fields, statuses). A migration already applied can't change; a new one can. */
export function sqlStrings(): UiString[] {
  const files = walk(join(repo, 'server', 'src', 'main', 'resources', 'db', 'migration'), (f) => f.endsWith('.sql'))
  const rows: UiString[] = []
  for (const f of files) {
    const file = relative(repo, f)
    readFileSync(f, 'utf8').split('\n').forEach((l, n) => {
      const code = l.replace(/--.*$/, '')
      for (const m of code.matchAll(/'((?:[^']|'')*)'/g)) {
        if (HANGUL.test(m[1])) rows.push({ file, line: n + 1, kind: 'sql', slot: '', text: m[1].replace(/''/g, "'") })
      }
    })
  }
  return rows
}

export function uiStrings(): UiString[] {
  return [...webStrings(), ...javaStrings(), ...sqlStrings()]
}

if (import.meta.main) {
  const rows = uiStrings()
  const tsv = ['file\tline\tkind\tslot\ttext', ...rows.map((r) => [r.file, r.line, r.kind, r.slot.replace(/\t/g, ' '), r.text].join('\t'))].join('\n') + '\n'
  const out = process.argv[2]
  if (out) writeFileSync(out, tsv)
  else process.stdout.write(tsv)
  const by = new Map<string, number>()
  for (const r of rows) by.set(r.kind, (by.get(r.kind) ?? 0) + 1)
  process.stderr.write(`${rows.length} strings: ${[...by].map(([k, n]) => `${k} ${n}`).join(', ')}\n`)
}

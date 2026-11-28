// Every dialog, confirm, menu, popover, toast, drawer, tab set and form under web/src, and how each opens, closes, traps
// and returns focus, with its loading and error states. Run `node scripts/surfaces.ts [out.md]` from web/ for the table;
// surfaces.test.ts holds the rules the table must keep.
import { readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import ts from 'typescript'

export type Kind = 'dialog' | 'confirm' | 'menu' | 'popover' | 'listbox' | 'toast' | 'drawer' | 'tabs' | 'form'

export interface Surface {
  file: string
  line: number
  /** The component that renders it. */
  owner: string
  kind: Kind
  /** What it is built on: a shared component (`ui:Dialog`), a native element, or the screen's own markup. */
  base: string
  esc: string
  outside: string
  trap: string
  firstFocus: string
  returnFocus: string
  loading: string
  error: string
}

const web = join(import.meta.dirname, '..')
/** The shared components every screen uses: their own markup is the one way, not a copy. */
export const SHARED_DIR = 'src/ui/'
const SHARED: Record<string, Kind> = { Dialog: 'dialog', FormDialog: 'dialog', ConfirmDialog: 'confirm', Popup: 'popover', Tablist: 'tabs' }

function walk(dir: string): string[] {
  const out: string[] = []
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name)
    if (e.isDirectory()) out.push(...walk(p))
    else if (/\.tsx?$/.test(p) && !/\.test\.tsx?$/.test(p) && !p.endsWith('.d.ts')) out.push(p)
  }
  return out.sort()
}

const attr = (el: ts.JsxOpeningLikeElement, name: string): string | null => {
  for (const a of el.attributes.properties) {
    if (!ts.isJsxAttribute(a) || a.name.getText() !== name) continue
    if (!a.initializer) return ''
    return ts.isStringLiteral(a.initializer) ? a.initializer.text : a.initializer.getText()
  }
  return null
}

/** The function component (or hook) an element sits in, and its source text. */
function ownerOf(node: ts.Node): { name: string; text: string } {
  let best: ts.Node | null = null
  let name = '(module)'
  for (let p = node.parent; p; p = p.parent) {
    if (ts.isFunctionDeclaration(p) && p.name) {
      best = p
      name = p.name.text
    } else if ((ts.isArrowFunction(p) || ts.isFunctionExpression(p)) && ts.isVariableDeclaration(p.parent) && /^[A-Zu]/.test(p.parent.name.getText())) {
      best = p
      name = p.parent.name.getText()
    } else if (ts.isMethodDeclaration(p) && p.name) {
      best = p
      name = p.name.getText()
    }
    if (best && /^[A-Z]/.test(name)) break
  }
  return { name, text: (best ?? node.getSourceFile()).getText() }
}

const has = (text: string, re: RegExp) => re.test(text)

function signals(kind: Kind, base: string, text: string): Omit<Surface, 'file' | 'line' | 'owner' | 'kind' | 'base'> {
  const shared = base.startsWith('ui:')
  const native = base === '<dialog>.showModal' || shared && (kind === 'dialog' || kind === 'confirm')
  const esc = native ? 'native cancel' : has(text, /['"]Escape['"]|keymap\.(close\w+|commentCancel)/) ? 'own key handler' : shared ? 'shared' : 'none'
  const outside = has(text, /e\.target === e\.currentTarget/) ? 'backdrop press'
    : has(text, /addEventListener\(['"](mousedown|pointerdown|click)['"]/) ? 'document press'
      : has(text, /onBlur=/) && kind !== 'form' ? 'blur' : shared ? 'shared' : 'none'
  const trap = native ? 'native (inert page)' : has(text, /aria-modal/) ? 'none (aria-modal only)' : '-'
  const firstFocus = has(text, /data-autofocus/) ? 'data-autofocus' : has(text, /autoFocus/) ? 'autoFocus'
    : has(text, /\.focus\(\)/) ? 'script .focus()' : shared ? 'shared' : 'none'
  const returnFocus = shared ? 'shared (to opener)' : base === '<dialog>.showModal' ? 'browser' : has(text, /(button|trigger|opener|anchor)\w*\.current\??\.focus\(/) ? 'own script' : 'none'
  const loading = (text.match(/['">]([^'"<>{}]*?(?:불러오는|읽는|보내는|저장하는|처리하는|올리는|만드는|여는|찾는|가져오는) 중[^'"<>{}]*)/) ?? [])[1]?.trim() ?? '-'
  const error = has(text, /className="error"[^>]*role="alert"|role="alert"[^>]*className="error"/) ? 'error + role=alert'
    : has(text, /className="error"/) ? 'error, not announced' : has(text, /<ErrorNote|<Loading/) ? 'shared' : '-'
  return { esc, outside, trap, firstFocus, returnFocus, loading, error }
}

export function surfaces(): Surface[] {
  const rows: Surface[] = []
  for (const f of walk(join(web, 'src'))) {
    const file = relative(web, f)
    const inShared = file.startsWith(SHARED_DIR)
    const text = readFileSync(f, 'utf8')
    const sf = ts.createSourceFile(f, text, ts.ScriptTarget.Latest, true, f.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS)
    const fromShared = new Set<string>()
    for (const st of sf.statements) {
      if (!ts.isImportDeclaration(st) || !/\/ui\//.test((st.moduleSpecifier as ts.StringLiteral).text)) continue
      const named = st.importClause?.namedBindings
      if (named && ts.isNamedImports(named)) named.elements.forEach((e) => fromShared.add(e.name.text))
    }
    const add = (node: ts.Node, kind: Kind, base: string) => {
      const o = ownerOf(node)
      rows.push({ file, line: sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1, owner: o.name, kind, base, ...signals(kind, base, o.text) })
    }
    const visit = (node: ts.Node) => {
      if (ts.isCallExpression(node) && node.expression.getText(sf) === 'window.confirm') add(node, 'confirm', 'window.confirm')
      if (ts.isCallExpression(node) && node.expression.getText(sf) === 'useState' && ts.isVariableDeclaration(node.parent)
        && ts.isArrayBindingPattern(node.parent.name) && /^\[confirm/i.test(node.parent.name.getText(sf))) add(node, 'confirm', 'two-step button')
      if ((ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) && !inShared) {
        const tag = node.tagName.getText(sf)
        const role = attr(node, 'role') ?? ''
        const cls = attr(node, 'className') ?? ''
        const tokens = cls.replace(/[`'"{}$]/g, ' ').split(/\s+/)
        if (SHARED[tag] && fromShared.has(tag)) add(node, tag === 'Popup' && /menu/.test(role) ? 'menu' : SHARED[tag], `ui:${tag}`)
        else if (/^Confirm/.test(tag)) add(node, 'confirm', `own ${tag}`)
        else if (tag === 'dialog') add(node, 'dialog', has(text, /showModal\(\)/) ? '<dialog>.showModal' : '<dialog>.show')
        else if (/alertdialog|['"]dialog['"]|^dialog$/.test(role) && !/menu/.test(role)) {
          if (has(cls, /\b(dialog|imgview)\b/) || attr(node, 'aria-modal')) add(node, 'dialog', 'div + backdrop')
          else add(node, 'popover', 'div role=dialog')
        } else if (/\bmenu\b(?!item)/.test(role)) add(node, 'menu', 'div role=menu')
        else if (role === 'listbox') add(node, 'listbox', 'ul role=listbox')
        else if (role === 'tablist') add(node, 'tabs', 'div role=tablist')
        else if (tokens.includes('toasts')) add(node, 'toast', 'NotifyProvider')
        else if ((tokens.includes('drawer') || tokens.includes('detail')) && /^(aside|section|Root)$/.test(tag)) add(node, 'drawer', tag)
        else if (tag === 'form') add(node, 'form', '<form>')
        const pop = attr(node, 'popover')
        if (pop !== null) add(node, 'popover', `popover=${pop || 'auto'}`)
      }
      ts.forEachChild(node, visit)
    }
    visit(sf)
  }
  return rows
}

export interface State {
  file: string
  line: number
  kind: 'loading' | 'error'
  /** How it is drawn: the element and class, or the shared component. */
  how: string
  text: string
}

const LOADING = /(불러오는|읽는|가져오는|찾는) 중/

/** Every loading line and error line a screen draws, and how. */
export function states(): State[] {
  const rows: State[] = []
  for (const f of walk(join(web, 'src'))) {
    if (!f.endsWith('.tsx')) continue
    const file = relative(web, f)
    const sf = ts.createSourceFile(f, readFileSync(f, 'utf8'), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX)
    const visit = (node: ts.Node) => {
      if (ts.isJsxElement(node) || ts.isJsxSelfClosingElement(node)) {
        const open = ts.isJsxElement(node) ? node.openingElement : node
        const tag = open.tagName.getText(sf)
        const line = sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1
        const cls = attr(open, 'className') ?? ''
        const role = attr(open, 'role')
        const body = ts.isJsxElement(node) ? node.children.map((c) => c.getText(sf)).join('') : ''
        const how = `<${tag}${cls ? ` .${cls}` : ''}${role ? ` role=${role}` : ''}>`
        if (tag === 'Loading' || tag === 'ErrorNote') rows.push({ file, line, kind: tag === 'Loading' ? 'loading' : 'error', how: `ui:${tag}`, text: body || (attr(open, 'what') ?? '') })
        else if (/^(p|span|div|li|td)$/.test(tag) && LOADING.test(body) && !/[<{]/.test(body.replace(/\{['"][^'"]*['"]\}/g, ''))) rows.push({ file, line, kind: 'loading', how, text: body.trim() })
        else if (/^(p|span|div)$/.test(tag) && /^['"`]?error\b|\serror\b/.test(cls) && !cls.includes('${')) rows.push({ file, line, kind: 'error', how, text: body.trim().slice(0, 40) })
      }
      ts.forEachChild(node, visit)
    }
    visit(sf)
  }
  return rows
}

/** Rows that differ only by file and line count once: the groups the report compares. */
export function groups(rows: Surface[]): { key: string; n: number; where: string[] }[] {
  const by = new Map<string, Surface[]>()
  for (const r of rows) {
    const key = [r.kind, r.base, r.esc, r.outside, r.trap, r.firstFocus, r.returnFocus].join(' | ')
    by.set(key, [...(by.get(key) ?? []), r])
  }
  return [...by].map(([key, rs]) => ({ key, n: rs.length, where: rs.map((r) => `${r.owner} (${r.file}:${r.line})`) }))
    .sort((a, b) => a.key.localeCompare(b.key))
}

export function table(rows: Surface[], st: State[] = []): string {
  const head = '| kind | owner | where | base | Esc | outside | trap | first focus | focus back | loading | error |'
  const line = (r: Surface) => `| ${r.kind} | ${r.owner} | ${r.file}:${r.line} | ${r.base} | ${r.esc} | ${r.outside} | ${r.trap} | ${r.firstFocus} | ${r.returnFocus} | ${r.loading} | ${r.error} |`
  const count = new Map<Kind, number>()
  for (const r of rows) count.set(r.kind, (count.get(r.kind) ?? 0) + 1)
  return [
    `${rows.length} surfaces: ${[...count].map(([k, n]) => `${k} ${n}`).join(', ')}`,
    '',
    head,
    head.replace(/[^|]+/g, '---'),
    ...rows.map(line),
    '',
    '| n | kind, base, Esc, outside, trap, first focus, focus back |',
    '|---|---|',
    ...groups(rows).map((g) => `| ${g.n} | ${g.key.replace(/\|/g, '·')} |`),
    '',
    `${st.length} loading and error lines, by how they are drawn:`,
    '',
    '| n | kind | how | texts |',
    '|---|---|---|---|',
    ...stateGroups(st).map((g) => `| ${g.n} | ${g.kind} | ${g.how} | ${g.texts.join(' / ').slice(0, 120)} |`),
  ].join('\n') + '\n'
}

export function stateGroups(st: State[]): { kind: string; how: string; n: number; texts: string[] }[] {
  const by = new Map<string, State[]>()
  for (const r of st) by.set(`${r.kind}\t${r.how}`, [...(by.get(`${r.kind}\t${r.how}`) ?? []), r])
  return [...by].map(([k, rs]) => {
    const [kind, how] = k.split('\t')
    return { kind, how, n: rs.length, texts: [...new Set(rs.map((r) => r.text))] }
  }).sort((a, b) => a.kind.localeCompare(b.kind) || b.n - a.n)
}

if (import.meta.main) {
  const md = table(surfaces(), states())
  const out = process.argv[2]
  if (out) writeFileSync(out, md)
  else process.stdout.write(md)
}

import { beforeAll, describe, expect, it } from 'vitest'

/** Every stylesheet of the app, by its path under src/ (vitest gives CSS imports back empty, so they are read as files). */
let sheets: { path: string; text: string }[] = []

interface Entry { name: string; isDirectory(): boolean }
interface Fs {
  readdirSync(p: string, o: { withFileTypes: true }): Entry[]
  readFileSync(p: string, e: 'utf8'): string
}

beforeAll(async () => {
  // Vitest runs in web/; the name in a variable keeps tsc (no node types here) and Vite's import analysis out of it.
  const nodeFs = 'node:fs'
  const fs = (await import(/* @vite-ignore */ nodeFs)) as Fs
  const walk = (dir: string): string[] => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = `${dir}/${e.name}`
    return e.isDirectory() ? walk(p) : p.endsWith('.css') ? [p] : []
  })
  sheets = walk('src').map((p) => ({ path: p, text: fs.readFileSync(p, 'utf8') }))
})

/** The rules of a stylesheet: each selector with its declarations (comments taken out, one level of @media looked into). */
function rules(css: string): { selector: string; body: string }[] {
  const plain = css.replace(/\/\*[\s\S]*?\*\//g, '')
  return [...plain.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map((m) => ({ selector: m[1].trim(), body: m[2] }))
}

describe('the Screen rules (docs/DEVELOPMENT.md), as the stylesheets keep them', () => {
  it('no coloured bar down one side of a box: a tint says it, except a quote\'s rule', () => {
    expect(sheets.length).toBeGreaterThan(3)
    const bars = sheets.flatMap(({ path, text }) => rules(text)
      .filter((r) => !/\.cquote|blockquote/.test(r.selector))
      .filter((r) => /border-left:\s*[2-9]px\s+solid\s+var\(--|border-left-color:\s*var\(--/.test(r.body))
      .map((r) => `${path}: ${r.selector}`))
    expect(bars).toEqual([])
  })
})

import { beforeAll, describe, expect, it } from 'vitest'

// Vitest hands CSS imports over empty, even with ?raw, so read the file itself (vitest runs in web/).
let tokensCss = ''
beforeAll(async () => {
  const nodeFs = 'node:fs'
  const fs = (await import(/* @vite-ignore */ nodeFs)) as { readFileSync(p: string, e: 'utf8'): string }
  tokensCss = fs.readFileSync('src/styles/tokens.css', 'utf8')
})

/** Every `--name: value;` in :root, in source order. */
function tokens(): Map<string, string> {
  const out = new Map<string, string>()
  for (const m of tokensCss.matchAll(/(--[\w-]+)\s*:\s*([^;]+);/g)) out.set(m[1], m[2].trim())
  return out
}

function luminance(hex: string): number {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255)
  const lin = (c: number) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4)
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b)
}

function contrast(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x)
  return (hi + 0.05) / (lo + 0.05)
}

describe('tokens.css', () => {
  it('has no token that refers to itself, which CSS drops as a cycle', () => {
    expect(tokens().size).toBeGreaterThan(20)
    for (const [name, value] of tokens()) expect(value, name).not.toContain(`var(${name})`)
  })

  // The mark is the only thing that shows a comment is there: the tint under it is 1.14:1 on white.
  it('draws the comment mark at 3:1 on white and on the tint it sits on (WCAG 1.4.11)', () => {
    const t = tokens()
    const mark = t.get('--comment-mark') ?? ''
    expect(mark).toMatch(/^#[0-9a-f]{6}$/i)
    expect(contrast(mark, t.get('--surface') ?? '')).toBeGreaterThanOrEqual(3)
    expect(contrast(mark, t.get('--warn-weak') ?? '')).toBeGreaterThanOrEqual(3)
  })
})

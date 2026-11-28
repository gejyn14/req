// @vitest-environment node
import { existsSync, readdirSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { GUIDES } from '../src/help/guides'

const DIR = fileURLToPath(new URL('../public/guide/', import.meta.url))
const used = new Set(GUIDES.flatMap((g) => g.steps.flatMap((s) => (s.shot ? [s.shot] : []))))

describe('상황별 안내', () => {
  it('shows a picture for every step that names one', () => {
    expect([...used].filter((s) => !existsSync(`${DIR}${s}.jpg`))).toEqual([])
  })

  it('ships no picture that no step shows', () => {
    const files = existsSync(DIR) ? readdirSync(DIR).filter((f) => f.endsWith('.jpg')) : []
    expect(files.filter((f) => !used.has(f.replace(/\.jpg$/, '')))).toEqual([])
  })

  it('gives each picture a description and each guide an anchor of its own', () => {
    expect(GUIDES.flatMap((g) => g.steps).filter((s) => s.shot && !s.alt)).toEqual([])
    expect(new Set(GUIDES.map((g) => g.id)).size).toBe(GUIDES.length)
    expect(GUIDES.every((g) => g.id.startsWith('guide-'))).toBe(true)
  })
})

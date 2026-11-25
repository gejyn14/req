import { describe, expect, it } from 'vitest'
import { allowedHref, projectText, type RichNode } from './value'
import fixtureText from '../../../server/src/test/resources/richtext/projection.json?raw'

/**
 * The same file the server's RichTextTest checks req.template.RichText against: the text of each document, and the
 * links either side allows. The editor's text before the server answers, and the links it lets a user make, follow it.
 */
interface Fixture {
  cases: { name: string; doc: RichNode; text: string }[]
  hrefs: { allowed: string[]; refused: string[] }
}

const fixture = JSON.parse(fixtureText) as Fixture

describe('the shared rich text fixture', () => {
  it.each(fixture.cases.map((c) => [c.name, c] as const))('%s', (_, c) => {
    expect(projectText(c.doc)).toBe(c.text)
  })

  it('allows the links the server allows', () => {
    expect(fixture.hrefs.allowed.filter((h) => !allowedHref(h))).toEqual([])
  })

  it('refuses the links the server refuses', () => {
    expect(fixture.hrefs.refused.filter(allowedHref)).toEqual([])
  })
})

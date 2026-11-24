import { describe, expect, it } from 'vitest'
import type { FieldType, ResolvedTemplate } from '../api/types'
import type { Meta } from '../meta'
import { buildColumns } from './columns'
import fixtureText from '../../../server/src/test/resources/export/columns.json?raw'

/**
 * The same file the server's ColumnsFixtureTest checks req.excel.ExportColumns against: the meta and template inputs, and
 * the keys and labels expected. A core label changed in columns.ts (or in the Java mirror) fails one of the two tests.
 */
interface Fixture {
  bizSelected: number
  itemTypes: { code: string; label: string; kind: 'REQUIREMENT' | 'DELIVERABLE' | 'CHILD'; parent: string | null }[]
  linkTypes: { code: string; forwardLabel: string; reverseLabel: string; lateral: boolean; pairs: [string, string][] }[]
  cases: {
    type: string
    statuses: boolean
    fields: { key: string; label: string; type: FieldType; bizId: number | null }[]
    columns: { key: string; label: string }[]
  }[]
}

const fixture: Fixture = JSON.parse(fixtureText)

const meta = {
  itemTypes: fixture.itemTypes.map((t) => ({ ...t, autoPrefix: '', defaultStatuses: [] })),
  linkTypes: fixture.linkTypes.map((l) => ({ ...l, maxIncomingPerTarget: null, attrKeys: [] })),
  roles: [],
  fieldTypes: [],
  build: 'test',
} as unknown as Meta

describe('buildColumns against the server fixture (export columns)', () => {
  it('covers the types the export mirror has to get right', () => {
    expect(fixture.cases.map((c) => c.type)).toEqual(expect.arrayContaining(['SCREEN', 'SCREEN_IO', 'TABLE_COLUMN', 'ENTITY', 'BA_REQ', 'GOAL']))
  })

  for (const c of fixture.cases) {
    it(`${c.type}: same keys and labels, in the same order`, () => {
      const template: ResolvedTemplate = {
        type: c.type, version: 1, statuses: c.statuses ? ['작성중'] : [],
        fields: c.fields.map((f) => ({ ...f, options: {}, required: false })),
      }
      const cols = buildColumns(meta, template, c.type, fixture.bizSelected).map(({ key, label }) => ({ key, label }))
      expect(cols).toEqual(c.columns)
    })
  }
})

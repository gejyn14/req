// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { states, surfaces } from './surfaces.ts'

const rows = surfaces()
const where = (kind: string) => rows.filter((r) => r.kind === kind)

describe('the inventory of dialogs, menus and the rest', () => {
  it('finds each kind where the app draws one', () => {
    expect(where('dialog').length).toBeGreaterThan(5)
    expect(where('menu').some((r) => r.file === 'src/grid/ColumnMenu.tsx')).toBe(true)
    expect(where('toast').map((r) => r.owner)).toEqual(['NotifyProvider'])
    expect(where('tabs').some((r) => r.file === 'src/panels/DetailPanel.tsx')).toBe(true)
    expect(where('drawer').some((r) => r.file === 'src/panels/DetailPanel.tsx')).toBe(true)
    expect(where('form').some((r) => r.file === 'src/pages/LoginPage.tsx')).toBe(true)
  })

  it('reads loading and error lines', () => {
    const st = states()
    expect(st.some((s) => s.kind === 'loading' && s.text.includes('불러오는 중'))).toBe(true)
    expect(st.some((s) => s.kind === 'error')).toBe(true)
  })
})

describe('one way each', () => {
  const own = (kinds: string[]) => rows.filter((r) => kinds.includes(r.kind) && !r.base.startsWith('ui:')).map((r) => `${r.file}:${r.line} ${r.owner} ${r.base}`)

  it('builds every dialog and every question before an action on the one dialog', () => {
    expect(own(['dialog', 'confirm'])).toEqual([])
  })

  it('builds every menu and popover on the one popup, and every tab set on the one tablist', () => {
    expect(own(['menu', 'popover', 'tabs'])).toEqual([])
  })

  it('draws every loading line and every error line with the one Loading and the one ErrorNote', () => {
    expect(states().filter((s) => !s.how.startsWith('ui:')).map((s) => `${s.file}:${s.line} ${s.how} ${s.text}`)).toEqual([])
  })
})

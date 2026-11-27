import { afterEach, describe, expect, it, vi } from 'vitest'
import { api } from '../api/http'
import { GRID_COLS, gridContext, gridItem } from '../grid/testing'
import { exportBody, exportDocuments, exportList, fileNameOf, listConditions, UNSAVED_NOTICE, type ExportDeps } from './exportList'

const cols = [{ key: 'rowNum', width: 56 }, { key: 'code', width: 130.4 }, { key: 'fields.x', width: 160 }]

function deps(over: Partial<ExportDeps> = {}): ExportDeps & { saved: { name: string; blob: Blob }[]; notes: string[]; labels: (string | null)[] } {
  const saved: { name: string; blob: Blob }[] = []
  const notes: string[] = []
  const labels: (string | null)[] = []
  return {
    projectId: 3, type: 'SCREEN', typeLabel: '화면', rows: [{ id: 5 }, { id: 2 }], columns: cols,
    whenSaved: () => Promise.resolve(), unsaved: () => 0,
    postFile: () => Promise.resolve({ blob: new Blob(['x']), disposition: `attachment; filename="_"; filename*=UTF-8''${encodeURIComponent('신원장_화면_20261124.xlsx')}` }),
    saveFile: (name, blob) => {
      saved.push({ name, blob })
      return Promise.resolve()
    },
    notify: (t) => void notes.push(t),
    progress: (t) => void labels.push(t),
    saved, notes, labels,
    ...over,
  }
}

describe('exportBody', () => {
  it('sends the ids in view order without temp ids, and the keys and pixel widths of the shown columns', () => {
    expect(exportBody('SCREEN', [{ id: 9 }, { id: 0 }, { id: -3 }, { id: 4 }], cols)).toEqual({
      type: 'SCREEN', itemIds: [9, 4], columns: ['rowNum', 'code', 'fields.x'], widths: { rowNum: 56, code: 130, 'fields.x': 160 },
    })
  })

  it('names the baseline a frozen list was exported from', () => {
    expect(exportBody('SCREEN', [{ id: 9 }], cols, 7)).toMatchObject({ itemIds: [9], baselineId: 7 })
    expect(exportBody('SCREEN', [{ id: 9 }], cols)).not.toHaveProperty('baselineId')
  })

  it('names the point a compared list is compared with: a baseline, or now', () => {
    expect(exportBody('SCREEN', [{ id: 9 }], cols, undefined, { against: 7 })).toMatchObject({ compare: { against: 7 } })
    expect(exportBody('SCREEN', [{ id: 9 }], cols, 7, { against: null })).toMatchObject({ baselineId: 7, compare: { against: null } })
    expect(exportBody('SCREEN', [{ id: 9 }], cols)).not.toHaveProperty('compare')
  })
})

describe('the conditions an export names', () => {
  it('are the top bar 업무, what a link set, and each filter of the view in words; none for the whole list', () => {
    const items = [gridItem(1, { status: '작성중', ownerId: 5 }), gridItem(2, { status: '검토중', ownerId: 6 })]
    const conditions = listConditions({
      bar: '증거금', scope: ['누락 점검 문서화 미완료', '내 것만'], scopeKeys: new Set(['system']),
      filters: [
        { key: 'status', op: 'in', value: ['작성중'] }, { key: 'name', op: 'contains', value: '조회' }, { key: 'owner', op: 'in', value: [6] },
        { key: 'fields.menu_path', op: 'empty' }, { key: 'system', op: 'in', value: [2] }, { key: 'gone', op: 'eq', value: 1 },
      ],
      columns: GRID_COLS, items, cells: gridContext(),
    })
    expect(conditions).toEqual(['업무 증거금', '누락 점검 문서화 미완료', '내 것만', '상태 작성중', "화면명 '조회' 포함", '담당자 이서연', '메뉴 경로 비어 있음'])
    expect(listConditions({ bar: null, scope: [], scopeKeys: new Set(), filters: [], columns: GRID_COLS, items, cells: null })).toEqual([])
    expect(exportBody('SCREEN', [{ id: 9 }], cols, undefined, undefined, conditions.slice(0, 1))).toMatchObject({ conditions: ['업무 증거금'] })
    expect(exportBody('SCREEN', [{ id: 9 }], cols, undefined, undefined, [])).not.toHaveProperty('conditions')
  })
})

describe('fileNameOf', () => {
  it('reads the UTF-8 filename*, then the plain name, then the fallback', () => {
    expect(fileNameOf(`attachment; filename="____.xlsx"; filename*=UTF-8''${encodeURIComponent('신원장_화면.xlsx')}`, 'f.xlsx')).toBe('신원장_화면.xlsx')
    expect(fileNameOf('attachment; filename="a.xlsx"', 'f.xlsx')).toBe('a.xlsx')
    expect(fileNameOf(null, 'f.xlsx')).toBe('f.xlsx')
    expect(fileNameOf("attachment; filename*=UTF-8''%E0%A4%A", 'f.xlsx')).toBe('f.xlsx')
  })
})

describe('exportList', () => {
  afterEach(() => vi.useRealTimers())

  it('waits for the outbox, posts, saves under the server name and says nothing when all was saved', async () => {
    let release = () => {}
    const whenSaved = () => new Promise<void>((r) => (release = r))
    const post = vi.fn(() => Promise.resolve({ blob: new Blob(['x']), disposition: `attachment; filename*=UTF-8''${encodeURIComponent('신원장_화면_20261124.xlsx')}` }))
    const d = deps({ whenSaved, postFile: post })
    const run = exportList(d)
    await Promise.resolve()
    expect(post).not.toHaveBeenCalled()
    expect(d.labels).toEqual(['저장 중…'])
    release()
    await run
    expect(post).toHaveBeenCalledWith('/api/projects/3/export', exportBody('SCREEN', d.rows, cols))
    expect(d.saved.map((s) => s.name)).toEqual(['신원장_화면_20261124.xlsx'])
    expect(d.notes).toEqual([])
    expect(d.labels).toEqual(['저장 중…', '내보내는 중…', null])
  })

  it('gives up waiting after the cap, exports what the server has and tells the user', async () => {
    vi.useFakeTimers()
    const d = deps({ whenSaved: () => new Promise<void>(() => {}), unsaved: () => 2, waitMs: 10_000 })
    const run = exportList(d)
    await vi.advanceTimersByTimeAsync(10_000)
    await run
    expect(d.saved).toHaveLength(1)
    expect(d.notes).toEqual([UNSAVED_NOTICE])
  })

  it('shows the error and saves nothing when the server refuses', async () => {
    const d = deps({ postFile: () => Promise.reject(new Error('내보낼 수 없는 열입니다: x')) })
    await exportList(d)
    expect(d.saved).toEqual([])
    expect(d.notes).toEqual(['내보낼 수 없는 열입니다: x'])
    expect(d.labels.at(-1)).toBeNull()
  })

  it('shows the Korean message, and saves nothing, when the file body breaks off', async () => {
    const res = new Response('x', { status: 200 })
    vi.spyOn(res, 'blob').mockRejectedValue(new TypeError('network error'))
    vi.stubGlobal('fetch', vi.fn(async () => res))
    const d = deps({ postFile: api.postFile })
    await exportList(d)
    vi.unstubAllGlobals()
    expect(d.saved).toEqual([])
    expect(d.notes).toEqual(['내보내기 중 연결이 끊겼습니다. 다시 시도하세요.'])
  })
})

describe('exportDocuments', () => {
  it('posts the shown rows in view order to the documents export and saves the zip under the server name', async () => {
    const posted: [string, unknown][] = []
    const d = deps({
      rows: [{ id: 5 }, { id: 0 }, { id: 2 }],
      postFile: (path, body) => {
        posted.push([path, body])
        return Promise.resolve({ blob: new Blob(['PK']), disposition: `attachment; filename*=UTF-8''${encodeURIComponent('신원장_화면_문서_20261126.zip')}` })
      },
    })
    await exportDocuments(d)
    expect(posted).toEqual([['/api/projects/3/documents/export', { type: 'SCREEN', itemIds: [5, 2] }]])
    expect(d.saved.map((s) => s.name)).toEqual(['신원장_화면_문서_20261126.zip'])
    expect(d.labels).toEqual(['내보내는 중…', null])
    expect(d.notes).toEqual([])
  })

  it('shows why when the server refuses, and saves nothing', async () => {
    const d = deps({ postFile: () => Promise.reject(new Error('화면에는 문서가 없습니다.')) })
    await exportDocuments(d)
    expect(d.saved).toEqual([])
    expect(d.notes).toEqual(['화면에는 문서가 없습니다.'])
  })
})

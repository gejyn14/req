import { describe, expect, it } from 'vitest'
import { makeZip } from '../doc/zip'
import sample from '../../../docs/import/analysis-sample.json?raw'
import { readAnalysis } from './read'

const enc = new TextEncoder()
const file = (name: string, data: BlobPart) => new File([data], name)
const zip = async (entries: Record<string, string>) =>
  file('wings.zip', await makeZip(Object.entries(entries).map(([name, text]) => ({ name, data: enc.encode(text) }))).arrayBuffer())

describe('readAnalysis', () => {
  it('reads the documented sample without a problem, its item links chips the server resolves', async () => {
    const up = await readAnalysis(file('analysis-sample.json', sample))
    expect(up.problems).toEqual([])
    expect(up).toMatchObject({ format: 'req-analysis/1', analyzedAt: '2026-12-01', tool: '현행분석기 0.3' })
    expect(up.items.map((i) => [i.type, i.code, i.children?.length ?? 0])).toEqual([['화면', 'SCR-MG-0001', 2], ['프로그램', 'PGM-MG-0001', 0],
      ['TABLE', 'TB_MRGN', 2]])
    const doc = up.items[0].document!
    expect(doc.refs).toEqual([{ id: -1, type: '프로그램', code: 'PGM-MG-0001' }])
    expect(JSON.stringify(doc.doc)).toContain('"type":"itemMention","attrs":{"id":-1')
    expect(JSON.stringify(doc.doc)).toContain('"type":"table"')
  })

  it('reads a zip of .json files and the .md files their items name, relative to each .json', async () => {
    const screens = { format: 'req-analysis/1', analyzedAt: '2026-12-01', items: [{ type: '화면', biz: 'MG', code: 'S1', name: '하나', document: 'docs/s1.md' }] }
    const programs = { format: 'req-analysis/1', analyzedAt: '2026-12-01', items: [{ type: '프로그램', biz: 'MG', code: 'P1', name: '둘' }] }
    const up = await readAnalysis(await zip({
      'out/screens.json': JSON.stringify(screens), 'out/docs/s1.md': '# 하나\n\n[P1](item:PROGRAM/P1)을 부릅니다.\n', 'programs.json': JSON.stringify(programs),
    }))
    expect(up.problems).toEqual([])
    expect(up.items.map((i) => [i.file, i.code])).toEqual([['out/screens.json', 'S1'], ['programs.json', 'P1']])
    expect(up.items[0].document).toMatchObject({ file: 'docs/s1.md', markdown: '# 하나\n\n[P1](item:PROGRAM/P1)을 부릅니다.\n',
      refs: [{ id: -1, type: 'PROGRAM', code: 'P1' }] })
  })

  it('says which file, item and field cannot be read, and goes on with the rest', async () => {
    const one = { format: 'req-analysis/1', analyzedAt: '2026-12-01', items: [{ type: '화면', code: 'S1', document: 'nowhere.md' }, 7, { code: 'S3', fields: [] }] }
    const up = await readAnalysis(await zip({ 'a.json': JSON.stringify(one), 'b.json': '{ not json', 'c.json': JSON.stringify({ format: 'other/2', items: [] }) }))
    expect(up.problems).toEqual([
      { file: 'a.json', item: 'S1', field: 'document nowhere.md', message: 'zip 안에 문서 파일이 없습니다: nowhere.md' },
      { file: 'a.json', item: 'items[1]', field: '', message: '항목은 객체여야 합니다.' },
      { file: 'a.json', item: 'S3', field: 'fields', message: 'fields는 { "키나 이름": 값 } 객체여야 합니다.' },
      { file: 'b.json', item: '', field: '', message: expect.stringContaining('JSON을 읽지 못했습니다') },
      { file: 'c.json', item: '', field: 'format', message: 'format이(가) 다른 파일과 다릅니다: other/2 / req-analysis/1' },
    ])
    expect(up.items.map((i) => i.code)).toEqual(['S1', 'S3'])
    const single = await readAnalysis(file('one.json', JSON.stringify({ ...one, items: [{ type: '화면', code: 'S1', document: 'x.md' }] })))
    expect(single.problems).toEqual([{ file: 'one.json', item: 'S1', field: 'document x.md', message: '문서 파일은 .json과 함께 zip에 담아 올립니다.' }])
  })
})

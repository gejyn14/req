// @vitest-environment node
import { prosemirrorJSONToYDoc, yXmlFragmentToProseMirrorRootNode } from '@tiptap/y-tiptap'
import { describe, expect, it } from 'vitest'
import * as Y from 'yjs'
import { documentSchema, FIELD } from '../doc/readable'
import { analysisDocument } from './read'
import docsFile from '../../../server/src/test/resources/doc/analysis-docs.json?raw'
import updatesFile from '../../../server/src/test/resources/doc/ydoc-updates.json?raw'

/**
 * The server writes a 현행 분석 document as a Yjs update itself (req.doc.YDocEncoder), without Yjs. Two files tie it to
 * the editor: `analysis-docs.json`, documents this test reads out of markdown as the upload does (rewritten with
 * `npx vitest run -u src/analysis/ydocFixtures.test.ts`), and `ydoc-updates.json`, the updates the server makes of them
 * (req.doc.YDocEncoderTest writes it with -Dydoc.write=true). Here real Yjs reads those updates: the fragment must be
 * the one y-tiptap makes of the same document, and must read back as that document.
 */

const DOCS = '../../../server/src/test/resources/doc/analysis-docs.json'

const SAMPLES: { name: string; markdown: string }[] = [
  { name: 'heading and marks', markdown: '# 사용자 조회\n\n이 화면은 **사용자**를 _이름_과 `ID`로 찾습니다. [도움말](https://example.com/help "도움")을 봅니다.\n' },
  {
    name: 'lists, table and code',
    markdown: '## 처리 순서\n\n1. 조건을 넣습니다.\n2. 조회를 누릅니다.\n   - 결과가 없으면 알림을 띄웁니다.\n\n| 항목 | 설명 |\n| --- | :-: |\n| 사용자ID | 8자리 |\n| 이름 | **필수** |\n\n```sql\nselect * from users where id = ?\n```\n\n> 참고: 권한이 있어야 합니다.\n\n---\n',
  },
  { name: 'item links and emoji', markdown: '연결: [SCR-0002](item:화면/SCR-0002)와 [PGM-0001](item:PROGRAM/PGM-0001), 그리고 😀 하나.\n\n- [ ] 확인 전\n- [x] 확인함\n' },
  { name: 'empty', markdown: '' },
]

function fixtures() {
  return { generatedBy: 'web/src/analysis/ydocFixtures.test.ts', docs: SAMPLES.map((s) => ({ ...s, ...analysisDocument(s.markdown) })) }
}

type Docs = ReturnType<typeof fixtures>
interface Updates {
  fills: { name: string; update: string }[]
  replace: { from: string; to: string; first: string; second: string }
}

const unb64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0))

describe('the server-written Yjs of an analysis document', () => {
  it('reads the samples as the upload does', async () => {
    await expect(JSON.stringify(fixtures(), null, 1) + '\n').toMatchFileSnapshot(DOCS)
  })

  it('is the fragment y-tiptap makes, and reads back as the document', () => {
    const docs = JSON.parse(docsFile) as Docs
    const updates = JSON.parse(updatesFile) as Updates
    const schema = documentSchema()
    expect(updates.fills.map((f) => f.name)).toEqual(docs.docs.map((d) => d.name))
    for (const f of updates.fills) {
      const want = docs.docs.find((d) => d.name === f.name)!.doc
      const server = new Y.Doc()
      Y.applyUpdate(server, unb64(f.update))
      const editor = prosemirrorJSONToYDoc(schema, want, FIELD)
      expect(server.getXmlFragment(FIELD).toJSON(), f.name).toBe(editor.getXmlFragment(FIELD).toJSON())
      expect(Y.encodeStateVector(server).length, f.name).toBeGreaterThan(0)
      const back = yXmlFragmentToProseMirrorRootNode(server.getXmlFragment(FIELD), schema).toJSON()
      const wantRoot = schema.topNodeType.createAndFill(null, schema.nodeFromJSON(want).content)!.toJSON()
      expect(back, f.name).toEqual(wantRoot)
    }
  })

  it('replaces a document whole in one update', () => {
    const docs = JSON.parse(docsFile) as Docs
    const { replace } = JSON.parse(updatesFile) as Updates
    const schema = documentSchema()
    const y = new Y.Doc()
    Y.applyUpdate(y, unb64(replace.first))
    Y.applyUpdate(y, unb64(replace.second))
    const want = docs.docs.find((d) => d.name === replace.to)!.doc
    expect(y.getXmlFragment(FIELD).toJSON()).toBe(prosemirrorJSONToYDoc(schema, want, FIELD).getXmlFragment(FIELD).toJSON())
  })
})

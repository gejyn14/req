import { getSchema } from '@tiptap/core'
import { describe, expect, it } from 'vitest'
import { richExtensions } from './extensions'
import { fromMarkdown, itemIdOfHref, picturesIn, toMarkdown, type MarkdownIn, type MarkdownOut } from './markdown'
import type { RichNode } from './value'

const schema = getSchema(richExtensions({ document: true }))

/** The document as the editor holds it: checked against the schema, every attribute present, marks in schema order. */
const canon = (doc: RichNode) => {
  const node = schema.nodeFromJSON(doc)
  node.check()
  return node.toJSON() as RichNode
}

type MarkSpec = string | { type: string; attrs?: Record<string, unknown> }
const t = (text: string, ...marks: MarkSpec[]): RichNode =>
  ({ type: 'text', text, ...(marks.length ? { marks: marks.map((m) => (typeof m === 'string' ? { type: m } : m)) } : {}) })
const doc = (...content: RichNode[]): RichNode => ({ type: 'doc', content })
const p = (...content: RichNode[]): RichNode => ({ type: 'paragraph', ...(content.length ? { content } : {}) })
const h = (level: number, ...content: RichNode[]): RichNode => ({ type: 'heading', attrs: { level }, content })
const li = (...content: RichNode[]): RichNode => ({ type: 'listItem', content })
const ul = (...content: RichNode[]): RichNode => ({ type: 'bulletList', content })
const ol = (start: number, ...content: RichNode[]): RichNode => ({ type: 'orderedList', attrs: { start }, content })
const quote = (...content: RichNode[]): RichNode => ({ type: 'blockquote', content })
const code = (language: string | null, text: string): RichNode =>
  ({ type: 'codeBlock', attrs: { language }, ...(text ? { content: [t(text)] } : {}) })
const hr: RichNode = { type: 'horizontalRule' }
const br: RichNode = { type: 'hardBreak' }
const link = (href: string, title?: string): MarkSpec => ({ type: 'link', attrs: { href, ...(title ? { title } : {}) } })
const item = (id: number, label: string): RichNode => ({ type: 'itemMention', attrs: { id, label } })
const user = (id: number, label: string): RichNode => ({ type: 'userMention', attrs: { id, label } })
const img = (id: number, alt: string, title: string | null = null): RichNode => ({ type: 'image', attrs: { src: `attachment:${id}`, alt, title } })
const io = (screen: number | null = null): RichNode => ({ type: 'screenIo', attrs: { screen } })
const cell = (type: 'tableHeader' | 'tableCell', attrs: Record<string, unknown>, ...content: RichNode[]): RichNode =>
  ({ type, attrs, content: content.length ? content : [p()] })
const th = (...content: RichNode[]) => cell('tableHeader', {}, ...content)
const td = (...content: RichNode[]) => cell('tableCell', {}, ...content)
const row = (...content: RichNode[]): RichNode => ({ type: 'tableRow', content })
const table = (...content: RichNode[]): RichNode => ({ type: 'table', content })

const ORIGIN = 'http://req.test'
const ITEMS = new Map([[11, { code: 'SCR-0001', name: '주문 등록' }], [12, { code: 'SCR-0002', name: '주문 조회' }]])
const USERS = [
  { id: 3, displayName: '김민준' }, { id: 4, displayName: '이서연' }, { id: 6, displayName: '최유진' }, { id: 7, displayName: '최유진' },
]
const IO = { columns: ['코드', '이름', '유형'], rows: [['IO-1', '주문번호', '입력'], ['IO-2', '합계 | 원', '출력']] }

const OUT: MarkdownOut = {
  itemUrl: (id) => `${ORIGIN}/items/${id}`,
  itemText: (id, label) => {
    const l = ITEMS.get(id)
    return l ? `${l.code} ${l.name}` : label ?? ''
  },
  userName: (id, label) => USERS.find((u) => u.id === id)?.displayName ?? label ?? '',
  ioTable: (screen) => (screen === null ? IO : null),
}

const into = (pictures: ReadonlyMap<string, number> = new Map()): MarkdownIn => ({
  itemOf: (href) => itemIdOfHref(href, ORIGIN),
  users: USERS,
  picture: (path) => pictures.get(path) ?? null,
})

/** Out to markdown and back in, each picture coming back as the file it was. */
function roundTrip(d: RichNode): RichNode {
  const { markdown, pictures } = toMarkdown(d, OUT)
  return fromMarkdown(markdown, into(new Map(pictures.map((x) => [x.path, x.id]))))
}

/** Every node and mark a document may hold, and the text markdown would read as something else. */
const EVERY = doc(
  h(1, t('주문 '), t('등록', 'bold')),
  h(2, t('2단계 # 제목 #')),
  h(3, t('세부')),
  p(t('굵게', 'bold'), t(' 기울임', 'italic'), t(' 밑줄', 'underline'), t(' 취소', 'strike'), t(' '), t('a`b', 'code'), t(' '),
    t('링크', link('https://example.com/a b(c)')), t(' 그리고 '), t('제목 있는 링크', link('/items/12/trace', '추적')), t(' 끝')),
  p(t('(참고)', 'bold'), t('입니다 '), t('(취소)', 'strike'), t('됨 '), t(' 앞뒤 공백 ', 'bold'), t('.')),
  p(t('굵고 기울임', 'bold', 'italic'), t('그리고 ', 'bold'), t('a', 'italic'), t('b', 'bold'), t(' '), t('밑줄 굵게', 'bold', 'underline')),
  p(t('특수 * _ [ ] < > ` ~ | \\ & &amp; &#32; 끝_밑줄 snake_case _앞 뒤_ !')),
  p(t('# 머리 아님')),
  p(t('- 목록 아님')),
  p(t('1. 번호 아님')),
  p(t('> 인용 아님')),
  p(t('+ 더하기')),
  p(t('=== 줄')),
  p(t('주소 https://example.com 과 www.example.com, 메일 a@b.com, 이름 @김민준 그대로')),
  p(t('   앞 공백 셋')),
  p(),
  p(t('줄'), br, t('바꿈'), br, br, t('# 둘째 줄'), br, t('  - 들여쓴 줄'), br),
  p(br),
  ul(li(p(t('하나')), ol(3, li(p(t('셋'))), li(p(t('넷'))))), li(p(t('둘')), p(t('둘째 문단')))),
  ul(li(p(t('다음 목록')), ul(li(p(t('안쪽')))))),
  ol(1, li(p(t('가')))),
  ol(1, li(p(t('나'))), li(p())),
  quote(p(t('인용')), ul(li(p(t('인용 속 목록')))), code('sql', 'select 1\n\nfrom dual')),
  code('ts', 'const a = 1\n```\nx'),
  code(null, '들여쓰기\n  유지\n'),
  code(null, ''),
  hr,
  table(
    row(th(p(t('항목'))), cell('tableHeader', { align: 'center' }, p(t('설명'))), cell('tableHeader', { align: 'right' }, p(t('수')))),
    row(td(p(t('a|b'), t('x|y', 'code'))), cell('tableCell', { align: 'center' }, p(t('첫 줄'), br, t('둘째 줄'))), cell('tableCell', { align: 'right' }, p(t('1')))),
    row(td(), cell('tableCell', { align: 'center' }, p(t('끝', 'bold'))), cell('tableCell', { align: 'right' }, p(item(12, 'SCR-0002 주문 조회')))),
  ),
  img(21, '화면.png', '주문 화면 "초안"'),
  img(22, ''),
  p(item(11, 'SCR-0001 주문 등록'), t(' 화면은 '), user(3, '김민준'), t(' 님이 맡음. '), t('굵은 ', 'bold'), user(4, '이서연', ), t(' 끝')),
)

describe('markdown out', () => {
  it('writes what a reader expects: headings, marks, lists, and a picture under images/', () => {
    const { markdown, pictures } = toMarkdown(doc(
      h(2, t('개요')),
      p(t('굵게', 'bold'), t(' 보통 '), t('코드', 'code')),
      ul(li(p(t('하나'))), li(p(t('둘')))),
      img(21, '화면.png'),
    ), OUT)
    expect(markdown).toBe('## 개요\n\n**굵게** 보통 `코드`\n\n- 하나\n- 둘\n\n![화면.png](images/21.png)\n')
    expect(pictures).toEqual([{ id: 21, path: 'images/21.png' }])
  })

  it('an item chip is a link to the item\'s page reading #코드 이름; a person chip is @이름', () => {
    const { markdown } = toMarkdown(doc(p(item(11, '옛 이름'), t(' 확인: '), user(3, '옛 이름'), t(' 님'))), OUT)
    expect(markdown).toBe('[#SCR-0001 주문 등록](http://req.test/items/11) 확인: @김민준 님\n')
  })

  it('an IO view is a table of its rows as they are now', () => {
    const { markdown } = toMarkdown(doc(p(t('IO')), io(), io(99)), OUT)
    expect(markdown).toBe('IO\n\n| 코드 | 이름 | 유형 |\n| --- | --- | --- |\n| IO-1 | 주문번호 | 입력 |\n| IO-2 | 합계 \\| 원 | 출력 |\n\n화면 IO 항목\n')
  })

  it('an empty document is empty', () => {
    expect(toMarkdown(doc(p()), OUT).markdown).toBe('')
  })
})

describe('markdown round trip', () => {
  it('brings back every node and mark as it was', () => {
    const back = roundTrip(EVERY)
    expect(canon(back)).toEqual(canon(EVERY))
  })

  it('a 화면설계서 with pictures, a table, both chips and the IO view comes back with new pictures and the rows as a table', () => {
    const design = doc(
      h(1, t('주문 등록 화면설계서')),
      p(t('관련 화면: '), item(12, 'SCR-0002 주문 조회'), t(', 담당: '), user(4, '이서연')),
      h(2, t('화면')),
      img(21, '주문등록.png'),
      h(2, t('기능')),
      table(
        row(th(p(t('버튼'))), th(p(t('동작')))),
        row(td(p(t('저장'))), td(p(t('입력 값을 검사하고 '), t('저장', 'bold'), t('합니다.')))),
        row(td(p(t('취소'))), td(p(t('이전 화면으로 갑니다.')))),
      ),
      h(2, t('IO 항목')),
      io(),
      ol(1, li(p(t('필수 칸은 '), t('*', 'bold'), t(' 표시'))), li(p(t('금액은 원 단위')))),
    )
    const { markdown, pictures } = toMarkdown(design, OUT)
    expect(pictures).toEqual([{ id: 21, path: 'images/21.png' }])
    expect(markdown).toContain('[#SCR-0002 주문 조회](http://req.test/items/12)')
    expect(markdown).toContain('@이서연')
    expect(markdown).toContain('| IO-2 | 합계 \\| 원 | 출력 |')
    const back = fromMarkdown(markdown, into(new Map([['images/21.png', 31]])))
    const expected = doc(
      ...design.content!.slice(0, 3),
      img(31, '주문등록.png'),
      ...design.content!.slice(4, 7),
      table(
        row(th(p(t('코드'))), th(p(t('이름'))), th(p(t('유형')))),
        row(td(p(t('IO-1'))), td(p(t('주문번호'))), td(p(t('입력')))),
        row(td(p(t('IO-2'))), td(p(t('합계 | 원'))), td(p(t('출력')))),
      ),
      design.content![8],
    )
    expect(canon(back)).toEqual(canon(expected))
  })

  it('loses only what markdown cannot say: spaces at a line end, a plain first row, spans, list numbering style, picture size, blocks in a cell', () => {
    expect(canon(roundTrip(doc(p(t('끝 '), user(3, '김민준'), t(' ')), p(t('줄 '), br, t('다음')))))).toEqual(canon(doc(p(t('끝 '), user(3, '김민준')), p(t('줄'), br, t('다음')))))
    expect(canon(roundTrip(doc(table(row(td(p(t('a'))), td(p(t('b')))), row({ ...td(p(t('넓음'))), attrs: { colspan: 2 } })))))).toEqual(canon(doc(
      table(row(th(p(t('a'))), th(p(t('b')))), row(td(p(t('넓음'))), td())),
    )))
    expect(canon(roundTrip(doc({ type: 'orderedList', attrs: { start: 1, type: 'a' }, content: [li(p(t('가')))] })))).toEqual(canon(doc(ol(1, li(p(t('가')))))))
    expect(canon(roundTrip(doc({ ...img(21, 'a.png'), attrs: { src: 'attachment:21', alt: 'a.png', title: null, width: 300, height: 200 } })))).toEqual(canon(doc(img(21, 'a.png'))))
    expect(canon(roundTrip(doc(table(row(th(p(t('목록'))), th(h(2, t('제목')), ul(li(p(t('하나'))), li(p(t('둘')))), p(t('끝'))))))))).toEqual(canon(doc(
      table(row(th(p(t('목록'))), th(p(t('제목'), br, t('하나'), br, t('둘'), br, t('끝'))))),
    )))
  })
})

describe('markdown in', () => {
  it('reads what the document cannot hold as text, never failing', () => {
    const md = [
      '<div class="x">안내</div>',
      '',
      '본문 <span>강조</span> <u>밑줄</u> <b>굵게</b> <i>기울임</i> <s>취소</s> <strong>(참고)</strong>입니다',
      '',
      '각주[^1]입니다.',
      '',
      '[^1]: 설명',
      '',
      '- [ ] 할 일',
      '- [x] 끝난 일',
      '',
      '![외부](https://example.com/a.png) ![없음](images/9.png)',
      '',
      '[파일](ftp://example.com/a) [스크립트](javascript:alert(1)) [상대](./other.md) [참조][r]',
      '',
      '[r]: https://example.com/r',
      '',
      '#### 넷째',
      '',
      '[#SCR-0001 주문 등록](http://req.test/items/11) [옛 이름](/items/12) [다른 곳](http://other.test/items/11) [쿼리](http://req.test/items/11?x=1)',
      '',
      '@김민준 님, @최유진 님, \\@김민준, @김민준님 a@b.com',
      '',
      '```c++ extra',
      'x',
      '```',
      '',
      '```한글',
      'y',
      '```',
      '',
      '- ```',
      '  코드로 시작',
      '  ```',
      '',
      'Setext',
      '===',
    ].join('\n')
    const back = fromMarkdown(md, into())
    expect(canon(back)).toEqual(canon(doc(
      p(t('<div class="x">안내</div>')),
      p(t('본문 <span>강조</span> '), t('밑줄', 'underline'), t(' '), t('굵게', 'bold'), t(' '), t('기울임', 'italic'), t(' '), t('취소', 'strike'), t(' '),
        t('(참고)', 'bold'), t('입니다')),
      p(t('각주[^1]입니다.')),
      p(t('[^1]: 설명')),
      ul(li(p(t('[ ] 할 일'))), li(p(t('[x] 끝난 일')))),
      p(t('![외부](https://example.com/a.png) ![없음](images/9.png)')),
      p(t('파일 스크립트 상대 '), t('참조', link('https://example.com/r'))),
      h(3, t('넷째')),
      p(item(11, 'SCR-0001 주문 등록'), t(' '), item(12, '옛 이름'), t(' '), t('다른 곳', link('http://other.test/items/11')), t(' '),
        t('쿼리', link('http://req.test/items/11?x=1'))),
      p(user(3, '김민준'), t(' 님, @최유진 님, @김민준, '), user(3, '김민준'), t('님 '), t('a@b.com', link('mailto:a@b.com'))),
      code('c++', 'x'),
      code(null, 'y'),
      ul(li(p(), code(null, '코드로 시작'))),
      h(1, t('Setext')),
    )))
  })

  it('nothing, or only blank lines, is an empty document', () => {
    expect(canon(fromMarkdown('', into()))).toEqual(canon(doc(p())))
    expect(canon(fromMarkdown('\n\n  \n', into()))).toEqual(canon(doc(p())))
  })

  it('a picture in a paragraph, a heading or a link stands on its own; one it cannot place stays text', () => {
    const back = fromMarkdown('앞 ![a](images/1.png) 뒤\n\n# 제목 ![b](images/1.png)\n\n[![c](images/1.png)](https://example.com)', into(new Map([['images/1.png', 5]])))
    expect(canon(back)).toEqual(canon(doc(
      p(t('앞 ')), img(5, 'a'), p(t(' 뒤')),
      h(1, t('제목 ![b](images/1.png)')),
      img(5, 'c'),
    )))
  })

  it('lists which picture files a markdown names, each once, before anything is uploaded', () => {
    const md = '![a](images/1.png) ![b](<images/two words.png>) ![c](https://x.test/c.png) ![d](/api/attachments/3) ![e](data:image/png;base64,AA)'
      + ' ![a2](images/1.png)\n\n| x |\n| --- |\n| ![t](images/2.png) |\n\n- ![l](sub/3.png)\n\n> ![q](./q.png)'
    expect(picturesIn(md)).toEqual(['images/1.png', 'images/two words.png', 'images/2.png', 'sub/3.png', './q.png'])
  })

  it('an item page of this app is an item; anything else is not', () => {
    expect(itemIdOfHref('http://req.test/items/11', ORIGIN)).toBe(11)
    expect(itemIdOfHref('/items/12', ORIGIN)).toBe(12)
    expect(itemIdOfHref('http://other.test/items/11', ORIGIN)).toBeNull()
    expect(itemIdOfHref('http://req.test/items/11?x=1', ORIGIN)).toBeNull()
    expect(itemIdOfHref('http://req.test/items/11#a', ORIGIN)).toBeNull()
    expect(itemIdOfHref('http://req.test/items/11/trace', ORIGIN)).toBeNull()
    expect(itemIdOfHref('items/11', ORIGIN)).toBeNull()
    expect(itemIdOfHref('http://req.test/items/0', ORIGIN)).toBeNull()
  })
})

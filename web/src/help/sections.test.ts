import { describe, expect, it } from 'vitest'
import { keymap } from '../keymap'
import { HELP, helpLink } from './sections'

describe('help sections', () => {
  it('cover every screen, each with an anchor of its own', () => {
    expect(HELP.map((s) => s.title)).toEqual([
      '내 할 일', '요구사항 쓰기', '목록', '상세', '연결 보기', '요구사항추적표', '개발 명세', 'ERD', '화면 그림', '현황과 주간 보고', '기준선', '엑셀 가져오기·내보내기', '현행 분석 가져오기', '현행 분석 파일 형식', '알림',
      '의견 보내기', 'AI 연결 (MCP)', '관리',
    ])
    expect(new Set(HELP.map((s) => s.id)).size).toBe(HELP.length)
  })

  it('say what the screen is for, then the things people do there: 2 to 4, or the parts of 목록 and 상세', () => {
    const terms = (id: string) => HELP.find((s) => s.id === id)!.items.map((i) => i.term)
    expect(terms('list')).toEqual(['편집', '붙여넣기', '연결 칸', '구분', '채우기', '찾기·바꾸기', '열', '저장된 보기', '내 것만', '보기', '링크 복사', '문서로 보기', '휴지통', '파일',
      '프로세스명세서', '업무 규칙', 'IT 요건'])
    expect(terms('detail')).toEqual(['너비', '정보', '문서', '진행', '연결', '언급', '서식', '댓글', '첨부', '이력', '기준선 비교'])
    for (const s of HELP) {
      expect(s.about, s.id).not.toBe('')
      if (s.id !== 'list' && s.id !== 'detail') expect(s.items.length, s.id).toBeGreaterThanOrEqual(2)
      if (s.id !== 'list' && s.id !== 'detail') expect(s.items.length, s.id).toBeLessThanOrEqual(4)
    }
  })

  it('says what 작성완료 needs, where a reason is asked, what 구현 진행 counts, and that a 추진 과제 follows its 현업 요구사항', () => {
    const term = (id: string, t: string) => HELP.find((s) => s.id === id)!.items.find((i) => i.term === t)!.text
    for (const w of ['필수 칸을 모두 채워야 작성완료', '사유를 묻습니다', '댓글']) expect(term('list', '편집'), w).toContain(w)
    for (const w of ['작성완료에서 다른 상태로 바꾸지 못합니다', '하나씩 바꾸면 사유를 묻습니다']) expect(term('list', '붙여넣기'), w).toContain(w)
    for (const w of ['구현 진행', '추진 과제', '진행중으로 돌아갑니다', '어떤 규칙']) expect(term('detail', '진행'), w).toContain(w)
    expect(HELP.find((s) => s.id === 'matrix')!.about).toContain('구현 진행')
    expect(HELP.find((s) => s.id === 'status')!.items.map((i) => i.text).join(' ')).toContain('구현 진행')
    expect(HELP.find((s) => s.id === 'admin')!.items.map((i) => i.text).join(' ')).toContain('작성완료가 꼭 있어야')
  })

  it('목록 → IT 요건 says who writes one, its statuses, and who sets 확정', () => {
    const it = HELP.find((s) => s.id === 'list')!.items.find((i) => i.term === 'IT 요건')!.text
    for (const w of ['BA와 개발자', '산출물 칸', '추진 과제 하나', '작성중, 검토중, 확정', '그 업무의 BA나 관리자', '읽기만']) expect(it).toContain(w)
  })

  it('현황 says how to set it beside 지난주, a day or a 기준선, and 기준선 says what one of some 업무 keeps and shows (K4)', () => {
    const text = (id: string) => HELP.find((s) => s.id === id)!.items.map((i) => i.text).join(' ')
    for (const w of ['비교 기준', '지난주', '날짜', '증감', '기록 없음']) expect(text('status'), w).toContain(w)
    for (const w of ['담을 업무', '고른 업무만', '그 항목에 닿는 연결', '테두리만 있는 칩', '쓰는 것 변경', '업무로 거르기', '기준선 밖']) expect(text('baseline'), w).toContain(w)
    for (const w of ['기준선을 고르면', '기준선을 만들 때의 값']) expect(text('spec'), w).toContain(w)
    expect(text('admin')).toContain('사용 현황에서 지난 날은 그날 맡았던 업무로')
    for (const w of ['값이 있는 항목 수를 먼저', '이름을 바꿔도 다음 복사에서']) expect(text('admin'), w).toContain(w)
  })

  it('목록 → 문서로 보기 says it follows the view, pages, reads a 기준선 and prints with the 인쇄 양식; 기준선 says the mark', () => {
    const doc = HELP.find((s) => s.id === 'list')!.items.find((i) => i.term === '문서로 보기')!.text
    for (const w of ['지금 보기의 행', '필터, 정렬, 업무', '목차', '100건씩', '전체 몇 건 중 몇 번째', '기준선을 고르면', '표지와 머리말, 꼬리말', '인쇄 양식']) {
      expect(doc, w).toContain(w)
    }
    const baseline = HELP.find((s) => s.id === 'baseline')!.items.map((i) => i.text).join(' ')
    for (const w of ['문서로 보기에서 기준선을 고르면', '기준선 이름 기준']) expect(baseline, w).toContain(w)
    expect(HELP.find((s) => s.id === 'admin')!.items.map((i) => i.text).join(' ')).toContain('인쇄 양식')
  })

  it('연결 메모, 칸 설명 and 다시 알림 are explained where one meets them', () => {
    const text = (id: string) => HELP.find((s) => s.id === id)!.items.map((i) => i.text).join(' ')
    for (const w of ['연결 메모', '500자']) expect(text('detail'), w).toContain(w)
    expect(text('spec')).toContain('연결 메모')
    for (const w of ['작은 글씨']) expect(text('write'), w).toContain(w)
    expect(text('list')).toContain('열 이름 옆의 ?')
    for (const w of ['확인요청 3일째', '대신하고']) expect(text('inbox'), w).toContain(w)
    for (const w of ['칸 설명은 칸마다 200자', '다시 알림에서는 며칠']) expect(text('admin'), w).toContain(w)
    for (const w of ['관리자, PM, BA', 'BA가 업무를 만들면 그 BA가 바로 배정', '맡은 업무의 이름만']) expect(text('admin'), w).toContain(w)
  })

  it('every [shortcut] in a text names a keymap entry', () => {
    const named = HELP.flatMap((s) => [s.about, ...s.items.map((i) => i.text)]).flatMap((t) => [...t.matchAll(/\[(\w+)\]/g)].map((m) => m[1]))
    expect(named.length).toBeGreaterThan(0)
    for (const a of named) expect(Object.keys(keymap), a).toContain(a)
  })

  it('목록 → 열 says 첨부, 댓글 and 영향 start hidden, where comments and 영향확인 still show, and when 현행 시스템 shows', () => {
    const cols = HELP.find((s) => s.id === 'list')!.items.find((i) => i.term === '열')!.text
    for (const w of ['첨부, 댓글, 영향 열은 처음에 숨겨져', '표시', '행 번호', '현행 시스템이 둘 이상']) expect(cols).toContain(w)
  })

  it('추적표 and 현황 offer 현행 시스템 only when there are two or more', () => {
    for (const id of ['matrix', 'status']) {
      expect(HELP.find((s) => s.id === id)!.items.map((i) => i.text).join(' '), id).toContain('현행 시스템이 둘 이상이면')
    }
  })

  it('요구사항 쓰기 says how to write on its page, that it is the one way to a new 현업 요구사항, and how the list opens one', () => {
    const write = HELP.find((s) => s.id === 'write')!.items.map((i) => i.text).join(' ')
    for (const w of ['비슷한 요구사항', '제출', '작성 계속', '요구사항 쓰기로만', '요구사항ID를 누르면', '#', '@']) expect(write).toContain(w)
    expect(write).not.toContain('행 추가')
  })

  it('상세 → 너비 says the drawer is sized by dragging its left edge, a double-click resets it, and the keys do the same', () => {
    const width = HELP.find((s) => s.id === 'detail')!.items.find((i) => i.term === '너비')!.text
    for (const w of ['왼쪽 끝을 끌어', '두 번 누르면', '[drawerStep]', '[drawerStepLarge]', '[drawerReset]']) expect(width).toContain(w)
  })

  it('상세 → 진행 and 내 할 일 say what the 진행 줄 tells, who the 담당 BA is, that the name asks them in a comment, and who 확인 취소 tells', () => {
    const flow = HELP.find((s) => s.id === 'detail')!.items.find((i) => i.term === '진행')!.text
    for (const w of ['진행 줄', '담당 BA', '분석을 시작한 BA', '가장 먼저 연결된', '댓글', '반려한 사람', '확인 취소', '알림']) expect(flow).toContain(w)
    const home = HELP.find((s) => s.id === 'home')!.items.map((i) => i.text).join(' ')
    for (const w of ['내 요구사항 진행', '진행 줄', '최근에 바뀐', '담당 BA']) expect(home).toContain(w)
  })

  it('상세 → 언급 says # names an item, @ calls a person, and where a mention shows', () => {
    const mention = HELP.find((s) => s.id === 'detail')!.items.find((i) => i.term === '언급')!.text
    for (const w of ['#', '@', '알림', '언급된 곳']) expect(mention).toContain(w)
  })

  it('상세 → 문서 names the IO view, that it follows the list, and # and @', () => {
    const doc = HELP.find((s) => s.id === 'detail')!.items.find((i) => i.term === '문서')!.text
    for (const w of ['IO 항목', '목록이 바뀌면', '#', '@', '버전 기록']) expect(doc).toContain(w)
  })

  it('상세 → 문서 says how to comment on selected words, that the comment follows them, and what a deleted one shows', () => {
    const doc = HELP.find((s) => s.id === 'detail')!.items.find((i) => i.term === '문서')!.text
    for (const w of ['글을 골라', '[comment]', '따라갑니다', '원문이 지워졌습니다']) expect(doc).toContain(w)
  })

  it('상세 → 문서 says an old version names items and people as they were then (F1)', () => {
    const doc = HELP.find((s) => s.id === 'detail')!.items.find((i) => i.term === '문서')!.text
    for (const w of ['그때 이름', '지금 이름']) expect(doc).toContain(w)
  })

  it('상세 → 문서 says what 가져오기 and 내보내기 take and give', () => {
    const doc = HELP.find((s) => s.id === 'detail')!.items.find((i) => i.term === '문서')!.text
    for (const w of ['가져오기', '.md', 'zip', '끝에 붙이기', '바꾸기', '내보내기', '문서 내보내기']) expect(doc).toContain(w)
  })

  it('목록 → 연결 칸 says a cell is the whole set, what a paste removes and how to undo it; 가져오기 says an empty cell is left alone', () => {
    const cell = HELP.find((s) => s.id === 'list')!.items.find((i) => i.term === '연결 칸')!.text
    for (const w of ['쉼표나 줄바꿈', '지운 코드는 끊깁니다', '되돌리기', '바뀌지 않고', '칸을 고른 뒤 코드를 누르면']) expect(cell).toContain(w)
    const excel = HELP.find((s) => s.id === 'excel')!.items.map((i) => i.text).join(' ')
    for (const w of ['연결 열', '빈 칸이면 연결을 그대로', '연결 추가와 삭제']) expect(excel).toContain(w)
  })

  it('상세 → 연결 says what 추천 lists and that one click links', () => {
    const links = HELP.find((s) => s.id === 'detail')!.items.find((i) => i.term === '연결')!.text
    for (const w of ['연결 추가', '추천', '이름이 비슷', '이웃', '바로']) expect(links).toContain(w)
  })

  it('ERD says how boxes, lines and places work, and that taking a box off keeps the item', () => {
    const erd = HELP.find((s) => s.id === 'erd')!
    const all = [erd.about, ...erd.items.map((i) => i.text)].join(' ')
    for (const w of ['논리 ERD', '물리 ERD', '업무', '새 다이어그램', '관계 맺기', '차수', '자동 정렬', '[undo]', '[removeBoxes]', '휴지통', '물리 테이블']) expect(all).toContain(w)
  })

  it('화면 그림 says which elements are IO 항목, that list and drawing follow each other, and what taking one off keeps', () => {
    const d = HELP.find((s) => s.id === 'drawing')!
    const all = [d.about, ...d.items.map((i) => i.text)].join(' ')
    for (const w of ['그림 탭', 'IO 항목', '입력칸', '출력', '버튼', '필수', '목록에서 고쳐도', '[removeBoxes]', '휴지통', '되살리면', '[undo]', '[copy]', '화면설계서']) {
      expect(all).toContain(w)
    }
  })

  it('현행 분석 가져오기 has the file format\'s essentials, so nobody needs docs/import/analysis.md', () => {
    const a = HELP.find((s) => s.id === 'analysis-format')!
    expect(a.title).toBe('현행 분석 파일 형식')
    const all = [a.about, ...a.items.map((i) => i.text)].join(' ')
    for (const w of ['req-analysis/1', 'analyzedAt', 'items', 'type', 'biz', 'code', 'name', 'fields', 'children', 'links', 'document', '20,000', 'true나 false', '[코드](item:유형/코드)', '.md']) {
      expect(all).toContain(w)
    }
    expect(all).not.toContain('docs/import')
  })

  it('the ? of each page opens the section of that page', () => {
    expect(helpLink('/')).toBe('/help#home')
    expect(helpLink('/write')).toBe('/help#write')
    expect(helpLink('/write/12')).toBe('/help#write')
    expect(helpLink('/lists/SCREEN')).toBe('/help#list')
    expect(helpLink('/items/5')).toBe('/help#detail')
    expect(helpLink('/items/5/trace')).toBe('/help#trace')
    expect(helpLink('/items/5/spec')).toBe('/help#spec')
    expect(helpLink('/trace-matrix')).toBe('/help#matrix')
    expect(helpLink('/erd/logical')).toBe('/help#erd')
    expect(helpLink('/erd/physical')).toBe('/help#erd')
    expect(helpLink('/admin/users')).toBe('/help#admin')
    expect(helpLink('/status')).toBe('/help#status')
    expect(helpLink('/status/weekly')).toBe('/help#status')
    expect(helpLink('/baselines')).toBe('/help#baseline')
    expect(helpLink('/baselines/3/lists/SCREEN')).toBe('/help#baseline')
    expect(helpLink('/import')).toBe('/help#excel')
    expect(helpLink('/analysis')).toBe('/help#analysis')
    expect(helpLink('/admin/project')).toBe('/help#admin')
    expect(helpLink('/account')).toBe('/help#mcp')
    expect(helpLink('/help')).toBe('/help')
  })

  it('AI 연결 says where a token is made, that it is shown once, that the screens\' rules hold, and how it stops', () => {
    const text = HELP.find((s) => s.id === 'mcp')!.items.map((i) => i.text).join(' ')
    for (const w of ['내 계정', '토큰 만들기', '한 번만', 'Claude Code', '같은 권한', '필수 칸', '사유', '이력', 'AI가 붙습니다', '폐기', '비활성', '관리자']) {
      expect(text, w).toContain(w)
    }
  })
})

// One word per concept on every screen, message and sheet. glossary.test.ts fails when a banned variant comes back;
// `node scripts/glossary.ts` prints how often each chosen word and each banned variant appear now.
import { readFileSync } from 'node:fs'
import { uiStrings, type UiString } from './ui-strings.ts'

export interface Term {
  /** What the word names. */
  concept: string
  /** The one word people read for it. */
  use: string
  /** Variants that must not come back. */
  banned: RegExp
  why: string
  /** The forms counted as uses when the word is a verb (누르면, 눌러); the word itself otherwise. */
  forms?: RegExp
}

/** A banned match left on purpose: the file, the whole string, and why. An entry that matches nothing fails the test. */
export interface Allow {
  file: string
  text: string
  why: string
}

export const TERMS: Term[] = [
  { concept: '확인을 부탁하는 단계와 그 상태', use: '확인요청', banned: /확인 요청/, why: '상태 이름은 붙여 쓴다(작성중, 보완요청). 바꾸기 전 29곳 대 2곳.' },
  { concept: '확인이 끝난 상태', use: '확인완료', banned: /(?<!영향)확인 완료/, why: '상태 이름은 붙여 쓴다.' },
  { concept: '이어진 것이 바뀐 것을 다 보고 영향확인을 지우는 일', use: '영향확인 완료', banned: /영향확인완료/,
    why: '하는 일이라 띄어 쓴다. 현업의 확인(BA가 정리한 내용이 맞다는 답)과 다른 일이라 단추가 확인만 말하지 않는다.' },
  { concept: '현업이 고쳐 달라고 돌려보낸 상태', use: '보완요청', banned: /보완 요청/, why: '상태 이름은 붙여 쓴다.' },
  { concept: '현업 요구사항이 반영된 상태', use: '반영완료', banned: /반영 완료/, why: '상태 이름은 붙여 쓴다.' },
  { concept: '이어진 것이 바뀌어 다시 볼 일', use: '영향확인', banned: /영향 확인/, why: '목록 열, 내 할 일, 종이 모두 붙여 쓴다.' },
  { concept: '프로그램을 시험하는 항목', use: '단위테스트', banned: /단위 테스트/, why: '항목 유형 이름이다.' },
  { concept: '요구사항을 반영할 화면, 프로그램, 테이블 같은 항목', use: '산출물', banned: /반영 항목/, why: '왼쪽 메뉴가 산출물이라 부른다. 반영 항목은 무엇인지 모호하다(BA 보고서).' },
  { concept: '필수 칸이 빈 항목(누락 점검의 한 줄)', use: '필수 칸 빈 항목', banned: /문서화 미완료/, why: 'PM은 문서화 미완료를 "문서를 안 썼다"로 읽는다(PM 보고서).' },
  { concept: '항목의 값 하나(요구사항, 우선순위, 담당자 같은 것)', use: '칸', banned: /필드/, why: '목록, 상세, 도움말이 칸이라 부른다. 템플릿 관리와 가져오기 오류만 필드였다.' },
  { concept: '읽기만 하는 역할', use: '조회', banned: /열람자|조회자/, why: '역할 이름이 조회다.' },
  { concept: '설계하고 개발하는 역할', use: '개발자', banned: /설계\/개발/, why: '도움말, 사용 안내, 개발 명세가 개발자라 부른다. 사용자 엑셀의 설계/개발은 그대로 읽는다.' },
  { concept: '모든 것을 정하는 역할', use: '관리자', banned: /ADMIN/, why: '역할 이름이 관리자다. ADMIN은 내부 이름이다.' },
  { concept: '스프레드시트 프로그램과 그 파일', use: '엑셀', banned: /Excel(?! 통합 문서)/, why: '화면은 모두 엑셀이라 쓴다. 엑셀 메뉴 이름을 그대로 옮긴 곳만 둔다.' },
  { concept: '파일을 내 컴퓨터로 받기', use: '내려받기', banned: /다운로드/, forms: /내려받/, why: '첨부와 오류 목록이 내려받기와 받기를 쓴다.' },
  { concept: '목록이나 보고를 엑셀 파일로 받기', use: '엑셀 내보내기', banned: /엑셀로 내려받/, why: '목록, 요구사항추적표, 주간 보고, 기준선이 엑셀 내보내기다. 현황 단추만 달랐다.' },
  { concept: '파일을 서버에 넣기', use: '올리기', banned: /업로드/, forms: /올리|올려|올립|올린|올릴/, why: '도움말과 오류가 올려 주세요라 쓴다.' },
  { concept: '마우스로 누르기', use: '누르기', banned: /클릭/, forms: /누르|누릅|눌러|누른|누를/, why: '바꾸기 전 100곳이 누르다였다. 더블클릭도 두 번 누르기로 쓴다.' },
  { concept: '선택지에서 하나 정하기', use: '고르세요', banned: /선택하세요/, forms: /고르|고릅|골라|고른|고를/, why: '바꾸기 전 115곳 대 4곳. 더 쉬운 말이다.' },
  { concept: '복사한 것을 넣기(동사)', use: '붙여 넣다', banned: /붙여넣(?!기)/, forms: /붙여 넣/, why: 'F49 판정이 붙여 넣을 수 있습니다로 쓴다. 이름인 붙여넣기만 붙여 쓴다.' },
  { concept: '화면이 처음 읽는 항목 유형, 칸, 연결 종류', use: '기본 정보', banned: /메타 정보|항목 유형 정보/, why: '메타는 현업이 모르는 말이다.' },
  { concept: '나를 @로 부른 댓글', use: '나를 부른 댓글', banned: /나를 언급/, why: '@는 사람을 부른다. 언급은 #으로 넣은 항목에 쓴다.' },
  { concept: '굵게, 목록, 그림이 들어가는 칸 유형', use: '서식 있는 글', banned: /리치텍스트/, why: '현업과 PM이 모르는 말이다.' },
  { concept: '요구사항이 어느 산출물로 이어지는지 보는 표', use: '요구사항추적표', banned: /(?<!요구사항)추적표/, why: '메뉴 이름이다. 추적표만으로는 무엇을 쫓는지 모른다(PM 보고서).' },
  { concept: '줄표', use: '마침표나 쉼표', banned: /[—–]/, why: '사용자의 글쓰기 규칙. 빈 값은 (빈 값)으로 쓴다.' },
  { concept: '쌍반점', use: '마침표', banned: /;/, why: '사용자의 글쓰기 규칙. 문장을 나눈다.' },
]

export const ALLOW: Allow[] = [
  { file: 'server/src/main/java/req/auth/Role.java', text: '설계/개발', why: '예전 사용자 엑셀의 역할 칸을 그대로 읽는다.' },
  { file: 'server/src/main/java/req/excel/ImportService.java', text: '반영 항목', why: '이름을 바꾸기 전에 내보낸 엑셀의 산출물 열을 그대로 맞춘다.' },
]

/** Rows a person reads that a banned variant appears in: migrations are left out, they run once and can't change. */
export function readable(rows: UiString[] = uiStrings()): UiString[] {
  return rows.filter((r) => r.kind !== 'sql')
}

export interface Hit {
  term: Term
  row: UiString
}

export function hits(rows: UiString[] = readable()): { banned: Hit[]; allowed: Hit[]; staleAllows: Allow[] } {
  const banned: Hit[] = []
  const allowed: Hit[] = []
  const used = new Set<Allow>()
  for (const row of rows) {
    for (const term of TERMS) {
      if (!term.banned.test(row.text)) continue
      const allow = ALLOW.find((a) => a.file === row.file && a.text === row.text)
      if (allow) {
        used.add(allow)
        allowed.push({ term, row })
      } else banned.push({ term, row })
    }
  }
  return { banned, allowed, staleAllows: ALLOW.filter((a) => !used.has(a)) }
}

function count(rows: UiString[], word: string | RegExp): number {
  const re = typeof word === 'string' ? new RegExp(word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'g') : new RegExp(word.source, 'g')
  return rows.reduce((n, r) => n + (r.text.match(re)?.length ?? 0), 0)
}

/** Rows from a table `ui-strings.ts` wrote earlier, to count a past state (`--tsv before.tsv`). */
function fromTsv(path: string): UiString[] {
  return readFileSync(path, 'utf8').trim().split('\n').slice(1).map((l) => {
    const [file, line, kind, slot, text] = l.split('\t')
    return { file, line: Number(line), kind: kind as UiString['kind'], slot, text }
  })
}

if (import.meta.main) {
  const at = process.argv.indexOf('--tsv')
  const rows = readable(at > 0 ? fromTsv(process.argv[at + 1]) : uiStrings())
  const { banned } = hits(rows)
  console.log(['concept', 'use', 'uses', 'banned', 'banned hits'].join('\t'))
  for (const t of TERMS) console.log([t.concept, t.use, count(rows, t.forms ?? t.use), t.banned.source, count(rows, t.banned)].join('\t'))
  if (process.argv.includes('--rows')) for (const h of banned) console.log(`${h.row.file}:${h.row.line}\t${h.term.use}\t${h.row.text}`)
}

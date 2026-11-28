/**
 * The particle a word takes by how it is read, as req.common.Josa has it on the server: a code such as REQ-H-0001 is
 * read digit by digit and letter by letter (1 일 takes 은, 9 구 takes 는, L 엘 takes 은); a closing quote is skipped.
 * Only the particle comes back, so a word drawn apart (a link) can take it too.
 */
export function josa(word: string, pair: '은/는' | '이/가' | '을/를' | '과/와' | '으로/로'): string {
  const [closedForm, openForm] = pair.split('/')
  const c = last(word)
  if (pair === '으로/로') return closed(c) && !endsOnL(c) ? closedForm : openForm
  return closed(c) ? closedForm : openForm
}

const SKIPPED = `'"’”)]」』`

function last(word: string): number {
  for (let i = word.length - 1; i >= 0; i--) if (!SKIPPED.includes(word[i])) return word.charCodeAt(i)
  return 0
}

const hangul = (c: number) => c >= 0xac00 && c <= 0xd7a3
const char = (c: number) => (c ? String.fromCharCode(c) : '')

function closed(c: number): boolean {
  if (hangul(c)) return (c - 0xac00) % 28 !== 0
  return '013678LMNRlmnr'.includes(char(c)) // 영 일 삼 육 칠 팔, 엘 엠 엔 알
}

function endsOnL(c: number): boolean {
  if (hangul(c)) return (c - 0xac00) % 28 === 8
  return '178LRlr'.includes(char(c)) // 일 칠 팔, 엘 알
}

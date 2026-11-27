import type { FlowRejection } from '../api/types'
import { seoulMonthDay } from '../time'

export interface Person {
  id: number
  name: string
}

/**
 * Where one 현업 요구사항 has got to (req.flow.Progress): the facts its 진행 줄 is told from. `submittedAt`: its last 제출;
 * `statusAt`: when it reached its status; `analyst`: its 담당 BA, `since` when they started its 분석 (null when they are its
 * 담당 by another rule); `ba`: the live BA 요구사항 refining it, counted by status; `changedAt`: the newest change of it or
 * of them, the home's order.
 */
export interface Progress {
  itemId: number
  status: string
  submittedAt: string | null
  statusAt: string | null
  analyst: { user: Person; since: string | null } | null
  ba: { status: string; count: number }[]
  rejection: FlowRejection | null
  changedAt: string
}

/** A piece of the line: words, or a person to open. */
export type Part = string | { person: Person }

/** A BA 요구사항's status as the 현업 says it, in the order the line counts them: what waits on the 현업 first. */
const BA_WORDS: [status: string, word: string][] = [['확인요청', '확인 대기'], ['보완요청', '보완요청'], ['작성중', '작성중'], ['확인완료', '확인완료']]

function baSentence(ba: Progress['ba']): string {
  const groups = BA_WORDS.map(([status, word]) => ({ word, count: ba.find((b) => b.status === status)?.count ?? 0 })).filter((g) => g.count > 0)
  const n = groups.reduce((sum, g) => sum + g.count, 0)
  if (n === 0) return 'BA 요구사항은 아직 없습니다.'
  if (groups.length === 1) return n === 1 ? `BA 요구사항 1건 ${groups[0].word}.` : `BA 요구사항 ${n}건 모두 ${groups[0].word}.`
  return `BA 요구사항 ${n}건 중 ${groups.map((g) => `${g.count}건 ${g.word}`).join(', ')}.`
}

function analystSentence(analyst: Progress['analyst']): Part[] {
  if (!analyst) return ['담당 BA는 아직 없습니다.']
  const who = { person: analyst.user }
  return analyst.since ? [who, `님이 ${seoulMonthDay(analyst.since)}에 분석을 시작했습니다.`] : ['담당 BA는 ', who, '님입니다.']
}

/**
 * The 진행 줄: where the 요구사항 is and who has it, in one line of short sentences, oldest first, from its 제출 to now.
 * The 담당 BA and the one who rejected it come as people, for the caller to make something to open.
 */
export function progressLine(p: Progress): Part[] {
  const sentences: Part[][] = []
  if (p.status === '작성중') return ['아직 제출하지 않았습니다.']
  if (p.submittedAt) sentences.push([`${seoulMonthDay(p.submittedAt)} 제출.`])
  switch (p.status) {
    case '제출':
      sentences.push(p.analyst ? [{ person: p.analyst.user }, '님이 분석을 시작하기를 기다립니다.'] : ['BA가 분석을 시작하기를 기다립니다.'])
      break
    case '분석중':
      sentences.push(analystSentence(p.analyst), [baSentence(p.ba)])
      break
    case '반영완료':
      if (p.analyst) sentences.push(analystSentence(p.analyst))
      sentences.push([baSentence(p.ba)], [p.statusAt ? `${seoulMonthDay(p.statusAt)} 반영완료.` : '반영완료.'])
      break
    case '반려':
      sentences.push(p.rejection
        ? [{ person: p.rejection.by }, `님이 ${seoulMonthDay(p.rejection.at)}에 반려했습니다. 사유: ${p.rejection.reason}`]
        : ['반려되었습니다.'])
      break
    default:
      sentences.push([`${p.status}.`])
  }
  return sentences.flatMap((s, i) => (i === 0 ? s : [' ', ...s]))
}

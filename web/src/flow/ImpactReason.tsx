import type { ReactNode } from 'react'
import type { ImpactReason } from '../api/types'
import { josa } from '../josa'
import { seoulText } from '../time'

const when = (r: ImpactReason) => seoulText(r.at).slice(5)

/** One 영향확인 reason as one sentence: "김민준님이 11-25 14:03에 TBL-0012를 바꿨습니다. C0 길이: 없음 → 20". */
export function ReasonSentence({ r, code }: { r: ImpactReason; code: ReactNode }) {
  return (
    <>
      {r.by.name}님이 {when(r)}에 {code}{josa(r.source.code, '을/를')} 바꿨습니다.
      {r.summary && <> <span className="impactchanges">{r.summary}</span></>}
    </>
  )
}

/** The same sentence as text, for a title. */
export const reasonText = (r: ImpactReason) =>
  `${r.by.name}님이 ${when(r)}에 ${r.source.code}${josa(r.source.code, '을/를')} 바꿨습니다.${r.summary ? ` ${r.summary}` : ''}`

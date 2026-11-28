import type { Build } from '../api/types'

/** What 구현 진행 counts, as its tooltips say it (req.flow.BuildReader). */
export const BUILD_RULE = '연결된 산출물 가운데 작성완료인 것의 수입니다. 상태가 아니라 숫자이며, 산출물의 상태를 바꾸면 따라 바뀝니다.'

/** 구현 진행 as a figure: "3/5", or "–" with no 산출물 linked. */
export function buildFigure(b: Build | null | undefined): string {
  return !b || b.total === 0 ? '–' : `${b.done.toLocaleString()}/${b.total.toLocaleString()}`
}

/** 구현 진행 in words, for the 진행 strip of a BA 요구사항 or IT 요건. */
export function buildSentence(b: Build): string {
  return b.total === 0 ? '연결된 산출물이 없습니다.'
    : `연결된 산출물 ${b.total.toLocaleString()}건 중 ${b.done.toLocaleString()}건이 작성완료입니다.`
}

/** The 진행 strip's 구현 진행 line. */
export function BuildLine({ build }: { build: Build }) {
  return (
    <div className="flowbuild" role="group" aria-label="구현 진행" title={BUILD_RULE}>
      <span className="ilabel">구현 진행</span>
      {build.total > 0 && <strong>{buildFigure(build)}</strong>}
      <span>{buildSentence(build)}</span>
    </div>
  )
}

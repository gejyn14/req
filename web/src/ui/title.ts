import { useEffect } from 'react'
import { variant } from '../ab/variant'

const APP = '요구사항 관리'

/** The window's (and the desktop app's tab's) title: what this page shows, then the app. */
export function useDocumentTitle(title: string | null | undefined): void {
  useEffect(() => {
    if (title) document.title = `${title} · ${APP}`
  }, [title])
}

const FIXED: [RegExp, string][] = [
  [/^\/$/, '내 할 일'],
  [/^\/write(\/|$)/, '요구사항 쓰기'],
  // until the page names itself by its printed title
  [/^\/lists\/[^/]+\/document$/, '문서로 보기'],
  [/^\/analysis$/, '현행 분석 가져오기'],
  [/^\/import$/, '엑셀 가져오기'],
  [/^\/trace-matrix$/, '요구사항추적표'],
  [/^\/erd\/logical$/, '논리 ERD'],
  [/^\/erd\/physical$/, '물리 ERD'],
  [/^\/baselines$/, '기준선'],
  [/^\/status$/, '현황'],
  [/^\/status\/weekly$/, '주간 보고'],
  [/^\/help$/, '도움말'],
  [/^\/password$/, '비밀번호 변경'],
  [/^\/account$/, '내 계정'],
  [/^\/admin\/project$/, '프로젝트 관리'],
  [/^\/admin\/templates$/, '템플릿 관리'],
  [/^\/admin\/users$/, '사용자 관리'],
  [/^\/admin\/usage$/, '사용 현황'],
  [/^\/admin\/feedback$/, '의견'],
]

/** A page's title by its address; null where the page names itself (a list by its type, an item by its code and name). */
export function routeTitle(pathname: string): string | null {
  if (variant() === 'B' && /^\/write(\/|$)/.test(pathname)) return '요청 쓰기'
  return FIXED.find(([re]) => re.test(pathname))?.[1] ?? null
}

/** Sets the title of the pages that have a fixed one, as the address changes. */
export function useRouteTitle(pathname: string): void {
  useDocumentTitle(routeTitle(pathname))
}

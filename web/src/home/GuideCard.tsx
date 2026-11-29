import { X } from 'lucide-react'
import { Link } from 'react-router'
import type { Role } from '../api/types'
import { keyLabel, keymap } from '../keymap'
import { homeApi } from './api'

/**
 * What each role does first, in 3 steps (a developer's 4th is 명세), in the words of the screens as built: the side menu's
 * lists, the home's sections, the 진행 buttons. A step is a function where it names a shortcut, written in the keys of the
 * platform.
 */
const GUIDES: Partial<Record<Role, { title: string; steps: [Step, Step, Step, ...Step[]] }>> = {
  BUSINESS: {
    title: '현업 사용 안내',
    steps: [
      '위쪽의 요구사항 쓰기를 누르고 바라는 점을 적으세요.',
      '적는 동안 옆에 비슷한 요구사항이 보입니다. 같은 것이 없으면 제출을 누르세요.',
      'BA가 확인을 요청하면 여기 확인 대기에 나타납니다. 내용이 맞으면 확인, 다르면 보완요청을 누르세요.',
    ],
  },
  BA: {
    title: 'BA 사용 안내',
    steps: [
      '제출된 현업 요구사항은 여기 분석 대기에 모입니다. 열어서 진행의 분석 시작이나 반려를 누르세요.',
      'BA 요구사항 목록에 행을 추가하고, 상세의 연결 탭에서 연결 추가로 현업 요구사항과 이으세요.',
      '진행의 확인요청을 누르면 현업이 확인합니다. 보완을 요청받으면 보완요청 받음에 나타납니다.',
    ],
  },
  DEV: {
    title: '개발자 사용 안내',
    steps: [
      '내가 담당자인 화면, 프로그램 같은 항목이 여기 내 담당 항목에 모입니다.',
      '필수 칸을 다 채우지 않은 내 항목은 여기 필수 칸 빈 항목에 모입니다. 목록에서 채우세요.',
      '내 항목과 이어진 요구사항이나 테이블이 바뀌면 영향확인 대기에 나타납니다. 살펴본 뒤 영향확인 완료를 누르세요.',
      '항목 위쪽의 명세를 누르면 만들 때 필요한 것이 한 장에 모입니다.',
    ],
  },
  VIEWER: {
    title: '조회 사용 안내',
    steps: [
      '요구사항 현황에서 종류별, 상태별 건수를 봅니다. 숫자를 누르면 그 목록이 열립니다.',
      () => `위쪽 검색창(${keyLabel(keymap.search as string)})에 코드나 이름을 넣어 항목을 찾으세요.`,
      '왼쪽의 요구사항추적표에서 요구사항이 어느 화면과 프로그램으로 이어지는지 봅니다.',
    ],
  },
  ADMIN: {
    title: '관리자 사용 안내',
    steps: [
      '사용자 관리에서 사람을 등록하고 역할을 정하세요. 맡을 업무는 프로젝트 관리 아래쪽의 사용자별 업무 표에서 체크하세요.',
      '사용자가 보낸 의견은 여기 새 의견에 모입니다. 의견과 사용 현황에서 살펴보세요.',
      '합의가 끝나면 왼쪽의 기준선에서 기준선 만들기로 그때의 내용을 남기세요.',
    ],
  },
}

type Step = string | (() => string)

/** The first-login guide of the role, on the home until the user closes it (for them, on every project). */
export function GuideCard({ role, onClose }: { role: Role; onClose: () => void }) {
  const guide = GUIDES[role]
  if (!guide) return null
  const close = () => {
    homeApi.closeGuide().catch(() => {})
    onClose()
  }
  return (
    <aside className="guide" aria-label="처음 안내">
      <header>
        <h3>{guide.title}</h3>
        <div className="grow" />
        <Link className="btn ghost sm" to="/help">도움말 보기</Link>
        <button type="button" className="btn ghost sm" aria-label="안내 닫기" title="닫기" onClick={close}><X size={14} aria-hidden /></button>
      </header>
      <ol>{guide.steps.map((s, n) => <li key={n}>{typeof s === 'string' ? s : s()}</li>)}</ol>
    </aside>
  )
}

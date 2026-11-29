import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Role } from '../api/types'
import { homeApi } from './api'
import { GuideCard } from './GuideCard'

function card(role: Role, onClose = () => {}) {
  render(<MemoryRouter><GuideCard role={role} onClose={onClose} /></MemoryRouter>)
  const aside = screen.getByRole('complementary', { name: '처음 안내' })
  return { aside, steps: within(aside).getAllByRole('listitem').map((li) => li.textContent) }
}

describe('GuideCard', () => {
  afterEach(() => {
    cleanup()
    vi.restoreAllMocks()
  })

  it('a 현업 reads in 3 steps how to write, submit and confirm a requirement, on the composer', () => {
    vi.spyOn(navigator, 'platform', 'get').mockReturnValue('Win32')
    const { aside, steps } = card('BUSINESS')
    expect(within(aside).getByRole('heading').textContent).toBe('현업 사용 안내')
    expect(steps).toEqual([
      '위쪽의 요구사항 쓰기를 누르고 바라는 점을 적으세요.',
      '적는 동안 옆에 비슷한 요구사항이 보입니다. 같은 것이 없으면 제출을 누르세요.',
      'BA가 확인을 요청하면 여기 확인 대기에 나타납니다. 내용이 맞으면 확인, 다르면 보완요청을 누르세요.',
    ])
  })

  it('every role that starts at 내 할 일 has a card of 3 steps, a developer 4 with 명세, that names its own sections and buttons', () => {
    const words: Partial<Record<Role, string[]>> = {
      BUSINESS: ['요구사항 쓰기', '비슷한 요구사항', '제출', '확인 대기', '보완요청'],
      BA: ['분석 대기', '분석 시작', 'BA 요구사항', '연결 추가', '확인요청', '보완요청 받음'],
      DEV: ['내 담당 항목', '필수 칸 빈 항목', '영향확인 대기', '영향확인 완료', '항목 위쪽의 명세를 누르면 만들 때 필요한 것이 한 장에 모입니다.'],
      VIEWER: ['요구사항 현황', '검색', '요구사항추적표'],
      ADMIN: ['사용자 관리', '사용자별 업무', '새 의견', '기준선 만들기'],
    }
    for (const role of Object.keys(words) as Role[]) {
      const { aside, steps } = card(role)
      expect(steps, role).toHaveLength(role === 'DEV' ? 4 : 3)
      for (const w of words[role] ?? []) expect(aside.textContent, `${role}: ${w}`).toContain(w)
      expect(within(aside).getByRole('link', { name: '도움말 보기' }).getAttribute('href')).toBe('/help')
      cleanup()
    }
  })

  it('closing it tells the server, for this user, and hides it at once', () => {
    const close = vi.spyOn(homeApi, 'closeGuide').mockResolvedValue(undefined)
    const onClose = vi.fn()
    const { aside } = card('DEV', onClose)
    fireEvent.click(within(aside).getByRole('button', { name: '안내 닫기' }))
    expect(close).toHaveBeenCalledOnce()
    expect(onClose).toHaveBeenCalledOnce()
  })
})

import { describe, expect, it } from 'vitest'
import { looksLikeMarkdown } from './pasteMarkdown'

describe('looksLikeMarkdown', () => {
  it('is markdown: a fenced block, a table, or several heading or list lines', () => {
    for (const text of [
      '설명\n```sql\nselect 1\n```',
      '~~~\n코드\n~~~',
      '| 항목 | 설명 |\n| --- | --- |\n| 저장 | 저장합니다 |',
      '항목 | 설명\n:-- | --:\n저장 | 저장합니다',
      '# 주문 등록\n\n화면입니다.\n\n## 기능',
      '- 저장\n- 취소',
      '1. 입력\n2. 확인\n3. 저장',
      '## 개요\n* 대상: 주문',
    ]) expect(looksLikeMarkdown(text), text).toBe(true)
  })

  it('is not markdown: ordinary Korean text with # and - pastes as it was typed', () => {
    for (const text of [
      '#해시태그 공유합니다',
      '- 오늘 회의는 3시',
      '# 하나만 있는 제목',
      '가격은 1,000원 - 할인 #2 적용',
      '#1 요청\n-3% 할인\n#2 요청',
      '회의록\n- 참석: 김민준\n결정: 다음 주',
      '금액 | 비고',
      '```',
      'A-B-C\n---',
      '',
    ]) expect(looksLikeMarkdown(text), text).toBe(false)
  })
})

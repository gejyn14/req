import type { KeyAction } from '../keymap'

/** Where each shortcut of keymap.ts works and what it does, as 도움말's table reads it: one row per keymap entry. */
export const SHORTCUTS: Record<KeyAction, { where: string; what: string }> = {
  undo: { where: '목록', what: '되돌리기' },
  redo: { where: '목록', what: '다시 하기' },
  fillDown: { where: '목록', what: '고른 칸을 맨 위 칸의 값으로 채우기' },
  copy: { where: '목록', what: '복사' },
  paste: { where: '목록', what: '붙여넣기 (엑셀에서 복사한 표도 됩니다)' },
  selectAll: { where: '목록', what: '모두 고르기' },
  openDetail: { where: '목록', what: '행의 상세 열기' },
  openDetailWindow: { where: '목록', what: '상세를 새 창으로 열기' },
  insertRow: { where: '목록', what: '행 추가' },
  deleteRow: { where: '목록', what: '행 삭제 (휴지통으로 갑니다)' },
  search: { where: '어디서나', what: '검색창으로 가기' },
  searchTrace: { where: '검색창', what: '고른 결과의 연결 보기 열기' },
  comment: { where: '목록', what: '칸에 댓글 달기' },
  commentSubmit: { where: '댓글', what: '댓글 등록' },
  commentCancel: { where: '댓글', what: '댓글 쓰기 닫기' },
  editCell: { where: '목록', what: '칸 고치기' },
  clearCells: { where: '목록', what: '칸 비우기' },
  find: { where: '목록', what: '찾기' },
  replace: { where: '목록', what: '바꾸기' },
  findNext: { where: '찾기', what: '다음 찾기' },
  findPrevious: { where: '찾기', what: '이전 찾기' },
  columnMenu: { where: '목록', what: '열 메뉴 (정렬, 필터, 그룹, 고정, 숨기기)' },
  closePanel: { where: '상세', what: '상세 닫기' },
  closeViewer: { where: '첨부', what: '크게 본 그림 닫기' },
}

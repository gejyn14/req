/**
 * 도움말, one section per screen: what the screen is for, then what people do there. A `[action]` in a text is that
 * keymap.ts shortcut, written in the keys of the user's platform (HelpPage). An item with an `id` is an anchor of its
 * own, which a small ? beside that part of a screen opens.
 */
export interface HelpSection {
  id: string
  title: string
  about: string
  items: HelpItem[]
}

export interface HelpItem {
  /** The part of the screen it is about (목록's and 상세's parts); none for a plain step. */
  term?: string
  text: string
  id?: string
}

export const HELP: HelpSection[] = [
  {
    id: 'home',
    title: '내 할 일',
    about: '처음 들어오면 보이는 화면입니다. 내가 확인하거나 다시 볼 일이 역할에 맞게 모여 있습니다.',
    items: [
      { text: '항목을 누르면 그 항목의 상세가 열립니다.' },
      { text: '숫자나 더 보기를 누르면 그 조건의 목록이 열립니다. 목록 위에 내 것만과 상태 조건이 켜진 채로 보입니다.' },
      { text: '영향확인 대기에서 바뀐 내용을 살펴본 뒤 확인을 누르면 빠집니다.' },
      { text: '최근 본 항목과 고정한 항목이 맨 아래에 모입니다. 상세 위쪽의 고정을 누르면 늘 보입니다.' },
    ],
  },
  {
    id: 'write',
    title: '요구사항 쓰기',
    about: '현업 요구사항 하나를 한 화면에서 쓰고 제출합니다. 내 할 일이나 현업 요구사항 목록 위쪽의 요구사항 쓰기를 누르면 열립니다.',
    items: [
      { text: '이름과 요구 내용을 적는 동안 오른쪽에 비슷한 요구사항이 보입니다. 누르면 상세가 열립니다. 같은 것이 있으면 그 요구사항에 댓글을 남기세요.' },
      { text: '저장을 누르면 작성중으로 남습니다. 그림은 붙여 넣거나 끌어다 놓으면 들어갑니다. 별표(*)가 있는 칸을 채워야 제출할 수 있습니다.' },
      { text: '작성중인 요구사항은 내 할 일의 내 요구사항 진행이나 상세 위쪽의 작성 계속에서 이어서 씁니다.' },
      { text: '목록에서 행 추가를 눌러 표에 바로 쓸 수도 있습니다. 그때는 상세의 진행에서 제출을 누릅니다.' },
    ],
  },
  {
    id: 'list',
    title: '목록',
    about: '요구사항과 산출물을 엑셀처럼 표로 쓰는 화면입니다. 여러 사람이 함께 쓰고, 고친 내용은 바로 저장됩니다.',
    items: [
      { term: '편집', text: '칸을 고르고 바로 입력하거나 [editCell]로 고칩니다. 행 추가를 누르면 새 행이 생깁니다.' },
      { term: '붙여넣기', text: '엑셀에서 복사한 표를 [paste]로 붙여 넣습니다. 행이 모자라면 새 행이 생깁니다.' },
      { term: '채우기', text: '고른 칸의 오른쪽 아래 작은 네모를 끌면 값이 채워집니다. [fillDown] 키는 맨 위 칸의 값으로 아래를 채웁니다.' },
      { term: '찾기·바꾸기', text: '[find]로 찾고 [replace]로 바꿉니다. 고른 영역 안에서만 바꿀 수도 있습니다.' },
      { term: '저장된 보기', text: '열 이름을 눌러 정렬, 필터, 그룹을 정한 뒤 새 보기로 저장합니다. 보기 목록에서 언제든 다시 고릅니다.' },
      { term: '내 것만', text: '내가 담당자이거나 만든 행만 봅니다. 보기에는 저장되지 않습니다.' },
      { term: '휴지통', text: '지운 행이 모입니다. 복원을 누르면 목록으로 돌아옵니다.' },
    ],
  },
  {
    id: 'detail',
    title: '상세',
    about: '항목 하나의 모든 내용을 보는 곳입니다. 목록에서 행 번호를 더블클릭하거나 행 번호 옆의 ↗를 누르면 오른쪽에 열립니다. 키보드로는 [openDetail]입니다.',
    items: [
      { term: '정보', text: '모든 칸을 한 화면에서 보고 고칩니다.' },
      { term: '문서', text: '화면처럼 문서가 있는 항목에 보입니다. 여럿이 같은 문서를 함께 쓰고, 다른 사람의 커서가 이름과 함께 보입니다. 버전 기록에서 지난 내용을 보고 되돌립니다.' },
      {
        term: '진행', id: 'detail-flow',
        text: '요구사항의 상태와 지금 누를 수 있는 단계(제출, 확인요청, 확인, 보완요청)가 보입니다. 다른 항목이 바뀌어 다시 볼 일이 생기면 영향확인 필요도 여기 보입니다.',
      },
      { term: '연결', text: '이 항목과 이어진 항목을 봅니다. 연결 추가로 새로 잇습니다. 그 아래 추천에는 이름이 비슷하거나 이웃 항목과 이어진 항목이 나오고, 연결을 누르면 바로 이어집니다.' },
      { term: '댓글', text: '칸이나 행에 의견을 남깁니다. @이름으로 부르면 그 사람에게 알림이 갑니다.' },
      { term: '첨부', text: '파일을 끌어 놓거나 붙여 넣으면 올라갑니다.' },
      { term: '이력', text: '누가 언제 무엇을 바꿨는지 보여 줍니다.' },
      { term: '기준선 비교', text: '기준선을 만든 때와 지금이 어떻게 다른지 보여 줍니다.' },
    ],
  },
  {
    id: 'trace',
    title: '연결 보기',
    about: '한 항목에서 시작해 이어진 항목을 차례로 따라가는 화면입니다. 위로는 근거가, 아래로는 반영한 항목이 보입니다.',
    items: [
      { text: '상세의 연결 탭에서 보거나, 검색 결과에서 [searchTrace]를 누르면 열립니다.' },
      { text: '항목을 누르면 그 항목에서 다시 따라갑니다. ← 이전으로 돌아갑니다.' },
      { text: '열기를 누르면 그 항목의 상세가 열립니다.' },
    ],
  },
  {
    id: 'matrix',
    title: '요구사항추적표',
    about: '요구사항이 어느 화면, 프로그램, 테이블로 이어지는지 한 표로 봅니다.',
    items: [
      { text: '업무, 현행 시스템, 구분으로 좁혀 봅니다.' },
      { id: 'matrix-gaps', text: '누락 점검에서 이어지지 않았거나 문서화가 덜 된 항목을 종류별로 모아 봅니다.' },
      { text: '엑셀 내보내기로 지금 보이는 표와 누락 목록을 파일로 받습니다.' },
    ],
  },
  {
    id: 'spec',
    title: '개발 명세',
    about: '개발자가 항목 하나를 만드는 데 필요한 내용을 한 장에 모은 화면입니다. 여기서는 고칠 수 없습니다.',
    items: [
      { text: '상세 위쪽의 명세를 누르면 열립니다.' },
      { text: '이 항목이 쓰는 것과 이 항목을 쓰는 곳이 함께 나옵니다.' },
      { text: '인쇄를 누르면 종이나 PDF로 남깁니다.' },
    ],
  },
  {
    id: 'status',
    title: '현황과 주간 보고',
    about: '왼쪽 보고의 현황과 주간 보고에서 업무별 진행을 봅니다. 회의 자료를 따로 만들지 않아도 됩니다.',
    items: [
      { text: '현황은 업무별 요구사항 상태, 확인율, 누락 점검, 주별 추이를 보여 줍니다. 위쪽에서 업무와 현행 시스템, 기간을 고릅니다.' },
      { text: '숫자를 누르면 그 항목만 목록에서 봅니다.' },
      { text: '주간 보고는 한 주 동안 바뀐 것과 오래 기다린 확인요청, 영향확인을 모아 봅니다. ‹ ›로 주를 옮깁니다.' },
      { text: '인쇄로 종이나 PDF로 남기고, 엑셀 내보내기로 파일을 받습니다.' },
    ],
  },
  {
    id: 'baseline',
    title: '기준선',
    about: '합의한 때의 모든 항목과 연결을 그대로 보관합니다. 나중에 바뀌어도 기준선에서는 그때 내용이 보입니다.',
    items: [
      { text: '관리자가 이름을 적고 기준선 만들기를 누릅니다.' },
      { text: '기준선 목록에서 그때의 목록을 엽니다.' },
      { text: '상세의 기준선 비교에서 그때와 지금을 견줍니다.' },
    ],
  },
  {
    id: 'excel',
    title: '엑셀 가져오기·내보내기',
    about: '엑셀 파일로 목록을 한꺼번에 넣거나 받습니다.',
    items: [
      { text: '목록 위쪽의 엑셀 가져오기를 누르고 파일, 시트·머리글, 열 매핑, 미리보기 순서로 진행합니다.' },
      { text: '코드가 같은 항목은 고치고, 목록에 없는 코드는 새로 추가합니다. 미리보기에서 먼저 확인합니다.' },
      { text: '열 매핑은 저장해 두고 다음에 다시 씁니다.' },
      { text: '엑셀 내보내기는 지금 보이는 행과 열을 그대로 파일로 받습니다.' },
    ],
  },
  {
    id: 'inbox',
    title: '알림',
    about: '위쪽의 종 모양 단추에 나에게 온 일이 모입니다.',
    items: [
      { text: '담당자 지정, 댓글, 상태 변경이 옵니다. 누르면 그 항목이나 내 할 일이 열립니다.' },
      { text: '확인 대기와 영향확인 대기는 따로 모아 봅니다.' },
      { text: '모두 읽음을 누르면 한꺼번에 읽음으로 바뀝니다.' },
      { text: '내 할 일 위쪽의 브라우저 알림 받기를 켜면 다른 창을 보고 있어도 알려 줍니다.' },
    ],
  },
  {
    id: 'feedback',
    title: '의견 보내기',
    about: '불편한 점이나 바라는 점을 관리자에게 보냅니다.',
    items: [
      { text: '위쪽의 의견 보내기를 누르고 적은 뒤 보내기를 누릅니다.' },
      { text: '지금 보고 있는 화면의 주소가 함께 전달됩니다.' },
    ],
  },
]

/** Each page's section, by its path. */
const AT: [RegExp, string][] = [
  [/^\/$/, 'home'],
  [/^\/write(\/|$)/, 'write'],
  [/^\/lists\//, 'list'],
  [/^\/items\/[^/]+\/trace$/, 'trace'],
  [/^\/items\/[^/]+\/spec$/, 'spec'],
  [/^\/items\/[^/]+$/, 'detail'],
  [/^\/trace-matrix$/, 'matrix'],
  [/^\/status(\/|$)/, 'status'],
  [/^\/baselines/, 'baseline'],
  [/^\/import$/, 'excel'],
]

/** Where the ? of the page at `pathname` leads: its section of 도움말, or the top for a page without one. */
export function helpLink(pathname: string): string {
  const at = AT.find(([re]) => re.test(pathname))
  return at ? `/help#${at[1]}` : '/help'
}

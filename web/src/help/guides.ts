/**
 * 도움말's 상황별 안내: what one role does in one situation, step by step, each step with a picture of the screen.
 * The pictures are web/public/guide/<shot>.jpg, taken by e2e/guide-shots.spec.ts (GUIDE_SHOTS=1) with the step's
 * control framed. guides.test.ts fails when a step names a picture that is not there, or a picture is left unused.
 */
export interface GuideStep {
  text: string
  shot?: string
  /** What the picture shows, for screen readers. */
  alt?: string
}

export interface Guide {
  id: string
  who: string
  title: string
  steps: GuideStep[]
}

export const guideShot = (shot: string) => `/guide/${shot}.jpg`

export const GUIDES: Guide[] = [
  {
    id: 'guide-write',
    who: '현업',
    title: '요구사항을 처음 쓸 때',
    steps: [
      { text: '왼쪽 메뉴의 현업 요구사항이나 내 할 일 맨 위에서 요구사항 쓰기를 누릅니다.', shot: 'biz-list', alt: '현업 요구사항 목록과 요구사항 쓰기 단추' },
      {
        text: '요구사항 이름, 업무, 요청 부서, 요구 내용을 적고 제출을 누릅니다. 쓰는 내용은 저절로 저장되니 다 쓰지 못했으면 그대로 두고 나중에 이어 씁니다.',
        shot: 'biz-write', alt: '요구사항 쓰기 화면에 내용을 적은 모습과 제출 단추',
      },
      { text: '제출한 요구사항은 BA가 정리합니다. 어디까지 왔는지는 내 할 일의 내 요구사항 진행에서 봅니다.', shot: 'biz-home', alt: '내 할 일 화면' },
    ],
  },
  {
    id: 'guide-confirm',
    who: '현업',
    title: '확인요청을 받았을 때',
    steps: [
      { text: 'BA가 정리를 마치면 내 할 일의 확인 대기에 BA 요구사항이 올라오고 종에도 알림이 옵니다. 제목을 누르면 열립니다.', shot: 'biz-home', alt: '내 할 일의 확인 대기' },
      {
        text: '위쪽에 내가 쓴 현업 요구사항과 BA가 남긴 말이 보입니다. 정리된 내용이 맞으면 확인을 누릅니다. 다르면 보완요청을 누르고 무엇이 다른지 적습니다.',
        shot: 'biz-confirm', alt: '확인요청 상태의 요구사항 상세와 확인 단추',
      },
    ],
  },
  {
    id: 'guide-refine',
    who: 'BA',
    title: '현업 요구사항을 정리하고 산출물에 이을 때',
    steps: [
      { text: '현업 요구사항 목록에서 제출된 요구사항을 봅니다. 위의 업무 선택으로 내 업무만 남깁니다.', shot: 'ba-biz-list', alt: '현업 요구사항 목록' },
      {
        text: 'BA 요구사항 목록에서 행 추가를 누르고 내용을 적습니다. 산출물 칸에 화면이나 프로그램 코드를 적으면 연결됩니다.',
        shot: 'ba-list', alt: 'BA 요구사항 목록의 산출물 칸',
      },
      {
        text: 'BA 요구사항 상세의 연결 탭에서 현업 요구사항과 산출물이 모두 이어졌는지 봅니다. 같이 이을 산출물이 보이면 화면이 쓰는 프로그램과 테이블도 잇기로 함께 잇습니다. 맞으면 위쪽의 확인요청을 눌러 현업에게 보냅니다.',
        shot: 'ba-item', alt: 'BA 요구사항 상세의 연결',
      },
    ],
  },
  {
    id: 'guide-asis',
    who: 'BA·개발자',
    title: '현행을 그대로 옮길 때',
    steps: [
      {
        text: '현행 분석으로 들어온 화면, 프로그램, 테이블은 구분이 현행입니다. 그대로 옮길 것에는 요구사항을 따로 쓰지 않습니다. 그 문서가 곧 개발할 내용입니다.',
        shot: 'current-screens', alt: '화면 목록의 구분 칸',
      },
      { text: 'BA 요구사항이 이어진 것은 구분이 저절로 변경으로 바뀝니다. 현행으로 남은 것은 문서의 필수 칸만 채웁니다.' },
      { text: '현황에서 업무별로 신규, 변경, 현행 건수와 필수 칸이 빈 항목 수를 봅니다.', shot: 'pm-status', alt: '현황 화면' },
    ],
  },
  {
    id: 'guide-impact',
    who: '개발자',
    title: '영향확인 알림이 왔을 때',
    steps: [
      { text: '내가 담당한 화면이나 프로그램에 이어진 요구사항이 바뀌면 종에 알림이 오고 내 할 일의 영향확인 대기에 올라옵니다.', shot: 'dev-bell', alt: '종 알림 목록과 영향확인 대기' },
      {
        text: '바뀐 내용을 보고 개발에 반영한 뒤 확인을 누릅니다. 목록 위쪽의 보기에서 영향확인 필요를 켜면 다시 볼 행만 남습니다.',
        shot: 'dev-impact', alt: '프로그램 목록의 보기에서 영향확인 필요를 켠 모습',
      },
    ],
  },
  {
    id: 'guide-spec',
    who: '개발자',
    title: '개발할 내용을 한 번에 볼 때',
    steps: [
      {
        text: '항목 위쪽의 명세를 누릅니다. RFP 요구사항과 현업 요구사항부터 화면, 프로그램까지 한 장에 모입니다. 바뀐 산출물에는 영향확인 표시가 붙습니다.',
        shot: 'dev-spec', alt: '개발 명세 화면',
      },
    ],
  },
  {
    id: 'guide-baseline',
    who: 'PM',
    title: '현황을 보고 기준선을 잡을 때',
    steps: [
      { text: '현황에서 업무별 진행과 필수 칸이 빈 항목을 봅니다. 숫자를 누르면 그 행만 담긴 목록이 열립니다.', shot: 'pm-status', alt: '현황 화면' },
      {
        text: '합의가 끝나면 기준선에서 이름을 적고 기준선 만들기를 누릅니다. 나중에 목록 위쪽의 보기에서 기준선 비교를 켜면 무엇이 바뀌었는지 보입니다.',
        shot: 'pm-baselines', alt: '기준선 화면과 기준선 만들기 단추',
      },
    ],
  },
]

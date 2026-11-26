package req.support;

import java.util.ArrayList;
import java.util.Collections;
import java.util.List;
import java.util.Random;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import req.meta.ItemType;

/**
 * Synthetic Korean requirements for the similar-items search: a topic is a 대상 (계좌 잔고) and a 기능 (엑셀 다운로드),
 * and each requirement is one topic written in its own words (a name from the 기능's name forms, two to four of its
 * sentences in some order, the slots and the word choices filled at random, now and then a sentence any requirement
 * may say). Requirements
 * of one topic are near-duplicates of each other; every other requirement shares its 대상 or its 기능 with many. The
 * same seed gives the same corpus.
 */
public final class RequirementCorpus {

    /** One requirement. {@code topic} is shared by near-duplicates. */
    public record Req(int topic, ItemType type, String name, String body) {

        public String text() {
            return name + "\n" + body;
        }

        /** The name and the first sentence of the body: what a 현업 has typed a moment after starting. */
        public String opening() {
            int end = body.indexOf(". ");
            return name + "\n" + (end < 0 ? body : body.substring(0, end + 1));
        }
    }

    /**
     * {@code existing}: what the project holds. {@code queries}: a requirement a 현업 starts writing, one per duplicated
     * topic (each has two or three in {@code existing}), then one per topic nobody wrote yet ({@code novel}).
     */
    public record Corpus(List<Req> existing, List<Req> queries, List<Req> novel) {}

    static final String[] OBJECTS = {
        "계좌 잔고", "위탁 증거금", "일일 정산 내역", "매매 수수료", "입출금 내역", "주문 체결 내역", "고객 기본 정보", "신용 대출 이자",
        "담보 평가 금액", "양도소득세", "배당금 지급 내역", "외화 환전 내역", "신용 공여 한도", "미수금", "반대매매 대상 계좌", "원장 마감 결과",
        "결제 대금", "펀드 기준가", "채권 경과 이자", "선물 옵션 포지션", "대체 출고 내역", "예탁금 이용료", "공모주 청약 내역", "연금 저축 납입액",
        "해외 주식 잔고", "중개형 ISA 한도", "자동 이체 약정", "보안 매체 등록 정보", "휴면 계좌", "법인 대표자 정보", "대여 주식 내역",
        "권리 배정 내역", "원천징수 내역", "세금 계산서", "영업점 실적", "직원 권한 정보", "거래 정지 종목", "투자 성향 진단 결과",
        "퇴직 연금 적립금", "랩 계좌 수익률", "신탁 보수", "출금 한도", "매매 손익", "고객 등급", "상품 가입 내역",
    };

    private record Action(String[] names, String[] sentences) {}

    private static Action action(String[] names, String... sentences) {
        return new Action(names, sentences);
    }

    private static String[] names(String... n) {
        return n;
    }

    private static final Action[] ACTIONS = {
        action(names("{o} 조회 화면", "{o} 조회 기능", "{o:을} 한눈에 {확인|보기}", "{o} {검색|조회} 화면"),
                "{o:을} {cond}별로 {조회할|찾아볼|볼} 수 {있어야 합니다|있으면 좋겠습니다|있게 해 주세요}.",
                "{who:이} {o:을} 바로 {확인할|볼} 수 있는 화면이 {필요합니다|있어야 합니다}.",
                "지금은 {legacy}에서 {o:을} 하나씩 {찾아봐야|뒤져야} 해서 시간이 {많이|오래} 걸립니다.",
                "{조회|검색} 결과에 계좌번호, 고객명, 금액, 기준일이 함께 {보였으면 합니다|나와야 합니다}.",
                "{cond:을} 바꾸면 {o:이} 바로 다시 {조회되어야|나와야} 합니다."),
        action(names("{o} 엑셀 다운로드", "{o} 엑셀 내려받기", "{o:을} 엑셀 파일로 저장", "{o} 엑셀 출력"),
                "{조회한|화면의} {o:을} 엑셀 파일로 {내려받을|다운로드할|저장할} 수 {있어야 합니다|있으면 좋겠습니다}.",
                "화면에 보이는 {열|항목} 그대로 엑셀로 {저장되었으면 합니다|받고 싶습니다}.",
                "지금은 {legacy}에서 화면을 복사해 엑셀에 {붙여 넣고|옮겨 적고} 있습니다.",
                "{내려받은|다운로드한} 파일에는 기준일과 {출력한|받은} 사람이 함께 남아야 합니다.",
                "건수가 많아도 {엑셀 다운로드가|파일 받기가} {끊기지 않아야|멈추지 않아야} 합니다."),
        action(names("{o} 일괄 등록", "{o} 엑셀 업로드 등록", "{o:을} 한 번에 등록", "{o} 대량 {등록|입력}"),
                "{o:을} 엑셀 파일로 한 번에 {등록할|올릴|입력할} 수 {있어야 합니다|있게 해 주세요}.",
                "지금은 {o:을} 한 건씩 {입력하느라|넣느라} {하루가|반나절이} 걸립니다.",
                "올린 파일에 {틀린|잘못된} 행이 있으면 어느 행이 {틀렸는지|문제인지} 알려 주세요.",
                "{일괄 등록한|한 번에 올린} 결과는 {who:이} 확인한 뒤 반영되어야 합니다.",
                "등록 양식 파일을 화면에서 {내려받을|받을} 수 {있었으면 합니다|있어야 합니다}."),
        action(names("{o} 자동 계산", "{o} 자동 산출", "{o} 계산 자동화", "{o:을} 시스템에서 계산"),
                "{o:을} 매일 마감 후 시스템이 자동으로 {계산해야 합니다|계산해 주었으면 합니다|산출해야 합니다}.",
                "지금은 {legacy}로 {o:을} 직접 계산하고 있어 {실수가 잦습니다|틀리는 일이 많습니다}.",
                "계산 기준은 {cond}마다 다르게 {적용되어야 합니다|적용해 주세요}.",
                "계산된 {o:은} 원장 금액과 맞는지 {대사할|맞춰 볼} 수 있어야 합니다.",
                "{계산식이|계산 기준이} 바뀌면 적용일부터 새 {계산식이|기준이} 쓰여야 합니다."),
        action(names("{o} 변동 알림", "{o} 변경 시 문자 통보", "{o} 알림 발송", "{o:이} 바뀌면 안내"),
                "{o:이} 바뀌면 고객에게 {문자로|알림톡으로} {알려야 합니다|알려 주세요}.",
                "알림은 {who}에게도 함께 {보내 주세요|가야 합니다}.",
                "알림 문구는 {who:이} 화면에서 {고칠|바꿀} 수 있어야 합니다.",
                "같은 내용의 알림이 하루에 여러 번 {가지 않도록 해 주세요|나가면 안 됩니다}.",
                "{발송 결과와 실패 건을|보낸 결과와 못 보낸 건을} 다음 날 확인할 수 있어야 합니다."),
        action(names("{o} 변경 승인 절차", "{o} 수정 결재", "{o} 승인 후 반영", "{o} 결재 기능"),
                "{o:을} {바꿀|고칠} 때는 책임자 {승인을|결재를} 받은 뒤 반영되어야 합니다.",
                "승인 요청은 {who}에게 가고, 승인이나 반려를 화면에서 할 수 있어야 합니다.",
                "지금은 종이 결재 후 {legacy}에 다시 {입력하고|적고} 있습니다.",
                "반려되면 요청한 사람이 {사유를|반려 이유를} 볼 수 있어야 합니다.",
                "승인 전에는 {o:이} {바뀌지 않아야 합니다|반영되면 안 됩니다}."),
        action(names("{o} 변경 이력 관리", "{o} 수정 이력 조회", "{o} 이력 보관", "{o} 변경 내역 기록"),
                "{o:을} 누가 언제 {바꿨는지|고쳤는지} 이력으로 남아야 합니다.",
                "{변경 전 값과 변경 후 값을|바뀌기 전과 후를} 함께 볼 수 있어야 합니다.",
                "이력은 감사 대응을 위해 {5년|10년} 동안 보관해야 합니다.",
                "{cond}별로 변경 이력을 {조회할|볼} 수 {있었으면 합니다|있어야 합니다}.",
                "지금은 {legacy}에 이력이 없어 문의가 오면 {답하기 어렵습니다|확인할 길이 없습니다}."),
        action(names("{o} 월별 보고서 출력", "{o} 보고서 인쇄", "{o} 월간 보고서", "{o} 현황 보고서"),
                "{o:을} 월별로 모은 보고서를 {출력할|인쇄할} 수 있어야 합니다.",
                "보고서는 {cond}별 합계와 전월 대비 증감을 {보여 주어야 합니다|담아야 합니다}.",
                "매월 초 {who}에게 보고서가 자동으로 {만들어졌으면 합니다|만들어져야 합니다}.",
                "지금은 {legacy}로 보고서를 만드느라 {이틀이|며칠이} 걸립니다.",
                "보고서는 PDF와 엑셀로 모두 {받을|내려받을} 수 있어야 합니다."),
        action(names("{o} 입력 오류 검증", "{o} 입력값 점검", "{o} 오류 확인", "{o} 등록 시 검증"),
                "{o:을} 입력할 때 {잘못된|틀린} 값이면 저장되지 않아야 합니다.",
                "오류가 있으면 어느 칸이 왜 {틀렸는지|잘못됐는지} 바로 알려 주세요.",
                "{cond}에 맞지 않는 값은 {경고를 보여 주어야 합니다|경고가 떠야 합니다}.",
                "지금은 입력 실수가 마감 때에야 {발견됩니다|드러납니다}.",
                "검증 규칙은 {who:이} {관리할|바꿀} 수 있어야 합니다."),
        action(names("{o} 조회 권한 제한", "{o} 접근 권한 관리", "{o} 권한별 열람 제한", "{o} 열람 권한 설정"),
                "{o:은} 권한이 있는 {직원만|사람만} 볼 수 있어야 합니다.",
                "권한은 {cond} 단위로 줄 수 {있었으면 합니다|있어야 합니다}.",
                "권한 없는 사람이 {열람을 시도하면|보려고 하면} 기록이 남아야 합니다.",
                "{who:이} 권한을 주고 {회수할|거둘} 수 있어야 합니다.",
                "지금은 {legacy}에서 누구나 {o:을} 볼 수 있어 {위험합니다|문제가 됩니다}."),
        action(names("{o} 마감 후 정정", "{o} 사후 수정", "{o} 정정 처리", "{o} 오류 정정"),
                "마감이 끝난 뒤에도 {o:을} {정정할|고칠} 수 있어야 합니다.",
                "정정하면 관련된 원장 금액도 함께 다시 {계산되어야 합니다|맞춰져야 합니다}.",
                "정정 사유를 반드시 {적게 해 주세요|남기게 해야 합니다}.",
                "지금은 정정할 때마다 {legacy}에서 여러 화면을 {고쳐야|손봐야} 합니다.",
                "정정 내역은 {who:이} 다음 날 확인할 수 있어야 합니다."),
        action(names("{o} 전일 대비 비교", "{o} 기간별 비교", "{o} 증감 비교", "{o} 비교 조회"),
                "{o:을} {전일과|어제와} 비교해 증감을 {보여 주었으면 합니다|보여 주어야 합니다}.",
                "두 기간을 골라 {o:을} 나란히 비교할 수 있어야 합니다.",
                "차이가 큰 건은 {색으로|굵게} 눈에 띄게 표시해 주세요.",
                "{cond}별로 비교 결과를 모아 볼 수 있어야 합니다.",
                "지금은 {legacy}로 두 번 조회해서 손으로 {비교하고|맞춰 보고} 있습니다."),
        action(names("{o} 예약 처리", "{o} 지정일 처리", "{o} 예약 등록", "{o:을} 정해진 날 처리"),
                "{o:을} 미리 등록해 두면 정해진 날에 {처리되어야 합니다|처리되면 좋겠습니다}.",
                "예약한 건은 처리일 전까지 {취소할|거둘} 수 있어야 합니다.",
                "처리일이 휴일이면 다음 영업일에 {처리해 주세요|처리되어야 합니다}.",
                "예약 현황을 {cond}별로 볼 수 {있었으면 합니다|있어야 합니다}.",
                "지금은 {who:이} 날짜를 기억했다가 직접 {처리하고|챙기고} 있습니다."),
        action(names("{o} 외부 기관 연계", "{o} 대외 전송", "{o} 기관 송신", "{o} 연계 파일 전송"),
                "{o:을} 외부 기관에 매일 파일로 {보내야 합니다|전송해야 합니다}.",
                "전송이 실패하면 {who}에게 바로 {알려 주세요|알림이 가야 합니다}.",
                "보낸 파일과 받은 결과를 화면에서 확인할 수 있어야 합니다.",
                "지금은 {legacy}에서 파일을 만들어 직접 {올리고|보내고} 있습니다.",
                "전송 형식이 바뀌어도 프로그램 수정 없이 {맞출|대응할} 수 있으면 좋겠습니다."),
    };

    private static final String[] COND = {"기준일", "영업점", "고객 유형", "상품", "계좌 유형", "담당자", "기간"};
    private static final String[] WHO = {"영업점 직원", "본사 담당자", "콜센터 상담원", "운영 부서", "리스크 관리팀"};
    private static final String[] LEGACY = {"기존 원장", "단말 화면", "엑셀 수작업", "별도 프로그램"};
    private static final String[] ANY = {
        "월말에는 처리 건수가 많아 빨리 동작해야 합니다.", "기존 원장과 같은 기준으로 처리해야 합니다.", "영업점 문의가 많아 급하게 필요합니다.",
        "관련 규정은 첨부한 문서를 참고해 주세요.", "고객 불만이 계속 들어오고 있습니다.", "다음 달 감사 전에 반영되면 좋겠습니다.",
    };

    public static final int TOPICS = OBJECTS.length * ACTIONS.length;

    /** {@code {a|b|c}}: one of the words, as two writers say the same thing. */
    private static final Pattern CHOICE = Pattern.compile("\\{([^{}]*\\|[^{}]*)\\}");

    private final Random rnd;

    public RequirementCorpus(long seed) {
        rnd = new Random(seed);
    }

    /**
     * {@code duplicated} topics with two or three requirements each (every third with three) and a query each,
     * {@code novel} topics with a query only, and one requirement for every other topic. A third of the requirements are
     * BA 요구사항.
     */
    public Corpus corpus(int duplicated, int novel) {
        List<Integer> topics = new ArrayList<>();
        for (int t = 0; t < TOPICS; t++) topics.add(t);
        Collections.shuffle(topics, rnd);
        List<Req> existing = new ArrayList<>();
        List<Req> queries = new ArrayList<>();
        List<Req> fresh = new ArrayList<>();
        for (int k = 0; k < topics.size(); k++) {
            int t = topics.get(k);
            if (k < duplicated) {
                for (int c = 0; c < (k % 3 == 0 ? 3 : 2); c++) existing.add(write(t));
                queries.add(write(t, ItemType.BIZ_REQ));
            } else if (k < duplicated + novel) {
                fresh.add(write(t, ItemType.BIZ_REQ));
            } else {
                existing.add(write(t));
            }
        }
        Collections.shuffle(existing, rnd);
        return new Corpus(existing, queries, fresh);
    }

    /** {@code n} requirements over every topic in turn, each written anew. */
    public List<Req> requirements(int n) {
        List<Req> out = new ArrayList<>();
        for (int k = 0; k < n; k++) out.add(write(k % TOPICS));
        return out;
    }

    private Req write(int topic) {
        return write(topic, rnd.nextInt(3) == 0 ? ItemType.BA_REQ : ItemType.BIZ_REQ);
    }

    /** One requirement of the topic, written anew. */
    public Req write(int topic, ItemType type) {
        String object = OBJECTS[topic / ACTIONS.length];
        Action a = ACTIONS[topic % ACTIONS.length];
        String name = fill(a.names()[rnd.nextInt(a.names().length)], object);
        List<String> pool = new ArrayList<>(List.of(a.sentences()));
        Collections.shuffle(pool, rnd);
        List<String> said = new ArrayList<>();
        int n = 2 + rnd.nextInt(3);
        for (int i = 0; i < n; i++) said.add(fill(pool.get(i), object));
        if (rnd.nextInt(2) == 0) said.add(rnd.nextInt(said.size() + 1), ANY[rnd.nextInt(ANY.length)]);
        return new Req(topic, type, name, String.join(" ", said));
    }

    private String fill(String template, String object) {
        String s = template;
        s = slot(s, "o", object);
        s = slot(s, "cond", COND[rnd.nextInt(COND.length)]);
        s = slot(s, "who", WHO[rnd.nextInt(WHO.length)]);
        s = slot(s, "legacy", LEGACY[rnd.nextInt(LEGACY.length)]);
        Matcher m = CHOICE.matcher(s);
        StringBuilder out = new StringBuilder();
        while (m.find()) {
            String[] words = m.group(1).split("\\|");
            m.appendReplacement(out, Matcher.quoteReplacement(words[rnd.nextInt(words.length)]));
        }
        return m.appendTail(out).toString();
    }

    /** {@code {key}}, or {@code {key:을}} (을/를), {@code {key:이}} (이/가), {@code {key:은}} (은/는) after the word. */
    private static String slot(String s, String key, String word) {
        boolean last = hasFinalConsonant(word);
        return s.replace("{" + key + ":을}", word + (last ? "을" : "를"))
                .replace("{" + key + ":이}", word + (last ? "이" : "가"))
                .replace("{" + key + ":은}", word + (last ? "은" : "는"))
                .replace("{" + key + "}", word);
    }

    private static boolean hasFinalConsonant(String word) {
        char c = word.charAt(word.length() - 1);
        return c >= '가' && c <= '힣' && (c - '가') % 28 != 0;
    }
}

package req.support;

import java.util.ArrayList;
import java.util.Collections;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Random;
import java.util.Set;
import org.springframework.jdbc.core.simple.JdbcClient;
import req.auth.UserPrincipal;
import req.item.Batch;
import req.item.BatchResult;
import req.item.ItemService;
import req.item.NewItem;
import req.meta.ItemType;
import req.meta.LinkType;
import req.project.ProjectService;

/**
 * A synthetic project for 연결 추천 whose true links are known. A feature is a 대상 and a 기능 of {@link RequirementCorpus}
 * (계좌 잔고, 엑셀 다운로드) in one 업무: a 현업 요구사항, one or two BA 요구사항 that refine it, one or two 화면 and one to
 * three 프로그램 named the way designers name them (now and then without the 대상's spaces), and the 대상's two 테이블
 * (its own and its 이력), which every feature on that 대상 shares. Truly linked: the 현업 to its BA 요구사항; each BA
 * 요구사항 to the feature's 화면, 프로그램 and 테이블; each 화면 to the feature's 프로그램; each 프로그램 to the 대상's 테이블,
 * now and then to the 이력 one or another 대상's, and often to a hub 테이블 (공통 코드 and the like) that many use. A 대상
 * belongs to one 업무; one feature in five is in another 업무 than its 대상's, so its 테이블 are another 업무's.
 *
 * <p>Each query is an item a BA opens 연결 추가 on, for one pair of types: its true links of that pair are not made yet,
 * and every other true link is made with probability {@code made}. The same seed gives the same project.
 */
public final class LinkCorpus {

    /** One item; {@code biz} is the index of its 업무. */
    public record Node(String key, ItemType type, int biz, String name, Map<String, Object> fields) {}

    /** One true link; {@code made}: already in the project. */
    public record Edge(LinkType type, String from, String to, boolean made) {}

    /** 연결 추가 on {@code subject} for a {@code type} link to an {@code other} item; {@code truth}: the right ends, none made. */
    public record Query(String pair, String subject, LinkType type, boolean out, ItemType other, Set<String> truth) {}

    public record Corpus(int bizCount, List<Node> nodes, List<Edge> edges, List<Query> queries) {}

    /** How designers name a 기능's 화면 and 프로그램, in RequirementCorpus's 기능 order; {@code o} is the 대상. */
    private record Forms(String[] screens, String[] programs) {}

    private static final Forms[] FORMS = {
        new Forms(new String[] {"{o} 조회", "{o} 상세 조회"}, new String[] {"{o} 조회 처리", "{o} 목록 조회 서비스"}),
        new Forms(new String[] {"{o} 엑셀 다운로드", "{o} 다운로드 팝업"}, new String[] {"{o} 엑셀 생성", "{o} 파일 작성 모듈"}),
        new Forms(new String[] {"{o} 일괄 등록", "{o} 업로드"}, new String[] {"{o} 업로드 검증", "{o} 일괄 등록 처리", "{o} 등록 결과 저장"}),
        new Forms(new String[] {"{o} 계산 결과 조회", "{o} 산출 내역"}, new String[] {"{o} 산출 배치", "{o} 계산 모듈", "{o} 대사 처리"}),
        new Forms(new String[] {"{o} 알림 설정", "{o} 알림 내역 조회"}, new String[] {"{o} 변동 감지 배치", "{o} 알림 발송"}),
        new Forms(new String[] {"{o} 변경 승인", "{o} 결재 요청"}, new String[] {"{o} 승인 처리", "{o} 결재 반영"}),
        new Forms(new String[] {"{o} 변경 이력 조회", "{o} 이력 상세"}, new String[] {"{o} 이력 저장", "{o} 이력 조회 서비스"}),
        new Forms(new String[] {"{o} 월별 보고서", "{o} 보고서 출력"}, new String[] {"{o} 보고서 생성 배치", "{o} 월 집계"}),
        new Forms(new String[] {"{o} 입력", "{o} 등록 수정"}, new String[] {"{o} 입력값 검증", "{o} 저장 처리"}),
        new Forms(new String[] {"{o} 권한 설정", "{o} 열람 권한 관리"}, new String[] {"{o} 권한 점검", "{o} 열람 기록 저장"}),
        new Forms(new String[] {"{o} 정정", "{o} 정정 요청"}, new String[] {"{o} 정정 처리", "{o} 재계산", "{o} 정정 내역 저장"}),
        new Forms(new String[] {"{o} 비교 조회", "{o} 증감 현황"}, new String[] {"{o} 증감 계산", "{o} 비교 집계"}),
        new Forms(new String[] {"{o} 예약 등록", "{o} 예약 현황"}, new String[] {"{o} 예약 실행 배치", "{o} 예약 취소 처리"}),
        new Forms(new String[] {"{o} 전송 내역 조회", "{o} 연계 결과"}, new String[] {"{o} 송신 파일 생성", "{o} 수신 결과 반영", "{o} 전송 배치"}),
    };

    private static final String[] HUBS = {"공통 코드", "사용자 정보", "감사 로그", "영업일 달력"};
    private static final String[] COND = {"기준일", "영업점", "고객 유형", "상품", "계좌 유형", "담당자", "기간"};

    private final Random rnd;
    private final RequirementCorpus writer;

    public LinkCorpus(long seed) {
        rnd = new Random(seed);
        writer = new RequirementCorpus(seed);
    }

    private record Feature(String bizReq, List<String> bas, List<String> screens, List<String> programs) {}

    /** {@code features} features over {@code bizCount} 업무, then up to {@code perPair} queries for each pair of types. */
    public Corpus corpus(int features, int bizCount, int perPair, double made) {
        int actions = FORMS.length;
        List<Node> nodes = new ArrayList<>();
        Map<String, Node> byKey = new LinkedHashMap<>();
        Map<String, Edge> edges = new LinkedHashMap<>();
        for (int h = 0; h < HUBS.length; h++) add(nodes, byKey, new Node("hub" + h, ItemType.TABLE, h % bizCount, HUBS[h],
                Map.of("description", HUBS[h] + "을(를) 여러 업무가 함께 쓴다.")));

        List<Integer> topics = new ArrayList<>();
        for (int t = 0; t < RequirementCorpus.TOPICS; t++) topics.add(t);
        Collections.shuffle(topics, rnd);
        List<Feature> fs = new ArrayList<>();
        Map<Integer, String[]> tablesOf = new LinkedHashMap<>();
        for (int k = 0; k < features; k++) {
            int topic = topics.get(k);
            int o = topic / actions;
            int a = topic % actions;
            String object = RequirementCorpus.OBJECTS[o];
            int owner = o % bizCount;
            int biz = rnd.nextDouble() < 0.2 ? (owner + 1 + rnd.nextInt(bizCount - 1)) % bizCount : owner;
            String[] tables = tablesOf.computeIfAbsent(o, x -> {
                String base = "t" + x;
                add(nodes, byKey, new Node(base, ItemType.TABLE, owner, styled(object), Map.of("description", object + "의 기본 정보를 보관한다.")));
                add(nodes, byKey, new Node(base + "h", ItemType.TABLE, owner, styled(object) + " 이력",
                        Map.of("description", object + "의 변경 전후 값을 보관한다.")));
                return new String[] {base, base + "h"};
            });
            String f = "f" + k;
            var req = writer.write(topic, ItemType.BIZ_REQ);
            add(nodes, byKey, new Node(f + "h", ItemType.BIZ_REQ, biz, req.name(), Map.of("content", req.body())));
            List<String> bas = new ArrayList<>();
            for (int b = 0; b < 1 + (rnd.nextDouble() < 0.4 ? 1 : 0); b++) {
                var ba = writer.write(topic, ItemType.BA_REQ);
                add(nodes, byKey, new Node(f + "b" + b, ItemType.BA_REQ, biz, ba.name(), Map.of("content", ba.body())));
                bas.add(f + "b" + b);
            }
            List<String> screens = new ArrayList<>();
            List<String> sForms = shuffled(FORMS[a].screens());
            for (int s = 0; s < 1 + (rnd.nextDouble() < 0.3 ? 1 : 0); s++) {
                String name = sForms.get(s).replace("{o}", styled(object));
                add(nodes, byKey, new Node(f + "s" + s, ItemType.SCREEN, biz, name, Map.of("screen_type", "조회",
                        "content", object + "을(를) " + COND[rnd.nextInt(COND.length)] + "별로 다루는 화면이다.")));
                screens.add(f + "s" + s);
            }
            List<String> programs = new ArrayList<>();
            List<String> pForms = shuffled(FORMS[a].programs());
            int np = 1 + rnd.nextInt(pForms.size());
            for (int g = 0; g < np; g++) {
                String name = pForms.get(g).replace("{o}", styled(object));
                add(nodes, byKey, new Node(f + "p" + g, ItemType.PROGRAM, biz, name, Map.of("program_type", g == 0 ? "온라인" : "배치",
                        "description", name + " 요청을 받아 " + object + "을(를) 처리한다.")));
                programs.add(f + "p" + g);
            }
            Set<String> used = new LinkedHashSet<>();
            for (String p : programs) {
                edge(edges, LinkType.USES, p, tables[0]);
                used.add(tables[0]);
                if (rnd.nextDouble() < 0.5) {
                    edge(edges, LinkType.USES, p, tables[1]);
                    used.add(tables[1]);
                }
                if (rnd.nextDouble() < 0.1 && tablesOf.size() > 1) {
                    String[] another = new ArrayList<>(tablesOf.values()).get(rnd.nextInt(tablesOf.size()));
                    edge(edges, LinkType.USES, p, another[0]);
                    used.add(another[0]);
                }
                for (int h = 0; h < HUBS.length; h++) if (rnd.nextDouble() < 0.3) edge(edges, LinkType.USES, p, "hub" + h);
            }
            for (String s : screens) for (String p : programs) edge(edges, LinkType.USES, s, p);
            for (String b : bas) {
                edge(edges, LinkType.REFINES, f + "h", b);
                for (String s : screens) edge(edges, LinkType.REQ_ITEM, b, s);
                for (String p : programs) edge(edges, LinkType.REQ_ITEM, b, p);
                for (String t : used) edge(edges, LinkType.REQ_ITEM, b, t);
            }
            fs.add(new Feature(f + "h", bas, screens, programs));
        }

        List<Query> queries = new ArrayList<>();
        Set<String> withheld = new LinkedHashSet<>();
        pair(queries, withheld, edges, byKey, perPair, "현업 → BA", fs.stream().map(Feature::bizReq).toList(), LinkType.REFINES, true, ItemType.BA_REQ);
        pair(queries, withheld, edges, byKey, perPair, "BA → 현업", fs.stream().flatMap(x -> x.bas().stream()).toList(), LinkType.REFINES, false,
                ItemType.BIZ_REQ);
        pair(queries, withheld, edges, byKey, perPair, "BA → 화면", fs.stream().flatMap(x -> x.bas().stream()).toList(), LinkType.REQ_ITEM, true,
                ItemType.SCREEN);
        pair(queries, withheld, edges, byKey, perPair, "BA → 프로그램", fs.stream().flatMap(x -> x.bas().stream()).toList(), LinkType.REQ_ITEM, true,
                ItemType.PROGRAM);
        pair(queries, withheld, edges, byKey, perPair, "BA → 테이블", fs.stream().flatMap(x -> x.bas().stream()).toList(), LinkType.REQ_ITEM, true,
                ItemType.TABLE);
        pair(queries, withheld, edges, byKey, perPair, "화면 → 프로그램", fs.stream().flatMap(x -> x.screens().stream()).toList(), LinkType.USES, true,
                ItemType.PROGRAM);
        pair(queries, withheld, edges, byKey, perPair, "프로그램 → 테이블", fs.stream().flatMap(x -> x.programs().stream()).toList(), LinkType.USES, true,
                ItemType.TABLE);
        pair(queries, withheld, edges, byKey, perPair, "화면 → BA", fs.stream().flatMap(x -> x.screens().stream()).toList(), LinkType.REQ_ITEM, false,
                ItemType.BA_REQ);

        List<Edge> out = new ArrayList<>();
        for (Edge e : edges.values()) {
            boolean keep = rnd.nextDouble() < made && !withheld.contains(key(e.type(), e.from(), e.to()));
            out.add(new Edge(e.type(), e.from(), e.to(), keep));
        }
        return new Corpus(bizCount, nodes, out, queries);
    }

    /**
     * Writes the corpus into project {@code p}: its 업무 ({@code bizPrefix} and a number), the items through the batch path
     * (so their search text is the server's), and the made links straight into the table. The item ids by key.
     */
    public static Map<String, Long> write(Corpus c, ItemService items, ProjectService projects, JdbcClient jdbc, UserPrincipal admin, long p,
            String bizPrefix) {
        List<Long> biz = new ArrayList<>();
        for (int b = 0; b < c.bizCount(); b++) biz.add(projects.createBiz(p, bizPrefix + b, "추천 업무 " + b).id());
        Map<String, Long> ids = new LinkedHashMap<>();
        for (int from = 0; from < c.nodes().size(); from += 200) {
            List<Node> part = c.nodes().subList(from, Math.min(from + 200, c.nodes().size()));
            List<NewItem> creates = new ArrayList<>();
            for (Node n : part) {
                Map<String, Object> values = new LinkedHashMap<>();
                values.put("name", n.name());
                values.put("biz", biz.get(n.biz()));
                n.fields().forEach((k, v) -> values.put("fields." + k, v));
                creates.add(new NewItem(n.type(), null, null, values));
            }
            BatchResult r = items.apply(admin, p, new Batch(creates, List.of(), List.of(), List.of(), List.of()));
            if (!r.rejected().isEmpty()) throw new IllegalStateException("refused: " + r.rejected());
            for (int i = 0; i < part.size(); i++) ids.put(part.get(i).key(), r.createdIds().get(i));
        }
        List<Edge> made = c.edges().stream().filter(Edge::made).toList();
        jdbc.sql("insert into link (project_id, link_type, from_id, to_id, created_by) select ?, t.type, t.f, t.t, ? "
                        + "from unnest(?::text[], ?::bigint[], ?::bigint[]) as t(type, f, t)")
                .param(p).param(admin.id()).param(made.stream().map(e -> e.type().name()).toArray(String[]::new))
                .param(made.stream().map(e -> ids.get(e.from())).toArray(Long[]::new)).param(made.stream().map(e -> ids.get(e.to())).toArray(Long[]::new))
                .update();
        return ids;
    }

    /** Up to {@code n} subjects at random, each with its true ends of the pair, which are then not made. */
    private void pair(List<Query> queries, Set<String> withheld, Map<String, Edge> edges, Map<String, Node> byKey, int n, String pair,
            List<String> subjects, LinkType type, boolean out, ItemType other) {
        List<String> pool = new ArrayList<>(subjects);
        Collections.shuffle(pool, rnd);
        for (String s : pool.subList(0, Math.min(n, pool.size()))) {
            Set<String> truth = new LinkedHashSet<>();
            for (Edge e : edges.values()) {
                if (e.type() != type || byKey.get(out ? e.to() : e.from()).type() != other) continue;
                if (out && e.from().equals(s)) truth.add(e.to());
                if (!out && e.to().equals(s)) truth.add(e.from());
            }
            if (truth.isEmpty()) continue;
            for (String t : truth) withheld.add(out ? key(type, s, t) : key(type, t, s));
            queries.add(new Query(pair, s, type, out, other, truth));
        }
    }

    /** The 대상 as one designer writes it: now and then without its spaces. */
    private String styled(String object) {
        return rnd.nextDouble() < 0.3 ? object.replace(" ", "") : object;
    }

    private List<String> shuffled(String[] forms) {
        List<String> l = new ArrayList<>(List.of(forms));
        Collections.shuffle(l, rnd);
        return l;
    }

    private static void add(List<Node> nodes, Map<String, Node> byKey, Node n) {
        nodes.add(n);
        byKey.put(n.key(), n);
    }

    private static void edge(Map<String, Edge> edges, LinkType type, String from, String to) {
        edges.putIfAbsent(key(type, from, to), new Edge(type, from, to, true));
    }

    private static String key(LinkType type, String from, String to) {
        return type + ":" + from + ":" + to;
    }
}

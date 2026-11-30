package req.loadtest;

import java.util.ArrayList;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Random;
import java.util.Set;

/**
 * U1's 50,050-item project as the day-one setup creates it over the API: a port of the server tests' {@code ProjectSeed}
 * that draws from the same {@code Random(42)} in the same order, so the items, their empty required fields, 신규 and the
 * links come out the same. Items are named by type and index here; the setup learns their ids as it creates them. A
 * SELECT field gets one of its options, where {@code ProjectSeed} wrote straight to the table.
 */
final class SeedPlan {

    /** An item by type and its index among the items of that type, in creation order. */
    record Ref(String type, int index) {}

    /** {@code system} is an index into the project's three 현행 시스템, -1 for none; {@code biz} an index into its 10 업무. */
    record Node(Ref ref, Ref parent, String code, String name, int biz, int system, boolean isNew, Map<String, Object> fields) {}

    record Link(String type, Ref from, Ref to) {}

    /** A top-level type of U1's seed in its creation order, and its required fields (DefaultTemplates). */
    record Top(String type, String label, String prefix, int count, boolean deliverable, List<String> required) {}

    static final List<Top> TOP = List.of(
            new Top("GOAL", "원장 목표", "GOAL-", 50, false, List.of()),
            new Top("BIZ_REQ", "현업 요구사항", "REQ-H-", 1_000, false, List.of("content")),
            new Top("BA_REQ", "BA 요구사항", "REQ-B-", 1_000, false, List.of("content")),
            new Top("ENTITY", "엔터티", "ENT-", 1_000, true, List.of("description")),
            new Top("SCREEN", "화면", "SCR-", 4_000, true, List.of("screen_type", "content")),
            new Top("PROGRAM", "프로그램", "PGM-", 8_000, true, List.of("program_type", "description")),
            new Top("INTERFACE", "인터페이스", "IF-", 500, true, List.of("sender", "receiver", "method")),
            new Top("TABLE", "테이블", "TBL-", 1_500, true, List.of()),
            new Top("UNIT_TEST", "단위테스트 케이스", "UT-", 4_000, true, List.of("scenario", "expected")));

    /** A child type, its parent, how many each parent has by the parent's index, and its required fields. */
    record ChildKind(String type, String label, String parent, int perEven, int perOdd, List<String> required) {
        int per(int parentIndex) {
            return parentIndex % 2 == 0 ? perEven : perOdd;
        }
    }

    static final List<ChildKind> CHILDREN = List.of(
            new ChildKind("SCREEN_IO", "화면 IO 항목", "SCREEN", 3, 3, List.of("io")),
            new ChildKind("PROGRAM_IO", "모듈 IO 항목", "PROGRAM", 1, 1, List.of("io")),
            new ChildKind("TABLE_COLUMN", "컬럼", "TABLE", 5, 5, List.of("data_type")),
            new ChildKind("ENTITY_ATTR", "속성", "ENTITY", 1, 2, List.of()));

    /** The SELECT fields among the required ones, with the option the setup writes. */
    private static final Map<String, String> OPTION = Map.of("screen_type", "조회", "program_type", "온라인", "method", "실시간", "io", "입력");
    static final int[] HUB_USERS = {6_000, 4_000, 3_000, 2_500, 2_000};
    private static final int COMMON_PROGRAMS = 200;

    final List<Node> top = new ArrayList<>();
    final List<Node> children = new ArrayList<>();
    final List<Link> links = new ArrayList<>();
    private final Map<String, Integer> counts = new LinkedHashMap<>();
    private final Random rnd = new Random(42);

    static SeedPlan build() {
        SeedPlan p = new SeedPlan();
        p.items();
        p.links();
        return p;
    }

    int count(String type) {
        return counts.getOrDefault(type, 0);
    }

    private void items() {
        for (Top t : TOP) {
            for (int i = 0; i < t.count(); i++) {
                int system = t.deliverable() || t.type().equals("BA_REQ") ? system() : -1;
                boolean isNew = t.deliverable() && rnd.nextDouble() < 0.2;
                top.add(new Node(new Ref(t.type(), i), null, t.prefix() + String.format("%05d", i), name(t.label(), i), i % 10, system, isNew,
                        fields(t.required(), i, t.type().endsWith("_REQ"))));
            }
            counts.put(t.type(), t.count());
        }
        int row = 0;
        for (ChildKind k : CHILDREN) {
            int n = 0;
            for (Node parent : top) {
                if (!parent.ref().type().equals(k.parent())) continue;
                for (int c = 0; c < k.per(parent.ref().index()); c++) {
                    boolean isNew = parent.isNew() || rnd.nextDouble() < 0.1;
                    children.add(new Node(new Ref(k.type(), n++), parent.ref(), "C" + c, name(k.label(), row), parent.biz(), -1, isNew,
                            fields(k.required(), row, false)));
                    row++;
                }
            }
            counts.put(k.type(), n);
        }
    }

    private int system() {
        return rnd.nextDouble() < 0.8 ? rnd.nextInt(3) : -1;
    }

    private static String name(String label, int i) {
        return label + " " + (i % 7 == 0 ? "증거금 일일 정산 내역 조회 " : "계좌별 거래 ") + i;
    }

    /**
     * The required fields filled, the last one left empty for 30% of the items whose type has any; never for a
     * requirement ({@code whole}), which the load test submits or sends for 확인요청 and the server refuses with one empty. The
     * draw is made either way, so the rest of the plan is the same as before.
     */
    private Map<String, Object> fields(List<String> required, int i, boolean whole) {
        Map<String, Object> f = new LinkedHashMap<>();
        boolean gap = !required.isEmpty() && rnd.nextDouble() < 0.3 && !whole;
        for (int k = 0; k < required.size(); k++) {
            if (gap && k == required.size() - 1) continue;
            String key = required.get(k);
            f.put(key, OPTION.getOrDefault(key, "업무 규칙에 따라 계좌별 잔고와 증거금을 계산하고 결과를 저장한다. " + i));
        }
        return f;
    }

    private Ref pick(String type) {
        return new Ref(type, rnd.nextInt(count(type)));
    }

    private static Ref ref(String type, int i) {
        return new Ref(type, i);
    }

    /** About 146,000 links, drawn exactly as {@code ProjectSeed.links}. */
    private void links() {
        Set<Link> seen = new HashSet<>();
        int goals = count("GOAL");
        for (int k = 0; k < 900; k++) add(seen, "GOAL_REQ", ref("GOAL", k % goals), ref("BIZ_REQ", k));
        for (int k = 0; k < 900; k++) add(seen, "REFINES", ref("BIZ_REQ", k), ref("BA_REQ", k));
        for (int k = 0; k < 50; k++) add(seen, "REFINES", ref("BIZ_REQ", k), ref("BA_REQ", 900 + k));
        for (int k = 0; k < count("BA_REQ"); k++) {
            if (k % 33 == 0) continue;
            Ref ba = ref("BA_REQ", k);
            for (int j = 0; j < 2; j++) add(seen, "REQ_ITEM", ba, pick("SCREEN"));
            for (int j = 0; j < 4; j++) add(seen, "REQ_ITEM", ba, pick("PROGRAM"));
            add(seen, "REQ_ITEM", ba, pick("TABLE"));
            add(seen, "REQ_ITEM", ba, pick("TABLE_COLUMN"));
            if (rnd.nextDouble() < 0.5) add(seen, "REQ_ITEM", ba, pick("INTERFACE"));
            if (rnd.nextDouble() < 0.3) add(seen, "REQ_ITEM", ba, pick("ENTITY"));
            if (rnd.nextDouble() < 0.3) add(seen, "REQ_ITEM", ba, pick("UNIT_TEST"));
        }
        int programs = count("PROGRAM"), tables = count("TABLE");
        for (int s = 0; s < count("SCREEN"); s++) for (int j = 0; j < 3; j++) add(seen, "USES", ref("SCREEN", s), pick("PROGRAM"));
        for (int k = COMMON_PROGRAMS; k < programs; k++) {
            for (int j = 0; j < 2; j++) add(seen, "USES", ref("PROGRAM", k), ref("PROGRAM", rnd.nextInt(COMMON_PROGRAMS)));
            if (rnd.nextDouble() < 0.2) add(seen, "USES", ref("PROGRAM", k), pick("PROGRAM"));
        }
        for (int k = 0; k < programs; k++) {
            for (int j = 0; j < 10; j++) add(seen, "USES", ref("PROGRAM", k), ref("TABLE", HUB_USERS.length + rnd.nextInt(tables - HUB_USERS.length)));
        }
        for (int h = 0; h < HUB_USERS.length; h++) {
            for (int k = 0; k < HUB_USERS[h]; k++) add(seen, "USES", ref("PROGRAM", rnd.nextInt(programs)), ref("TABLE", h));
        }
        for (int k = 0; k < programs; k++) if (rnd.nextDouble() < 0.25) add(seen, "USES", ref("PROGRAM", k), pick("INTERFACE"));
        for (int u = 0; u < count("UNIT_TEST"); u++) {
            Ref ut = ref("UNIT_TEST", u);
            add(seen, "TESTS", rnd.nextDouble() < 0.7 ? pick("PROGRAM") : pick("SCREEN"), ut);
            if (rnd.nextDouble() < 0.5) add(seen, "TESTS", pick("PROGRAM"), ut);
        }
        for (int k = 0; k < count("ENTITY"); k++) add(seen, "MAPS", ref("ENTITY", k), ref("TABLE", k % tables));
        for (int k = 0; k < 3_000; k++) add(seen, "ERD_REL", pick("TABLE"), pick("TABLE"));
        for (int k = 0; k < 1_000; k++) add(seen, "ERD_REL", pick("ENTITY"), pick("ENTITY"));
    }

    private void add(Set<Link> seen, String type, Ref from, Ref to) {
        Link l = new Link(type, from, to);
        if (from.equals(to) || !seen.add(l)) return;
        links.add(l);
    }
}

package req.loadtest;

import java.io.IOException;
import java.io.UncheckedIOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Random;
import java.util.concurrent.ConcurrentHashMap;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.node.ArrayNode;
import tools.jackson.databind.node.ObjectNode;

/**
 * What R1 adds to U1's project before the documents are written (docs/perf/phase4.md, 출시 시험 (R1)), each over the API by
 * the people who would make it: 16,000 more 화면 (a 20,000-row list), 300 프로세스명세서, 업무 3's 200 엔터티 with their
 * 관계, 업무 4's 500 테이블 with 10 컬럼 each and their 관계, 40 IO 항목 on each of the 20 drawing 화면, and 업무 3's 논리
 * ERD laid out. A step whose items exist is skipped, so a setup that stopped can run again.
 */
final class DayAdditions {

    static final int SCREENS = 20_000;
    static final int SEED_SCREENS = 4_000;
    static final int PROCESSES = 300;
    /** 업무 3's 논리 ERD and 업무 4's 물리 ERD. */
    static final int ERD_BIZ = 3;
    static final int TABLE_BIZ = 4;
    static final int MORE_ENTITIES = 100;
    static final int MORE_TABLES = 350;
    static final int SEED_ENTITIES = 1_000;
    static final int SEED_TABLES = 1_500;
    /** The 화면 whose documents have content: index 0 to 299 (30 per 업무); 0 to 19 also have a 그림. */
    static final int CONTENT_SCREENS = 300;
    static final int DRAWINGS = 20;
    static final int IO_PER_DRAWING = 40;
    /** Hot documents, 4 per 업무: 화면 20 + b (2 seats), 화면 30 + b (3), 프로세스명세서 b (4) and 10 + b (5). */
    static final int[] HOT_SEATS = {2, 3, 4, 5};

    private final DayOne day;
    private final Client client;
    private final Client.Session admin;
    private final long project;
    private final long[] biz;

    long[] biz() {
        return biz;
    }

    private final Map<String, Client.Session> sessions = new ConcurrentHashMap<>();

    DayAdditions(DayOne day, Client client, Client.Session admin, long project, long[] biz) {
        this.day = day;
        this.client = client;
        this.admin = admin;
        this.project = project;
        this.biz = biz;
    }

    private String path(String rest) {
        return "/api/projects/" + project + rest;
    }

    private Client.Session as(DayOne.Person p) {
        return sessions.computeIfAbsent(p.login(), login -> {
            Client.Session s = client.session(login);
            s.post("/api/auth/login", Map.of("login", login, "password", DayOne.PASSWORD)).ok();
            return s;
        });
    }

    /** A developer of 업무 {@code b}: DEV b, 10 + b, ... (the developers of DayOne.creator). */
    static DayOne.Person dev(int b, int k) {
        return new DayOne.Person(DayOne.Role.DEV, b + 10 * (k % 15));
    }

    /** A BA of 업무 {@code b} among those who type in documents: BA 50 + b, 60 + b, ... 90 + b. */
    static DayOne.Person typingBa(int b, int k) {
        return new DayOne.Person(DayOne.Role.BA, 50 + b + 10 * (k % 5));
    }

    void run() {
        long t0 = System.nanoTime();
        Map<Integer, Long> screens = codes("SCREEN", "SCR-");
        if (screens.size() < SCREENS) {
            List<Draft> more = new ArrayList<>();
            for (int i = SEED_SCREENS; i < SCREENS; i++) {
                if (screens.containsKey(i)) continue;
                Map<String, Object> f = new LinkedHashMap<>();
                f.put("screen_type", "조회");
                if (i % 10 != DayOne.HIDES_SCREEN_CONTENT) f.put("content", "조회 조건을 넣고 조회하면 목록이 나온다. " + i);
                more.add(new Draft(DayOne.creator(new SeedPlan.Ref("SCREEN", i)), "SCREEN", null, "SCR-" + String.format("%05d", i),
                        "화면 계좌별 거래 " + i, i % 10, true, f));
            }
            create(more);
            DayOne.log("setup R1: %,d more 화면 in %,d ms", more.size(), ms(t0));
        }
        if (codes("PROCESS", "PRC-").size() < PROCESSES) {
            List<Draft> more = new ArrayList<>();
            for (int i = 0; i < PROCESSES; i++) {
                more.add(new Draft(typingBa(i % 10, i / 10), "PROCESS", null, "PRC-" + String.format("%05d", i), "프로세스명세서 증거금 처리 " + i,
                        i % 10, true, Map.of()));
            }
            create(more);
            DayOne.log("setup R1: %d 프로세스명세서", more.size());
        }
        Random rnd = new Random(43);
        Map<Integer, Long> entities = codes("ENTITY", "ENT-");
        if (!entities.containsKey(SEED_ENTITIES + MORE_ENTITIES - 1)) {
            List<Draft> more = new ArrayList<>();
            for (int k = 0; k < MORE_ENTITIES; k++) {
                more.add(new Draft(dev(ERD_BIZ, k), "ENTITY", null, "ENT-" + String.format("%05d", SEED_ENTITIES + k), "엔터티 증거금 " + (SEED_ENTITIES + k),
                        ERD_BIZ, true, Map.of("description", "증거금 계산에 쓰는 엔터티 " + k)));
            }
            List<Long> made = create(more);
            List<Draft> attrs = new ArrayList<>();
            for (int k = 0; k < made.size(); k++) {
                for (int a = 0; a < 1 + k % 2; a++) attrs.add(new Draft(dev(ERD_BIZ, k), "ENTITY_ATTR", made.get(k), "C" + a, "속성 " + k + "-" + a, ERD_BIZ, true, Map.of()));
            }
            create(attrs);
            entities = codes("ENTITY", "ENT-");
            List<Long> view = new ArrayList<>();
            entities.forEach((i, id) -> {
                if (i % 10 == ERD_BIZ || i >= SEED_ENTITIES) view.add(id);
            });
            java.util.Collections.sort(view);
            List<long[]> rels = new ArrayList<>();
            java.util.Set<String> seen = new java.util.HashSet<>();
            while (rels.size() < 250) {
                long a = view.get(rnd.nextInt(view.size())), b = view.get(rnd.nextInt(view.size()));
                if (a != b && seen.add(Math.min(a, b) + ":" + Math.max(a, b))) rels.add(new long[] {a, b});
            }
            links(rels);
            DayOne.log("setup R1: 업무 %d has %d 엔터티, %d 관계 added", ERD_BIZ, view.size(), rels.size());
        }
        Map<Integer, Long> tables = codes("TABLE", "TBL-");
        if (!tables.containsKey(SEED_TABLES + MORE_TABLES - 1)) {
            List<Draft> more = new ArrayList<>();
            for (int k = 0; k < MORE_TABLES; k++) {
                more.add(new Draft(dev(TABLE_BIZ, k), "TABLE", null, "TBL-" + String.format("%05d", SEED_TABLES + k), "테이블 증거금_" + (SEED_TABLES + k),
                        TABLE_BIZ, false, Map.of())); // 현행, so Phase 2's editors of 신규 테이블 keep their shares
            }
            List<Long> made = create(more);
            List<Draft> cols = new ArrayList<>();
            for (int k = 0; k < made.size(); k++) {
                for (int c = 0; c < 10; c++) {
                    Map<String, Object> f = new LinkedHashMap<>();
                    f.put("data_type", c == 0 ? "NUMBER(18)" : "VARCHAR2(" + (10 * (c + 1)) + ")");
                    cols.add(new Draft(dev(TABLE_BIZ, k), "TABLE_COLUMN", made.get(k), "C" + c, (c == 0 ? "ID_" : "COL_") + c, TABLE_BIZ, true, f));
                }
            }
            create(cols);
            tables = codes("TABLE", "TBL-");
            List<Long> view = new ArrayList<>();
            tables.forEach((i, id) -> {
                if (i % 10 == TABLE_BIZ && i < SEED_TABLES || i >= SEED_TABLES) view.add(id);
            });
            java.util.Collections.sort(view);
            List<long[]> rels = new ArrayList<>();
            for (int g = 0; g + 10 <= view.size(); g += 10) for (int j = 0; j < 9; j++) rels.add(new long[] {view.get(g + j), view.get(g + j + 1)});
            links(rels);
            DayOne.log("setup R1: 업무 %d has %d 테이블, %d 관계 added", TABLE_BIZ, view.size(), rels.size());
        }
        screens = codes("SCREEN", "SCR-");
        List<Draft> io = new ArrayList<>();
        for (int i = 0; i < DRAWINGS; i++) {
            long screen = screens.get(i);
            int have = admin.get(path("/items?type=SCREEN_IO&parent=" + screen)).ok().get("items").size();
            for (int c = have; c < IO_PER_DRAWING; c++) {
                io.add(new Draft(DayOne.creator(new SeedPlan.Ref("SCREEN", i)), "SCREEN_IO", screen, "C" + c, "IO 항목 " + i + "-" + c, i % 10, true,
                        Map.of("io", c % 5 == 4 ? "출력" : "입력")));
            }
        }
        if (!io.isEmpty()) {
            create(io);
            DayOne.log("setup R1: %d IO 항목 on the %d drawing 화면", io.size(), DRAWINGS);
        }
        placeLogicalErd();
        DayOne.log("setup R1: done in %,d s", ms(t0) / 1000);
    }

    /** 업무 3's 논리 ERD laid out in rows of 20, as its team would have arranged it; 업무 4's 물리 ERD is left for its first visit. */
    private void placeLogicalErd() {
        JsonNode view = admin.get(path("/diagrams/biz/" + biz[ERD_BIZ] + "?type=ENTITY")).ok();
        if (view.path("id").isNumber()) return;
        Client.Session dev = as(dev(ERD_BIZ, 0));
        long id = dev.post(path("/diagrams/biz/" + biz[ERD_BIZ] + "?type=ENTITY"), Map.of()).ok().get("id").asLong();
        JsonNode payload = dev.get("/api/diagrams/" + id).ok();
        List<Map<String, Object>> nodes = new ArrayList<>();
        int k = 0;
        for (JsonNode it : payload.path("items")) {
            nodes.add(Map.of("itemId", it.get("id").asLong(), "x", 40 + 260 * (k % 20), "y", 40 + 220 * (k / 20), "hidden", false));
            k++;
        }
        dev.put("/api/diagrams/" + id + "/nodes", Map.of("nodes", nodes)).ok();
        DayOne.log("setup R1: 업무 %d's 논리 ERD (diagram %d) placed, %d boxes", ERD_BIZ, id, nodes.size());
    }

    record Draft(DayOne.Person creator, String type, Long parent, String code, String name, int biz, boolean isNew, Map<String, Object> fields) {}

    /** One batch per creator, as DayOne's setup does; the ids in the drafts' order. */
    private List<Long> create(List<Draft> drafts) {
        Map<DayOne.Person, List<Integer>> byCreator = new LinkedHashMap<>();
        for (int i = 0; i < drafts.size(); i++) byCreator.computeIfAbsent(drafts.get(i).creator(), k -> new ArrayList<>()).add(i);
        Long[] ids = new Long[drafts.size()];
        day.parallel(new ArrayList<>(byCreator.entrySet()), 8, e -> {
            Client.Session s = as(e.getKey());
            List<Integer> mine = e.getValue();
            for (int from = 0; from < mine.size(); from += 500) {
                List<Integer> part = mine.subList(from, Math.min(mine.size(), from + 500));
                List<Map<String, Object>> creates = new ArrayList<>();
                for (int i : part) {
                    Draft d = drafts.get(i);
                    Map<String, Object> v = new LinkedHashMap<>();
                    v.put("code", d.code());
                    v.put("name", d.name());
                    v.put("biz", biz[d.biz()]);
                    v.put("origin", d.isNew() ? "NEW" : "CURRENT");
                    if (d.parent() == null) v.put("owner", s.userId);
                    d.fields().forEach((k, value) -> v.put("fields." + k, value));
                    Map<String, Object> c = new LinkedHashMap<>();
                    c.put("type", d.type());
                    if (d.parent() != null) c.put("parentId", d.parent());
                    c.put("values", v);
                    creates.add(c);
                }
                JsonNode r = s.post(path("/batch"), Map.of("creates", creates)).ok();
                if (!r.path("rejected").isEmpty()) throw new IllegalStateException(s.login + ": the batch refused rows: " + r.get("rejected"));
                for (int j = 0; j < part.size(); j++) ids[part.get(j)] = r.get("createdIds").get(j).asLong();
            }
            return null;
        });
        return List.of(ids);
    }

    private void links(List<long[]> pairs) {
        day.parallel(pairs, 16, p -> {
            Client.Res r = admin.post("/api/links", Map.of("type", "ERD_REL", "fromId", p[0], "toId", p[1]));
            if (r.status() != 409) r.ok();
            return null;
        });
    }

    /** The index in its code (the last five digits) of each item of the type whose code has the prefix, to its id. */
    private Map<Integer, Long> codes(String type, String prefix) {
        Map<Integer, Long> out = new java.util.TreeMap<>();
        for (JsonNode it : admin.get(path("/items?type=" + type)).ok().get("items")) {
            String code = it.get("code").asString();
            if (code.startsWith(prefix) && code.length() == prefix.length() + 5) out.put(Integer.parseInt(code.substring(prefix.length())), it.get("id").asLong());
        }
        return out;
    }

    // ---- what the document generator needs (web/src/doc/rehearsalDay.test.ts)

    /**
     * The people, the documents and what their content names, as ids: the generator writes chips, IO blocks and bound
     * widgets with them. Hot documents carry their seat count.
     */
    void writeWorld(Path file, int durationS) {
        ObjectNode w = client.json.createObjectNode();
        w.put("project", project);
        w.put("durationS", durationS);
        ArrayNode people = w.putArray("people");
        Map<String, Long> ids = new java.util.HashMap<>();
        for (JsonNode u : admin.get("/api/admin/users").ok()) {
            String login = u.get("login").asString();
            if (!login.startsWith("d1")) continue;
            ids.put(login, u.get("id").asLong());
            ObjectNode p = people.addObject();
            p.put("login", login);
            p.put("id", u.get("id").asLong());
            p.put("name", u.path("displayName").asString());
        }
        Map<Integer, Long> screens = codes("SCREEN", "SCR-");
        Map<Integer, Long> processes = codes("PROCESS", "PRC-");
        ArrayNode docs = w.putArray("docs");
        for (int i = 0; i < CONTENT_SCREENS; i++) {
            ObjectNode d = doc(docs, screens.get(i), "SCREEN", i, DayOne.creator(new SeedPlan.Ref("SCREEN", i)), ids);
            d.put("name", "화면 계좌별 거래 " + i);
            d.put("code", "SCR-" + String.format("%05d", i));
            if (i < DRAWINGS) {
                ArrayNode io = d.putArray("io");
                for (JsonNode it : admin.get(path("/items?type=SCREEN_IO&parent=" + screens.get(i))).ok().get("items")) io.add(it.get("id").asLong());
            }
            if (i >= 20 && i < 40) d.put("seats", HOT_SEATS[(i - 20) / 10]);
        }
        for (int i = 0; i < PROCESSES; i++) {
            ObjectNode d = doc(docs, processes.get(i), "PROCESS", i, typingBa(i % 10, i / 10), ids);
            d.put("name", "프로세스명세서 증거금 처리 " + i);
            d.put("code", "PRC-" + String.format("%05d", i));
            if (i < 20) d.put("seats", HOT_SEATS[2 + i / 10]);
        }
        ArrayNode chips = w.putArray("items");
        int n = 0;
        for (JsonNode it : admin.get(path("/items?type=PROGRAM")).ok().get("items")) {
            if (n++ >= 200) break;
            ObjectNode c = chips.addObject();
            c.put("id", it.get("id").asLong());
            c.put("label", it.get("code").asString() + " " + it.path("name").asString());
        }
        try {
            Files.createDirectories(file.toAbsolutePath().getParent());
            Files.writeString(file, client.json.writeValueAsString(w));
        } catch (IOException e) {
            throw new UncheckedIOException(e);
        }
        DayOne.log("world: %d people, %d documents written to %s", people.size(), docs.size(), file);
    }

    private static ObjectNode doc(ArrayNode docs, long id, String type, int index, DayOne.Person owner, Map<String, Long> ids) {
        ObjectNode d = docs.addObject();
        d.put("id", id);
        d.put("type", type);
        d.put("index", index);
        d.put("biz", index % 10);
        d.put("owner", owner.login());
        d.put("ownerId", ids.get(owner.login()));
        return d;
    }

    private static long ms(long sinceNanos) {
        return (System.nanoTime() - sinceNanos) / 1_000_000;
    }
}

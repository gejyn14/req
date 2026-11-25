package req.matrix;

import static org.assertj.core.api.Assertions.assertThat;

import ch.qos.logback.classic.Level;
import ch.qos.logback.classic.Logger;
import ch.qos.logback.classic.spi.ILoggingEvent;
import ch.qos.logback.core.read.ListAppender;
import java.io.ByteArrayInputStream;
import java.nio.file.Files;
import java.nio.file.Path;
import java.sql.Connection;
import java.sql.DriverManager;
import java.sql.PreparedStatement;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.sql.Statement;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.EnumMap;
import java.util.HashMap;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Random;
import java.util.Set;
import java.util.UUID;
import java.util.function.IntUnaryOperator;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import java.util.zip.GZIPInputStream;
import javax.sql.DataSource;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.condition.EnabledIfEnvironmentVariable;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Autowired;
import req.auth.UserDirectory;
import req.auth.UserPrincipal;
import req.meta.FieldType;
import req.meta.ItemType;
import req.project.ProjectService;
import req.support.IntegrationTest;
import req.support.TestResponse;
import req.support.TestSession;
import req.template.TemplateService;
import tools.jackson.databind.JsonNode;

/**
 * The 요구사항추적표 of a 50,050-item project with about 150,000 links (P6: under 2 s for the whole project). Prints
 * MATRIX_TIMING lines: each read, the build and the JSON with gzip, as the server logs them, and the HTTP GET with gzip,
 * cold (the first build) and warm (the next 20). Then the 영향확인 closure (P4 directions, O3 for children) of the 20
 * widest sources on the same data, with its plan. Writes the view's JSON to build/trace-matrix-50k.json for the client
 * timing in perf.spec.ts. Minutes long: only with IMPORT_TIMING_50K=1.
 */
@EnabledIfEnvironmentVariable(named = "IMPORT_TIMING_50K", matches = "1")
class TraceMatrixTimingTest extends IntegrationTest {

    private static final int RUNS = 21;
    private static final String DIGITS = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";
    private static final Map<ItemType, Integer> TOP = new EnumMap<>(Map.of(ItemType.GOAL, 50, ItemType.BIZ_REQ, 1_000, ItemType.BA_REQ, 1_000,
            ItemType.ENTITY, 1_000, ItemType.SCREEN, 4_000, ItemType.PROGRAM, 8_000, ItemType.INTERFACE, 500, ItemType.TABLE, 1_500,
            ItemType.UNIT_TEST, 4_000));
    /** The default templates' required fields (DefaultTemplates). */
    private static final Map<ItemType, List<String>> REQUIRED = new EnumMap<>(Map.ofEntries(Map.entry(ItemType.BIZ_REQ, List.of("content")),
            Map.entry(ItemType.BA_REQ, List.of("content")), Map.entry(ItemType.ENTITY, List.of("description")),
            Map.entry(ItemType.SCREEN, List.of("screen_type", "content")), Map.entry(ItemType.SCREEN_IO, List.of("io")),
            Map.entry(ItemType.PROGRAM, List.of("program_type", "description")), Map.entry(ItemType.PROGRAM_IO, List.of("io")),
            Map.entry(ItemType.INTERFACE, List.of("sender", "receiver", "method")), Map.entry(ItemType.TABLE_COLUMN, List.of("data_type")),
            Map.entry(ItemType.UNIT_TEST, List.of("scenario", "expected"))));
    /** Hub tables (공통코드 and the like) and how many programs use each. */
    private static final int[] HUB_USERS = {6_000, 4_000, 3_000, 2_500, 2_000};
    private static final int COMMON_PROGRAMS = 200;
    private static final String PROPAGATES_FORWARD = "('GOAL_REQ','REFINES','REQ_ITEM','MAPS','TESTS')";
    /**
     * Test-only: the items an edit of one source flags. P4 directions (USES backwards, ERD_REL not at all), each hop to a
     * live item; O3: a child reached is flagged and the walk goes on from its parent, which is not flagged for it; a child
     * source walks from its parent. The source (or its parent) is never flagged.
     */
    private static final String CLOSURE = """
            with recursive start as (select coalesce((select parent_id from item where id = ?), ?) as id),
            walk(id, flagged) as (
                select id, false from start
              union
                select n.id, n.flagged from walk w
                cross join lateral (
                    select l.to_id as next from link l where l.from_id = w.id and l.link_type in %s
                    union all
                    select l.from_id from link l where l.to_id = w.id and l.link_type = 'USES') x
                join item i on i.id = x.next and i.deleted_at is null
                cross join lateral (values (i.id, true), (i.parent_id, false)) n(id, flagged)
                where n.id is not null)
            select count(distinct id) from walk where flagged and id <> (select id from start)""".formatted(PROPAGATES_FORWARD);

    @Autowired ProjectService projects;
    @Autowired TemplateService templates;
    @Autowired UserDirectory directory;
    @Autowired DataSource dataSource;

    private final ListAppender<ILoggingEvent> appender = new ListAppender<>();
    private final List<String> out = new ArrayList<>();
    private final Random rnd = new Random(42);
    private final Map<ItemType, List<Long>> ids = new EnumMap<>(ItemType.class);
    private UserPrincipal admin;
    private long p;

    @Test
    void traceMatrixOfA50kProject() throws Exception {
        Logger logger = (Logger) LoggerFactory.getLogger("req.matrix");
        Level before = logger.getLevel();
        logger.setLevel(Level.DEBUG);
        appender.start();
        logger.addAppender(appender);
        try {
            admin = directory.principal(jdbc.sql("select id from app_user where login = 'admin'").query(Long.class).single());
            p = projects.createProject("MT" + UUID.randomUUID().toString().substring(0, 6), "추적표 시간", null);
            long t0 = System.nanoTime();
            seed();
            // As autovacuum leaves them after a bulk insert: statistics, and the visibility map an index-only scan needs.
            jdbc.sql("vacuum (analyze) item").update();
            jdbc.sql("vacuum (analyze) link").update();
            out.add("MATRIX_TIMING seed: %,d items, %,d links in %,d ms".formatted(count("item"), count("link"), (System.nanoTime() - t0) / 1_000_000));
            plans();
            gets();
            closures();
        } finally {
            logger.detachAppender(appender);
            logger.setLevel(before);
            out.forEach(System.out::println);
            jdbc.sql("delete from link where project_id = ?").param(p).update();
            jdbc.sql("delete from item where project_id = ? and parent_id is not null").param(p).update();
            jdbc.sql("delete from item where project_id = ?").param(p).update();
        }
    }

    private long count(String table) {
        return jdbc.sql("select count(*) from " + table + " where project_id = ?").param(p).query(Long.class).single();
    }

    // ---- the seed

    private List<Long> bizIds;
    private List<Long> systemIds;

    /**
     * 10 업무 and 3 systems; 2,050 requirements, 20,000 산출물 and 29,000 children; 20% of 산출물 신규, 30% of items with
     * a required field empty. One 업무 hides a required field of 화면 and one adds a required field to 프로그램.
     */
    private void seed() {
        bizIds = new ArrayList<>();
        for (int i = 0; i < 10; i++) bizIds.add(projects.createBiz(p, "B" + i, "업무 " + i).id());
        systemIds = new ArrayList<>();
        for (int i = 0; i < 3; i++) systemIds.add(projects.createSystem(p, "현행 시스템 " + i).id());
        templates.setHidden(admin, p, ItemType.SCREEN, bizIds.get(1), Set.of("content"));
        templates.addBizField(admin, p, ItemType.PROGRAM, bizIds.get(2), "배치 주기", FieldType.TEXT, Map.of(), true);

        var top = new Rows();
        TOP.forEach((type, n) -> {
            for (int i = 0; i < n; i++) {
                boolean deliverable = type.kind() == ItemType.Kind.DELIVERABLE;
                top.add(type, null, code(type, i), i, bizIds.get(i % 10), deliverable || type == ItemType.BA_REQ ? system() : null,
                        deliverable && rnd.nextDouble() < 0.2 ? "NEW" : "CURRENT");
            }
        });
        top.insert(false);
        Map<String, Long> byCode = new HashMap<>();
        jdbc.sql("select id, item_type, code from item where project_id = ? and parent_id is null order by id").param(p).query(rs -> {
            byCode.put(rs.getString(2) + ":" + rs.getString(3), rs.getLong(1));
        });
        TOP.forEach((type, n) -> {
            List<Long> list = new ArrayList<>();
            for (int i = 0; i < n; i++) list.add(byCode.get(type.name() + ":" + code(type, i)));
            ids.put(type, list);
        });

        var children = new Rows();
        Map<Long, String[]> parentFacts = new HashMap<>();
        jdbc.sql("select id, biz_id, origin from item where project_id = ? and parent_id is null").param(p).query(rs -> {
            parentFacts.put(rs.getLong(1), new String[] {rs.getString(2), rs.getString(3)});
        });
        addChildren(children, parentFacts, ItemType.SCREEN, ItemType.SCREEN_IO, i -> 3);
        addChildren(children, parentFacts, ItemType.PROGRAM, ItemType.PROGRAM_IO, i -> 1);
        addChildren(children, parentFacts, ItemType.TABLE, ItemType.TABLE_COLUMN, i -> 5);
        addChildren(children, parentFacts, ItemType.ENTITY, ItemType.ENTITY_ATTR, i -> 1 + i % 2);
        children.insert(true);
        for (ItemType child : List.of(ItemType.SCREEN_IO, ItemType.PROGRAM_IO, ItemType.TABLE_COLUMN, ItemType.ENTITY_ATTR)) {
            ids.put(child, jdbc.sql("select id from item where project_id = ? and item_type = ? order by id").param(p).param(child.name())
                    .query(Long.class).list());
        }
        links();
    }

    private void addChildren(Rows rows, Map<Long, String[]> parents, ItemType parentType, ItemType type, IntUnaryOperator per) {
        List<Long> list = ids.get(parentType);
        for (int i = 0; i < list.size(); i++) {
            String[] f = parents.get(list.get(i));
            for (int c = 0; c < per.applyAsInt(i); c++) {
                String origin = "NEW".equals(f[1]) || rnd.nextDouble() < 0.1 ? "NEW" : "CURRENT";
                rows.add(type, list.get(i), "C" + c, rows.size(), Long.valueOf(f[0]), null, origin);
            }
        }
    }

    private Long system() {
        return rnd.nextDouble() < 0.8 ? systemIds.get(rnd.nextInt(systemIds.size())) : null;
    }

    private static String code(ItemType type, int i) {
        return type.autoPrefix().replace("TMP-", "") + String.format("%05d", i);
    }

    /** Rows for one multi-row insert. */
    private final class Rows {
        final List<String> types = new ArrayList<>();
        final List<Long> parents = new ArrayList<>();
        final List<String> codes = new ArrayList<>();
        final List<String> names = new ArrayList<>();
        final List<String> statuses = new ArrayList<>();
        final List<Long> bizs = new ArrayList<>();
        final List<Long> systems = new ArrayList<>();
        final List<String> origins = new ArrayList<>();
        final List<String> keys = new ArrayList<>();
        final List<String> fields = new ArrayList<>();

        int size() {
            return types.size();
        }

        void add(ItemType type, Long parent, String code, int i, Long biz, Long system, String origin) {
            types.add(type.name());
            parents.add(parent);
            codes.add(code);
            names.add(type.label() + " " + (i % 7 == 0 ? "증거금 일일 정산 내역 조회 " : "계좌별 거래 ") + i);
            statuses.add(type.defaultStatuses().isEmpty() ? "" : type.defaultStatuses().get(0));
            bizs.add(biz);
            systems.add(system);
            origins.add(origin);
            keys.add("c" + DIGITS.charAt(i / (62 * 62) % 62) + DIGITS.charAt(i / 62 % 62) + DIGITS.charAt(i % 62));
            Map<String, Object> f = new LinkedHashMap<>();
            List<String> required = REQUIRED.getOrDefault(type, List.of());
            boolean gap = !required.isEmpty() && rnd.nextDouble() < 0.3;
            for (int k = 0; k < required.size(); k++) {
                if (gap && k == required.size() - 1) continue;
                f.put(required.get(k), required.get(k).equals("io") ? "입력" : "업무 규칙에 따라 계좌별 잔고와 증거금을 계산하고 결과를 저장한다. " + i);
            }
            fields.add(jsonMapper.writeValueAsString(f));
        }

        void insert(boolean children) {
            jdbc.sql("""
                    insert into item (project_id, item_type, parent_id, code, name, status, biz_id, system_id, origin, sort_key, fields,
                      created_by, updated_by)
                    select ?, t.type, t.parent, t.code, t.name, t.status, t.biz, t.sys, t.origin, t.key, t.fields::jsonb, ?, ?
                    from unnest(?::text[], ?::bigint[], ?::text[], ?::text[], ?::text[], ?::bigint[], ?::bigint[], ?::text[], ?::text[], ?::text[])
                      as t(type, parent, code, name, status, biz, sys, origin, key, fields)""")
                    .param(p).param(admin.id()).param(admin.id()).param(types.toArray(String[]::new)).param(parents.toArray(Long[]::new))
                    .param(codes.toArray(String[]::new)).param(names.toArray(String[]::new)).param(statuses.toArray(String[]::new))
                    .param(bizs.toArray(Long[]::new)).param(systems.toArray(Long[]::new)).param(origins.toArray(String[]::new))
                    .param(keys.toArray(String[]::new)).param(fields.toArray(String[]::new)).update();
        }
    }

    private long pick(ItemType type) {
        List<Long> l = ids.get(type);
        return l.get(rnd.nextInt(l.size()));
    }

    /**
     * About 150,000 links. 900 현업 요구사항 under a 원장 목표; 950 BA 요구사항 refine one (50 of the 현업 two, 100 none, 50 BA
     * none); a BA 요구사항 names about 9 산출물 (30 none). Every 화면 uses 3 프로그램; every 프로그램 calls 2 of 200 common
     * 프로그램 and now and then another; a 프로그램 uses 10 테이블 and each of 5 hub 테이블 is used by 2,000 to 6,000
     * 프로그램. 단위테스트 test 1 or 2 산출물; entities map to tables; ERD relations on both.
     */
    private void links() {
        var l = new LinkRows();
        List<Long> goals = ids.get(ItemType.GOAL);
        List<Long> bizs = ids.get(ItemType.BIZ_REQ);
        List<Long> bas = ids.get(ItemType.BA_REQ);
        for (int k = 0; k < 900; k++) l.add("GOAL_REQ", goals.get(k % goals.size()), bizs.get(k));
        for (int k = 0; k < 900; k++) l.add("REFINES", bizs.get(k), bas.get(k));
        for (int k = 0; k < 50; k++) l.add("REFINES", bizs.get(k), bas.get(900 + k));
        for (int k = 0; k < bas.size(); k++) {
            if (k % 33 == 0) continue;
            long ba = bas.get(k);
            for (int j = 0; j < 2; j++) l.add("REQ_ITEM", ba, pick(ItemType.SCREEN));
            for (int j = 0; j < 4; j++) l.add("REQ_ITEM", ba, pick(ItemType.PROGRAM));
            l.add("REQ_ITEM", ba, pick(ItemType.TABLE));
            l.add("REQ_ITEM", ba, pick(ItemType.TABLE_COLUMN));
            if (rnd.nextDouble() < 0.5) l.add("REQ_ITEM", ba, pick(ItemType.INTERFACE));
            if (rnd.nextDouble() < 0.3) l.add("REQ_ITEM", ba, pick(ItemType.ENTITY));
            if (rnd.nextDouble() < 0.3) l.add("REQ_ITEM", ba, pick(ItemType.UNIT_TEST));
        }
        List<Long> programs = ids.get(ItemType.PROGRAM);
        for (long screen : ids.get(ItemType.SCREEN)) for (int j = 0; j < 3; j++) l.add("USES", screen, pick(ItemType.PROGRAM));
        for (int k = COMMON_PROGRAMS; k < programs.size(); k++) {
            for (int j = 0; j < 2; j++) l.add("USES", programs.get(k), programs.get(rnd.nextInt(COMMON_PROGRAMS)));
            if (rnd.nextDouble() < 0.2) l.add("USES", programs.get(k), pick(ItemType.PROGRAM));
        }
        List<Long> tables = ids.get(ItemType.TABLE);
        for (long program : programs) for (int j = 0; j < 10; j++) l.add("USES", program, tables.get(HUB_USERS.length + rnd.nextInt(tables.size() - HUB_USERS.length)));
        for (int h = 0; h < HUB_USERS.length; h++) {
            for (int k = 0; k < HUB_USERS[h]; k++) l.add("USES", programs.get(rnd.nextInt(programs.size())), tables.get(h));
        }
        for (long program : programs) if (rnd.nextDouble() < 0.25) l.add("USES", program, pick(ItemType.INTERFACE));
        for (long ut : ids.get(ItemType.UNIT_TEST)) {
            l.add("TESTS", rnd.nextDouble() < 0.7 ? pick(ItemType.PROGRAM) : pick(ItemType.SCREEN), ut);
            if (rnd.nextDouble() < 0.5) l.add("TESTS", pick(ItemType.PROGRAM), ut);
        }
        List<Long> entities = ids.get(ItemType.ENTITY);
        for (int k = 0; k < entities.size(); k++) l.add("MAPS", entities.get(k), tables.get(k % tables.size()));
        for (int k = 0; k < 3_000; k++) l.add("ERD_REL", pick(ItemType.TABLE), pick(ItemType.TABLE));
        for (int k = 0; k < 1_000; k++) l.add("ERD_REL", pick(ItemType.ENTITY), pick(ItemType.ENTITY));
        l.insert();
    }

    private final class LinkRows {
        final Set<String> seen = new HashSet<>();
        final List<String> types = new ArrayList<>();
        final List<Long> froms = new ArrayList<>();
        final List<Long> tos = new ArrayList<>();

        void add(String type, long from, long to) {
            if (from == to || !seen.add(type + ":" + from + ":" + to)) return;
            types.add(type);
            froms.add(from);
            tos.add(to);
        }

        void insert() {
            jdbc.sql("""
                    insert into link (project_id, link_type, from_id, to_id, created_by)
                    select ?, t.type, t.f, t.t, ? from unnest(?::text[], ?::bigint[], ?::bigint[]) as t(type, f, t)""")
                    .param(p).param(admin.id()).param(types.toArray(String[]::new)).param(froms.toArray(Long[]::new)).param(tos.toArray(Long[]::new))
                    .update();
        }
    }

    // ---- the reads and the GET

    private void plans() {
        String links = String.join("\n", jdbc.sql("explain select link_type, from_id, to_id from link where project_id = ? and link_type = any(?)")
                .param(p).param(new String[] {"GOAL_REQ", "REFINES", "REQ_ITEM", "TESTS"}).query(String.class).list());
        out.add("MATRIX_TIMING plan of the links read: " + links.lines().findFirst().orElse("").strip());
        assertThat(links).contains("link_project");
    }

    private static final Pattern PHASE = Pattern.compile("(items|links|undocumented|build|json and gzip) ([\\d.]+) ms");

    private void gets() throws Exception {
        TestSession s = admin();
        String path = "/api/projects/" + p + "/trace-matrix";
        Map<String, List<Double>> warm = new LinkedHashMap<>();
        for (int run = 0; run < RUNS; run++) {
            appender.list.clear();
            long t0 = System.nanoTime();
            TestResponse r = s.get(path, Map.of("Accept-Encoding", "gzip"));
            double http = (System.nanoTime() - t0) / 1e6;
            assertThat(r.status()).isEqualTo(200);
            assertThat(r.header("Content-Encoding")).isEqualTo("gzip");
            Map<String, Double> phases = new LinkedHashMap<>();
            for (ILoggingEvent e : appender.list) {
                Matcher m = PHASE.matcher(e.getFormattedMessage());
                while (m.find()) phases.put(m.group(1), Double.parseDouble(m.group(2)));
            }
            assertThat(phases).as("one build per GET, each phase logged").containsOnlyKeys("items", "links", "undocumented", "build", "json and gzip");
            phases.put("HTTP GET", http);
            if (run == 0) {
                byte[] json;
                try (var in = new GZIPInputStream(new ByteArrayInputStream(r.body()))) {
                    json = in.readAllBytes();
                }
                Files.write(Path.of("build", "trace-matrix-50k.json"), json);
                JsonNode v = jsonMapper.readTree(json);
                StringBuilder gaps = new StringBuilder();
                v.path("gaps").forEach(g -> gaps.append(", ").append(g.path("gap").asString()).append(' ').append(g.path("ids").size()));
                out.add("MATRIX_TIMING view: %,d rows, %,d items named%s; JSON %,d bytes, gzipped %,d bytes".formatted(v.path("rows").size(),
                        v.path("items").size(), gaps, json.length, r.body().length));
                out.add("MATRIX_TIMING cold (first build after the seed): " + line(phases));
            } else {
                phases.forEach((k, ms) -> warm.computeIfAbsent(k, x -> new ArrayList<>()).add(ms));
            }
        }
        StringBuilder sb = new StringBuilder("MATRIX_TIMING warm (%d runs) p50 / p95 / max:".formatted(RUNS - 1));
        warm.forEach((k, list) -> {
            double[] a = list.stream().mapToDouble(Double::doubleValue).sorted().toArray();
            sb.append(" %s %.1f / %.1f / %.1f ms;".formatted(k, a[a.length / 2], a[(int) Math.ceil(0.95 * a.length) - 1], a[a.length - 1]));
        });
        out.add(sb.toString());
        double[] http = warm.get("HTTP GET").stream().mapToDouble(Double::doubleValue).sorted().toArray();
        assertThat(http[(int) Math.ceil(0.95 * http.length) - 1]).as("GET p95 in ms (P6: the page under 2 s, 1.2 s of it the server's)")
                .isLessThan(1_200);
    }

    private static String line(Map<String, Double> phases) {
        StringBuilder sb = new StringBuilder();
        phases.forEach((k, ms) -> sb.append("%s %.1f ms; ".formatted(k, ms)));
        return sb.toString();
    }

    // ---- 영향확인 closure

    private record Source(long id, String type, String code, int fanOut) {}

    private void closures() throws SQLException {
        var h = dataSource.unwrap(com.zaxxer.hikari.HikariDataSource.class);
        try (Connection c = DriverManager.getConnection(h.getJdbcUrl(), h.getUsername(), h.getPassword())) {
            try (Statement st = c.createStatement()) {
                st.execute("set statement_timeout = '300s'");
            }
            List<Source> candidates = new ArrayList<>();
            try (PreparedStatement ps = c.prepareStatement("""
                    select x.src, i.item_type, i.code, count(*) from (
                      select from_id as src from link where project_id = ? and link_type in %s
                      union all
                      select to_id from link where project_id = ? and link_type = 'USES') x join item i on i.id = x.src
                    group by x.src, i.item_type, i.code order by count(*) desc, x.src limit 60""".formatted(PROPAGATES_FORWARD))) {
                ps.setLong(1, p);
                ps.setLong(2, p);
                try (ResultSet rs = ps.executeQuery()) {
                    while (rs.next()) candidates.add(new Source(rs.getLong(1), rs.getString(2), rs.getString(3), rs.getInt(4)));
                }
            }
            for (long goal : ids.get(ItemType.GOAL).subList(0, 10)) candidates.add(source(goal));
            candidates.add(source(ids.get(ItemType.TABLE_COLUMN).get(0)));
            Map<Source, Integer> size = new LinkedHashMap<>();
            long t0 = System.nanoTime();
            for (Source s : candidates) size.put(s, closure(c, s.id()));
            out.add("MATRIX_TIMING closure of %d candidate sources (60 widest by direct fan-out, 10 원장 목표, a hub table's 컬럼) in %,d ms"
                    .formatted(candidates.size(), (System.nanoTime() - t0) / 1_000_000));
            List<Source> widest = size.entrySet().stream().sorted((a, b) -> b.getValue() - a.getValue()).limit(20).map(Map.Entry::getKey).toList();
            for (Source s : widest) {
                double[] ms = new double[3];
                for (int i = 0; i < ms.length; i++) {
                    long s0 = System.nanoTime();
                    closure(c, s.id());
                    ms[i] = (System.nanoTime() - s0) / 1e6;
                }
                Arrays.sort(ms);
                out.add("MATRIX_TIMING closure %s %s (fan-out %,d): %,d items flagged, median %.1f ms (%.1f to %.1f)".formatted(s.type(), s.code(),
                        s.fanOut(), size.get(s), ms[1], ms[0], ms[2]));
            }
            int[] baSizes = new int[50];
            long b0 = System.nanoTime();
            for (int i = 0; i < baSizes.length; i++) baSizes[i] = closure(c, ids.get(ItemType.BA_REQ).get(i * 20));
            long baMs = (System.nanoTime() - b0) / 1_000_000;
            Arrays.sort(baSizes);
            out.add("MATRIX_TIMING closure of every 20th BA 요구사항 (50): p50 %,d, p90 %,d, max %,d items flagged; %d of 50 over 10,000; %,d ms in all"
                    .formatted(baSizes[25], baSizes[45], baSizes[49], Arrays.stream(baSizes).filter(n -> n > 10_000).count(), baMs));
            StringBuilder plan = new StringBuilder();
            try (PreparedStatement ps = c.prepareStatement("explain (analyze, buffers) " + CLOSURE)) {
                long id = widest.get(0).id();
                ps.setLong(1, id);
                ps.setLong(2, id);
                try (ResultSet rs = ps.executeQuery()) {
                    while (rs.next()) plan.append(rs.getString(1)).append('\n');
                }
            }
            String text = plan.toString();
            out.add("MATRIX_TIMING closure plan of the widest uses link_from: %s, link_to: %s, link_project: %s".formatted(
                    text.contains("using link_from"), text.contains("using link_to"), text.contains("using link_project")));
            text.lines().filter(l -> l.contains("Index") || l.contains("Seq Scan") || l.contains("Execution Time") || l.contains("Recursive"))
                    .forEach(l -> out.add("MATRIX_TIMING   " + l.strip()));
        }
    }

    /** A source outside the fan-out list; its fan-out is its own count of propagating links. */
    private Source source(long id) {
        var it = jdbc.sql("select item_type, code, parent_id from item where id = ?").param(id).query((rs, n) -> new String[] {rs.getString(1),
                rs.getString(2), rs.getString(3)}).single();
        String code = it[2] == null ? it[1] : jdbc.sql("select code from item where id = ?").param(Long.parseLong(it[2])).query(String.class)
                .single() + " › " + it[1];
        int fanOut = jdbc.sql("select count(*) from link where (from_id = ? and link_type in " + PROPAGATES_FORWARD + ") or (to_id = ? and link_type = 'USES')")
                .param(id).param(id).query(Integer.class).single();
        return new Source(id, it[0], code, fanOut);
    }

    private static int closure(Connection c, long source) throws SQLException {
        try (PreparedStatement ps = c.prepareStatement(CLOSURE)) {
            ps.setLong(1, source);
            ps.setLong(2, source);
            try (ResultSet rs = ps.executeQuery()) {
                rs.next();
                return rs.getInt(1);
            }
        }
    }
}

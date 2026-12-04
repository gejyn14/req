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
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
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
import req.baseline.BaselineService;
import req.meta.ItemType;
import req.project.ProjectService;
import req.support.IntegrationTest;
import req.support.ProjectSeed;
import req.support.TestResponse;
import req.support.TestSession;
import req.template.TemplateService;
import tools.jackson.databind.JsonNode;

/**
 * The 요구사항추적표 of a 50,050-item project with about 150,000 links (P6: under 2 s for the whole project). Prints
 * MATRIX_TIMING lines: each read, the build and the JSON with gzip, as the server logs them, and the HTTP GET with gzip,
 * cold (the first build) and warm (the next 20). Then the 영향확인 closure (P4 directions, O3 for children) of the 20
 * widest sources on the same data, with its plan. Then BASELINE_TIMING lines: a 기준선 of the whole project taken three
 * times, and its largest list read back over HTTP. Writes the view's JSON to build/trace-matrix-50k.json for the client
 * timing in perf.spec.ts. Minutes long: only with IMPORT_TIMING_50K=1.
 */
@EnabledIfEnvironmentVariable(named = "IMPORT_TIMING_50K", matches = "1")
class TraceMatrixTimingTest extends IntegrationTest {

    private static final int RUNS = 21;
    private static final String PROPAGATES_FORWARD = "('GOAL_REQ','REFINES','REQ_ITEM','MAPS','TESTS','DESCRIBES')";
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
    @Autowired BaselineService baselines;

    private final ListAppender<ILoggingEvent> appender = new ListAppender<>();
    private final List<String> out = new ArrayList<>();
    private ProjectSeed seed;
    private long p;

    @Test
    void traceMatrixOfA50kProject() throws Exception {
        Logger logger = (Logger) LoggerFactory.getLogger("req.matrix");
        Level before = logger.getLevel();
        logger.setLevel(Level.DEBUG);
        appender.start();
        logger.addAppender(appender);
        try {
            UserPrincipal admin = directory.principal(jdbc.sql("select id from app_user where login = 'admin'").query(Long.class).single());
            p = projects.createProject("MT" + UUID.randomUUID().toString().substring(0, 6), "추적표 시간", null);
            seed = new ProjectSeed(jdbc, jsonMapper, projects, templates, admin, p);
            long t0 = System.nanoTime();
            seed.seed();
            // As autovacuum leaves them after a bulk insert: statistics, and the visibility map an index-only scan needs.
            jdbc.sql("vacuum (analyze) item").update();
            jdbc.sql("vacuum (analyze) link").update();
            out.add("MATRIX_TIMING seed: %,d items, %,d links in %,d ms".formatted(count("item"), count("link"), (System.nanoTime() - t0) / 1_000_000));
            plans();
            gets();
            closures();
            baselines(admin);
        } finally {
            logger.detachAppender(appender);
            logger.setLevel(before);
            out.forEach(System.out::println);
            jdbc.sql("delete from baseline where project_id = ?").param(p).update();
            if (seed != null) seed.delete();
        }
    }

    private long count(String table) {
        return jdbc.sql("select count(*) from " + table + " where project_id = ?").param(p).query(Long.class).single();
    }

    // ---- the reads and the GET

    private void plans() {
        String links = String.join("\n", jdbc.sql("explain select link_type, from_id, to_id from link where project_id = ? and link_type = any(?)")
                .param(p).param(new String[] {"GOAL_REQ", "REFINES", "REQ_ITEM", "TESTS"}).query(String.class).list());
        out.add("MATRIX_TIMING plan of the links read: " + links.lines().findFirst().orElse("").strip());
        assertThat(links).contains("link_project");
    }

    private static final Pattern PHASE = Pattern.compile("(items|links|undocumented|flagged|not applicable|build|json and gzip) ([\\d.]+) ms");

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
            assertThat(phases).as("one build per GET, each phase logged").containsOnlyKeys("items", "links", "undocumented", "flagged", "not applicable",
                    "build", "json and gzip");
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
            for (long goal : seed.ids(ItemType.GOAL).subList(0, 10)) candidates.add(source(goal));
            candidates.add(source(seed.ids(ItemType.TABLE_COLUMN).get(0)));
            Map<Source, Integer> size = new LinkedHashMap<>();
            long t0 = System.nanoTime();
            for (Source s : candidates) size.put(s, closure(c, s.id()));
            out.add("MATRIX_TIMING closure of %d candidate sources (60 widest by direct fan-out, 10 RFP 요구사항, a hub table's 컬럼) in %,d ms"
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
            for (int i = 0; i < baSizes.length; i++) baSizes[i] = closure(c, seed.ids(ItemType.BA_REQ).get(i * 20));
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

    // ---- 기준선

    private static final Pattern BASELINE_PHASE = Pattern.compile("(items|links|documents|labels) ([\\d.]+) ms");

    /**
     * Three 기준선 of the whole project, each taken while nothing else runs, with the server's phases; then the
     * largest list of the copy (화면 IO, 12,000 rows) and 프로그램 (8,000, the most links) read back over HTTP with gzip,
     * beside the same live list.
     */
    private void baselines(UserPrincipal admin) {
        Logger logger = (Logger) LoggerFactory.getLogger("req.baseline");
        Level before = logger.getLevel();
        logger.setLevel(Level.DEBUG);
        logger.addAppender(appender);
        try {
            long last = 0;
            for (int run = 1; run <= 3; run++) {
                appender.list.clear();
                long t0 = System.nanoTime();
                var b = baselines.create(admin, p, "기준선 " + run, null, null);
                double ms = (System.nanoTime() - t0) / 1e6;
                Map<String, Double> phases = new LinkedHashMap<>();
                for (ILoggingEvent e : appender.list) {
                    Matcher m = BASELINE_PHASE.matcher(e.getFormattedMessage());
                    while (m.find()) phases.put(m.group(1), Double.parseDouble(m.group(2)));
                }
                out.add("BASELINE_TIMING create run %d: %.0f ms (%,d items, %,d links); %s".formatted(run, ms, b.itemCount(), b.linkCount(), line(phases)));
                assertThat(b.itemCount()).isEqualTo(count("item"));
                last = b.id();
            }
            TestSession s = admin();
            for (ItemType type : List.of(ItemType.SCREEN_IO, ItemType.PROGRAM)) {
                out.add(timedGets(s, "baseline", "/api/projects/" + p + "/baselines/" + last + "/items?type=" + type.name()));
                out.add(timedGets(s, "live", "/api/projects/" + p + "/items?type=" + type.name()));
            }
        } finally {
            logger.detachAppender(appender);
            logger.setLevel(before);
        }
    }

    /** One GET to warm up and size the answer, then 10 timed. */
    private String timedGets(TestSession s, String what, String path) {
        List<Double> times = new ArrayList<>();
        long bytes = 0;
        for (int run = 0; run < 11; run++) {
            long t0 = System.nanoTime();
            TestResponse r = s.get(path, Map.of("Accept-Encoding", "gzip"));
            double ms = (System.nanoTime() - t0) / 1e6;
            assertThat(r.status()).isEqualTo(200);
            if (run == 0) bytes = r.body().length;
            else times.add(ms);
        }
        JsonNode body = s.get(path).json();
        double[] a = times.stream().mapToDouble(Double::doubleValue).sorted().toArray();
        return "BASELINE_TIMING GET %s %s (%,d rows, %,d links, %,d bytes gzipped) warm p50 / p95 / max: %.1f / %.1f / %.1f ms".formatted(what, path,
                body.path("items").size(), body.path("links").size(), bytes, a[a.length / 2], a[(int) Math.ceil(0.95 * a.length) - 1], a[a.length - 1]);
    }
}

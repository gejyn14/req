package req.link;

import static org.assertj.core.api.Assertions.assertThat;

import java.lang.management.ManagementFactory;
import java.time.Duration;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.condition.EnabledIfEnvironmentVariable;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.context.annotation.Import;
import org.springframework.test.context.TestPropertySource;
import req.auth.UserDirectory;
import req.auth.UserPrincipal;
import req.item.ItemDto;
import req.item.ItemService;
import req.meta.ItemType;
import req.project.ProjectService;
import req.support.IntegrationTest;
import req.support.ProjectSeed;
import req.support.SqlRecorder;
import req.support.TestResponse;
import req.support.TestSession;
import req.support.TestWs;
import req.template.TemplateService;
import tools.jackson.databind.JsonNode;

/**
 * F22 at full size: in a 50,050-item project, a paste of 200 code lists into 관련 요구사항 of 화면 (one POST link-cells),
 * timed from the request to another viewer's {@code links} message, alternating two code sets so each run changes
 * links; the same paste again (nothing to do); 200 cells of 화면 IO 항목 (a child list someone watches by parent); the
 * statements one paste runs; and ListHub's parent reads for 200 child ends, one by one (before K2) and at once (after).
 * Every line carries the load average. Prints LINK_TIMING lines. Minutes long: only with IMPORT_TIMING_50K=1.
 */
@EnabledIfEnvironmentVariable(named = "IMPORT_TIMING_50K", matches = "1")
@Import(SqlRecorder.class)
@TestPropertySource(properties = SqlRecorder.POOL)
class LinkCellsTimingTest extends IntegrationTest {

    private static final int N = 200;
    private static final int RUNS = 9;
    private static final Duration WAIT = Duration.ofSeconds(30);

    @Autowired ProjectService projects;
    @Autowired TemplateService templates;
    @Autowired UserDirectory directory;
    @Autowired ItemService items;
    @Autowired LinkCells cells;

    private final List<String> out = new ArrayList<>();

    @Test
    void aPasteOf200LinkCellsInA50kProject() {
        ProjectSeed seed = null;
        List<TestWs> sockets = new ArrayList<>();
        try {
            UserPrincipal admin = directory.principal(jdbc.sql("select id from app_user where login = 'admin'").query(Long.class).single());
            long p = projects.createProject("LT" + UUID.randomUUID().toString().substring(0, 6), "연결 칸 시간", null);
            seed = new ProjectSeed(jdbc, jsonMapper, projects, templates, admin, p);
            seed.seed();
            jdbc.sql("vacuum (analyze) item").update();
            jdbc.sql("vacuum (analyze) link").update();
            out.add("LINK_TIMING items %,d, links %,d | %s".formatted(
                    jdbc.sql("select count(*) from item where project_id = ?").param(p).query(Long.class).single(),
                    jdbc.sql("select count(*) from link where project_id = ?").param(p).query(Long.class).single(), load()));

            List<String> ba = codes(seed.ids(ItemType.BA_REQ));
            List<Long> screens = seed.ids(ItemType.SCREEN).subList(0, N);
            List<Long> ios = seed.ids(ItemType.SCREEN_IO).subList(0, N);
            long watchedParent = items.get(ios.get(0)).parentId();

            TestSession paster = admin();
            TestWs viewer = admin().ws();
            sockets.add(viewer);
            viewer.send(Map.of("t", "hello", "build", "dev"));
            viewer.poll("hello", WAIT);
            viewer.send(key(p, ItemType.SCREEN, null));
            viewer.send(key(p, ItemType.SCREEN_IO, watchedParent));
            viewer.send(Map.of("t", "ping"));
            viewer.poll("pong", WAIT);
            String path = "/api/projects/" + p + "/link-cells";

            // Before K2 a BA linked in the 연결 탭, one link per request: 200 of them, each a new BA 요구사항 for its 화면.
            List<Long> baIds = seed.ids(ItemType.BA_REQ);
            long b0 = System.nanoTime();
            for (int i = 0; i < N; i++) {
                TestResponse r = paster.post("/api/links", Map.of("type", "REQ_ITEM", "fromId", baIds.get(i + 300), "toId", screens.get(i), "attrs", Map.of()));
                assertThat(r.status()).as(new String(r.body())).isIn(200, 201);
            }
            out.add("LINK_TIMING before: %d links one by one in the 연결 탭's request, total %.0f ms | %s".formatted(N, (System.nanoTime() - b0) / 1e6,
                    load()));

            List<Double> http = new ArrayList<>();
            List<Double> seen = new ArrayList<>();
            for (int run = 0; run < RUNS; run++) {
                int shift = run % 2 == 0 ? 0 : 2;
                List<Map<String, Object>> body = new ArrayList<>();
                for (int i = 0; i < N; i++) body.add(cell(screens.get(i), ba.get(i + shift) + "\n" + ba.get(i + shift + 1)));
                double[] t = paste(paster, viewer, path, body, "screen run " + run);
                if (run > 0) {
                    http.add(t[0]);
                    seen.add(t[1]);
                }
            }
            out.add("LINK_TIMING paste %d 화면 cells, warm (%d) HTTP p50 / max: %s | viewer's links message p50 / max: %s | %s".formatted(N,
                    http.size(), stats(http), stats(seen), load()));

            List<Double> same = new ArrayList<>();
            int shift = (RUNS - 1) % 2 == 0 ? 0 : 2;
            List<Map<String, Object>> again = new ArrayList<>();
            for (int i = 0; i < N; i++) again.add(cell(screens.get(i), ba.get(i + shift) + ", " + ba.get(i + shift + 1)));
            for (int run = 0; run < 5; run++) {
                long t0 = System.nanoTime();
                TestResponse r = paster.post(path, Map.of("cells", again));
                same.add((System.nanoTime() - t0) / 1e6);
                assertThat(r.status()).isEqualTo(200);
            }
            out.add("LINK_TIMING the same paste again (nothing to do), HTTP p50 / max: %s | %s".formatted(stats(same), load()));

            List<Double> childHttp = new ArrayList<>();
            List<Double> childSeen = new ArrayList<>();
            for (int run = 0; run < 5; run++) {
                int s = run % 2 == 0 ? 10 : 12;
                List<Map<String, Object>> body = new ArrayList<>();
                for (int i = 0; i < N; i++) body.add(cell(ios.get(i), ba.get(i + s)));
                double[] t = paste(paster, viewer, path, body, "io run " + run);
                childHttp.add(t[0]);
                childSeen.add(t[1]);
            }
            out.add("LINK_TIMING paste %d 화면 IO 항목 cells (a child list watched by parent), HTTP p50 / max: %s | viewer p50 / max: %s | %s"
                    .formatted(N, stats(childHttp), stats(childSeen), load()));

            List<LinkCells.Cell> direct = new ArrayList<>();
            for (int i = 0; i < N; i++) direct.add(new LinkCells.Cell(screens.get(i), null, "link:REQ_ITEM:in", ba.get(i + 4)));
            SqlRecorder.Recording<LinkCells.Applied> rec = SqlRecorder.record(() -> cells.apply(admin, p, direct));
            out.add("LINK_TIMING one paste of %d cells runs %d statements, %,d rows read (%d added, %d removed) | %s".formatted(N,
                    rec.statements().size(), rec.rows(), rec.result().added().size(), rec.result().removed().size(), load()));
            rec.statements().forEach(st -> out.add("LINK_TIMING   " + st));

            List<Double> oneByOne = new ArrayList<>();
            List<Double> atOnce = new ArrayList<>();
            for (int run = 0; run < 11; run++) {
                long t0 = System.nanoTime();
                for (long id : ios) items.get(id).parentId();
                oneByOne.add((System.nanoTime() - t0) / 1e6);
                long t1 = System.nanoTime();
                List<ItemDto> all = items.get(ios);
                atOnce.add((System.nanoTime() - t1) / 1e6);
                assertThat(all).hasSize(N);
            }
            oneByOne.remove(0);
            atOnce.remove(0);
            out.add("LINK_TIMING ListHub parents of %d child ends: one by one (before) p50 / max %s, in one read (after) p50 / max %s | %s"
                    .formatted(N, stats(oneByOne), stats(atOnce), load()));
        } finally {
            sockets.forEach(TestWs::close);
            out.forEach(System.out::println);
            if (seed != null) seed.delete();
        }
    }

    /** One paste: the HTTP time and the time until the viewer has the links message, in ms. */
    private double[] paste(TestSession s, TestWs viewer, String path, List<Map<String, Object>> body, String what) {
        while (viewer.pollOrNull("links", Duration.ZERO) != null) {
            // the last paste's messages: this one's is timed
        }
        long t0 = System.nanoTime();
        TestResponse r = s.post(path, Map.of("cells", body));
        double ms = (System.nanoTime() - t0) / 1e6;
        assertThat(r.status()).as(what + ": " + new String(r.body())).isEqualTo(200);
        JsonNode answer = jsonMapper.readTree(r.body());
        int refused = 0;
        for (JsonNode c : answer.path("cells")) if (!c.path("error").isNull()) refused++;
        assertThat(refused).as(what + " refused").isZero();
        JsonNode m = viewer.poll("links", WAIT);
        double seenMs = (System.nanoTime() - t0) / 1e6;
        assertThat(m).isNotNull();
        if (what.endsWith("run 1")) {
            out.add("LINK_TIMING %s: %d added, %d removed".formatted(what, answer.path("links").path("added").size(),
                    answer.path("links").path("removed").size()));
        }
        return new double[] {ms, seenMs};
    }

    private List<String> codes(List<Long> ids) {
        Map<Long, String> byId = new LinkedHashMap<>();
        jdbc.sql("select id, code from item where id = any(?)").param(ids.stream().mapToLong(Long::longValue).toArray())
                .query((rs, n) -> byId.put(rs.getLong(1), rs.getString(2))).list();
        return ids.stream().map(byId::get).toList();
    }

    private static Map<String, Object> cell(long itemId, String text) {
        return Map.of("itemId", itemId, "column", "link:REQ_ITEM:in", "text", text);
    }

    private static Map<String, Object> key(long project, ItemType type, Long parent) {
        var m = new LinkedHashMap<String, Object>();
        m.put("t", "sub");
        m.put("project", project);
        m.put("type", type.name());
        m.put("parent", parent);
        return m;
    }

    private static String stats(List<Double> xs) {
        double[] a = xs.stream().mapToDouble(Double::doubleValue).sorted().toArray();
        return "%.1f / %.1f ms".formatted(a[a.length / 2], a[a.length - 1]);
    }

    private static String load() {
        return "load %.2f".formatted(ManagementFactory.getOperatingSystemMXBean().getSystemLoadAverage());
    }
}

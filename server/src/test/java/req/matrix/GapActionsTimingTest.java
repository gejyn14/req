package req.matrix;

import static org.assertj.core.api.Assertions.assertThat;

import ch.qos.logback.classic.Level;
import ch.qos.logback.classic.Logger;
import ch.qos.logback.classic.spi.ILoggingEvent;
import ch.qos.logback.core.read.ListAppender;
import java.io.ByteArrayInputStream;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.function.Supplier;
import java.util.zip.GZIPInputStream;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.condition.EnabledIfEnvironmentVariable;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Autowired;
import req.auth.UserDirectory;
import req.auth.UserPrincipal;
import req.meta.ItemType;
import req.project.ProjectService;
import req.support.IntegrationTest;
import req.support.ProjectSeed;
import req.support.TestResponse;
import req.support.TestSession;
import req.template.TemplateService;
import tools.jackson.databind.JsonNode;

/**
 * The 누락 점검's bulk actions at full size: in a 50,050-item project, 요구사항에 연결 of 2,450 items to one BA 요구사항 (child
 * items, so each is a link of its own) and 해당 없음 of 2,450 more, each in one request, with the server's phases; then a repeat of each (nothing left to do), a
 * new reason for all, and the undo. The 추적표 GET (the 누락 list's data) before the marks and with 2,450 of them, and
 * the view after written to build/trace-matrix-50k-after.json for the browser's part (gap-actions-perf.spec.ts). Prints
 * GAP_TIMING lines. Minutes long: only with IMPORT_TIMING_50K=1.
 */
@EnabledIfEnvironmentVariable(named = "IMPORT_TIMING_50K", matches = "1")
class GapActionsTimingTest extends IntegrationTest {

    private static final int N = 2_450;
    private static final int GETS = 11;

    @Autowired ProjectService projects;
    @Autowired TemplateService templates;
    @Autowired UserDirectory directory;

    private final ListAppender<ILoggingEvent> appender = new ListAppender<>();
    private final List<String> out = new ArrayList<>();

    @Test
    void bulkActionsOnA50kProject() throws Exception {
        List<Logger> loggers = List.of((Logger) LoggerFactory.getLogger("req.matrix"), (Logger) LoggerFactory.getLogger("req.link"));
        List<Level> before = loggers.stream().map(Logger::getLevel).toList();
        appender.start();
        for (Logger l : loggers) {
            l.setLevel(Level.DEBUG);
            l.addAppender(appender);
        }
        ProjectSeed seed = null;
        try {
            UserPrincipal admin = directory.principal(jdbc.sql("select id from app_user where login = 'admin'").query(Long.class).single());
            long p = projects.createProject("GT" + UUID.randomUUID().toString().substring(0, 6), "누락 정리 시간", null);
            seed = new ProjectSeed(jdbc, jsonMapper, projects, templates, admin, p);
            seed.seed();
            jdbc.sql("vacuum (analyze) item").update();
            jdbc.sql("vacuum (analyze) link").update();
            TestSession s = admin();
            String matrix = "/api/projects/" + p + "/trace-matrix";

            JsonNode view = gets(s, matrix, "before (no 해당 없음)");
            List<Long> gap = newWithoutReq(view);
            out.add("GAP_TIMING 요구사항 없는 신규 항목 before: %,d items, %,d of them top-level".formatted(gap.size(),
                    gap.stream().filter(id -> view.path("items").path(String.valueOf(id)).path("parentId").isNull()).count()));
            // The worst case: 2,450 children, none riding on a parent's link, so each is a link of its own.
            List<Long> children = gap.stream().filter(id -> !view.path("items").path(String.valueOf(id)).path("parentId").isNull()).toList();
            assertThat(children.size()).isGreaterThanOrEqualTo(N);
            List<Long> toLink = children.subList(0, N);
            List<Long> toSetAside = gap.stream().filter(id -> !toLink.contains(id)).limit(N).toList();
            assertThat(toSetAside).hasSize(N);
            long ba = seed.ids(ItemType.BA_REQ).get(0);

            timed("link " + N, () -> s.post("/api/projects/" + p + "/gaps/link", Map.of("reqId", ba, "itemIds", toLink)));
            timed("link " + N + " again (nothing to do)", () -> s.post("/api/projects/" + p + "/gaps/link", Map.of("reqId", ba, "itemIds", toLink)));
            timed("해당 없음 " + N, () -> s.post("/api/projects/" + p + "/not-applicable", Map.of("itemIds", toSetAside, "reason", "기술 항목")));
            timed("해당 없음 " + N + " again (nothing to do)",
                    () -> s.post("/api/projects/" + p + "/not-applicable", Map.of("itemIds", toSetAside, "reason", "기술 항목")));
            timed("해당 없음 " + N + " with a new reason",
                    () -> s.post("/api/projects/" + p + "/not-applicable", Map.of("itemIds", toSetAside, "reason", "공통 화면")));
            timed("누락으로 되돌리기 " + N, () -> s.post("/api/projects/" + p + "/not-applicable/undo", Map.of("itemIds", toSetAside)));
            timed("해당 없음 " + N + " once more", () -> s.post("/api/projects/" + p + "/not-applicable", Map.of("itemIds", toSetAside, "reason", "기술 항목")));

            JsonNode after = gets(s, matrix, "after (2,450 linked, 2,450 해당 없음)");
            List<Long> left = newWithoutReq(after);
            out.add("GAP_TIMING 요구사항 없는 신규 항목 after: %,d items (%,d fewer), 해당 없음 %,d".formatted(left.size(), gap.size() - left.size(),
                    after.path("notApplicable").size()));
            assertThat(after.path("notApplicable").size()).isEqualTo(N);
            assertThat(left).doesNotContainAnyElementsOf(toSetAside);
        } finally {
            for (int i = 0; i < loggers.size(); i++) {
                loggers.get(i).detachAppender(appender);
                loggers.get(i).setLevel(before.get(i));
            }
            out.forEach(System.out::println);
            if (seed != null) seed.delete();
        }
    }

    private static List<Long> newWithoutReq(JsonNode view) {
        List<Long> ids = new ArrayList<>();
        for (JsonNode g : view.path("gaps")) {
            if (g.path("gap").asString().equals("NEW_WITHOUT_REQ")) g.path("ids").forEach(id -> ids.add(id.asLong()));
        }
        return ids;
    }

    /** One request, timed, with the phases the server logged for it. */
    private void timed(String what, Supplier<TestResponse> request) {
        appender.list.clear();
        long t0 = System.nanoTime();
        TestResponse r = request.get();
        double ms = (System.nanoTime() - t0) / 1e6;
        assertThat(r.status()).as(what).isEqualTo(200);
        StringBuilder phases = new StringBuilder();
        for (ILoggingEvent e : appender.list) {
            String m = e.getFormattedMessage();
            if (m.startsWith("gap link") || m.startsWith("addTargets") || m.startsWith("not applicable")) phases.append(" | ").append(m);
        }
        out.add("GAP_TIMING %s: HTTP %.0f ms, answer %s%s".formatted(what, ms, new String(r.body()), phases));
    }

    /** One GET to build and size the view, then the rest timed with gzip; the server's phases of the last. */
    private JsonNode gets(TestSession s, String path, String what) throws Exception {
        List<Double> times = new ArrayList<>();
        JsonNode view = null;
        String phases = "";
        for (int run = 0; run < GETS; run++) {
            appender.list.clear();
            long t0 = System.nanoTime();
            TestResponse r = s.get(path, Map.of("Accept-Encoding", "gzip"));
            double ms = (System.nanoTime() - t0) / 1e6;
            assertThat(r.status()).isEqualTo(200);
            if (run == 0) {
                byte[] json;
                try (var in = new GZIPInputStream(new ByteArrayInputStream(r.body()))) {
                    json = in.readAllBytes();
                }
                view = jsonMapper.readTree(json);
                if (what.startsWith("after")) Files.write(Path.of("build", "trace-matrix-50k-after.json"), json);
                out.add("GAP_TIMING GET %s: JSON %,d bytes, gzipped %,d".formatted(what, json.length, r.body().length));
            } else {
                times.add(ms);
            }
            phases = appender.list.stream().map(ILoggingEvent::getFormattedMessage).filter(m -> m.startsWith("trace-matrix")).findFirst().orElse("");
        }
        double[] a = times.stream().mapToDouble(Double::doubleValue).sorted().toArray();
        out.add("GAP_TIMING GET %s warm (%d) p50 / p95 / max: %.1f / %.1f / %.1f ms | %s".formatted(what, a.length, a[a.length / 2],
                a[(int) Math.ceil(0.95 * a.length) - 1], a[a.length - 1], phases));
        return view;
    }
}

package req.analysis;

import static org.assertj.core.api.Assertions.assertThat;

import java.time.Duration;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.condition.EnabledIfEnvironmentVariable;
import org.springframework.beans.factory.annotation.Autowired;
import req.auth.UserDirectory;
import req.auth.UserPrincipal;
import req.doc.YProtocol.Synced;
import req.meta.ItemType;
import req.project.ProjectService;
import req.support.IntegrationTest;
import req.support.ProjectSeed;
import req.support.TestDocWs;
import req.support.TestResponse;
import req.support.TestSession;
import req.template.TemplateService;
import tools.jackson.databind.JsonNode;

/**
 * Brief A1 §5: 2,000 화면 with documents, 5 IO rows each and 2 사용 links each, brought into U1's 50,050-item project in
 * the background. Times the run, and what everyone else reads meanwhile against §6.14: the 화면 list GET (4,000 rows,
 * then 6,000), a document opened over /ws/doc until it is synced, and the bell's first page; the same reads before the
 * run are the baseline. Then the 화면 list with its 2,000 marks. Prints ANALYSIS_TIMING lines. Only with
 * IMPORT_TIMING_50K=1.
 */
@EnabledIfEnvironmentVariable(named = "IMPORT_TIMING_50K", matches = "1")
class AnalysisTimingTest extends IntegrationTest {

    private static final int SCREENS = 2_000;
    private static final int IO_ROWS = 5;
    private static final int BASELINE = 15;
    private static final Duration WAIT = Duration.ofSeconds(10);

    @Autowired ProjectService projects;
    @Autowired TemplateService templates;
    @Autowired UserDirectory directory;

    private final List<String> out = new ArrayList<>();

    @Test
    void twoThousandScreensImportWhileOthersReadInTime() throws Exception {
        UserPrincipal admin = directory.principal(jdbc.sql("select id from app_user where login = 'admin'").query(Long.class).single());
        long p = projects.createProject("AT" + UUID.randomUUID().toString().substring(0, 6), "현행 분석 시간", null);
        ProjectSeed seed = new ProjectSeed(jdbc, jsonMapper, projects, templates, admin, p);
        try {
            seed.seed();
            jdbc.sql("vacuum (analyze) item").update();
            jdbc.sql("vacuum (analyze) link").update();
            TestSession importer = admin();
            TestSession reader = admin();
            List<Long> seeded = seed.ids(ItemType.SCREEN);
            Reads base = new Reads();
            for (int i = 0; i < BASELINE + 3; i++) base.round(reader, p, seeded.get(i), i >= 3);

            Map<String, Object> file = file();
            byte[] json = jsonMapper.writeValueAsBytes(file);
            long t0 = System.nanoTime();
            TestResponse r = importer.post("/api/projects/" + p + "/analysis", file);
            assertThat(r.status()).as(String.valueOf(r.json())).isEqualTo(200);
            long checked = (System.nanoTime() - t0) / 1_000_000;
            long id = r.json().get("id").asLong();
            JsonNode run = r.json();
            Reads during = new Reads();
            int k = 0;
            while (!List.of("DONE", "FAILED", "INVALID").contains(run.get("state").asString())) {
                during.round(reader, p, seeded.get(BASELINE + 3 + k++ % (seeded.size() - BASELINE - 3)), true);
                run = reader.get("/api/analysis/" + id).json();
                assertThat((System.nanoTime() - t0) / 1_000_000_000).as("the run takes under 10 minutes").isLessThan(600);
            }
            long total = (System.nanoTime() - t0) / 1_000_000;
            assertThat(run.get("state").asString()).as(run.toString()).isEqualTo("DONE");
            JsonNode sum = run.get("summary");
            out.add(String.format("ANALYSIS_TIMING upload %,d bytes of JSON: %d 화면, %d IO rows, %d links, %d documents; check and queue %d ms; done %.1f s after the POST",
                    json.length, SCREENS, SCREENS * IO_ROWS, SCREENS * 2, SCREENS, checked, total / 1000.0));
            out.add("ANALYSIS_TIMING summary " + sum);
            assertThat(sum.get("created").asInt()).isEqualTo(SCREENS);
            assertThat(sum.get("links").asInt()).isEqualTo(SCREENS * 2);
            assertThat(sum.get("documents").asInt()).isEqualTo(SCREENS);
            out.add(base.line("before the run", BASELINE));
            out.add(during.line("during the run", during.list.size()));

            // the list now carries 2,000 marks
            long[] ms = new long[20];
            int bytes = 0;
            for (int i = -2; i < ms.length; i++) {
                long s0 = System.nanoTime();
                TestResponse l = reader.get("/api/projects/" + p + "/items?type=SCREEN", Map.of("Accept-Encoding", "gzip"));
                if (i >= 0) ms[i] = (System.nanoTime() - s0) / 1_000_000;
                bytes = l.body().length;
            }
            JsonNode list = reader.get("/api/projects/" + p + "/items?type=SCREEN").json();
            int marks = list.get("analysis").get("unreviewed").size();
            Arrays.sort(ms);
            out.add(String.format("ANALYSIS_TIMING 화면 list after: %d rows, %d marks, %,d bytes gzipped: p50=%d p95=%d max=%d ms",
                    list.get("items").size(), marks, bytes, ms[ms.length / 2], ms[(int) Math.ceil(ms.length * 0.95) - 1], ms[ms.length - 1]));
            assertThat(marks).isEqualTo(SCREENS);

            // §6.14 for everyone else while it runs: a document under 500 ms; the list GET (a part of the 1 s first screen) and the bell
            assertThat(during.list.size()).as("reads taken during the run").isGreaterThanOrEqualTo(10);
            assertThat(p95(during.doc)).isLessThan(500);
            assertThat(p95(during.list)).isLessThan(1000);
            assertThat(p95(during.bell)).isLessThan(100);
        } finally {
            out.forEach(System.out::println);
            jdbc.sql("delete from analysis_run where project_id = ?").param(p).update();
            // the documents the run wrote: the seed knows none
            for (String table : List.of("doc_update", "doc_snapshot")) {
                jdbc.sql("delete from " + table + " d using item i where d.item_id = i.id and i.project_id = ?").param(p).update();
            }
            seed.delete();
        }
    }

    private Map<String, Object> file() {
        List<Map<String, Object>> items = new ArrayList<>();
        for (int i = 0; i < SCREENS; i++) {
            String code = String.format("AS-%05d", i);
            String a = String.format("PGM-%05d", (i * 7) % 8_000);
            String b = String.format("PGM-%05d", (i * 13 + 1) % 8_000);
            Map<String, Object> fields = new LinkedHashMap<>();
            fields.put("화면유형", "조회");
            fields.put("content", "현행 화면 " + i + "의 내용입니다. 조건을 넣고 조회하면 목록이 나옵니다.");
            fields.put("menu_path", "업무 0 > 메뉴 " + (i % 40) + " > 화면 " + i);
            List<Map<String, Object>> children = new ArrayList<>();
            for (int c = 0; c < IO_ROWS; c++) {
                children.add(Map.of("code", "F" + c, "name", "필드 " + c, "fields", Map.of("입출력", c < 2 ? "입력" : "출력", "data_type", "VARCHAR", "length", 10 + c)));
            }
            Map<String, Object> it = new LinkedHashMap<>();
            it.put("file", "screens.json");
            it.put("type", "SCREEN");
            it.put("biz", "B0");
            it.put("code", code);
            it.put("name", "현행 화면 " + i);
            it.put("fields", fields);
            it.put("children", children);
            it.put("links", Map.of("사용", List.of(a, b)));
            it.put("document", document(code, a));
            items.add(it);
        }
        Map<String, Object> f = new LinkedHashMap<>();
        f.put("fileName", "analysis-2000.zip");
        f.put("format", "req-analysis/1");
        f.put("analyzedAt", "2026-12-01");
        f.put("items", items);
        return f;
    }

    /** About 1.5 KB of text a screen: a heading, a paragraph naming its program, and six more paragraphs. */
    private static Map<String, Object> document(String code, String pgm) {
        List<Object> blocks = new ArrayList<>();
        blocks.add(Map.of("type", "heading", "attrs", Map.of("level", 1), "content", List.of(Map.of("type", "text", "text", code))));
        blocks.add(Map.of("type", "paragraph", "content", List.of(Map.of("type", "text", "text", code + " 화면은 "),
                Map.of("type", "itemMention", "attrs", Map.of("id", -1, "label", pgm)), Map.of("type", "text", "text", "을 부릅니다."))));
        for (int i = 0; i < 6; i++) {
            blocks.add(Map.of("type", "paragraph", "content", List.of(Map.of("type", "text", "text",
                    "단계 " + (i + 1) + ". 사용자가 조건을 고르고 조회를 누르면 서버가 원장을 읽어 목록을 돌려줍니다. 목록의 행을 누르면 상세가 열립니다."))));
        }
        Map<String, Object> d = new LinkedHashMap<>();
        d.put("file", "docs/" + code + ".md");
        d.put("markdown", "# " + code + "\n\n" + code + " 화면은 [" + pgm + "](item:PROGRAM/" + pgm + ")을 부릅니다.\n");
        d.put("doc", Map.of("type", "doc", "content", blocks));
        d.put("refs", List.of(Map.of("id", -1, "type", "PROGRAM", "code", pgm)));
        return d;
    }

    /** Milliseconds of each read, one of each a round. */
    private final class Reads {
        final List<Long> list = new ArrayList<>();
        final List<Long> doc = new ArrayList<>();
        final List<Long> bell = new ArrayList<>();

        void round(TestSession s, long p, long screen, boolean keep) {
            long t = System.nanoTime();
            TestResponse l = s.get("/api/projects/" + p + "/items?type=SCREEN", Map.of("Accept-Encoding", "gzip"));
            assertThat(l.status()).isEqualTo(200);
            long listMs = (System.nanoTime() - t) / 1_000_000;
            t = System.nanoTime();
            try (TestDocWs ws = s.docWs(screen)) {
                ws.poll(Synced.class, WAIT);
            }
            long docMs = (System.nanoTime() - t) / 1_000_000;
            t = System.nanoTime();
            assertThat(s.get("/api/projects/" + p + "/notifications").status()).isEqualTo(200);
            long bellMs = (System.nanoTime() - t) / 1_000_000;
            if (!keep) return;
            list.add(listMs);
            doc.add(docMs);
            bell.add(bellMs);
        }

        String line(String when, int n) {
            return String.format("ANALYSIS_TIMING %s (%d rounds): 화면 list GET p50=%d p95=%d max=%d; document open p50=%d p95=%d max=%d; bell p50=%d p95=%d max=%d ms",
                    when, n, p50(list), p95(list), max(list), p50(doc), p95(doc), max(doc), p50(bell), p95(bell), max(bell));
        }
    }

    private static long p50(List<Long> ms) {
        return sorted(ms)[ms.size() / 2];
    }

    private static long p95(List<Long> ms) {
        return sorted(ms)[(int) Math.ceil(ms.size() * 0.95) - 1];
    }

    private static long max(List<Long> ms) {
        return sorted(ms)[ms.size() - 1];
    }

    private static long[] sorted(List<Long> ms) {
        long[] a = ms.stream().mapToLong(Long::longValue).toArray();
        Arrays.sort(a);
        return a;
    }
}

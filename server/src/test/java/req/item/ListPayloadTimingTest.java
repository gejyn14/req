package req.item;

import static org.assertj.core.api.Assertions.assertThat;

import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.function.Supplier;
import java.util.zip.Deflater;
import java.util.zip.GZIPInputStream;
import java.util.zip.GZIPOutputStream;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.condition.EnabledIfEnvironmentVariable;
import org.springframework.beans.factory.annotation.Autowired;
import req.attachment.AttachmentService;
import req.auth.UserDirectory;
import req.auth.UserPrincipal;
import req.comment.CommentService;
import req.common.GzipJson;
import req.impact.ImpactService;
import req.link.LinkService;
import req.meta.ItemType;
import req.project.ProjectService;
import req.support.IntegrationTest;
import req.support.ProjectSeed;
import req.support.TestResponse;
import req.support.TestSession;
import req.template.TemplateService;
import tools.jackson.databind.JsonNode;

/**
 * The largest lists of U1's 50,050-item project as a browser loads them: the 프로그램 list (8,000 rows, about 133,000
 * links), the 화면 IO list (12,000 rows, no links of its own) and the 화면 list (4,000 rows). Prints LIST_TIMING lines:
 * the GET with gzip, cold and warm, its bytes gzipped and plain; then for the 프로그램 list each phase of building the
 * answer on the server (the reads, the JSON, the gzip) and the bytes of each part of it. Writes the 프로그램 list's
 * JSON to build/list-50k-program.json for the browser's timing in perf.spec.ts. Only with IMPORT_TIMING_50K=1.
 */
@EnabledIfEnvironmentVariable(named = "IMPORT_TIMING_50K", matches = "1")
class ListPayloadTimingTest extends IntegrationTest {

    private static final int RUNS = 20;
    private static final Path PROGRAM_JSON = Path.of("build/list-50k-program.json");

    @Autowired ProjectService projects;
    @Autowired TemplateService templates;
    @Autowired UserDirectory directory;
    @Autowired ItemService items;
    @Autowired LinkService links;
    @Autowired CommentService comments;
    @Autowired AttachmentService attachments;
    @Autowired ImpactService impact;

    private final List<String> out = new ArrayList<>();

    @Test
    void theLargestListsOfA50kProject() throws IOException {
        UserPrincipal admin = directory.principal(jdbc.sql("select id from app_user where login = 'admin'").query(Long.class).single());
        long p = projects.createProject("LP" + UUID.randomUUID().toString().substring(0, 6), "목록 응답 크기", null);
        ProjectSeed seed = new ProjectSeed(jdbc, jsonMapper, projects, templates, admin, p);
        try {
            seed.seed();
            jdbc.sql("vacuum (analyze) item").update();
            jdbc.sql("vacuum (analyze) link").update();
            TestSession s = admin();
            for (ItemType type : List.of(ItemType.PROGRAM, ItemType.SCREEN_IO, ItemType.SCREEN)) gets(s, p, type);
            phases(p, ItemType.PROGRAM);
            parts(p, ItemType.PROGRAM);
            Files.write(PROGRAM_JSON, s.get("/api/projects/" + p + "/items?type=PROGRAM").body());
        } finally {
            out.forEach(System.out::println);
            seed.delete();
        }
    }

    private void gets(TestSession s, long p, ItemType type) throws IOException {
        String path = "/api/projects/" + p + "/items?type=" + type;
        long[] ms = new long[RUNS];
        long cold = 0;
        int gzip = 0;
        for (int i = -1; i < RUNS; i++) {
            long start = System.nanoTime();
            TestResponse r = s.get(path, Map.of("Accept-Encoding", "gzip"));
            long took = (System.nanoTime() - start) / 1_000_000;
            assertThat(r.status()).isEqualTo(200);
            assertThat(r.header("Content-Encoding")).isEqualTo("gzip");
            if (i < 0) cold = took;
            else ms[i] = took;
            gzip = r.body().length;
        }
        byte[] gz = s.get(path, Map.of("Accept-Encoding", "gzip")).body();
        JsonNode body;
        byte[] plain;
        try (var in = new GZIPInputStream(new ByteArrayInputStream(gz))) {
            plain = in.readAllBytes();
            body = jsonMapper.readTree(plain);
        }
        int rows = body.path("items").size();
        assertThat(rows).as("rows of the " + type + " list").isGreaterThan(1_000);
        Arrays.sort(ms);
        out.add("LIST_TIMING GET %s rows=%,d links=%,d ends=%,d plain=%,d bytes gzip=%,d bytes cold=%d ms warm p50=%d p95=%d max=%d ms".formatted(type, rows,
                body.path("links").size(), body.path("ends").size(), plain.length, gzip, cold, ms[RUNS / 2], ms[(int) Math.ceil(0.95 * RUNS) - 1], ms[RUNS - 1]));
    }

    /** Each part of building the answer, as the controller does it, warm: the medians and p95 of {@value #RUNS} runs. */
    private void phases(long p, ItemType type) {
        long[][] t = new long[7][RUNS];
        for (int i = 0; i < RUNS; i++) {
            List<ItemDto> rows = time(t[0], i, () -> items.list(p, type, null));
            var ls = time(t[1], i, () -> links.forList(p, type));
            var cc = time(t[2], i, () -> comments.openCounts(p, type, null));
            var ac = time(t[3], i, () -> attachments.counts(p, type, null));
            var ic = time(t[4], i, () -> impact.counts(p, type, null));
            var payload = new ListPayload(templates.resolve(p, type, null).version(), rows, ls.links(), ls.ends(), cc, ac, ic,
                    req.analysis.AnalysisService.ListMarks.NONE);
            byte[] json = time(t[5], i, () -> jsonMapper.writeValueAsBytes(payload));
            time(t[6], i, () -> gzip(json));
            assertThat(GzipJson.of(jsonMapper, payload).gzip()).isNotEmpty();
        }
        String[] names = {"items read", "links read", "comment counts", "attachment counts", "impact counts", "JSON", "gzip"};
        var line = new StringBuilder("LIST_TIMING phases " + type + " (p50 / p95 ms):");
        for (int k = 0; k < names.length; k++) {
            Arrays.sort(t[k]);
            line.append(" %s %.1f / %.1f;".formatted(names[k], t[k][RUNS / 2] / 1e6, t[k][(int) Math.ceil(0.95 * RUNS) - 1] / 1e6));
        }
        out.add(line.toString());
    }

    /** The plain and gzipped bytes of each top-level part of the answer, and of the items' fields. */
    private void parts(long p, ItemType type) {
        var linked = links.forList(p, type);
        var payload = new ListPayload(templates.resolve(p, type, null).version(), items.list(p, type, null), linked.links(), linked.ends(),
                comments.openCounts(p, type, null), attachments.counts(p, type, null), impact.counts(p, type, null),
                req.analysis.AnalysisService.ListMarks.NONE);
        JsonNode tree = jsonMapper.valueToTree(payload);
        var line = new StringBuilder("LIST_TIMING parts " + type + " (plain / gzip bytes):");
        for (var e : tree.properties()) {
            byte[] json = jsonMapper.writeValueAsBytes(e.getValue());
            line.append(" %s %,d / %,d;".formatted(e.getKey(), json.length, gzip(json).length));
        }
        List<JsonNode> fields = new ArrayList<>();
        tree.path("items").forEach(it -> fields.add(it.path("fields")));
        byte[] f = jsonMapper.writeValueAsBytes(fields);
        line.append(" of the items, their fields %,d / %,d".formatted(f.length, gzip(f).length));
        out.add(line.toString());
    }

    private static <T> T time(long[] into, int i, Supplier<T> work) {
        long start = System.nanoTime();
        T v = work.get();
        into[i] = System.nanoTime() - start;
        return v;
    }

    /** As GzipJson does it: the fastest level. */
    private static byte[] gzip(byte[] json) {
        var bytes = new ByteArrayOutputStream(64 * 1024);
        try (var gz = new GZIPOutputStream(bytes, 64 * 1024) {
            {
                def.setLevel(Deflater.BEST_SPEED);
            }
        }) {
            gz.write(json);
        } catch (IOException e) {
            throw new IllegalStateException(e);
        }
        return bytes.toByteArray();
    }
}

package req.mention;

import static org.assertj.core.api.Assertions.assertThat;

import java.lang.management.ManagementFactory;
import java.net.URLEncoder;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.UUID;
import java.util.function.Supplier;
import java.util.stream.Collectors;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.condition.EnabledIfEnvironmentVariable;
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

/**
 * Mentions on U1's 50,050-item project (every item's search text filled), over HTTP: the {@code #} picker's search for what a
 * writer types after it (p95 under 100 ms), a write of a BA 요구사항's 요구사항 with 10 item chips against one with none
 * (p95 within 20 ms of it), and the chips' refs batch for 50 ids. Prints MENTION_TIMING lines with the load average.
 * Only with IMPORT_TIMING_50K=1.
 */
@EnabledIfEnvironmentVariable(named = "IMPORT_TIMING_50K", matches = "1")
class MentionTimingTest extends IntegrationTest {

    private static final int RUNS = 40;
    private static final String[] QUERIES = {"증", "증거", "증거금 일", "증거금 일일 정산", "계좌별", "계좌별 거래 1", "내역 조회 42", "SCR-0", "SCR-012",
        "PGM-0042", "REQ-B-00", "거래 9"};

    @Autowired ProjectService projects;
    @Autowired TemplateService templates;
    @Autowired UserDirectory directory;

    @Test
    void pickerSearchWritesWithChipsAndTheRefsBatch() {
        UserPrincipal admin = directory.principal(jdbc.sql("select id from app_user where login = 'admin'").query(Long.class).single());
        long p = projects.createProject("MT" + UUID.randomUUID().toString().substring(0, 6).toUpperCase(), "멘션 시간", null);
        ProjectSeed seed = new ProjectSeed(jdbc, jsonMapper, projects, templates, admin, p);
        List<String> out = new ArrayList<>();
        try {
            seed.seed();
            jdbc.sql("""
                    update item set search_text = lower(code || ' ' || coalesce(name, '') || ' '
                      || coalesce((select string_agg(value, ' ') from jsonb_each_text(fields)), ''))
                    where project_id = ?""").param(p).update();
            jdbc.sql("vacuum (analyze) item").update();
            TestSession s = admin();

            List<Long> all = new ArrayList<>();
            for (String q : QUERIES) {
                String path = "/api/projects/" + p + "/search?q=" + URLEncoder.encode(q, StandardCharsets.UTF_8)
                        + "&comments=false&limit=8";
                TestResponse first = s.get(path);
                assertThat(first.status()).as(path).isEqualTo(200);
                long[] ms = time(RUNS / 4, () -> s.get(path));
                Arrays.stream(ms).forEach(all::add);
                out.add(String.format(Locale.ROOT, "MENTION_TIMING picker %-18s p50=%d ms p95=%d ms max=%d ms, %d found", "\"" + q + "\"", ms[ms.length / 2],
                        p95(ms), ms[ms.length - 1], first.json().get("items").size()));
            }
            long[] pick = all.stream().mapToLong(Long::longValue).sorted().toArray();
            out.add(String.format(Locale.ROOT, "MENTION_TIMING picker all %d reads: p50=%d ms p95=%d ms max=%d ms", pick.length, pick[pick.length / 2],
                    p95(pick), pick[pick.length - 1]));

            List<Long> screens = seed.ids(ItemType.SCREEN);
            List<Long> reqs = seed.ids(ItemType.BA_REQ);
            long plain = reqs.get(1);
            long chipped = reqs.get(2);
            List<Long> setA = screens.subList(100, 110);
            List<Long> setB = screens.subList(200, 210);
            long[] none = new long[RUNS];
            long[] ten = new long[RUNS];
            for (int i = -5; i < RUNS; i++) { // 5 warm-up rounds
                int k = i;
                long a = timeOne(() -> write(s, p, plain, body(k, List.of())));
                long b = timeOne(() -> write(s, p, chipped, body(k, k % 2 == 0 ? setA : setB)));
                if (i >= 0) {
                    none[i] = a;
                    ten[i] = b;
                }
            }
            Arrays.sort(none);
            Arrays.sort(ten);
            assertThat(jdbc.sql("select count(*) from item_mention where source_id = ?").param(chipped).query(Long.class).single()).isEqualTo(10);
            out.add(String.format(Locale.ROOT, "MENTION_TIMING write, no chip:   p50=%d ms p95=%d ms max=%d ms", none[RUNS / 2], p95(none), none[RUNS - 1]));
            out.add(String.format(Locale.ROOT, "MENTION_TIMING write, 10 chips:  p50=%d ms p95=%d ms max=%d ms", ten[RUNS / 2], p95(ten), ten[RUNS - 1]));

            String ids = screens.subList(1_000, 1_050).stream().map(String::valueOf).collect(Collectors.joining(","));
            String refs = "/api/projects/" + p + "/items/refs?ids=" + ids;
            assertThat(s.get(refs).json().size()).isEqualTo(50);
            long[] batch = time(RUNS, () -> s.get(refs));
            out.add(String.format(Locale.ROOT, "MENTION_TIMING refs, 50 ids:    p50=%d ms p95=%d ms max=%d ms", batch[RUNS / 2], p95(batch), batch[RUNS - 1]));
            out.add("MENTION_TIMING load average (1 min) %.2f on %d cores".formatted(ManagementFactory.getOperatingSystemMXBean().getSystemLoadAverage(),
                    Runtime.getRuntime().availableProcessors()));

            assertThat(p95(pick)).as("picker p95 ms").isLessThan(100);
            assertThat(p95(ten) - p95(none)).as("p95 ms a write's 10 chips add").isLessThanOrEqualTo(20);
        } finally {
            out.forEach(System.out::println);
            seed.delete();
        }
    }

    /** One paragraph: a line that changes each round, then each item as a chip. */
    private static Map<String, Object> body(int round, List<Long> items) {
        List<Object> content = new ArrayList<>();
        content.add(Map.of("type", "text", "text", "증거금 일일 정산 내역을 확인한다 " + round + " "));
        for (long id : items) content.add(Map.of("type", "itemMention", "attrs", Map.of("id", id, "label", "화면 " + id)));
        return Map.of("doc", Map.of("type", "doc", "content", List.of(Map.of("type", "paragraph", "content", content))));
    }

    private static TestResponse write(TestSession s, long p, long id, Object value) {
        TestResponse r = s.post("/api/projects/" + p + "/batch", Map.of("edits", List.of(Map.of("itemId", id, "field", "fields.content", "value", value))));
        assertThat(r.status()).isEqualTo(200);
        assertThat(r.json().get("rejected").size()).as(r.json().toString()).isZero();
        return r;
    }

    private static long timeOne(Runnable call) {
        long start = System.nanoTime();
        call.run();
        return (System.nanoTime() - start) / 1_000_000;
    }

    private static long[] time(int runs, Supplier<TestResponse> call) {
        long[] ms = new long[runs];
        for (int i = 0; i < runs; i++) {
            long start = System.nanoTime();
            TestResponse r = call.get();
            ms[i] = (System.nanoTime() - start) / 1_000_000;
            assertThat(r.status()).isEqualTo(200);
        }
        Arrays.sort(ms);
        return ms;
    }

    private static long p95(long[] sorted) {
        return sorted[(int) Math.ceil(sorted.length * 0.95) - 1];
    }
}

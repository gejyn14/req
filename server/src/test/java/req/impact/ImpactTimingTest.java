package req.impact;

import static org.assertj.core.api.Assertions.assertThat;

import java.time.Duration;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.condition.EnabledIfEnvironmentVariable;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.test.context.ActiveProfiles;
import org.springframework.test.context.TestPropertySource;
import req.auth.UserDirectory;
import req.auth.UserPrincipal;
import req.change.ChangeReactor;
import req.project.ProjectService;
import req.support.IntegrationTest;
import req.support.ProjectSeed;
import req.support.TestSession;
import req.support.TestWs;
import req.template.TemplateService;
import tools.jackson.databind.JsonNode;

/**
 * 영향확인 live (O7): on U1's 50,050-item project, with the lanes running as the e2e server runs them, a 신규 테이블 renamed
 * over the socket reaches a subscriber of the 프로그램 list as an {@code impact} message, p95 under 2 s from the rename's
 * ack. The tables are 40 of those a program uses, spread over the seed, and the one the most programs use when it is not
 * among them. Prints IMPACT_LIVE lines. Half a minute long: only with IMPORT_TIMING_50K=1.
 */
@EnabledIfEnvironmentVariable(named = "IMPORT_TIMING_50K", matches = "1")
@ActiveProfiles("e2e")
@TestPropertySource(properties = "req.changes.background=true")
class ImpactTimingTest extends IntegrationTest {

    private static final Duration WAIT = Duration.ofSeconds(30);
    private static final int SPREAD = 40;

    @Autowired ProjectService projects;
    @Autowired TemplateService templates;
    @Autowired UserDirectory directory;
    @Autowired ChangeReactor reactor;

    /** LiveQueueTest and ImpactNotesTimingTest share this context and stop its lanes after them. */
    @BeforeEach
    void startTheLanes() {
        reactor.start();
    }

    /** As in LiveQueueTest: running lanes would take rows that later tests assert on. */
    @AfterEach
    void stopTheLanes() {
        reactor.stop();
    }

    private record Table(long id, String code, int programs) {}

    private record Sample(Table table, long ms, int flagged) {}

    @Test
    void aNewTablesRenameReachesTheProgramListWithinTwoSeconds() {
        UserPrincipal admin = directory.principal(jdbc.sql("select id from app_user where login = 'admin'").query(Long.class).single());
        long p = projects.createProject("IT" + UUID.randomUUID().toString().substring(0, 6), "영향 실시간", null);
        ProjectSeed seed = new ProjectSeed(jdbc, jsonMapper, projects, templates, admin, p);
        List<String> out = new ArrayList<>();
        try {
            seed.seed();
            jdbc.sql("vacuum (analyze) item").update();
            jdbc.sql("vacuum (analyze) link").update();
            List<Sample> samples = measure(p, tables(p));
            report(samples, out);
            long p95 = percentile(samples.stream().mapToLong(Sample::ms).sorted().toArray(), 95);
            assertThat(p95).as("p95 ms from the rename's ack to the 프로그램 list's impact message").isLessThan(2000);
        } finally {
            out.forEach(System.out::println);
            seed.delete();
        }
    }

    /** SPREAD of the 신규 tables a live program uses, evenly over the seed, then the one the most programs use. */
    private List<Table> tables(long p) {
        List<Table> all = jdbc.sql("""
                select t.id, t.code, count(*)::int as programs from item t
                join link l on l.to_id = t.id and l.link_type = 'USES' join item g on g.id = l.from_id and g.item_type = 'PROGRAM' and g.deleted_at is null
                where t.project_id = ? and t.item_type = 'TABLE' and t.origin = 'NEW' and t.deleted_at is null
                group by t.id, t.code order by t.id""")
                .param(p).query((rs, n) -> new Table(rs.getLong(1), rs.getString(2), rs.getInt(3))).list();
        List<Table> picked = new ArrayList<>();
        for (int i = 0; i < SPREAD; i++) picked.add(all.get(i * all.size() / SPREAD));
        Table widest = all.stream().max(Comparator.comparingInt(Table::programs)).orElseThrow();
        if (!picked.contains(widest)) picked.add(widest);
        return picked;
    }

    private List<Sample> measure(long p, List<Table> tables) {
        TestSession s = admin();
        List<Sample> samples = new ArrayList<>();
        try (TestWs ws = s.ws()) {
            ws.send(Map.of("t", "hello", "build", "dev"));
            ws.poll("hello", WAIT);
            var sub = new LinkedHashMap<String, Object>();
            sub.put("t", "sub");
            sub.put("project", p);
            sub.put("type", "PROGRAM");
            sub.put("parent", null);
            ws.send(sub);
            ws.send(Map.of("t", "ping"));
            ws.poll("pong", WAIT);
            for (Table t : tables) {
                String op = UUID.randomUUID().toString();
                ws.send(Map.of("t", "batch", "op", op, "project", p,
                        "batch", Map.of("edits", List.of(Map.of("itemId", t.id(), "field", "name", "value", t.code() + " 수정 " + op)))));
                JsonNode ack = ws.poll("ack", WAIT);
                long acked = System.nanoTime();
                assertThat(ack.path("op").asString()).isEqualTo(op);
                assertThat(ack.path("rejected")).isEmpty();
                JsonNode impact = ws.poll("impact", WAIT);
                long ms = (System.nanoTime() - acked) / 1_000_000;
                assertThat(impact.path("type").asString()).isEqualTo("PROGRAM");
                samples.add(new Sample(t, ms, impact.path("counts").size()));
            }
        }
        return samples;
    }

    private static void report(List<Sample> samples, List<String> out) {
        long[] ms = samples.stream().mapToLong(Sample::ms).sorted().toArray();
        out.add("IMPACT_LIVE renames=%d p50=%d ms p95=%d ms max=%d ms".formatted(ms.length, percentile(ms, 50), percentile(ms, 95), ms[ms.length - 1]));
        Sample widest = samples.stream().max(Comparator.comparingInt((Sample x) -> x.table().programs())).orElseThrow();
        out.add("IMPACT_LIVE widest %s used by %d programs: %d ms, %d programs in the message"
                .formatted(widest.table().code(), widest.table().programs(), widest.ms(), widest.flagged()));
        for (Sample x : samples) {
            out.add("IMPACT_LIVE %s programs=%d ms=%d flagged=%d".formatted(x.table().code(), x.table().programs(), x.ms(), x.flagged()));
        }
    }

    private static long percentile(long[] sorted, int pct) {
        return sorted[Math.max(0, (int) Math.ceil(pct / 100.0 * sorted.length) - 1)];
    }
}

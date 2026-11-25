package req.impact;

import static org.assertj.core.api.Assertions.assertThat;

import java.time.Duration;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.condition.EnabledIfEnvironmentVariable;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.security.crypto.bcrypt.BCryptPasswordEncoder;
import org.springframework.test.context.ActiveProfiles;
import org.springframework.test.context.TestPropertySource;
import req.auth.UserDirectory;
import req.auth.UserPrincipal;
import req.change.ChangeReactor;
import req.meta.ItemType;
import req.project.ProjectService;
import req.support.IntegrationTest;
import req.support.ProjectSeed;
import req.support.TestResponse;
import req.support.TestSession;
import req.support.TestWs;
import req.template.TemplateService;
import tools.jackson.databind.JsonNode;

/**
 * On U1's 50,050-item project with the lanes running as the e2e server runs them: (1) the hub TBL-00002, renamed over the
 * socket, flags its 2,491 programs and writes one IMPACT note per owner; timed from the rename's ack to the 프로그램
 * list's {@code impact} message and to the inbox push of the owner with the most flagged items, both sent after the
 * IMPACT lane's one commit. (2) The 프로그램 list's load with its impactCounts, while those flags are open. Prints
 * IMPACT_NOTES and LIST_IMPACT lines. Only with IMPORT_TIMING_50K=1.
 */
@EnabledIfEnvironmentVariable(named = "IMPORT_TIMING_50K", matches = "1")
@ActiveProfiles("e2e")
@TestPropertySource(properties = "req.changes.background=true")
class ImpactNotesTimingTest extends IntegrationTest {

    private static final Duration WAIT = Duration.ofSeconds(30);
    private static final int RENAMES = 5;
    private static final int LOADS = 20;

    @Autowired ProjectService projects;
    @Autowired TemplateService templates;
    @Autowired UserDirectory directory;
    @Autowired ImpactService impact;
    @Autowired ChangeReactor reactor;

    /** ImpactTimingTest shares this context and stops its lanes after it. */
    @BeforeEach
    void startTheLanes() {
        reactor.start();
    }

    /** As in LiveQueueTest: running lanes would take rows that later tests assert on. */
    @AfterEach
    void stopTheLanes() {
        reactor.stop();
    }

    @Test
    void theHubsRenameWritesOneNotePerOwnerAndTheProgramListLoadsWithItsCounts() {
        UserPrincipal admin = directory.principal(jdbc.sql("select id from app_user where login = 'admin'").query(Long.class).single());
        long p = projects.createProject("IN" + UUID.randomUUID().toString().substring(0, 6), "영향 알림 시간", null);
        ProjectSeed seed = new ProjectSeed(jdbc, jsonMapper, projects, templates, admin, p);
        List<String> out = new ArrayList<>();
        try {
            seed.seed();
            jdbc.sql("vacuum (analyze) item").update();
            jdbc.sql("vacuum (analyze) link").update();
            long hub = jdbc.sql("select id from item where project_id = ? and code = 'TBL-00002'").param(p).query(Long.class).single();
            renames(p, hub, out);
            loads(p, out);
        } finally {
            out.forEach(System.out::println);
            seed.delete();
        }
    }

    private void renames(long p, long hub, List<String> out) {
        // Not the hub's own owner, whom the NOTIFY lane tells of the rename too: the push timed is the IMPACT note's.
        long busiest = jdbc.sql("""
                select g.owner_id from link l join item g on g.id = l.from_id
                where l.link_type = 'USES' and l.to_id = ? and g.item_type = 'PROGRAM' and g.deleted_at is null and g.owner_id is not null
                  and g.owner_id is distinct from (select owner_id from item where id = l.to_id)
                group by g.owner_id order by count(*) desc, g.owner_id limit 1""").param(hub).query(Long.class).single();
        // The seed's people have no password: this one gets one, at bcrypt cost 4 so signing in is quick.
        jdbc.sql("update app_user set password_hash = ? where id = ?").param(new BCryptPasswordEncoder(4).encode(PW)).param(busiest).update();
        String login = jdbc.sql("select login from app_user where id = ?").param(busiest).query(String.class).single();
        TestSession owner = anon();
        assertThat(owner.post("/api/auth/login", Map.of("login", login, "password", PW)).status()).isEqualTo(200);

        TestSession s = admin();
        try (TestWs ws = s.ws(); TestWs mine = owner.ws()) {
            for (TestWs w : List.of(ws, mine)) {
                w.send(Map.of("t", "hello", "build", "dev"));
                w.poll("hello", WAIT);
            }
            var sub = new LinkedHashMap<String, Object>();
            sub.put("t", "sub");
            sub.put("project", p);
            sub.put("type", "PROGRAM");
            sub.put("parent", null);
            ws.send(sub);
            ws.send(Map.of("t", "ping"));
            ws.poll("pong", WAIT);
            for (int run = 0; run < RENAMES; run++) {
                String op = UUID.randomUUID().toString();
                ws.send(Map.of("t", "batch", "op", op, "project", p,
                        "batch", Map.of("edits", List.of(Map.of("itemId", hub, "field", "name", "value", "공통코드 " + op)))));
                JsonNode ack = ws.poll("ack", WAIT);
                long acked = System.nanoTime();
                assertThat(ack.path("rejected")).isEmpty();
                JsonNode mark = ws.poll("impact", WAIT);
                long marked = System.nanoTime();
                JsonNode push = mine.poll("inbox", WAIT);
                long pushed = System.nanoTime();
                var notes = jdbc.sql("""
                        select count(*)::int, coalesce(max(count), 0), coalesce(sum(count), 0)::int from notification
                        where project_id = ? and kind = 'IMPACT' and item_id = ? and read_at is null""")
                        .param(p).param(hub).query((rs, n) -> new int[] {rs.getInt(1), rs.getInt(2), rs.getInt(3)}).single();
                out.add("IMPACT_NOTES run=%d mark=%d ms push=%d ms (owner's unread %d) notes=%d max per owner=%d flags owned=%d programs in mark=%d"
                        .formatted(run, (marked - acked) / 1_000_000, (pushed - acked) / 1_000_000, push.path("unread").asInt(), notes[0], notes[1],
                                notes[2], mark.path("counts").size()));
                assertThat(push.path("unread").asInt()).as("one note however many of the owner's items").isEqualTo(1);
                assertThat((pushed - acked) / 1_000_000).as("ms from the hub's rename to its busiest owner's push").isLessThan(2000);
            }
        }
    }

    private void loads(long p, List<String> out) {
        TestSession s = admin();
        long[] ms = new long[LOADS];
        long[] counts = new long[LOADS];
        int flagged = 0;
        int rows = 0;
        int bytes = 0;
        for (int i = 0; i < LOADS; i++) {
            long start = System.nanoTime();
            TestResponse r = s.get("/api/projects/" + p + "/items?type=PROGRAM");
            ms[i] = (System.nanoTime() - start) / 1_000_000;
            assertThat(r.status()).isEqualTo(200);
            JsonNode body = r.json();
            rows = body.path("items").size();
            flagged = body.path("impactCounts").size();
            bytes = r.body().length;
            start = System.nanoTime();
            impact.counts(p, ItemType.PROGRAM, null);
            counts[i] = (System.nanoTime() - start) / 1_000;
        }
        java.util.Arrays.sort(ms);
        java.util.Arrays.sort(counts);
        out.add("LIST_IMPACT PROGRAM rows=%d flagged=%d bytes=%d GET p50=%d ms p95=%d ms max=%d ms; impactCounts query p50=%.1f ms p95=%.1f ms"
                .formatted(rows, flagged, bytes, ms[LOADS / 2], ms[(int) Math.ceil(0.95 * LOADS) - 1], ms[LOADS - 1], counts[LOADS / 2] / 1000.0,
                        counts[(int) Math.ceil(0.95 * LOADS) - 1] / 1000.0));
        assertThat(flagged).as("the hub's programs are flagged while the list loads").isGreaterThan(2000);
    }
}

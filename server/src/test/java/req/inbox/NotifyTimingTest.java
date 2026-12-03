package req.inbox;

import static org.assertj.core.api.Assertions.assertThat;

import java.time.Duration;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.stream.IntStream;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.condition.EnabledIfEnvironmentVariable;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.security.crypto.bcrypt.BCryptPasswordEncoder;
import org.springframework.test.context.TestPropertySource;
import req.auth.Role;
import req.auth.UserDirectory;
import req.auth.UserPrincipal;
import req.change.ChangeReactor;
import req.flow.Action;
import req.flow.WorkflowService;
import req.item.Batch;
import req.item.BatchResult;
import req.item.ItemService;
import req.item.NewItem;
import req.link.LinkService;
import req.meta.ItemType;
import req.meta.LinkType;
import req.project.ProjectService;
import req.support.IntegrationTest;
import req.support.TestSession;
import req.support.TestWs;
import tools.jackson.databind.JsonNode;

/**
 * P5's widest everyday fan-out: a 현업 요구사항 refined by 50 BA 요구사항, each with its own owner and author, is
 * submitted; its STATUS note reaches all 100 of them, each with a socket open, p95 under 500 ms from the submit's commit,
 * with the lanes running as the e2e server runs them. Prints NOTIFY_TIMING lines. Only with IMPORT_TIMING_50K=1.
 */
@EnabledIfEnvironmentVariable(named = "IMPORT_TIMING_50K", matches = "1")
@TestPropertySource(properties = "req.changes.background=true")
class NotifyTimingTest extends IntegrationTest {

    private static final Duration WAIT = Duration.ofSeconds(30);
    private static final int NEIGHBOURS = 50;
    private static final int RUNS = 20;

    @Autowired ProjectService projects;
    @Autowired ItemService items;
    @Autowired LinkService links;
    @Autowired WorkflowService workflow;
    @Autowired UserDirectory directory;
    @Autowired ChangeReactor reactor;

    /** Another test of this configuration may have stopped the lanes of the cached context. */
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
    void aStatusChangeReachesAHundredRecipientsSocketsWithinHalfASecond() {
        UserPrincipal admin = directory.principal(jdbc.sql("select id from app_user where login = 'admin'").query(Long.class).single());
        long p = projects.createProject("NT" + UUID.randomUUID().toString().substring(0, 6), "알림 시간", null);
        projects.createBiz(p, "MG", "증거금");
        String author = uniqueLogin();
        createUser(author, Role.BUSINESS);
        UserPrincipal writer = directory.principal(jdbc.sql("select id from app_user where login = ?").param(author).query(Long.class).single());

        // Cost 4, not the server's 12: 100 sign-ins would otherwise take half a minute of hashing before anything is timed.
        String hash = new BCryptPasswordEncoder(4).encode(PW);
        String stem = "nt" + UUID.randomUUID().toString().substring(0, 6);
        List<String> logins = IntStream.range(0, 2 * NEIGHBOURS).mapToObj(k -> stem + "u" + k).toList();
        jdbc.sql("""
                insert into app_user (login, display_name, password_hash, role, must_change_password)
                select t.login, '받는 ' || t.login, ?, 'DEV', false from unnest(?::text[]) t(login)""")
                .param(hash).param(logins.toArray(String[]::new)).update();
        List<Long> people = logins.stream().map(l -> jdbc.sql("select id from app_user where login = ?").param(l).query(Long.class).single()).toList();

        List<Long> bas = create(admin, p, ItemType.BA_REQ, NEIGHBOURS, "BA");
        for (int k = 0; k < NEIGHBOURS; k++) {
            jdbc.sql("update item set owner_ids = array_remove(array[?::bigint], null), created_by = ? where id = ?").param(people.get(2 * k)).param(people.get(2 * k + 1)).param(bas.get(k))
                    .update();
        }
        List<Long> bizs = create(writer, p, ItemType.BIZ_REQ, RUNS, "현업");
        for (long biz : bizs) for (long ba : bas) links.add(admin, LinkType.REFINES, biz, ba, Map.of());
        // The setup told people things too: once the lanes are done with it, read, so run k leaves k unread.
        long deadline = System.nanoTime() + WAIT.toNanos();
        while (jdbc.sql("select count(*) from change_queue where project_id = ?").param(p).query(Long.class).single() > 0) {
            assertThat(System.nanoTime()).as("the lanes drain the setup").isLessThan(deadline);
            java.util.concurrent.locks.LockSupport.parkNanos(20_000_000);
        }
        jdbc.sql("update notification set read_at = now() where project_id = ? and read_at is null").param(p).update();

        List<TestWs> sockets = new ArrayList<>();
        List<Long> ms = new ArrayList<>();
        try {
            for (String login : logins) {
                TestSession s = anon();
                assertThat(s.post("/api/auth/login", Map.of("login", login, "password", PW)).status()).isEqualTo(200);
                TestWs ws = s.ws();
                ws.send(Map.of("t", "hello", "build", "dev"));
                ws.poll("hello", WAIT);
                sockets.add(ws);
            }
            for (int run = 0; run < RUNS; run++) {
                long start = System.nanoTime();
                workflow.act(writer, bizs.get(run), Action.SUBMIT, null, "작성중", null);
                long committed = System.nanoTime();
                for (TestWs ws : sockets) awaitUnread(ws, p, run + 1);
                long reached = System.nanoTime();
                ms.add((reached - committed) / 1_000_000);
                System.out.printf("NOTIFY_TIMING run=%d submit=%d ms all %d sockets=%d ms%n", run, (committed - start) / 1_000_000, sockets.size(),
                        (reached - committed) / 1_000_000);
            }
        } finally {
            sockets.forEach(TestWs::close);
        }
        assertThat(jdbc.sql("select count(distinct user_id) from notification where project_id = ? and kind = 'STATUS'").param(p).query(Integer.class)
                .single()).isEqualTo(2 * NEIGHBOURS);
        long[] sorted = ms.stream().mapToLong(Long::longValue).sorted().toArray();
        long p95 = sorted[(int) Math.ceil(0.95 * sorted.length) - 1];
        System.out.printf("NOTIFY_TIMING recipients=%d runs=%d p50=%d ms p95=%d ms max=%d ms%n", sockets.size(), RUNS, sorted[sorted.length / 2], p95,
                sorted[sorted.length - 1]);
        assertThat(p95).as("p95 ms from the submit's commit to the last of 100 sockets' inbox message").isLessThan(500);
    }

    private List<Long> create(UserPrincipal u, long p, ItemType type, int n, String name) {
        List<NewItem> news = IntStream.range(0, n).mapToObj(i -> {
            Map<String, Object> values = new HashMap<>(Map.of("name", name + " " + i, "biz", "MG"));
            if (type.hasWorkflow()) values.put("fields.content", name + " " + i + "의 내용");
            return new NewItem(type, null, null, values);
        }).toList();
        BatchResult r = items.apply(u, p, new Batch(news, List.of(), List.of(), List.of(), List.of()));
        assertThat(r.rejected()).isEmpty();
        return r.createdIds();
    }

    /** Until this socket is told it has {@code unread} unread notifications in the project. */
    private static void awaitUnread(TestWs ws, long p, int unread) {
        while (true) {
            JsonNode m = ws.poll("inbox", WAIT);
            if (m.path("project").asLong() == p && m.path("unread").asInt() >= unread) return;
        }
    }
}

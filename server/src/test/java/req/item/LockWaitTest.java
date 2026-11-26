package req.item;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.zaxxer.hikari.HikariDataSource;
import com.zaxxer.hikari.HikariPoolMXBean;
import java.sql.Connection;
import java.sql.PreparedStatement;
import java.time.Duration;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.CopyOnWriteArrayList;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;
import javax.sql.DataSource;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.context.ApplicationListener;
import org.springframework.context.ConfigurableApplicationContext;
import org.springframework.context.event.ApplicationEventMulticaster;
import org.springframework.context.support.AbstractApplicationContext;
import org.springframework.http.HttpStatus;
import req.auth.UserDirectory;
import req.auth.UserPrincipal;
import req.common.ApiException;
import req.flow.Action;
import req.flow.WorkflowService;
import req.meta.ItemType;
import req.project.ProjectService;
import req.support.IntegrationTest;
import req.support.TestResponse;
import req.support.TestSession;
import req.support.TestWs;
import tools.jackson.databind.JsonNode;

/**
 * A client batch that finds its list locked (an import holds it) gives its connection back while it waits, tries
 * again, and after {@code req.batch.lock-deadline} fails with 503 BUSY; an import waits as long as it takes.
 */
class LockWaitTest extends IntegrationTest {

    private static final Duration WAIT = Duration.ofSeconds(10);
    private static final String BUSY_MESSAGE = "다른 작업이 끝나기를 기다리는 중입니다. 잠시 후 다시 시도하세요.";

    @Autowired ItemService items;
    @Autowired WorkflowService workflow;
    @Autowired ProjectService projects;
    @Autowired UserDirectory directory;
    @Autowired DataSource dataSource;
    @Autowired ConfigurableApplicationContext context;

    private final ExecutorService virtualThreads = Executors.newVirtualThreadPerTaskExecutor();
    private final List<TestWs> sockets = new ArrayList<>();

    @AfterEach
    void restore() {
        items.lockWaits(env.getProperty("req.batch.lock-timeout", Duration.class), env.getProperty("req.batch.lock-deadline", Duration.class));
        sockets.forEach(TestWs::close);
        virtualThreads.shutdownNow();
    }

    private UserPrincipal adminUser() {
        return directory.principal(jdbc.sql("select id from app_user where login = 'admin'").query(Long.class).single());
    }

    private long newProject() {
        return projects.createProject("K" + UUID.randomUUID().toString().substring(0, 8), "잠금 대기", null);
    }

    private static Batch oneScreen(String name) {
        return new Batch(List.of(new NewItem(ItemType.SCREEN, null, null, Map.of("name", name))), List.of(), List.of(), List.of(), List.of());
    }

    /** A transaction holding a list's lock: its backend and, once it let go, when. */
    private static final class Holder {
        final CompletableFuture<Void> done = new CompletableFuture<>();
        volatile int pid;
        volatile long releasedAt = Long.MAX_VALUE;
    }

    /** Holds the list's advisory lock in a transaction of its own (one pool connection) for {@code d}, as an import does. */
    private Holder holdList(long p, Duration d) throws InterruptedException {
        Holder h = new Holder();
        CountDownLatch locked = new CountDownLatch(1);
        Thread.ofPlatform().daemon().start(() -> {
            try (Connection c = dataSource.getConnection()) {
                c.setAutoCommit(false);
                try (PreparedStatement st = c.prepareStatement("select pg_backend_pid(), pg_advisory_xact_lock(hashtextextended(?, 0))")) {
                    st.setString(1, BatchRun.listKey(p, ItemType.SCREEN, null));
                    try (var rs = st.executeQuery()) {
                        rs.next();
                        h.pid = rs.getInt(1);
                    }
                }
                locked.countDown();
                Thread.sleep(d.toMillis());
                h.releasedAt = System.nanoTime();
                c.commit();
                h.done.complete(null);
            } catch (Exception e) {
                h.done.completeExceptionally(e);
            }
        });
        assertThat(locked.await(10, TimeUnit.SECONDS)).isTrue();
        return h;
    }

    /** Holds the item's row lock in a transaction of its own for {@code d}, as a long batch over it does. */
    private Holder holdRow(long itemId, Duration d) throws InterruptedException {
        Holder h = new Holder();
        CountDownLatch locked = new CountDownLatch(1);
        Thread.ofPlatform().daemon().start(() -> {
            try (Connection c = dataSource.getConnection()) {
                c.setAutoCommit(false);
                try (PreparedStatement st = c.prepareStatement("select id from item where id = ? for update")) {
                    st.setLong(1, itemId);
                    st.executeQuery().close();
                }
                locked.countDown();
                Thread.sleep(d.toMillis());
                h.releasedAt = System.nanoTime();
                c.commit();
                h.done.complete(null);
            } catch (Exception e) {
                h.done.completeExceptionally(e);
            }
        });
        assertThat(locked.await(10, TimeUnit.SECONDS)).isTrue();
        return h;
    }

    private HikariPoolMXBean pool() throws Exception {
        return dataSource.unwrap(HikariDataSource.class).getHikariPoolMXBean();
    }

    /** One look at the pool and the database: pool connections in use, other backends inside a transaction. */
    private record Sample(long at, int active, long inTransaction) {}

    @Test
    void aClientBatchWaitsForTheListWithoutHoldingAConnection() throws Exception {
        items.lockWaits(Duration.ofMillis(100), Duration.ofSeconds(20));
        UserPrincipal admin = adminUser();
        long p = newProject();
        HikariPoolMXBean pool = pool();
        Holder holder = holdList(p, Duration.ofSeconds(3));
        int baseline = pool.getActiveConnections(); // the holder's

        long t0 = System.nanoTime();
        CompletableFuture<BatchResult> batch = CompletableFuture.supplyAsync(() -> items.apply(admin, p, oneScreen("기다림")), virtualThreads);
        List<Sample> samples = new ArrayList<>();
        while (!batch.isDone()) {
            int active = pool.getActiveConnections();
            // Client backends only: autovacuum workers also show a transaction, and a full suite's inserts start them.
            long inTx = jdbc.sql("select count(*) from pg_stat_activity where datname = current_database() and pid <> pg_backend_pid() "
                    + "and pid <> ? and backend_type = 'client backend' and xact_start is not null").param(holder.pid).query(Long.class).single();
            samples.add(new Sample(System.nanoTime(), active, inTx));
            Thread.sleep(5);
        }
        long ms = (System.nanoTime() - t0) / 1_000_000;
        holder.done.get(10, TimeUnit.SECONDS);

        BatchResult r = batch.get();
        assertThat(r.rejected()).isEmpty();
        assertThat(r.createdIds()).doesNotContainNull().hasSize(1);
        assertThat(ms).as("it waited for the lock").isGreaterThan(2_500);
        // only what was seen while the list was still locked
        List<Sample> held = samples.stream().filter(s -> s.at() < holder.releasedAt - 20_000_000L).toList();
        String seen = held.stream().map(s -> s.active() + "/" + s.inTransaction()).toList().toString();
        int tried = 0;
        while (tried < held.size() && held.get(tried).inTransaction() == 0) tried++;
        assertThat(tried).as("the batch waits on the lock inside a transaction (pool/transactions: %s)", seen).isLessThan(held.size());
        List<Sample> afterwards = held.subList(tried, held.size());
        assertThat(afterwards).as("between tries it holds no transaction (pool/transactions: %s)", seen)
                .anySatisfy(s -> assertThat(s.inTransaction()).isZero());
        assertThat(afterwards).as("between tries the pool has its connection back (baseline %d; pool/transactions: %s)", baseline, seen)
                .anySatisfy(s -> assertThat(s.active()).isLessThanOrEqualTo(baseline));
    }

    /**
     * At the configured lock-timeout and back-off (no test override), a batch waiting out a 6-second import holds a
     * connection for at most a quarter of the wait: 20 editors waiting on an import must not take the pool of 10.
     */
    @Test
    void atTheDefaultsAWaitingBatchHoldsAConnectionAQuarterOfTheTimeAtMost() throws Exception {
        UserPrincipal admin = adminUser();
        long p = newProject();
        Holder holder = holdList(p, Duration.ofSeconds(6));

        long t0 = System.nanoTime();
        CompletableFuture<BatchResult> batch = CompletableFuture.supplyAsync(() -> items.apply(admin, p, oneScreen("기본값")), virtualThreads);
        List<Sample> samples = new ArrayList<>();
        while (!batch.isDone()) {
            // Client backends only: autovacuum workers also show a transaction, and a full suite's inserts start them.
            long inTx = jdbc.sql("select count(*) from pg_stat_activity where datname = current_database() and pid <> pg_backend_pid() "
                    + "and pid <> ? and backend_type = 'client backend' and xact_start is not null").param(holder.pid).query(Long.class).single();
            samples.add(new Sample(System.nanoTime(), 0, inTx));
            Thread.sleep(50);
        }
        long ms = (System.nanoTime() - t0) / 1_000_000;
        holder.done.get(10, TimeUnit.SECONDS);

        BatchResult r = batch.get();
        assertThat(r.rejected()).isEmpty();
        assertThat(r.createdIds()).doesNotContainNull().hasSize(1);
        assertThat(ms).as("it waited for the lock").isGreaterThan(5_500);
        List<Sample> held = samples.stream().filter(s -> s.at() < holder.releasedAt - 20_000_000L).toList();
        long holding = held.stream().filter(s -> s.inTransaction() > 0).count();
        System.out.printf("LOCK_WAIT at the defaults: a connection held in %d of %d samples (%.0f%%) over %d ms; batch done after %d ms%n",
                holding, held.size(), 100.0 * holding / held.size(), (holder.releasedAt - t0) / 1_000_000, ms);
        assertThat(held).hasSizeGreaterThan(60);
        assertThat((double) holding / held.size()).as("share of samples with the waiting batch in a transaction").isLessThanOrEqualTo(0.25);
    }

    @Test
    void aClientBatchFailsBusyAfterTheDeadline() throws Exception {
        items.lockWaits(Duration.ofMillis(100), Duration.ofSeconds(1));
        UserPrincipal admin = adminUser();
        long p = newProject();

        Holder holder = holdList(p, Duration.ofSeconds(3));
        long t0 = System.nanoTime();
        assertThatThrownBy(() -> items.apply(admin, p, oneScreen("포기"))).isInstanceOfSatisfying(ApiException.class, e -> {
            assertThat(e.status()).isEqualTo(HttpStatus.SERVICE_UNAVAILABLE);
            assertThat(e.code()).isEqualTo("BUSY");
            assertThat(e.getMessage()).isEqualTo(BUSY_MESSAGE);
        });
        long ms = (System.nanoTime() - t0) / 1_000_000;
        assertThat(ms).as("gave up at the deadline").isBetween(900L, 2_500L);
        TestResponse rest = admin().post("/api/projects/" + p + "/batch", Map.of("creates", List.of(Map.of("type", "SCREEN"))));
        assertThat(rest.status()).isEqualTo(503);
        assertThat(rest.json().path("code").asString()).isEqualTo("BUSY");
        assertThat(rest.json().path("message").asString()).isEqualTo(BUSY_MESSAGE);
        holder.done.get(10, TimeUnit.SECONDS);
        assertThat(items.list(p, ItemType.SCREEN, null)).isEmpty();

        // Over the socket: the op is answered BUSY, and sent again once the list is free it runs (it is not remembered).
        TestWs ws = open(admin());
        holder = holdList(p, Duration.ofSeconds(3));
        String op = UUID.randomUUID().toString();
        Map<String, Object> msg = Map.of("t", "batch", "op", op, "project", p, "batch", Map.of("creates", List.of(Map.of("type", "SCREEN"))));
        ws.send(msg);
        JsonNode busy = ws.poll("error", WAIT);
        assertThat(busy.path("op").asString()).isEqualTo(op);
        assertThat(busy.path("code").asString()).isEqualTo("BUSY");
        assertThat(busy.path("message").asString()).isEqualTo(BUSY_MESSAGE);
        holder.done.get(10, TimeUnit.SECONDS);
        ws.send(msg);
        JsonNode ack = ws.poll("ack", WAIT);
        assertThat(ack.path("op").asString()).isEqualTo(op);
        assertThat(ack.path("createdIds").get(0).isIntegralNumber()).isTrue();
        assertThat(items.list(p, ItemType.SCREEN, null)).hasSize(1);
    }

    /** O2: a 진행 action waits for its item's row the way a client batch does, and answers BUSY at the same deadline. */
    @Test
    void aFlowActionRetriesAndFailsBusyLikeABatch() throws Exception {
        items.lockWaits(Duration.ofMillis(100), Duration.ofSeconds(1));
        UserPrincipal admin = adminUser();
        long p = newProject();
        long biz = projects.createBiz(p, "LW", "잠금 업무").id();
        long req = items.apply(admin, p, new Batch(List.of(new NewItem(ItemType.BIZ_REQ, null, null, Map.of("name", "현업 요구사항", "biz", biz,
                "fields.content", "잠금을 기다리는 요구사항"))),
                List.of(), List.of(), List.of(), List.of())).createdIds().getFirst();

        Holder holder = holdRow(req, Duration.ofSeconds(3));
        long t0 = System.nanoTime();
        assertThatThrownBy(() -> workflow.act(admin, req, Action.SUBMIT, null, "작성중", null)).isInstanceOfSatisfying(ApiException.class, e -> {
            assertThat(e.status()).isEqualTo(HttpStatus.SERVICE_UNAVAILABLE);
            assertThat(e.code()).isEqualTo("BUSY");
        });
        assertThat((System.nanoTime() - t0) / 1_000_000).as("gave up at the deadline").isBetween(900L, 2_500L);
        holder.done.get(10, TimeUnit.SECONDS);
        assertThat(items.get(req).status()).isEqualTo("작성중");

        items.lockWaits(Duration.ofMillis(100), Duration.ofSeconds(20));
        holder = holdRow(req, Duration.ofMillis(800));
        assertThat(workflow.act(admin, req, Action.SUBMIT, null, "작성중", null).status()).as("tried again once the row was free").isEqualTo("제출");
        holder.done.get(10, TimeUnit.SECONDS);
    }

    @Test
    void anImportWaitsAsLongAsItTakes() throws Exception {
        items.lockWaits(Duration.ofMillis(100), Duration.ofSeconds(1));
        UserPrincipal admin = adminUser();
        long p = newProject();
        Holder holder = holdList(p, Duration.ofSeconds(2));
        long t0 = System.nanoTime();
        BatchResult r = items.applyImport(admin, p, oneScreen("가져오기"));
        long ms = (System.nanoTime() - t0) / 1_000_000;
        holder.done.get(10, TimeUnit.SECONDS);
        assertThat(r.createdIds()).doesNotContainNull().hasSize(1);
        assertThat(ms).isGreaterThan(1_500);
    }

    @Test
    void socketAndRestBatchesRunOnVirtualThreads() throws Exception {
        UserPrincipal admin = adminUser();
        long p = newProject();
        List<Boolean> virtual = new CopyOnWriteArrayList<>();
        ApplicationListener<?> listener = ApplicationListener.forPayload((ItemsChangedEvent e) -> {
            if (e.projectId() == p) virtual.add(Thread.currentThread().isVirtual());
        });
        ApplicationEventMulticaster events = context.getBean(AbstractApplicationContext.APPLICATION_EVENT_MULTICASTER_BEAN_NAME,
                ApplicationEventMulticaster.class);
        events.addApplicationListener(listener);
        try {
            TestSession s = admin();
            TestWs ws = open(s);
            ws.send(Map.of("t", "batch", "op", UUID.randomUUID().toString(), "project", p,
                    "batch", Map.of("creates", List.of(Map.of("type", "SCREEN")))));
            ws.poll("ack", WAIT);
            assertThat(s.post("/api/projects/" + p + "/batch", Map.of("creates", List.of(Map.of("type", "SCREEN")))).status()).isEqualTo(200);
        } finally {
            events.removeApplicationListener(listener);
        }
        assertThat(virtual).containsExactly(true, true);
        assertThat(admin.id()).isPositive();
    }

    private TestWs open(TestSession s) {
        TestWs ws = s.ws();
        sockets.add(ws);
        ws.send(Map.of("t", "hello", "build", "dev"));
        ws.poll("hello", WAIT);
        return ws;
    }
}

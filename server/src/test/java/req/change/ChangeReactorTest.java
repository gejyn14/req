package req.change;

import static org.assertj.core.api.Assertions.assertThat;

import java.sql.Connection;
import java.sql.PreparedStatement;
import java.time.Duration;
import java.time.Instant;
import java.time.temporal.ChronoUnit;
import java.util.ArrayList;
import java.util.EnumMap;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.CyclicBarrier;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicInteger;
import javax.sql.DataSource;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.TransactionSynchronization;
import org.springframework.transaction.support.TransactionSynchronizationManager;
import org.springframework.transaction.support.TransactionTemplate;
import req.auth.UserDirectory;
import req.auth.UserPrincipal;
import req.item.Batch;
import req.item.ItemService;
import req.item.NewItem;
import req.meta.ItemType;
import req.project.ProjectService;
import req.support.IntegrationTest;
import tools.jackson.databind.json.JsonMapper;

/** The lanes drain the queue after commit, at startup, one row at a time when a pass fails, and never twice. */
class ChangeReactorTest extends IntegrationTest {

    @Autowired ChangeLog changeLog;
    @Autowired ChangeQueueRepository queue;
    @Autowired PlatformTransactionManager txManager;
    @Autowired ProjectService projects;
    @Autowired UserDirectory directory;
    @Autowired ItemService items;
    @Autowired DataSource dataSource;
    @Autowired JsonMapper json;

    private final List<ChangeReactor> started = new ArrayList<>();
    private UserPrincipal admin;
    private long p;
    private Instant start;

    @BeforeEach
    void setUp() {
        admin = directory.principal(jdbc.sql("select id from app_user where login = 'admin'").query(Long.class).single());
        p = projects.createProject("Q" + UUID.randomUUID().toString().substring(0, 8), "변경 큐", null);
        start = clock.instant().truncatedTo(ChronoUnit.MILLIS); // as the database keeps it
        clock.set(start);
        reactor(false).reactor.drainNow(); // what other tests left
    }

    @AfterEach
    void tearDown() {
        started.forEach(ChangeReactor::stop);
        clock.set(start);
    }

    private RecordingLanes reactor(boolean background) {
        RecordingLanes r = new RecordingLanes(queue, changeLog, txManager, clock, background);
        if (background) {
            r.reactor.start();
            started.add(r.reactor);
        }
        return r;
    }

    private void append(Change... changes) {
        new TransactionTemplate(txManager).executeWithoutResult(s -> {
            for (Change c : changes) changeLog.append(p, Cause.user(admin, clock.instant()), List.of(c));
        });
    }

    private long queued() {
        return jdbc.sql("select count(*) from change_queue where project_id = ?").param(p).query(Long.class).single();
    }

    private static void await(String what, Duration within, java.util.function.BooleanSupplier done) throws InterruptedException {
        long until = System.nanoTime() + within.toNanos();
        while (!done.getAsBoolean()) {
            assertThat(System.nanoTime()).as(what).isLessThan(until);
            Thread.sleep(5);
        }
    }

    @Test
    void aCommittedChangeIsTakenAtOnceAndNotBefore() throws Exception {
        RecordingLanes lanes = reactor(true);
        Change content = new Change.Content(1, ItemType.SCREEN, null);
        new TransactionTemplate(txManager).executeWithoutResult(s -> {
            changeLog.append(p, Cause.user(admin, clock.instant()), List.of(content));
            try {
                Thread.sleep(300);
            } catch (InterruptedException e) {
                throw new IllegalStateException(e);
            }
            assertThat(lanes.impact.of(p)).as("nothing is taken before the commit").isEmpty();
        });
        long committed = System.nanoTime();
        await("the lanes take the rows well before their poll", Duration.ofSeconds(1),
                () -> !lanes.impact.of(p).isEmpty() && !lanes.notifies.of(p).isEmpty());
        assertThat((System.nanoTime() - committed) / 1_000_000).isLessThan(ChangeReactor.POLL.toMillis());
        assertThat(lanes.impact.changesOf(p)).containsExactly(content);
        assertThat(lanes.notifies.changesOf(p)).containsExactly(content);
        assertThat(lanes.flow.of(p)).isEmpty();
        Queued q = lanes.impact.of(p).getFirst();
        assertThat(q.cause()).isEqualTo(new Cause(admin.id(), Origin.USER, start));
        assertThat(queued()).isZero();
    }

    /** Every edit wakes two lanes, so a wake must cost each lane one query of the queue, not a second one that finds it empty. */
    @Test
    void aWakeCostsALaneOneQueryWhenItsRowsFitInOnePass() throws Exception {
        Map<Lane, AtomicInteger> takes = new EnumMap<>(Lane.class);
        for (Lane l : Lane.values()) takes.put(l, new AtomicInteger());
        ChangeQueueRepository counting = new ChangeQueueRepository(jdbc, json) {
            @Override
            List<Taken> take(Lane lane, int max, Instant now) {
                takes.get(lane).incrementAndGet();
                return super.take(lane, max, now);
            }
        };
        RecordingLanes lanes = new RecordingLanes(counting, changeLog, txManager, clock, true);
        lanes.reactor.start();
        started.add(lanes.reactor);
        await("the startup passes ran", Duration.ofSeconds(1), () -> takes.values().stream().allMatch(n -> n.get() > 0));
        Thread.sleep(100);
        takes.values().forEach(n -> n.set(0));

        append(new Change.Content(3, ItemType.SCREEN, null));
        await("the lanes took the rows", Duration.ofSeconds(1), () -> !lanes.impact.of(p).isEmpty() && !lanes.notifies.of(p).isEmpty());
        Thread.sleep(300);
        Map<Lane, Integer> counted = new EnumMap<>(Lane.class);
        takes.forEach((l, n) -> counted.put(l, n.get()));
        assertThat(counted).as("queries of the queue per lane after one commit").isEqualTo(Map.of(Lane.FLOW, 0, Lane.IMPACT, 1, Lane.NOTIFY, 1));
    }

    /**
     * FLOW's reactions queue FLOW rows (a reopened BA 요구사항's Status settles its 현업 요구사항). The lane's own commit wakes
     * it, and after-commit work that blocks on the same thread (ListHub's broadcast) must not lose that wake to the poll.
     */
    @Test
    void aRowAPassQueuesForItsOwnLaneIsTakenAtOnce() throws Exception {
        Change first = new Change.Content(4, ItemType.BA_REQ, null);
        Change next = new Change.Status(4, ItemType.BA_REQ, "확인완료", "확인요청");
        RecordingLanes lanes = reactor(true);
        lanes.flow.inside = rows -> {
            if (rows.stream().noneMatch(q -> q.changes().contains(first))) return;
            changeLog.append(p, Cause.user(admin, clock.instant()), List.of(next));
            TransactionSynchronizationManager.registerSynchronization(new TransactionSynchronization() {
                @Override
                public void afterCommit() {
                    try {
                        Thread.sleep(1);
                    } catch (InterruptedException e) {
                        Thread.currentThread().interrupt();
                    }
                }
            });
        };
        append(first);
        long committed = System.nanoTime();
        await("FLOW took the row its own pass queued, well before its poll", Duration.ofSeconds(1), () -> lanes.flow.changesOf(p).contains(next));
        assertThat((System.nanoTime() - committed) / 1_000_000).isLessThan(ChangeReactor.POLL.toMillis());
    }

    @Test
    void rowsLeftBeforeStartupAreDrainedAtStartup() throws Exception {
        Change content = new Change.Content(2, ItemType.BA_REQ, null);
        append(content);
        assertThat(queued()).isEqualTo(3);
        RecordingLanes lanes = reactor(true);
        await("startup drains the queue", Duration.ofSeconds(1),
                () -> lanes.flow.of(p).size() + lanes.impact.of(p).size() + lanes.notifies.of(p).size() == 3);
        assertThat(lanes.flow.changesOf(p)).containsExactly(content);
        assertThat(queued()).isZero();
    }

    @Test
    void aThrowingHandlerParksOnlyItsRowAfterFiveAttempts() {
        RecordingLanes lanes = reactor(false);
        lanes.notifies.inside = rows -> {
            for (Queued q : rows) {
                if (q.changes().contains(new Change.Content(66, ItemType.SCREEN, null))) throw new IllegalStateException("no reaction for 66");
            }
        };
        append(new Change.Content(65, ItemType.SCREEN, null), new Change.Content(66, ItemType.SCREEN, null),
                new Change.Content(67, ItemType.SCREEN, null));

        lanes.reactor.drainNow();
        assertThat(lanes.notifies.changesOf(p)).containsExactly(new Change.Content(65, ItemType.SCREEN, null),
                new Change.Content(67, ItemType.SCREEN, null));
        assertThat(lanes.impact.of(p)).hasSize(3);
        assertThat(row()).isEqualTo(Map.of("attempts", 1, "not_before", start.plusSeconds(2), "parked", false));

        lanes.reactor.drainNow();
        assertThat(row()).as("not due again before its backoff").containsEntry("attempts", 1);
        for (int attempt = 2; attempt <= ChangeReactor.MAX_ATTEMPTS; attempt++) {
            clock.advance(Duration.ofMinutes(1));
            lanes.reactor.drainNow();
            assertThat(row()).containsEntry("attempts", attempt).containsEntry("parked", attempt == ChangeReactor.MAX_ATTEMPTS);
        }
        clock.advance(Duration.ofDays(1));
        lanes.reactor.drainNow();
        assertThat(row()).containsEntry("attempts", ChangeReactor.MAX_ATTEMPTS).containsEntry("parked", true);
        assertThat(jdbc.sql("select last_error from change_queue where project_id = ?").param(p).query(String.class).single())
                .contains("no reaction for 66");
        assertThat(lanes.notifies.changesOf(p)).hasSize(2);
        assertThat(lanes.impact.of(p)).hasSize(3);
    }

    /** The one row left in the project's queue. */
    private Map<String, Object> row() {
        return jdbc.sql("select attempts, not_before, not_before = 'infinity' as parked from change_queue where project_id = ?").param(p)
                .query((rs, n) -> {
                    Map<String, Object> m = new java.util.HashMap<>();
                    m.put("attempts", rs.getInt("attempts"));
                    m.put("parked", rs.getBoolean("parked"));
                    if (!rs.getBoolean("parked")) m.put("not_before", rs.getObject("not_before", java.time.OffsetDateTime.class).toInstant());
                    return m;
                }).single();
    }

    @Test
    void aLockWaitPostponesTheRowsWithoutAnAttempt() throws Exception {
        long screen = items.apply(admin, p, new Batch(List.of(new NewItem(ItemType.SCREEN, null, null, Map.of("name", "잠긴 화면"))),
                List.of(), List.of(), List.of(), List.of())).createdIds().getFirst();
        RecordingLanes lanes = reactor(false);
        lanes.impact.inside = rows -> jdbc.sql("select id from item where id = ? for update").param(screen).query(Long.class).list();
        append(new Change.Content(screen, ItemType.SCREEN, null));

        CountDownLatch locked = new CountDownLatch(1), release = new CountDownLatch(1);
        CompletableFuture<Void> holder = CompletableFuture.runAsync(() -> {
            try (Connection c = dataSource.getConnection()) {
                c.setAutoCommit(false);
                try (PreparedStatement st = c.prepareStatement("select id from item where id = ? for update")) {
                    st.setLong(1, screen);
                    st.executeQuery().close();
                }
                locked.countDown();
                release.await(10, TimeUnit.SECONDS);
                c.commit();
            } catch (Exception e) {
                throw new IllegalStateException(e);
            }
        });
        assertThat(locked.await(10, TimeUnit.SECONDS)).isTrue();
        long t0 = System.nanoTime();
        lanes.reactor.drainNow();
        long waited = (System.nanoTime() - t0) / 1_000_000;
        release.countDown();
        holder.get(10, TimeUnit.SECONDS);

        assertThat(waited).as("it waited for the lock about LOCK_WAIT").isBetween(150L, 2_000L);
        assertThat(lanes.impact.of(p)).isEmpty();
        assertThat(jdbc.sql("select attempts, not_before, last_error from change_queue where project_id = ? and lane = 'IMPACT'").param(p)
                .query((rs, n) -> List.of(rs.getInt("attempts"), rs.getObject("not_before", java.time.OffsetDateTime.class).toInstant(),
                        String.valueOf(rs.getString("last_error")))).single())
                .containsExactly(0, start.plus(ChangeReactor.POSTPONE), "null");
        assertThat(lanes.notifies.of(p)).as("the other lanes went on").hasSize(1);

        lanes.reactor.drainNow();
        assertThat(lanes.impact.of(p)).as("not due before the postponement ends").isEmpty();
        clock.advance(ChangeReactor.POSTPONE);
        lanes.reactor.drainNow();
        assertThat(lanes.impact.changesOf(p)).containsExactly(new Change.Content(screen, ItemType.SCREEN, null));
        assertThat(queued()).isZero();
    }

    @Test
    void twoDrainsNeverTakeTheSameRow() throws Exception {
        Change[] changes = new Change[200];
        for (int i = 0; i < changes.length; i++) changes[i] = new Change.Content(1_000 + i, ItemType.SCREEN, null);
        append(changes);
        Set<Long> ids = new HashSet<>(jdbc.sql("select id from change_queue where project_id = ? and lane = 'IMPACT'").param(p).query(Long.class).list());
        assertThat(ids).hasSize(200);

        // Each drain's first IMPACT pass waits, holding its rows, until the other has taken rows too.
        CyclicBarrier both = new CyclicBarrier(2);
        RecordingLanes a = reactor(false), b = reactor(false);
        for (RecordingLanes l : List.of(a, b)) {
            boolean[] first = {true};
            l.impact.inside = rows -> {
                if (!first[0]) return;
                first[0] = false;
                try {
                    both.await(5, TimeUnit.SECONDS);
                } catch (Exception e) {
                    throw new IllegalStateException("the other drain never got rows of its own", e);
                }
            };
        }
        CompletableFuture<Void> da = CompletableFuture.runAsync(() -> a.reactor.drainNow());
        CompletableFuture<Void> db = CompletableFuture.runAsync(() -> b.reactor.drainNow());
        da.get(30, TimeUnit.SECONDS);
        db.get(30, TimeUnit.SECONDS);

        Set<Long> byA = new HashSet<>(a.impact.of(p).stream().map(Queued::id).toList());
        Set<Long> byB = new HashSet<>(b.impact.of(p).stream().map(Queued::id).toList());
        assertThat(a.impact.of(p)).hasSameSizeAs(byA);
        assertThat(b.impact.of(p)).hasSameSizeAs(byB);
        assertThat(byA).doesNotContainAnyElementsOf(byB);
        Set<Long> all = new HashSet<>(byA);
        all.addAll(byB);
        assertThat(all).isEqualTo(ids);
        assertThat(queued()).isZero();
    }
}

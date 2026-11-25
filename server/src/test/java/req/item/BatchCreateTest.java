package req.item;

import static org.assertj.core.api.Assertions.assertThat;

import java.lang.reflect.InvocationTargetException;
import java.lang.reflect.Proxy;
import java.sql.Connection;
import java.sql.SQLException;
import java.time.Duration;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicInteger;
import javax.sql.DataSource;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.beans.factory.config.BeanPostProcessor;
import org.springframework.boot.test.context.TestConfiguration;
import org.springframework.context.annotation.Bean;
import org.springframework.jdbc.datasource.DelegatingDataSource;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.TransactionTemplate;
import req.auth.UserDirectory;
import req.auth.UserPrincipal;
import req.meta.ItemType;
import req.project.ProjectService;
import req.support.IntegrationTest;

/**
 * Large create batches: codes and sort keys worked out in memory must match what the database would say, the unique
 * code indexes still have the last word, and the number of statements does not grow with the number of rows.
 */
class BatchCreateTest extends IntegrationTest {

    @Autowired ItemService items;
    @Autowired ProjectService projects;
    @Autowired UserDirectory directory;
    @Autowired PlatformTransactionManager txManager;

    /** Counts the statements the armed thread prepares, through a wrapper around the application's DataSource. */
    @TestConfiguration(proxyBeanMethods = false)
    static class CountStatements {
        static final AtomicInteger count = new AtomicInteger();
        static volatile Thread armed;

        @Bean
        static BeanPostProcessor countingDataSource() {
            return new BeanPostProcessor() {
                @Override
                public Object postProcessAfterInitialization(Object bean, String name) {
                    return bean instanceof DataSource ds && !(bean instanceof DelegatingDataSource) ? new Counting(ds) : bean;
                }
            };
        }

        static final class Counting extends DelegatingDataSource {
            Counting(DataSource target) {
                super(target);
            }

            @Override
            public Connection getConnection() throws SQLException {
                return counted(super.getConnection());
            }

            @Override
            public Connection getConnection(String user, String password) throws SQLException {
                return counted(super.getConnection(user, password));
            }

            private static Connection counted(Connection c) {
                return (Connection) Proxy.newProxyInstance(BatchCreateTest.class.getClassLoader(), new Class<?>[] {Connection.class},
                        (proxy, method, args) -> {
                            String m = method.getName();
                            if (Thread.currentThread() == armed && (m.equals("prepareStatement") || m.equals("createStatement")
                                    || m.equals("prepareCall"))) {
                                count.incrementAndGet();
                            }
                            try {
                                return method.invoke(c, args);
                            } catch (InvocationTargetException e) {
                                throw e.getCause();
                            }
                        });
            }
        }
    }

    private UserPrincipal adminUser() {
        return directory.principal(jdbc.sql("select id from app_user where login = 'admin'").query(Long.class).single());
    }

    private long newProject() {
        return projects.createProject("C" + UUID.randomUUID().toString().substring(0, 8), "생성 배치", null);
    }

    private static NewItem screen(String code) {
        return new NewItem(ItemType.SCREEN, null, null, code == null ? Map.of("name", "자동") : Map.of("code", code, "name", code));
    }

    private static Batch creates(List<NewItem> n) {
        return new Batch(n, List.of(), List.of(), List.of(), List.of());
    }

    private List<String> codes(long p) {
        return items.list(p, ItemType.SCREEN, null).stream().map(ItemDto::code).toList();
    }

    @Test
    void codesCreatedEarlierInTheBatchAreTaken() {
        long p = newProject();
        UserPrincipal admin = adminUser();
        long parent = items.apply(admin, p, creates(List.of(screen("S1")))).createdIds().get(0);
        String scr = ItemType.SCREEN.autoPrefix();
        String io = ItemType.SCREEN_IO.autoPrefix();

        BatchResult r = items.apply(admin, p, creates(List.of(
                screen(null), // 0001
                screen(scr + "0002"), // typed in
                screen(null), // 0002 is taken by the row above: 0003
                new NewItem(ItemType.SCREEN, null, null, Map.of("code", "D1", "nope", "x")), // created, with a cell error
                screen("D1"), // taken by the row above
                new NewItem(ItemType.SCREEN_IO, parent, null, Map.of("code", "F1")),
                new NewItem(ItemType.SCREEN_IO, parent, null, Map.of("code", "F1")), // taken under the same parent
                new NewItem(ItemType.SCREEN_IO, parent, null, Map.of()))));

        assertThat(r.rejected()).extracting(Rejection::createIndex, Rejection::field, Rejection::code).containsExactly(
                org.assertj.core.groups.Tuple.tuple(3, "nope", "UNKNOWN_FIELD"),
                org.assertj.core.groups.Tuple.tuple(4, "code", "DUPLICATE_CODE"),
                org.assertj.core.groups.Tuple.tuple(6, "code", "DUPLICATE_CODE"));
        assertThat(r.createdIds()).hasSize(8);
        assertThat(r.createdIds().get(4)).isNull();
        assertThat(r.createdIds().get(6)).isNull();
        assertThat(r.changed()).extracting(ItemDto::code)
                .containsExactly(scr + "0001", scr + "0002", scr + "0003", "D1", "F1", io + "0001");
        assertThat(r.changed()).extracting(ItemDto::id).containsExactlyElementsOf(
                r.createdIds().stream().filter(java.util.Objects::nonNull).toList());
        assertThat(codes(p)).containsExactly("S1", scr + "0001", scr + "0002", scr + "0003", "D1");

        // The counter was written back where one increment per code would have left it.
        assertThat(jdbc.sql("select next_value from code_seq where project_id = ? and item_type = 'SCREEN'").param(p)
                .query(Long.class).single()).isEqualTo(4L);
        BatchResult next = items.apply(admin, p, creates(List.of(screen(null))));
        assertThat(next.changed()).extracting(ItemDto::code).containsExactly(scr + "0004");
    }

    @Test
    void aCodeAnotherTransactionCommitsMeanwhileIsADuplicateNotACrash() throws Exception {
        long p = newProject();
        UserPrincipal admin = adminUser();
        CountDownLatch inserted = new CountDownLatch(1);
        CountDownLatch commit = new CountDownLatch(1);
        TransactionTemplate tx = new TransactionTemplate(txManager);
        CompletableFuture<Void> other = CompletableFuture.runAsync(() -> tx.executeWithoutResult(s -> {
            jdbc.sql("insert into item (project_id, item_type, code, sort_key, created_by, updated_by) values (?, 'SCREEN', 'RACE', 'a0', ?, ?)")
                    .param(p).param(admin.id()).param(admin.id()).update();
            inserted.countDown();
            try {
                assertThat(commit.await(30, TimeUnit.SECONDS)).isTrue();
            } catch (InterruptedException e) {
                throw new IllegalStateException(e);
            }
        }));
        assertThat(inserted.await(10, TimeUnit.SECONDS)).isTrue();

        // The batch cannot see the uncommitted row, so it tries the insert and waits on the unique index.
        CompletableFuture<BatchResult> batch = CompletableFuture.supplyAsync(
                () -> items.apply(admin, p, creates(List.of(screen("R1"), screen("RACE"), screen("R2")))));
        long deadline = System.nanoTime() + Duration.ofSeconds(20).toNanos();
        while (jdbc.sql("select count(*) from pg_stat_activity where wait_event_type = 'Lock' and query like 'insert into item %'")
                .query(Long.class).single() == 0) {
            assertThat(System.nanoTime()).as("the batch waits on the other transaction's row").isLessThan(deadline);
            Thread.sleep(20);
        }
        commit.countDown();
        other.get(10, TimeUnit.SECONDS);

        BatchResult r = batch.get(20, TimeUnit.SECONDS);
        assertThat(r.rejected()).singleElement().satisfies(x -> {
            assertThat(x.createIndex()).isEqualTo(1);
            assertThat(x.code()).isEqualTo("DUPLICATE_CODE");
        });
        assertThat(r.createdIds().get(0)).isNotNull();
        assertThat(r.createdIds().get(1)).isNull();
        assertThat(r.createdIds().get(2)).isNotNull();
        assertThat(r.changed()).extracting(ItemDto::code).containsExactly("R1", "R2");
        assertThat(jdbc.sql("select count(*) from item where project_id = ? and code = 'RACE'").param(p).query(Long.class).single())
                .isEqualTo(1L);
    }

    @Test
    void appendedSortKeysIncreaseAfterTheExistingLastRow() {
        long p = newProject();
        UserPrincipal admin = adminUser();
        long a = items.apply(admin, p, creates(List.of(screen("A")))).createdIds().get(0);
        long b = items.apply(admin, p, creates(List.of(screen("B")))).createdIds().get(0);
        items.apply(admin, p, new Batch(List.of(), List.of(), List.of(), List.of(), List.of(new Move(a, b)))); // B, A: A is last
        String last = items.get(a).sortKey();

        List<NewItem> n = new ArrayList<>();
        for (int i = 0; i < 1_000; i++) n.add(screen(String.format("N%04d", i)));
        BatchResult r = items.apply(admin, p, creates(n));

        assertThat(r.rejected()).isEmpty();
        List<String> keys = r.changed().stream().map(ItemDto::sortKey).toList();
        assertThat(keys).hasSize(1_000);
        assertThat(keys.get(0)).isGreaterThan(last);
        for (int i = 1; i < keys.size(); i++) assertThat(keys.get(i)).isGreaterThan(keys.get(i - 1));
        List<String> expected = new ArrayList<>(List.of("B", "A"));
        n.forEach(x -> expected.add((String) x.values().get("code")));
        assertThat(codes(p)).containsExactlyElementsOf(expected);
    }

    @Test
    void positionsAfterAnItemSeeTheBatchsEarlierCreates() {
        long p = newProject();
        UserPrincipal admin = adminUser();
        long a = items.apply(admin, p, creates(List.of(screen("A")))).createdIds().get(0);
        BatchResult r = items.apply(admin, p, creates(List.of(
                screen("X1"),
                new NewItem(ItemType.SCREEN, null, a, Map.of("code", "Y1")), // between A and X1
                screen("X2"),
                new NewItem(ItemType.SCREEN, null, a, Map.of("code", "Y2")), // after Y1, still before X1
                new NewItem(ItemType.SCREEN, null, 999_999_999L, Map.of("code", "Z")), // no such item: appended
                screen("X3"))));
        assertThat(r.rejected()).isEmpty();
        assertThat(codes(p)).containsExactly("A", "Y1", "Y2", "X1", "X2", "Z", "X3");
    }

    @Test
    void statementsDoNotGrowWithTheRows() {
        UserPrincipal admin = adminUser();
        int small = statements(admin, 200);
        int large = statements(admin, 2_000);
        String counts = "statements for 200 creates: %d, for 2,000: %d".formatted(small, large);
        assertThat(small).as(counts).isLessThan(30);
        assertThat(large).as(counts).isLessThanOrEqualTo(small + 2_000 / BatchRun.INSERT_ROWS);
    }

    /** Statements one create batch of {@code n} screens (every other with an automatic code) runs. */
    private int statements(UserPrincipal admin, int n) {
        long p = newProject();
        List<NewItem> creates = new ArrayList<>();
        for (int i = 0; i < n; i++) {
            Map<String, Object> v = new HashMap<>(Map.of("name", "화면 " + i, "fields.menu_path", "메뉴>" + i));
            if (i % 2 == 0) v.put("code", String.format("K%05d", i));
            creates.add(new NewItem(ItemType.SCREEN, null, null, v));
        }
        CountStatements.count.set(0);
        CountStatements.armed = Thread.currentThread();
        BatchResult r;
        try {
            r = items.applyImport(admin, p, creates(creates));
        } finally {
            CountStatements.armed = null;
        }
        assertThat(r.rejected()).isEmpty();
        assertThat(r.changed()).hasSize(n);
        return CountStatements.count.get();
    }
}

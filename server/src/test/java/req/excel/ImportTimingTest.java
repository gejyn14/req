package req.excel;

import static org.assertj.core.api.Assertions.assertThat;

import java.sql.Connection;
import java.sql.PreparedStatement;
import java.sql.ResultSet;
import java.util.ArrayList;
import java.util.List;
import java.util.UUID;
import java.util.concurrent.atomic.AtomicBoolean;
import javax.sql.DataSource;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.condition.EnabledIfEnvironmentVariable;
import org.springframework.beans.factory.annotation.Autowired;
import req.meta.ItemType;

/**
 * How long a 50,000-row import holds the list: a CREATE commit, then an UPDATE commit of the same rows, each timed
 * with the list's locks watched from a second connection. Minutes long, so it runs only with IMPORT_TIMING_50K=1;
 * it prints IMPORT_TIMING_50K lines.
 */
@EnabledIfEnvironmentVariable(named = "IMPORT_TIMING_50K", matches = "1")
class ImportTimingTest extends ImportFixture {

    private static final int ROWS = 50_000;

    @Autowired
    DataSource dataSource;

    @BeforeEach
    void setUp() {
        setUpProject();
    }

    @Test
    void fiftyThousandRowCreateThenUpdate() throws Exception {
        ImportRequest r = req(ItemType.SCREEN, map(0, "code"), map(1, "name"), map(2, "fields.menu_path"));
        measure("CREATE", upload(admin, ItemType.SCREEN, workbook("")), r, ImportPreview.Summary::create);
        measure("UPDATE", upload(admin, ItemType.SCREEN, workbook(" 고침")), r, ImportPreview.Summary::update);
    }

    private static byte[] workbook(String suffix) {
        var rows = new ArrayList<List<Object>>();
        rows.add(row("화면ID", "화면명", "메뉴 경로"));
        for (int i = 0; i < ROWS; i++) rows.add(row(String.format("T%05d", i), "시간 재기 화면 " + i + suffix, "메뉴>" + i + suffix));
        return xlsx(sheet("대량", rows.toArray(List[]::new)));
    }

    private void measure(String what, UUID up, ImportRequest r, java.util.function.ToIntFunction<ImportPreview.Summary> count)
            throws Exception {
        long t0 = System.nanoTime();
        ImportPreview p = imports.preview(admin, up, r);
        long previewMs = ms(t0);
        assertThat(count.applyAsInt(p.summary())).isEqualTo(ROWS);

        LockWatch watch = new LockWatch(dataSource);
        Thread t = Thread.ofPlatform().start(watch);
        long t1 = System.nanoTime();
        ImportResult res;
        try {
            res = imports.commit(admin, up, r);
        } finally {
            watch.stop.set(true);
            t.join();
        }
        long commitMs = ms(t1);
        assertThat(count.applyAsInt(res.summary())).isEqualTo(ROWS);
        System.out.printf("IMPORT_TIMING_50K %s %,d rows: preview %,d ms; commit %,d ms; transaction %,d ms; advisory lock %,d ms; "
                        + "item rows locked for update %,d ms; item table written %,d ms (watched every %d ms, %,d samples)%n",
                what, ROWS, previewMs, commitMs, watch.longestTransactionMs, watch.advisory.ms(), watch.forUpdate.ms(), watch.written.ms(),
                LockWatch.EVERY_MS, watch.samples);
    }

    private static long ms(long since) {
        return (System.nanoTime() - since) / 1_000_000;
    }

    /** From when a lock was first seen held to when it was last seen held. */
    private static final class Window {
        long first = -1;
        long last = -1;

        void seen(boolean held, long now) {
            if (!held) return;
            if (first < 0) first = now;
            last = now;
        }

        long ms() {
            return first < 0 ? 0 : (last - first) / 1_000_000;
        }
    }

    /** Polls pg_locks and pg_stat_activity of every other backend until stopped. */
    private static final class LockWatch implements Runnable {
        static final int EVERY_MS = 5;
        final AtomicBoolean stop = new AtomicBoolean();
        final Window advisory = new Window();
        final Window forUpdate = new Window();
        final Window written = new Window();
        final DataSource dataSource;
        volatile long longestTransactionMs;
        volatile int samples;

        LockWatch(DataSource dataSource) {
            this.dataSource = dataSource;
        }

        @Override
        public void run() {
            String sql = """
                    select
                      exists (select 1 from pg_locks where pid <> pg_backend_pid() and granted and locktype = 'advisory'),
                      exists (select 1 from pg_locks where pid <> pg_backend_pid() and granted and locktype = 'relation'
                              and relation = 'item'::regclass and mode = 'RowShareLock'),
                      exists (select 1 from pg_locks where pid <> pg_backend_pid() and granted and locktype = 'relation'
                              and relation = 'item'::regclass and mode = 'RowExclusiveLock'),
                      coalesce((select max(extract(epoch from clock_timestamp() - xact_start) * 1000)::bigint from pg_stat_activity
                                where pid <> pg_backend_pid() and datname = current_database() and xact_start is not null
                                and state <> 'idle'), 0)
                    """;
            try (Connection c = dataSource.getConnection(); PreparedStatement st = c.prepareStatement(sql)) {
                c.setAutoCommit(true);
                while (!stop.get()) {
                    try (ResultSet rs = st.executeQuery()) {
                        rs.next();
                        long now = System.nanoTime();
                        advisory.seen(rs.getBoolean(1), now);
                        forUpdate.seen(rs.getBoolean(2), now);
                        written.seen(rs.getBoolean(3), now);
                        longestTransactionMs = Math.max(longestTransactionMs, rs.getLong(4));
                        samples++;
                    }
                    Thread.sleep(EVERY_MS);
                }
            } catch (Exception e) {
                throw new IllegalStateException(e);
            }
        }
    }
}

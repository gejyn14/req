package req.item;

import static org.assertj.core.api.Assertions.assertThat;

import ch.qos.logback.classic.Level;
import ch.qos.logback.classic.Logger;
import ch.qos.logback.classic.spi.ILoggingEvent;
import ch.qos.logback.core.read.ListAppender;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.function.Supplier;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.condition.EnabledIfEnvironmentVariable;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.context.annotation.Import;
import org.springframework.test.context.TestPropertySource;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.TransactionTemplate;
import req.auth.UserDirectory;
import req.auth.UserPrincipal;
import req.meta.ItemType;
import req.project.ProjectService;
import req.support.IntegrationTest;
import req.support.SqlRecorder;

/**
 * Where a client batch's time goes on a 50,000-item list: a one-row create (automatic and typed code), what reading a
 * scope's codes costs against probing a few of them (the basis of the probe threshold), a 5,000-row paste after the last
 * row, and 2,000- and 10,000-cell updates. Each prints WRITE_TIMING lines with BatchRun's phase timings and the
 * statements and rows the batch ran. Minutes long: only with IMPORT_TIMING_50K=1.
 */
@EnabledIfEnvironmentVariable(named = "IMPORT_TIMING_50K", matches = "1")
@Import(SqlRecorder.class)
@TestPropertySource(properties = SqlRecorder.POOL)
class WritePathTimingTest extends IntegrationTest {

    private static final int LIST = 50_000;
    private static final int RUNS = 21;

    @Autowired ItemService items;
    @Autowired ProjectService projects;
    @Autowired UserDirectory directory;
    @Autowired PlatformTransactionManager txManager;

    private final ListAppender<ILoggingEvent> appender = new ListAppender<>();
    private final List<String> out = new ArrayList<>();
    private UserPrincipal admin;
    private long p;

    @Test
    void writePathOnA50kList() {
        Logger logger = (Logger) LoggerFactory.getLogger(BatchRun.class);
        appender.start();
        Level before = logger.getLevel();
        logger.setLevel(Level.DEBUG);
        logger.addAppender(appender);
        try {
            admin = directory.principal(jdbc.sql("select id from app_user where login = 'admin'").query(Long.class).single());
            p = projects.createProject("WT" + UUID.randomUUID().toString().substring(0, 6), "쓰기 시간", null);
            seed();
            oneRowCreates();
            probeAgainstPrefetch();
            paste(5_000);
            updates(2_000);
            updates(10_000);
        } finally {
            logger.detachAppender(appender);
            logger.setLevel(before);
            out.forEach(System.out::println);
            jdbc.sql("delete from item_history where item_id in (select id from item where project_id = ?)").param(p).update();
            jdbc.sql("delete from item where project_id = ?").param(p).update();
        }
    }

    /** 50,000 screens W00000.. with valid sort keys (c + three base-62 digits), analyzed. */
    private void seed() {
        String digits = SortKeys.DIGITS;
        String[] codes = new String[LIST];
        String[] keys = new String[LIST];
        for (int i = 0; i < LIST; i++) {
            codes[i] = String.format("W%05d", i);
            keys[i] = "c" + digits.charAt(i / (62 * 62)) + digits.charAt(i / 62 % 62) + digits.charAt(i % 62);
        }
        jdbc.sql("""
                insert into item (project_id, item_type, code, name, sort_key, fields, search_text, created_by, updated_by)
                select ?, 'SCREEN', t.code, '화면 ' || t.code, t.key, jsonb_build_object('menu_path', '메뉴>' || t.code),
                  lower(t.code || ' 화면 ' || t.code || ' 메뉴>' || t.code), ?, ?
                from unnest(?::text[], ?::text[]) as t(code, key)""").param(p).param(admin.id()).param(admin.id()).param(codes).param(keys)
                .update();
        jdbc.sql("analyze item").update();
    }

    private static NewItem screen(String code, Long afterId) {
        Map<String, Object> v = new HashMap<>();
        v.put("name", "새 화면");
        if (code != null) v.put("code", code);
        return new NewItem(ItemType.SCREEN, null, afterId, v);
    }

    private static Batch creates(List<NewItem> n) {
        return new Batch(n, List.of(), List.of(), List.of(), List.of());
    }

    private void oneRowCreates() {
        items.apply(admin, p, creates(List.of(screen(null, null)))); // warm up
        for (String kind : new String[] {"automatic code", "typed code"}) {
            long[] ms = new long[RUNS];
            String phases = null;
            SqlRecorder.Recording<BatchResult> rec = null;
            for (int i = 0; i < RUNS; i++) {
                String code = kind.startsWith("typed") ? "N" + UUID.randomUUID().toString().substring(0, 8) : null;
                appender.list.clear();
                long t0 = System.nanoTime();
                SqlRecorder.Recording<BatchResult> r = SqlRecorder.record(() -> items.apply(admin, p, creates(List.of(screen(code, null)))));
                ms[i] = (System.nanoTime() - t0) / 1_000;
                assertThat(r.result().rejected()).isEmpty();
                if (i == RUNS / 2) {
                    rec = r;
                    phases = phases();
                }
            }
            Arrays.sort(ms);
            out.add("WRITE_TIMING 1-row create (%s) on a %,d-item list: median %.2f ms, min %.2f, max %.2f over %d runs; %d statements, %,d rows read; %s"
                    .formatted(kind, LIST, ms[RUNS / 2] / 1000.0, ms[0] / 1000.0, ms[RUNS - 1] / 1000.0, RUNS, rec.statements().size(), rec.rows(),
                            phases));
        }
    }

    /** What reading every live code of the scope costs against probing k of them (half taken, half free). */
    private void probeAgainstPrefetch() {
        String all = "select code from item where project_id = ? and item_type = 'SCREEN' and parent_id is null and deleted_at is null";
        long prefetch = median(() -> jdbc.sql(all).param(p).query(String.class).list().size());
        out.add("WRITE_TIMING read every live code of the %,d-item scope: median %.2f ms".formatted(LIST, prefetch / 1000.0));
        for (int k : new int[] {1, 8, 64, 256, 1_000, 2_000, 4_000, 16_000}) {
            String[] codes = new String[k];
            for (int i = 0; i < k; i++) codes[i] = i % 2 == 0 ? String.format("W%05d", (i * 7919) % LIST) : "FREE" + i;
            long probe = median(() -> jdbc.sql(all + " and code = any(?)").param(p).param(codes).query(String.class).list().size());
            out.add("WRITE_TIMING probe %,d codes: median %.2f ms".formatted(k, probe / 1000.0));
        }
    }

    private long median(Supplier<Integer> q) {
        q.get();
        long[] us = new long[11];
        for (int i = 0; i < us.length; i++) {
            long t0 = System.nanoTime();
            q.get();
            us[i] = (System.nanoTime() - t0) / 1_000;
        }
        Arrays.sort(us);
        return us[us.length / 2];
    }

    /** {@code n} creates of two values each, every one after the list's last row, as the grid pastes; rolled back. */
    private void paste(int n) {
        long last = jdbc.sql("select id from item where project_id = ? and deleted_at is null order by sort_key desc limit 1").param(p)
                .query(Long.class).single();
        List<NewItem> c = new ArrayList<>();
        for (int i = 0; i < n; i++) {
            c.add(new NewItem(ItemType.SCREEN, null, last, Map.of("name", "붙여넣기 " + i, "fields.menu_path", "메뉴>붙임" + i)));
        }
        timed("paste of %,d rows (%,d cells) after the last row".formatted(n, 2 * n), creates(c));
    }

    /** {@code cells} edits, name and menu path of the first cells/2 rows; rolled back. */
    private void updates(int cells) {
        List<Long> ids = jdbc.sql("select id from item where project_id = ? and deleted_at is null order by sort_key limit ?").param(p)
                .param(cells / 2).query(Long.class).list();
        List<FieldEdit> edits = new ArrayList<>();
        for (long id : ids) {
            edits.add(new FieldEdit(id, "name", "고친 이름 " + id));
            edits.add(new FieldEdit(id, "fields.menu_path", "고친 메뉴>" + id));
        }
        timed("update of %,d cells on %,d rows".formatted(edits.size(), ids.size()), new Batch(List.of(), edits, List.of(), List.of(), List.of()));
    }

    private void timed(String what, Batch b) {
        new TransactionTemplate(txManager).executeWithoutResult(status -> {
            appender.list.clear();
            long t0 = System.nanoTime();
            SqlRecorder.Recording<BatchResult> r = SqlRecorder.record(() -> items.apply(admin, p, b));
            long ms = (System.nanoTime() - t0) / 1_000_000;
            assertThat(r.result().rejected()).isEmpty();
            out.add("WRITE_TIMING %s: %,d ms; %,d statements, %,d rows read; %s".formatted(what, ms, r.statements().size(), r.rows(), phases()));
            status.setRollbackOnly();
        });
    }

    private String phases() {
        return appender.list.stream().map(ILoggingEvent::getFormattedMessage).filter(m -> m.startsWith("batch ")).findFirst()
                .map(m -> m.substring(m.indexOf(" in ") + 1)).orElse("(no timing line)");
    }
}

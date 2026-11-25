package req.item;

import static org.assertj.core.api.Assertions.assertThat;

import ch.qos.logback.classic.Level;
import ch.qos.logback.classic.Logger;
import ch.qos.logback.classic.spi.ILoggingEvent;
import ch.qos.logback.core.read.ListAppender;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.condition.EnabledIfEnvironmentVariable;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.TransactionTemplate;
import req.auth.UserDirectory;
import req.auth.UserPrincipal;
import req.meta.ItemType;
import req.project.ProjectService;
import req.support.IntegrationTest;

/**
 * Where the time of a large create batch goes: 5,000, 20,000 and 50,000 screens, each batch in a transaction that is
 * rolled back after, with BatchRun's phase timings (its DEBUG line) and, still inside that transaction, EXPLAIN ANALYZE
 * of the per-row lookups the create path used to run (code taken, last sort key; before and after ANALYZE) and of a
 * history insert (whose foreign-key checks it times). Minutes long: only with IMPORT_TIMING_50K=1.
 */
@EnabledIfEnvironmentVariable(named = "IMPORT_TIMING_50K", matches = "1")
class BatchCreateTimingTest extends IntegrationTest {

    @Autowired ItemService items;
    @Autowired ProjectService projects;
    @Autowired UserDirectory directory;
    @Autowired PlatformTransactionManager txManager;

    @Test
    void createBatchesOfGrowingSize() {
        Logger logger = (Logger) LoggerFactory.getLogger(BatchRun.class);
        ListAppender<ILoggingEvent> appender = new ListAppender<>();
        appender.start();
        Level before = logger.getLevel();
        logger.setLevel(Level.DEBUG);
        logger.addAppender(appender);
        try {
            for (int n : new int[] {5_000, 20_000, 50_000}) profile(n, appender);
        } finally {
            logger.detachAppender(appender);
            logger.setLevel(before);
        }
    }

    private void profile(int n, ListAppender<ILoggingEvent> appender) {
        UserPrincipal admin = directory.principal(jdbc.sql("select id from app_user where login = 'admin'").query(Long.class).single());
        long project = projects.createProject("B" + UUID.randomUUID().toString().substring(0, 8), "시간 재기", null);
        List<NewItem> creates = new ArrayList<>();
        for (int i = 0; i < n; i++) {
            creates.add(new NewItem(ItemType.SCREEN, null, null, Map.of("code", String.format("B%05d", i), "name", "배치 화면 " + i,
                    "fields.menu_path", "메뉴>" + i)));
        }
        Batch batch = new Batch(creates, List.of(), List.of(), List.of(), List.of());
        appender.list.clear();
        List<String> out = new ArrayList<>();
        TransactionTemplate tx = new TransactionTemplate(txManager);
        tx.executeWithoutResult(status -> {
            long t0 = System.nanoTime();
            BatchResult res = items.applyImport(admin, project, batch);
            long ms = (System.nanoTime() - t0) / 1_000_000;
            assertThat(res.rejected()).isEmpty();
            out.add("BATCH_TIMING n=%,d: applyImport %,d ms; %s".formatted(n, ms,
                    appender.list.stream().map(ILoggingEvent::getFormattedMessage).filter(m -> m.startsWith("batch ")).findFirst()
                            .orElse("(no timing line)")));
            String code = String.format("B%05d", n / 2);
            out.add("-- codeTaken, custom plan");
            out.addAll(explain("explain (analyze, buffers) select exists (select 1 from item where project_id = " + project
                    + " and item_type = 'SCREEN' and parent_id is null and code = '" + code + "' and deleted_at is null and id <> 0)"));
            out.add("-- lastSortKey, custom plan");
            out.addAll(explain("explain (analyze, buffers) select sort_key from item where project_id = " + project
                    + " and item_type = 'SCREEN' and parent_id is null and deleted_at is null order by sort_key desc limit 1"));
            jdbc.sql("set local plan_cache_mode = force_generic_plan").update();
            jdbc.sql("prepare p_taken(bigint, text, text, bigint) as select exists (select 1 from item where project_id = $1 "
                    + "and item_type = $2 and parent_id is null and code = $3 and deleted_at is null and id <> $4)").update();
            jdbc.sql("prepare p_last(bigint, text) as select sort_key from item where project_id = $1 and item_type = $2 "
                    + "and parent_id is null and deleted_at is null order by sort_key desc limit 1").update();
            out.add("-- codeTaken, generic plan");
            out.addAll(explain("explain (analyze, buffers) execute p_taken(" + project + ", 'SCREEN', '" + code + "', 0)"));
            out.add("-- lastSortKey, generic plan");
            out.addAll(explain("explain (analyze, buffers) execute p_last(" + project + ", 'SCREEN')"));
            jdbc.sql("deallocate p_taken").update();
            jdbc.sql("deallocate p_last").update();
            jdbc.sql("set local plan_cache_mode = auto").update();
            jdbc.sql("analyze item").update();
            out.add("-- codeTaken after ANALYZE item in the same transaction (the planner now knows the rows)");
            out.addAll(explain("explain (analyze, buffers) select exists (select 1 from item where project_id = " + project
                    + " and item_type = 'SCREEN' and parent_id is null and code = '" + code + "' and deleted_at is null and id <> 0)"));
            out.add("-- 2,000 more history rows of this batch's items (their foreign-key checks are the trigger lines)");
            out.addAll(explain("explain (analyze) insert into item_history (item_id, batch_id, changed_by, changed_at, op) "
                    + "select id, gen_random_uuid(), created_by, now(), 'UPDATE' from item where project_id = " + project + " limit 2000"));
            status.setRollbackOnly();
        });
        out.forEach(System.out::println);
    }

    private List<String> explain(String sql) {
        return jdbc.sql(sql).query(String.class).list().stream().map(l -> "   " + l).toList();
    }
}

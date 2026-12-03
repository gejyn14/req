package req.impact;

import static org.assertj.core.api.Assertions.assertThat;

import java.lang.management.ManagementFactory;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;
import java.util.UUID;
import java.util.function.Supplier;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.condition.EnabledIfEnvironmentVariable;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.context.ApplicationContext;
import req.auth.Role;
import req.auth.UserDirectory;
import req.auth.UserPrincipal;
import req.change.LaneHandler;
import req.change.RecordingLanes;
import req.inbox.Inbox;
import req.inbox.TodoService;
import req.item.Batch;
import req.item.FieldEdit;
import req.item.ItemService;
import req.project.ProjectService;
import req.spec.DevSpecService;
import req.support.IntegrationTest;
import req.support.ProjectSeed;
import req.template.TemplateService;

/**
 * D1 at 50,050 items: a 테이블 change of 50 컬럼 (the batch, then IMPACT and NOTIFY writing its flags and notes), and what
 * the 개발자 of the 프로그램 that uses the most 테이블 reads after it: the bell's first page, 내 할 일 and the 프로그램's
 * spec, warm, through the services. Prints D1_TIMING lines with the load average. Only with IMPORT_TIMING_50K=1.
 */
@EnabledIfEnvironmentVariable(named = "IMPORT_TIMING_50K", matches = "1")
class ChangeSummaryTimingTest extends IntegrationTest {

    private static final int COLUMNS = 50;
    private static final int WRITES = 10;
    private static final int READS = 20;

    @Autowired ProjectService projects;
    @Autowired TemplateService templates;
    @Autowired UserDirectory directory;
    @Autowired ItemService items;
    @Autowired Inbox inbox;
    @Autowired TodoService todos;
    @Autowired DevSpecService specs;
    @Autowired ImpactService impact;
    @Autowired List<LaneHandler> lanes;
    @Autowired ApplicationContext context;

    private final List<String> out = new ArrayList<>();

    @Test
    void aFiftyColumnChangeAndWhatItsDeveloperReads() {
        UserPrincipal admin = directory.principal(jdbc.sql("select id from app_user where login = 'admin'").query(Long.class).single());
        long p = projects.createProject("CS" + UUID.randomUUID().toString().substring(0, 6), "변경 요약 시간", null);
        ProjectSeed seed = new ProjectSeed(jdbc, jsonMapper, projects, templates, admin, p);
        try {
            seed.seed();
            String login = uniqueLogin();
            createUser(login, Role.DEV);
            UserPrincipal dev = directory.principal(jdbc.sql("select id from app_user where login = ?").param(login).query(Long.class).single());
            long program = jdbc.sql("""
                    select l.from_id from link l join item f on f.id = l.from_id and f.item_type = 'PROGRAM'
                      join item t on t.id = l.to_id and t.item_type = 'TABLE'
                    where l.project_id = ? and l.link_type = 'USES' group by l.from_id order by count(*) desc, l.from_id limit 1""")
                    .param(p).query(Long.class).single();
            int tables = jdbc.sql("select count(*) from link l join item t on t.id = l.to_id and t.item_type = 'TABLE' where l.from_id = ? and l.link_type = 'USES'")
                    .param(program).query(Integer.class).single();
            long table = jdbc.sql("select l.to_id from link l join item t on t.id = l.to_id and t.item_type = 'TABLE' where l.from_id = ? and l.link_type = 'USES' order by l.to_id limit 1")
                    .param(program).query(Long.class).single();
            jdbc.sql("update item set owner_ids = array_remove(array[?::bigint], null) where id = ?").param(dev.id()).param(program).update();
            jdbc.sql("update item set origin = 'NEW' where id = ? or parent_id = ?").param(table).param(table).update();
            int had = jdbc.sql("select count(*) from item where parent_id = ? and deleted_at is null").param(table).query(Integer.class).single();
            if (had < COLUMNS) {
                jdbc.sql("""
                        insert into item (project_id, item_type, code, name, biz_id, origin, parent_id, sort_key, fields, created_by, updated_by)
                        select t.project_id, 'TABLE_COLUMN', 'D1_' || lpad(g::text, 3, '0'), '컬럼 ' || g, t.biz_id, 'NEW', t.id, 'z' || lpad(g::text, 6, '0'),
                          jsonb_build_object('data_type', 'VARCHAR2'), ?, ?
                        from item t cross join generate_series(1, ?) g where t.id = ?""")
                        .param(admin.id()).param(admin.id()).param(COLUMNS - had).param(table).update();
            }
            List<Long> columns = jdbc.sql("select id from item where parent_id = ? and deleted_at is null order by sort_key limit ?")
                    .param(table).param(COLUMNS).query(Long.class).list();
            jdbc.sql("vacuum (analyze) item").update();
            jdbc.sql("vacuum (analyze) link").update();
            String code = jdbc.sql("select code from item where id = ?").param(program).query(String.class).single();
            out.add("D1_TIMING seed: %,d items, %,d links; %s uses %d 테이블".formatted(count("item", p), count("link", p), code, tables));

            RecordingLanes run = RecordingLanes.with(context, lanes.toArray(LaneHandler[]::new));
            run.drainNow();
            long[] apply = new long[WRITES];
            long[] notes = new long[WRITES];
            for (int w = 0; w < WRITES; w++) {
                clock.advance(java.time.Duration.ofMinutes(20));
                String length = String.valueOf(20 + w);
                List<FieldEdit> edits = columns.stream().map(c -> new FieldEdit(c, "fields.length", length)).toList();
                long t0 = System.nanoTime();
                assertThat(items.apply(admin, p, new Batch(List.of(), edits, List.of(), List.of(), List.of())).rejected()).isEmpty();
                long t1 = System.nanoTime();
                run.drainNow();
                long t2 = System.nanoTime();
                apply[w] = (t1 - t0) / 1_000;
                notes[w] = (t2 - t1) / 1_000;
            }
            out.add("D1_TIMING the change flags %,d items for %,d owners".formatted(
                    jdbc.sql("select count(*) from impact_flag where source_id = ?").param(table).query(Long.class).single(),
                    jdbc.sql("select count(distinct i.owner_id) from impact_flag f join item i on i.id = f.item_id where f.source_id = ?").param(table)
                            .query(Long.class).single()));
            out.add(line("write: %d 컬럼 edited (batch)".formatted(COLUMNS), apply));
            out.add(line("write: its flags and notes (IMPACT + NOTIFY drain)", notes));
            out.add("D1_TIMING write: its flags and notes, each (the first raises them, the rest refresh them): %s ms"
                    .formatted(Arrays.stream(notes).mapToObj(u -> "%.0f".formatted(u / 1000.0)).toList()));

            out.add(read("bell: first page of the 개발자", () -> inbox.page(dev, p, null).items().size()));
            out.add(read("내 할 일 of the 개발자", () -> todos.todo(dev, p).recheck().size()));
            out.add(read("spec of " + code, () -> specs.spec(program, null).sections().size()));
            String kind = impact.view(dev, program).reasons().get(0).kind();
            out.add("D1_TIMING kind of the change: " + kind);
            if (kind != null) {
                out.add(read("banner of " + code + " with its same-kind count (reasons)", () -> impact.view(dev, program).reasons().size()));
                out.add(read("같은 내용 모두 확인's list (items)", () -> impact.sameKind(dev, program, kind).items()));
                // the worst a 개발자 meets: owning every item the change flagged
                int owned = jdbc.sql("update item set owner_ids = array_remove(array[?::bigint], null) where id in (select item_id from impact_flag where source_id = ?)")
                        .param(dev.id()).param(table).update();
                jdbc.sql("vacuum (analyze) item").update();
                out.add(read("banner, the 개발자 owning all %,d flagged (reasons)".formatted(owned), () -> impact.view(dev, program).reasons().size()));
                out.add(read("같은 내용 모두 확인's list, all %,d (items)".formatted(owned), () -> impact.sameKind(dev, program, kind).items()));
            }
            try {
                out.add("D1_TIMING bell's summary: " + jdbc.sql("select summary::text from notification where user_id = ? and project_id = ? order by updated_at desc limit 1")
                        .param(dev.id()).param(p).query(String.class).optional().map(s -> s.length() > 200 ? s.substring(0, 200) + "…" : s).orElse("(none)"));
            } catch (RuntimeException e) {
                out.add("D1_TIMING bell's summary: none kept (" + e.getClass().getSimpleName() + ")");
            }
        } finally {
            out.forEach(System.out::println);
            seed.delete();
        }
    }

    private String read(String what, Supplier<Integer> call) {
        for (int i = 0; i < 5; i++) call.get();
        long[] us = new long[READS];
        int size = 0;
        for (int i = 0; i < READS; i++) {
            long t0 = System.nanoTime();
            size = call.get();
            us[i] = (System.nanoTime() - t0) / 1_000;
        }
        return line(what + " (" + size + ")", us);
    }

    private static String line(String what, long[] us) {
        long[] s = us.clone();
        Arrays.sort(s);
        long p95 = s[(int) Math.ceil(s.length * 0.95) - 1];
        double load = ManagementFactory.getOperatingSystemMXBean().getSystemLoadAverage();
        return "D1_TIMING %s: p50=%.1f p95=%.1f max=%.1f ms; load %.2f".formatted(what, s[s.length / 2] / 1000.0, p95 / 1000.0, s[s.length - 1] / 1000.0, load);
    }

    private long count(String table, long p) {
        return jdbc.sql("select count(*) from " + table + " where project_id = ?").param(p).query(Long.class).single();
    }
}

package req.home;

import static org.assertj.core.api.Assertions.assertThat;

import java.util.ArrayList;
import java.util.Arrays;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import java.util.function.Supplier;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.condition.EnabledIfEnvironmentVariable;
import org.springframework.beans.factory.annotation.Autowired;
import req.auth.Role;
import req.auth.UserDirectory;
import req.auth.UserPrincipal;
import req.inbox.TodoService;
import req.project.ProjectService;
import req.support.IntegrationTest;
import req.support.ProjectSeed;
import req.support.TestResponse;
import req.support.TestSession;
import req.template.TemplateService;
import tools.jackson.databind.JsonNode;

/**
 * 내 할 일 of the busiest developer on U1's 50,050-item project: 2,000 산출물 owned across the 10 업무, 300 of them
 * flagged by five table changes, 200 assigned with a note (50 unread), 20 seen and 5 pinned; 20,000 open comment threads
 * of three comments over the project, about 800 on the developer's items, 100 naming them and 100 they answered last.
 * GET /home, p95 under
 * 300 ms over 20 reads; then each read the home makes, alone, to say where the time goes. Prints HOME_TIMING lines.
 * Only with IMPORT_TIMING_50K=1.
 */
@EnabledIfEnvironmentVariable(named = "IMPORT_TIMING_50K", matches = "1")
class HomeTimingTest extends IntegrationTest {

    private static final int OWNED = 2_000;
    private static final int FLAGGED = 300;
    private static final int SOURCES = 5;
    private static final int RUNS = 20;
    private static final int THREADS = 20_000;

    @Autowired ProjectService projects;
    @Autowired TemplateService templates;
    @Autowired UserDirectory directory;
    @Autowired HomeRepository repo;
    @Autowired TodoService todos;
    @Autowired Marks marks;

    @Test
    void theBusiestDevelopersHomeReadsInUnder300ms() {
        UserPrincipal admin = directory.principal(jdbc.sql("select id from app_user where login = 'admin'").query(Long.class).single());
        long p = projects.createProject("HT" + UUID.randomUUID().toString().substring(0, 6), "홈 시간", null);
        ProjectSeed seed = new ProjectSeed(jdbc, jsonMapper, projects, templates, admin, p);
        List<String> out = new ArrayList<>();
        String login = uniqueLogin();
        try {
            seed.seed();
            createUser(login, Role.DEV);
            long dev = jdbc.sql("select id from app_user where login = ?").param(login).query(Long.class).single();
            projects.assignBiz(dev, Set.copyOf(jdbc.sql("select id from biz where project_id = ?").param(p).query(Long.class).list()));
            directory.invalidate(dev);
            UserPrincipal u = directory.principal(dev);
            List<Long> mine = own(p, dev);
            flag(p, admin.id(), mine);
            assigned(p, dev, admin.id(), mine);
            threads(p, dev, admin.id(), mine);
            jdbc.sql("vacuum (analyze) item").update();
            jdbc.sql("vacuum (analyze) comment_thread").update();
            jdbc.sql("vacuum (analyze) comment").update();
            jdbc.sql("vacuum (analyze) notification").update();
            jdbc.sql("vacuum (analyze) impact_flag").update();

            TestSession s = anon();
            assertThat(s.post("/api/auth/login", Map.of("login", login, "password", PW)).status()).isEqualTo(200);
            for (int i = 0; i < 20; i++) assertThat(s.post("/api/items/" + mine.get(i) + "/seen", Map.of()).status()).isEqualTo(200);
            for (int i = 0; i < 5; i++) assertThat(s.put("/api/items/" + mine.get(100 + i) + "/pin", Map.of()).status()).isEqualTo(200);

            JsonNode first = null;
            for (int i = 0; i < 3; i++) first = s.get("/api/projects/" + p + "/home").json();
            Map<String, Integer> counts = new LinkedHashMap<>();
            first.path("sections").forEach(x -> counts.put(x.path("key").asString(), x.path("count").asInt()));
            assertThat(counts).containsEntry("MY_ITEMS", OWNED).containsEntry("RECHECK", FLAGGED);

            long[] ms = new long[RUNS];
            int bytes = 0;
            for (int i = 0; i < RUNS; i++) {
                long start = System.nanoTime();
                TestResponse r = s.get("/api/projects/" + p + "/home");
                ms[i] = (System.nanoTime() - start) / 1_000_000;
                assertThat(r.status()).isEqualTo(200);
                bytes = r.body().length;
            }
            Arrays.sort(ms);
            long p95 = ms[(int) Math.ceil(RUNS * 0.95) - 1];
            out.add("HOME_TIMING GET /home p50=%d ms p95=%d ms max=%d ms bytes=%d sections=%s".formatted(ms[RUNS / 2], p95, ms[RUNS - 1], bytes, counts));

            var required = templates.required(p);
            Map<String, Supplier<Object>> reads = new LinkedHashMap<>();
            reads.put("todo (확인 대기 + 영향확인 대기)", () -> todos.todo(u, p));
            reads.put("owned rows", () -> repo.owned(dev, p, HomeService.ROWS));
            reads.put("owned by type", () -> repo.ownedTypes(dev, p));
            reads.put("undocumented by type", () -> repo.undocumentedTypes(dev, p, required));
            reads.put("undocumented rows", () -> repo.undocumented(dev, p, required, HomeService.ROWS));
            reads.put("recent and pinned", () -> marks.listed(u, p));
            reads.put("to answer (답할 댓글)", () -> repo.toAnswer(dev, p, HomeService.ROWS));
            reads.put("required fields", () -> templates.required(p));
            reads.forEach((name, read) -> out.add("HOME_TIMING   %-32s p50=%.1f ms".formatted(name, median(read))));
            assertThat(p95).as("ms for GET /home of a developer with 2,000 items, 300 flagged").isLessThan(300);
        } finally {
            out.forEach(System.out::println);
            jdbc.sql("delete from comment where project_id = ?").param(p).update();
            jdbc.sql("delete from comment_thread where project_id = ?").param(p).update();
            seed.delete();
        }
    }

    /** 2,000 top-level 산출물 spread over the 업무, taken from the seed's owners. */
    private List<Long> own(long p, long dev) {
        List<Long> ids = jdbc.sql("""
                select id from item where project_id = ? and parent_id is null and deleted_at is null
                  and item_type in ('SCREEN', 'PROGRAM', 'TABLE', 'INTERFACE', 'ENTITY', 'UNIT_TEST')
                order by abs(hashtext(id::text)), id limit ?""").param(p).param(OWNED).query(Long.class).list();
        jdbc.sql("update item set owner_id = ? where id = any(?)").param(dev).param(ids.toArray(Long[]::new)).update();
        return ids;
    }

    /** 300 of them flagged, 60 by each of five tables the developer does not own. */
    private void flag(long p, long actor, List<Long> mine) {
        List<Long> tables = jdbc.sql("select id from item where project_id = ? and item_type = 'TABLE' and parent_id is null and id <> all(?) order by id limit ?")
                .param(p).param(mine.toArray(Long[]::new)).param(SOURCES).query(Long.class).list();
        for (int k = 0; k < FLAGGED; k++) {
            jdbc.sql("""
                    insert into impact_flag (item_id, source_id, project_id, item_type, actor_id, at)
                    select i.id, ?, i.project_id, i.item_type, ?, now() - make_interval(secs => ?) from item i where i.id = ?""")
                    .param(tables.get(k % SOURCES)).param(actor).param(k).param(mine.get(200 + k)).update();
        }
    }

    /**
     * 200 owner edits by the actor, a minute apart, each its own history row; the actor's ASSIGNED note that counted the
     * older 150 is read, the one counting the newest 50 is not.
     */
    private void assigned(long p, long dev, long actor, List<Long> mine) {
        for (int k = 0; k < 200; k++) {
            jdbc.sql("""
                    insert into item_history (item_id, batch_id, changed_by, changed_at, op, field, old_value, new_value)
                    values (?, ?, ?, now() - make_interval(mins => ?), 'UPDATE', 'owner', 'null', to_jsonb(?::bigint))""")
                    .param(mine.get(k)).param(UUID.randomUUID()).param(actor).param(k).param(dev).update();
        }
        jdbc.sql("""
                insert into notification (user_id, project_id, kind, item_id, actor_id, count, created_at, updated_at, read_at) values
                  (?, ?, 'ASSIGNED', ?, ?, 150, now() - make_interval(mins => 199), now() - make_interval(mins => 50), now()),
                  (?, ?, 'ASSIGNED', ?, ?, 50, now() - make_interval(mins => 49), now(), null)""")
                .param(dev).param(p).param(mine.get(50)).param(actor).param(dev).param(p).param(mine.get(0)).param(actor).update();
    }

    /**
     * THREADS open threads on the project's items, three comments each by the actor; 100 of them name the developer in
     * their last comment, and on 100 of those on the developer's items the developer wrote last.
     */
    private void threads(long p, long dev, long actor, List<Long> mine) {
        jdbc.sql("""
                insert into comment_thread (project_id, item_id, created_by, created_at)
                select ?, x.id, ?, now() - make_interval(mins => x.n::int) from (
                  select id, row_number() over (order by abs(hashtext(id::text || 't')), id) as n from item
                  where project_id = ? and deleted_at is null) x
                where x.n <= ?""").param(p).param(actor).param(p).param(THREADS).update();
        jdbc.sql("""
                insert into comment (thread_id, author_id, body, created_at)
                select t.id, ?, '조회 기간은 몇 개월인가요? ' || g, t.created_at + make_interval(secs => g)
                from comment_thread t cross join generate_series(1, 3) g where t.project_id = ?""").param(actor).param(p).update();
        jdbc.sql("""
                update comment c set mentions = array[?::bigint], body = '@[개발](user:' || ? || ') 봐 주세요'
                where c.id in (select max(c2.id) from comment c2 join comment_thread t on t.id = c2.thread_id
                  join item i on i.id = t.item_id where t.project_id = ? and i.owner_id is distinct from ?
                  group by c2.thread_id order by c2.thread_id limit 100)""").param(dev).param(dev).param(p).param(dev).update();
        jdbc.sql("""
                insert into comment (thread_id, author_id, body, created_at)
                select t.id, ?, '3개월입니다', now() from comment_thread t
                where t.project_id = ? and t.item_id = any(?) order by t.id limit 100""")
                .param(dev).param(p).param(mine.toArray(Long[]::new)).update();
    }

    private static double median(Supplier<Object> read) {
        for (int i = 0; i < 3; i++) read.get();
        long[] us = new long[RUNS];
        for (int i = 0; i < RUNS; i++) {
            long start = System.nanoTime();
            read.get();
            us[i] = (System.nanoTime() - start) / 1_000;
        }
        Arrays.sort(us);
        return us[RUNS / 2] / 1000.0;
    }
}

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
import req.flow.ProgressReader;
import req.inbox.TodoService;
import req.meta.ItemType;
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
    @Autowired ProgressReader progress;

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
            threads(p, dev, admin.id(), mine, 100);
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

    /**
     * The 현업 with the most 요구사항 in the world: 300 of the seed's 현업 요구사항 written by them, 30 작성중, 30 제출, 180
     * 분석중 (analysed by five BAs), 30 반영완료 and 30 반려 with a reason; each with its status rows and 20 edits of its
     * name, refined by one or two BA 요구사항 at every BA status. GET /home, p95 under 300 ms over 20 reads.
     */
    @Test
    void theHomeOfTheBusinessUserWithTheMostRequirementsReadsInUnder300ms() {
        businessHome(BUSINESS_REQS);
    }

    /** A 현업 who wrote all 1,000 of the seed's 현업 요구사항: the home sends 500 with their 진행, the next page the rest. */
    @Test
    void past500요구사항TheHomeAndEachNextPageReadInUnder300ms() {
        businessHome(1_000);
    }

    private void businessHome(int reqCount) {
        UserPrincipal admin = directory.principal(jdbc.sql("select id from app_user where login = 'admin'").query(Long.class).single());
        long p = projects.createProject("HB" + UUID.randomUUID().toString().substring(0, 6), "현업 홈 시간", null);
        ProjectSeed seed = new ProjectSeed(jdbc, jsonMapper, projects, templates, admin, p);
        List<String> out = new ArrayList<>();
        String login = uniqueLogin();
        List<String> bas = new ArrayList<>();
        try {
            seed.seed();
            createUser(login, Role.BUSINESS);
            long biz = jdbc.sql("select id from app_user where login = ?").param(login).query(Long.class).single();
            projects.assignBiz(biz, Set.copyOf(jdbc.sql("select id from biz where project_id = ?").param(p).query(Long.class).list()));
            directory.invalidate(biz);
            List<Long> analysts = new ArrayList<>();
            for (int k = 0; k < 5; k++) {
                bas.add(uniqueLogin());
                createUser(bas.getLast(), Role.BA);
                analysts.add(jdbc.sql("select id from app_user where login = ?").param(bas.getLast()).query(Long.class).single());
            }
            List<Long> reqs = seed.ids(ItemType.BIZ_REQ).subList(0, reqCount);
            List<Long> baReqs = seed.ids(ItemType.BA_REQ);
            written(p, biz, analysts, reqs, baReqs);
            for (String t : List.of("item", "item_history", "link", "comment_thread", "comment")) jdbc.sql("vacuum (analyze) " + t).update();

            TestSession s = anon();
            assertThat(s.post("/api/auth/login", Map.of("login", login, "password", PW)).status()).isEqualTo(200);
            JsonNode first = null;
            for (int i = 0; i < 3; i++) first = s.get("/api/projects/" + p + "/home").json();
            Map<String, Integer> counts = new LinkedHashMap<>();
            first.path("sections").forEach(x -> counts.put(x.path("key").asString(), x.path("count").asInt()));
            assertThat(counts).containsEntry("MY_REQS", reqCount);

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
            out.add("HOME_TIMING 현업(%d) GET /home p50=%d ms p95=%d ms max=%d ms bytes=%d (gzip %d) sections=%s".formatted(reqCount, ms[RUNS / 2], p95,
                    ms[RUNS - 1], bytes, gzipped(s.get("/api/projects/" + p + "/home").body()), counts));
            long pageP95 = 0;
            if (reqCount > HomeService.PAGE) {
                long[] page = new long[RUNS];
                int pageBytes = 0;
                for (int i = 0; i < RUNS; i++) {
                    long start = System.nanoTime();
                    TestResponse r = s.get("/api/projects/" + p + "/home/my-reqs?offset=" + HomeService.PAGE);
                    page[i] = (System.nanoTime() - start) / 1_000_000;
                    assertThat(r.status()).isEqualTo(200);
                    assertThat(r.json().path("rows").size()).isEqualTo(Math.min(HomeService.PAGE, reqCount - HomeService.PAGE));
                    pageBytes = r.body().length;
                }
                Arrays.sort(page);
                pageP95 = page[(int) Math.ceil(RUNS * 0.95) - 1];
                out.add("HOME_TIMING 현업(%d) GET /home/my-reqs?offset=%d p50=%d ms p95=%d ms max=%d ms bytes=%d".formatted(reqCount, HomeService.PAGE,
                        page[RUNS / 2], pageP95, page[RUNS - 1], pageBytes));
            }
            long user = biz;
            Map<String, Supplier<Object>> reads = new LinkedHashMap<>();
            reads.put("my 요구사항 (MY_REQS rows)", () -> repo.mine(user, p));
            reads.put("their 진행 (ProgressReader, " + reqCount + ")", () -> progress.of(reqs));
            reads.put("one 진행 (the detail's GET /flow)", () -> progress.of(List.of(reqs.get(51))));
            reads.put("by status (MY_REQS groups)", () -> repo.myRequirements(user, p));
            reads.put("rejected (반려)", () -> repo.rejected(user, p, HomeService.ROWS));
            reads.put("to answer (답할 댓글)", () -> repo.toAnswer(user, p, HomeService.ROWS));
            reads.forEach((name, read) -> out.add("HOME_TIMING   %-32s p50=%.1f ms".formatted(name, median(read))));
            assertThat(p95).as("ms for GET /home of a 현업 with %d 요구사항", reqCount).isLessThan(300);
            assertThat(pageP95).as("ms for each next page of them").isLessThan(300);
        } finally {
            out.forEach(System.out::println);
            jdbc.sql("delete from comment where project_id = ?").param(p).update();
            jdbc.sql("delete from comment_thread where project_id = ?").param(p).update();
            seed.delete();
        }
    }

    private static final int BUSINESS_REQS = 300;
    private static final int BA_REQS = 300;
    private static final int BA_NAMED = 300;

    /**
     * 답할 댓글 of the busiest BA: BA_REQS BA 요구사항 written and owned by them; THREADS open threads of three comments over
     * the project, a 개발자's, BA_NAMED of them on other items naming the BA last, and on 100 on the BA's 요구사항 the BA
     * wrote last; and on each of the BA's 요구사항 two threads of a 현업's question. GET /home, p95 under 300 ms over 20
     * reads; then 답할 댓글's count and each read the BA's home makes, alone.
     */
    @Test
    void theHomeOfTheBusiestBaReadsInUnder300ms() {
        UserPrincipal admin = directory.principal(jdbc.sql("select id from app_user where login = 'admin'").query(Long.class).single());
        long p = projects.createProject("HA" + UUID.randomUUID().toString().substring(0, 6), "BA 홈 시간", null);
        ProjectSeed seed = new ProjectSeed(jdbc, jsonMapper, projects, templates, admin, p);
        List<String> out = new ArrayList<>();
        try {
            seed.seed();
            Set<Long> all = Set.copyOf(jdbc.sql("select id from biz where project_id = ?").param(p).query(Long.class).list());
            long ba = member(Role.BA, all);
            long dev = member(Role.DEV, all);
            long biz = member(Role.BUSINESS, all);
            List<Long> mine = seed.ids(ItemType.BA_REQ).subList(0, BA_REQS);
            jdbc.sql("update item set owner_ids = array_remove(array[?::bigint], null), created_by = ? where id = any(?)").param(ba).param(ba).param(mine.toArray(Long[]::new)).update();
            threads(p, ba, dev, mine, BA_NAMED);
            jdbc.sql("""
                    insert into comment_thread (project_id, item_id, created_by, created_at)
                    select ?, t.id, ?, now() - make_interval(mins => t.k::int * 2 + g) from unnest(?::bigint[]) with ordinality t(id, k)
                    cross join generate_series(0, 1) g""").param(p).param(biz).param(mine.toArray(Long[]::new)).update();
            jdbc.sql("""
                    insert into comment (thread_id, author_id, body, created_at)
                    select t.id, t.created_by, '이 요구사항의 한도는 업무별로 다른가요?', t.created_at from comment_thread t
                    where t.project_id = ? and not exists (select 1 from comment c where c.thread_id = t.id)""").param(p).update();
            for (String t : List.of("item", "comment_thread", "comment", "notification", "impact_flag")) jdbc.sql("vacuum (analyze) " + t).update();

            UserPrincipal u = directory.principal(ba);
            TestSession s = anon();
            assertThat(s.post("/api/auth/login", Map.of("login", u.login(), "password", PW)).status()).isEqualTo(200);
            JsonNode first = null;
            for (int i = 0; i < 3; i++) first = s.get("/api/projects/" + p + "/home").json();
            Map<String, Integer> counts = new LinkedHashMap<>();
            first.path("sections").forEach(x -> counts.put(x.path("key").asString(), x.path("count").asInt()));
            assertThat(counts).containsEntry("MY_ITEMS", BA_REQS);
            assertThat(counts.get("TO_ANSWER")).as("답할 댓글: two 현업 questions a 요구사항 and the named threads, at least")
                    .isGreaterThanOrEqualTo(2 * BA_REQS + BA_NAMED);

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
            out.add("HOME_TIMING BA GET /home p50=%d ms p95=%d ms max=%d ms bytes=%d (gzip %d) sections=%s".formatted(ms[RUNS / 2], p95,
                    ms[RUNS - 1], bytes, gzipped(s.get("/api/projects/" + p + "/home").body()), counts));
            var required = templates.required(p);
            Map<String, Supplier<Object>> reads = new LinkedHashMap<>();
            reads.put("to answer (답할 댓글)", () -> repo.toAnswer(ba, p, HomeService.ROWS));
            reads.put("to analyze (제출)", () -> repo.submitted(u.bizIds(), p, HomeService.ROWS));
            reads.put("revisions (보완요청)", () -> repo.revisions(ba, p, HomeService.ROWS));
            reads.put("open requests (확인요청)", () -> repo.openRequests(ba, p, HomeService.ROWS));
            reads.put("todo (영향확인 대기)", () -> todos.todo(u, p));
            reads.put("owned rows", () -> repo.owned(ba, p, HomeService.ROWS));
            reads.put("undocumented rows", () -> repo.undocumented(ba, p, required, HomeService.ROWS));
            reads.put("recent and pinned", () -> marks.listed(u, p));
            reads.forEach((name, read) -> out.add("HOME_TIMING   %-32s p50=%.1f ms".formatted(name, median(read))));
            assertThat(p95).as("ms for GET /home of a BA with 300 요구사항 and %d 답할 댓글", counts.get("TO_ANSWER")).isLessThan(300);
        } finally {
            out.forEach(System.out::println);
            jdbc.sql("delete from comment where project_id = ?").param(p).update();
            jdbc.sql("delete from comment_thread where project_id = ?").param(p).update();
            seed.delete();
        }
    }

    /** A new user of the role in every 업무 given. */
    private long member(Role role, Set<Long> biz) {
        String login = uniqueLogin();
        createUser(login, role);
        long id = jdbc.sql("select id from app_user where login = ?").param(login).query(Long.class).single();
        projects.assignBiz(id, biz);
        directory.invalidate(id);
        return id;
    }

    /**
     * The 현업's 요구사항 by their place k: k % 10 is 0 작성중, 1 제출, 2 to 7 분석중, 8 반영완료, 9 반려. Each past 작성중 was
     * submitted by them; each past 제출 was analysed by one of the BAs, a 반려 rejected by them with a reason. The seed refines
     * each by one BA 요구사항 and the first 50 by two; 50 to 99 get a second here. The BA 요구사항 of a 반영완료 one are
     * 확인완료; the others' go round the four BA statuses.
     */
    private void written(long p, long biz, List<Long> analysts, List<Long> reqs, List<Long> baReqs) {
        Long[] ids = reqs.toArray(Long[]::new);
        jdbc.sql("""
                update item i set created_by = ?, status = case t.k % 10 when 0 then '작성중' when 1 then '제출' when 8 then '반영완료'
                  when 9 then '반려' else '분석중' end
                from unnest(?::bigint[]) with ordinality t(id, k) where i.id = t.id""").param(biz).param(ids).update();
        jdbc.sql("""
                insert into link (project_id, link_type, from_id, to_id, created_by)
                select ?, 'REFINES', t.id, (?::bigint[])[t.k], ? from unnest(?::bigint[]) with ordinality t(id, k) where t.k between 51 and 100""")
                .param(p).param(baReqs.subList(900, 1000).toArray(Long[]::new)).param(biz).param(ids).update();
        jdbc.sql("""
                update item a set status = case when b.status = '반영완료' then '확인완료'
                  else (array['작성중', '확인요청', '확인완료', '보완요청'])[1 + abs(hashtext(a.id::text)) % 4] end
                from link l join item b on b.id = l.from_id where l.link_type = 'REFINES' and l.to_id = a.id and b.id = any(?)""")
                .param(ids).update();
        jdbc.sql("""
                insert into item_history (item_id, batch_id, changed_by, changed_at, op, field, old_value, new_value, cause)
                select t.id, gen_random_uuid(), ?, now() - make_interval(days => 10, mins => t.k::int * 10 + g), 'UPDATE', 'name',
                  to_jsonb('이름 ' || g), to_jsonb('이름 ' || g + 1), null
                from unnest(?::bigint[]) with ordinality t(id, k) cross join generate_series(1, 20) g""").param(biz).param(ids).update();
        jdbc.sql("""
                insert into item_history (item_id, batch_id, changed_by, changed_at, op, field, old_value, new_value, cause)
                select t.id, gen_random_uuid(), ?, now() - make_interval(days => 5, mins => t.k::int), 'UPDATE', 'status', '"작성중"', '"제출"', 'SUBMIT'
                from unnest(?::bigint[]) with ordinality t(id, k) where t.k % 10 <> 0""").param(biz).param(ids).update();
        jdbc.sql("""
                insert into item_history (item_id, batch_id, changed_by, changed_at, op, field, old_value, new_value, cause)
                select t.id, gen_random_uuid(), (?::bigint[])[1 + t.k % 5], now() - make_interval(days => 4, mins => t.k::int), 'UPDATE', 'status',
                  '"제출"', '"분석중"', 'START_ANALYSIS'
                from unnest(?::bigint[]) with ordinality t(id, k) where t.k % 10 not in (0, 1, 9)""")
                .param(analysts.toArray(Long[]::new)).param(ids).update();
        jdbc.sql("""
                insert into item_history (item_id, batch_id, changed_by, changed_at, op, field, old_value, new_value, cause)
                select t.id, gen_random_uuid(), (?::bigint[])[1 + t.k % 5], now() - make_interval(days => 3, mins => t.k::int), 'UPDATE', 'status',
                  '"제출"', '"반려"', 'REJECT'
                from unnest(?::bigint[]) with ordinality t(id, k) where t.k % 10 = 9""").param(analysts.toArray(Long[]::new)).param(ids).update();
        jdbc.sql("""
                insert into item_history (item_id, batch_id, changed_by, changed_at, op, field, old_value, new_value, cause)
                select t.id, gen_random_uuid(), ?, now() - make_interval(days => 1, mins => t.k::int), 'UPDATE', 'status', '"분석중"', '"반영완료"',
                  'AUTO:ROLLUP'
                from unnest(?::bigint[]) with ordinality t(id, k) where t.k % 10 = 8""").param(biz).param(ids).update();
        jdbc.sql("""
                insert into comment_thread (project_id, item_id, created_by, created_at)
                select ?, t.id, (?::bigint[])[1 + t.k % 5], now() - make_interval(days => 3, mins => t.k::int)
                from unnest(?::bigint[]) with ordinality t(id, k) where t.k % 10 = 9""")
                .param(p).param(analysts.toArray(Long[]::new)).param(ids).update();
        jdbc.sql("""
                insert into comment (thread_id, author_id, body, created_at)
                select t.id, t.created_by, '반려: 근거 자료가 없습니다. 화면 번호를 적어 다시 제출해 주세요.', t.created_at from comment_thread t
                where t.project_id = ?""").param(p).update();
    }

    /** 2,000 top-level 산출물 spread over the 업무, taken from the seed's owners. */
    private List<Long> own(long p, long dev) {
        List<Long> ids = jdbc.sql("""
                select id from item where project_id = ? and parent_id is null and deleted_at is null
                  and item_type in ('SCREEN', 'PROGRAM', 'TABLE', 'INTERFACE', 'ENTITY', 'UNIT_TEST')
                order by abs(hashtext(id::text)), id limit ?""").param(p).param(OWNED).query(Long.class).list();
        jdbc.sql("update item set owner_ids = array_remove(array[?::bigint], null) where id = any(?)").param(dev).param(ids.toArray(Long[]::new)).update();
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
     * THREADS open threads on the project's items, three comments each by the actor; {@code named} of them, on items the
     * user does not own, name the user in their last comment, and on 100 of those on the user's items the user wrote last.
     */
    private void threads(long p, long dev, long actor, List<Long> mine, int named) {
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
                  group by c2.thread_id order by c2.thread_id limit ?)""").param(dev).param(dev).param(p).param(dev).param(named).update();
        jdbc.sql("""
                insert into comment (thread_id, author_id, body, created_at)
                select t.id, ?, '3개월입니다', now() from comment_thread t
                where t.project_id = ? and t.item_id = any(?) order by t.id limit 100""")
                .param(dev).param(p).param(mine.toArray(Long[]::new)).update();
    }

    /** What the server's JSON compression sends for a body (application.yml gzips JSON over 2 KB). */
    private static int gzipped(byte[] body) {
        var out = new java.io.ByteArrayOutputStream();
        try (var gz = new java.util.zip.GZIPOutputStream(out)) {
            gz.write(body);
        } catch (java.io.IOException e) {
            throw new java.io.UncheckedIOException(e);
        }
        return out.size();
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

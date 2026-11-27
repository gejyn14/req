package req.status;

import static org.assertj.core.api.Assertions.assertThat;

import java.io.ByteArrayInputStream;
import java.io.IOException;
import java.lang.management.ManagementFactory;
import java.time.Instant;
import java.time.LocalDate;
import java.time.OffsetDateTime;
import java.time.ZoneOffset;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.dhatim.fastexcel.reader.ReadableWorkbook;
import org.dhatim.fastexcel.reader.Sheet;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.condition.EnabledIfEnvironmentVariable;
import org.springframework.beans.factory.annotation.Autowired;
import req.auth.UserDirectory;
import req.auth.UserPrincipal;
import req.item.Batch;
import req.item.FieldEdit;
import req.item.ItemService;
import req.project.ProjectService;
import req.support.IntegrationTest;
import req.support.ProjectSeed;
import req.support.TestResponse;
import req.support.TestSession;
import req.template.TemplateService;
import tools.jackson.databind.JsonNode;

/**
 * The 현황 and the 주간 보고 on U1's 50,050-item project, given 26 weeks of history: every item created and every link
 * added once in that span, 500,000 other edits the reports skip, the 현업 and BA 요구사항 moved through their statuses,
 * 300 open 확인요청, 3,000 영향확인 raised of which 1,000 were cleared. GET /status p95 under 500 ms, GET /status/weekly
 * p95 under 1 s, the workbooks under 5 s. The night's record of the project takes seconds, and a one-cell write made
 * while it reads waits no longer than one made without it. Beside 지난주's record or a 기준선's (K4), GET /status stays
 * under 500 ms and its workbook under 5 s; a 기준선 of 2 of the 10 업무 takes less time than one of all, and the largest
 * list compared with it, where most rows are 기준선 밖, reads under 1 s. Prints
 * STATUS_TIMING lines with the load average. Only with IMPORT_TIMING_50K=1.
 */
@EnabledIfEnvironmentVariable(named = "IMPORT_TIMING_50K", matches = "1")
class StatusTimingTest extends IntegrationTest {

    private static final int RUNS = 20;
    private static final int SPAN_SECONDS = 26 * 7 * 86_400;

    @Autowired ProjectService projects;
    @Autowired TemplateService templates;
    @Autowired UserDirectory directory;
    @Autowired StatusRecorder recorder;
    @Autowired ItemService items;

    @Test
    void theStatusAndTheWeeklyReportOfA50kProjectReadInTime() throws IOException {
        UserPrincipal admin = directory.principal(jdbc.sql("select id from app_user where login = 'admin'").query(Long.class).single());
        recorder.recordDue(); // the other projects' records of today, so the timed run below is this project's alone
        long p = projects.createProject("ST" + UUID.randomUUID().toString().substring(0, 6), "현황 시간", null);
        ProjectSeed seed = new ProjectSeed(jdbc, jsonMapper, projects, templates, admin, p);
        List<String> out = new ArrayList<>();
        try {
            long t0 = System.nanoTime();
            seed.seed();
            Instant now = clock.instant();
            history(p, admin.id(), now);
            for (String t : List.of("item", "item_history", "impact_flag", "impact_raise", "confirm_round", "confirm_recipient")) {
                jdbc.sql("vacuum (analyze) " + t).update();
            }
            out.add("STATUS_TIMING seed and history %d s: %s".formatted((System.nanoTime() - t0) / 1_000_000_000, sizes(p)));
            out.add("STATUS_TIMING plan of the week's history read:");
            explain(p, now).forEach(l -> out.add("STATUS_TIMING   " + l));

            TestSession s = admin();
            String base = "/api/projects/" + p + "/status";
            long bizId = jdbc.sql("select min(id) from biz where project_id = ?").param(p).query(Long.class).single();
            LocalDate lastWeek = SeoulWeek.of(now).minus(1).monday();
            out.add(time(s, "GET /status (every 업무, 8 weeks)", base, 500));
            out.add(time(s, "GET /status?biz (one 업무)", base + "?biz=" + bizId, 500));
            out.add(time(s, "GET /status?weeks=26", base + "?weeks=26", 500));
            out.add(time(s, "GET /status/weekly (last week, every 업무)", base + "/weekly?week=" + lastWeek, 1000));
            out.add(time(s, "GET /status/gaps/UNDOCUMENTED?type=SCREEN", base + "/gaps/UNDOCUMENTED?type=SCREEN", 500));
            // F1: the chips of an old version, as the items stood a week ago: the 500 items with the most history.
            String chips = jdbc.sql("""
                    select string_agg(id::text, ',') from (select h.item_id as id from item_history h join item i on i.id = h.item_id
                    where i.project_id = ? group by h.item_id order by count(*) desc limit 500) t""").param(p).query(String.class).single();
            out.add(time(s, "GET 500 chips' labels as of a week ago", "/api/projects/" + p + "/items/refs?ids=" + chips + "&at="
                    + now.minus(java.time.Duration.ofDays(7)), 500));
            out.add(time(s, "GET people's names as of a week ago", "/api/users/names?at=" + now.minus(java.time.Duration.ofDays(7)), 500));
            JsonNode week = s.get(base + "/weekly?week=" + lastWeek).json();
            out.add("STATUS_TIMING   last week's totals: " + week.path("totals"));
            out.add("STATUS_TIMING   waiting: 확인요청 %d of %d shown, 영향확인 %d of %d".formatted(week.path("confirmWaiting").size(),
                    week.path("confirmWaitingCount").asInt(), week.path("impactWaiting").size(), week.path("impactWaitingCount").asInt()));
            assertThat(week.path("confirmWaitingCount").asInt()).as("every open 확인요청 counted").isEqualTo(300);

            long[] ms = new long[3];
            int bytes = 0;
            for (int i = 0; i < ms.length; i++) {
                long start = System.nanoTime();
                TestResponse r = s.get(base + "/weekly/export?week=" + lastWeek);
                ms[i] = (System.nanoTime() - start) / 1_000_000;
                assertThat(r.status()).isEqualTo(200);
                bytes = r.body().length;
            }
            out.add("STATUS_TIMING export of last week: %s ms, %d bytes, load %.2f".formatted(Arrays.toString(ms), bytes, load()));
            try (ReadableWorkbook wb = new ReadableWorkbook(new ByteArrayInputStream(s.get(base + "/weekly/export?week=" + lastWeek).body()))) {
                Sheet confirm = wb.getSheets().filter(x -> x.getName().equals("확인요청 대기")).findFirst().orElseThrow();
                assertThat(confirm.read()).as("a title, a head and every open 확인요청").hasSize(2 + 300);
            }
            assertThat(Arrays.stream(ms).max().orElseThrow()).as("ms for the weekly workbook").isLessThan(5000);

            for (int i = 0; i < ms.length; i++) {
                long start = System.nanoTime();
                TestResponse r = s.get(base + "/export");
                ms[i] = (System.nanoTime() - start) / 1_000_000;
                assertThat(r.status()).isEqualTo(200);
                bytes = r.body().length;
            }
            out.add("STATUS_TIMING export of the 현황: %s ms, %d bytes, load %.2f".formatted(Arrays.toString(ms), bytes, load()));
            assertThat(Arrays.stream(ms).max().orElseThrow()).as("ms for the 현황 workbook").isLessThan(5000);

            out.addAll(record(p, admin));
            out.addAll(compare(p, s, base, bizId));
        } finally {
            out.forEach(System.out::println);
            jdbc.sql("delete from confirm_recipient c using confirm_round r where c.round_id = r.id and r.project_id = ?").param(p).update();
            jdbc.sql("delete from confirm_round where project_id = ?").param(p).update();
            seed.delete();
        }
    }

    /**
     * The night's record of the project, timed, while one-cell writes run beside it one after another; then as many
     * writes alone. The record reads in a snapshot and takes no lock a writer waits for, so the writes beside it are no
     * slower than those alone beyond the load the read itself puts on the machine.
     */
    private List<String> record(long p, UserPrincipal admin) {
        long target = jdbc.sql("select min(id) from item where project_id = ? and item_type = 'SCREEN'").param(p).query(Long.class).single();
        int[] n = {0};
        Runnable write = () -> items.apply(admin, p, new Batch(List.of(), List.of(new FieldEdit(target, "name", "기록 중 " + n[0]++)),
                List.of(), List.of(), List.of()));
        for (int i = 0; i < 5; i++) write.run();
        List<Long> alone = new ArrayList<>();
        for (int i = 0; i < 40; i++) alone.add(timed(write));

        List<Long> beside = new java.util.concurrent.CopyOnWriteArrayList<>();
        java.util.concurrent.atomic.AtomicBoolean running = new java.util.concurrent.atomic.AtomicBoolean(true);
        Thread writer = Thread.ofPlatform().start(() -> {
            while (running.get()) beside.add(timed(write));
        });
        long t0 = System.nanoTime();
        int written;
        try {
            written = recorder.recordDue();
        } finally {
            running.set(false);
        }
        long recordMs = (System.nanoTime() - t0) / 1_000_000;
        try {
            writer.join();
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
        }
        assertThat(written).as("this project's record of today").isEqualTo(1);
        assertThat(jdbc.sql("select count(*) from status_record where project_id = ? and baseline_id is null").param(p).query(Long.class).single())
                .isEqualTo(1L);
        assertThat(recorder.recordDue()).as("a second run keeps what is there").isZero();
        long kept = jdbc.sql("select octet_length(numbers::text) from status_record where project_id = ?").param(p).query(Long.class).single();
        assertThat(recordMs).as("ms for the night's record of a 50k project").isLessThan(10_000);
        assertThat(beside).as("writes made while the record read").isNotEmpty();
        return List.of(
                "STATUS_TIMING night's record of the project: %d ms, %d bytes kept, load %.2f".formatted(recordMs, kept, load()),
                "STATUS_TIMING one-cell write alone:        %s".formatted(spread(alone)),
                "STATUS_TIMING one-cell write beside it:    %s".formatted(spread(beside)));
    }

    private static long timed(Runnable r) {
        long start = System.nanoTime();
        r.run();
        return (System.nanoTime() - start) / 1_000_000;
    }

    /**
     * K4: the 현황 beside 지난주 (today's record kept again as that of 7 days ago) and beside a 기준선, against the same
     * reads without; then a 기준선 of 2 업무 and one of all, taken in turn twice each and deleted again.
     */
    private List<String> compare(long p, TestSession s, String base, long bizId) {
        List<String> out = new ArrayList<>();
        LocalDate today = LocalDate.ofInstant(clock.instant(), SeoulWeek.SEOUL);
        jdbc.sql("insert into status_record (project_id, day, taken_at, numbers) select project_id, ?, taken_at - interval '7 days', numbers "
                + "from status_record where project_id = ? and day = ? and baseline_id is null").param(today.minusDays(7)).param(p).param(today).update();
        out.add(time(s, "GET /status (again, no 비교 기준)", base, 500));
        out.add(time(s, "GET /status?compare=week (every 업무)", base + "?compare=week", 500));
        out.add(time(s, "GET /status?compare=week&biz (one 업무)", base + "?compare=week&biz=" + bizId, 500));
        long[] ms = new long[3];
        int bytes = 0;
        for (int i = 0; i < ms.length; i++) {
            long start = System.nanoTime();
            TestResponse r = s.get(base + "/export?compare=week");
            ms[i] = (System.nanoTime() - start) / 1_000_000;
            assertThat(r.status()).isEqualTo(200);
            bytes = r.body().length;
        }
        out.add("STATUS_TIMING export of the 현황 beside 지난주: %s ms, %d bytes, load %.2f".formatted(Arrays.toString(ms), bytes, load()));
        assertThat(Arrays.stream(ms).max().orElseThrow()).as("ms for the 현황 workbook beside 지난주").isLessThan(5000);

        List<Long> two = jdbc.sql("select id from biz where project_id = ? order by id limit 2").param(p).query(Long.class).list();
        List<Long> scoped = new ArrayList<>();
        List<Long> full = new ArrayList<>();
        for (int run = 0; run < 2; run++) {
            for (boolean some : new boolean[] {true, false}) {
                Map<String, Object> body = new HashMap<>(Map.of("name", "시간 " + run + (some ? " 둘" : " 전체")));
                if (some) body.put("bizIds", two);
                double before = load();
                long start = System.nanoTime();
                TestResponse r = s.post("/api/projects/" + p + "/baselines", body);
                long took = (System.nanoTime() - start) / 1_000_000;
                assertThat(r.status()).as(r.json().toString()).isEqualTo(200);
                JsonNode b = r.json();
                (some ? scoped : full).add(took);
                out.add("STATUS_TIMING 기준선 of %s: %d ms, %d items, %d links, %d documents, load %.2f to %.2f".formatted(some ? "2 업무" : "every 업무",
                        took, b.path("itemCount").asInt(), b.path("linkCount").asInt(), b.path("documentCount").asInt(), before, load()));
                if (run == 1) {
                    long id = b.path("id").asLong();
                    if (some) out.add(time(s, "GET /status?compare=baseline (2 업무)", base + "?compare=baseline-" + id, 500));
                    // 화면 IO, the largest list: against 2 업무, 8 of 10 업무's rows are 기준선 밖.
                    String changes = "/api/projects/" + p + "/baselines/changes?type=SCREEN_IO&against=" + id;
                    out.add(time(s, "GET 화면 IO against the 기준선 of " + (some ? "2 업무" : "every 업무"), changes, 1000));
                    out.add("STATUS_TIMING   rows marked: " + s.get(changes).json().path("rows").size());
                }
                assertThat(s.delete("/api/projects/" + p + "/baselines/" + b.path("id").asLong(), null).status()).isEqualTo(204);
            }
        }
        assertThat(scoped.stream().mapToLong(Long::longValue).sum()).as("ms of the 기준선 of 2 업무 against those of every 업무, " + scoped + " " + full)
                .isLessThan(full.stream().mapToLong(Long::longValue).sum());
        return out;
    }

    private static String spread(List<Long> ms) {
        long[] a = ms.stream().mapToLong(Long::longValue).sorted().toArray();
        return "n=%d p50=%d p95=%d max=%d ms".formatted(a.length, a[a.length / 2], a[(int) Math.ceil(a.length * 0.95) - 1], a[a.length - 1]);
    }

    /** 20 timed GETs after 3 warm-ups; p95 under {@code boundMs}. */
    private String time(TestSession s, String name, String path, long boundMs) {
        for (int i = 0; i < 3; i++) assertThat(s.get(path).status()).as(path).isEqualTo(200);
        double before = load();
        long[] ms = new long[RUNS];
        int bytes = 0;
        for (int i = 0; i < RUNS; i++) {
            long start = System.nanoTime();
            TestResponse r = s.get(path);
            ms[i] = (System.nanoTime() - start) / 1_000_000;
            assertThat(r.status()).isEqualTo(200);
            bytes = r.body().length;
        }
        Arrays.sort(ms);
        long p95 = ms[(int) Math.ceil(RUNS * 0.95) - 1];
        assertThat(p95).as("p95 ms of " + name).isLessThan(boundMs);
        return "STATUS_TIMING %-44s p50=%d p95=%d max=%d ms, %d bytes, load %.2f to %.2f".formatted(name, ms[RUNS / 2], p95, ms[RUNS - 1], bytes,
                before, load());
    }

    private static OffsetDateTime utc(Instant t) {
        return t.atOffset(ZoneOffset.UTC);
    }

    private static double load() {
        return ManagementFactory.getOperatingSystemMXBean().getSystemLoadAverage();
    }

    /**
     * Times spread evenly over the 26 weeks before {@code now} by a hash of the row's key. Requirements get statuses and
     * the rows that put them there; flags open and close on 산출물.
     */
    private void history(long p, long actor, Instant now) {
        String at = "?::timestamptz - make_interval(secs => abs(hashtext(%s)) %% " + SPAN_SECONDS + ")";
        jdbc.sql("""
                insert into item_history (item_id, batch_id, changed_by, changed_at, op)
                select i.id, gen_random_uuid(), ?, %s, 'CREATE' from item i where i.project_id = ?""".formatted(at.formatted("i.id::text")))
                .param(actor).param(utc(now)).param(p).update();
        jdbc.sql("""
                insert into item_history (item_id, batch_id, changed_by, changed_at, op, field, new_value)
                select e.item_id, gen_random_uuid(), ?, %s, 'UPDATE', 'link.' || l.link_type, jsonb_build_object('id', e.other, 'code', o.code)
                from link l cross join lateral (values (l.from_id, l.to_id), (l.to_id, l.from_id)) e(item_id, other) join item o on o.id = e.other
                where l.project_id = ?""".formatted(at.formatted("l.id::text")))
                .param(actor).param(utc(now)).param(p).update();
        jdbc.sql("""
                insert into item_history (item_id, batch_id, changed_by, changed_at, op, field, old_value, new_value)
                select i.id, gen_random_uuid(), ?, %s, 'UPDATE', 'name', to_jsonb(i.name), to_jsonb(i.name || ' ' || g)
                from item i cross join generate_series(1, 10) g where i.project_id = ?""".formatted(at.formatted("i.id::text || g::text")))
                .param(actor).param(utc(now)).param(p).update();

        // 현업: 작성중 10%, 제출 20%, 분석중 40%, 반영완료 20%, 반려 10%. BA: 작성중 20%, 확인요청 30%, 확인완료 40%, 보완요청 10%.
        jdbc.sql("""
                update item set status = case
                  when item_type = 'BIZ_REQ' then (array['작성중','제출','분석중','분석중','분석중','분석중','반영완료','반영완료','반려','제출'])[1 + id % 10]
                  else (array['작성중','작성중','확인요청','확인요청','확인요청','확인완료','확인완료','확인완료','확인완료','보완요청'])[1 + id % 10] end
                where project_id = ? and item_type in ('BIZ_REQ', 'BA_REQ')""").param(p).update();
        status(p, actor, now, "BIZ_REQ", "status <> '작성중'", "제출", 1);
        status(p, actor, now, "BIZ_REQ", "status = '반려'", "반려", 2);
        status(p, actor, now, "BA_REQ", "status <> '작성중'", "확인요청", 1);
        status(p, actor, now, "BA_REQ", "status = '확인완료'", "확인완료", 2);
        status(p, actor, now, "BA_REQ", "status = '보완요청'", "보완요청", 2);
        jdbc.sql("""
                insert into confirm_round (project_id, item_id, seq, requested_by, requested_at, reason)
                select i.project_id, i.id, 1, ?, %s, 'REQUEST' from item i where i.project_id = ? and i.item_type = 'BA_REQ' and i.status = '확인요청'"""
                .formatted(at.formatted("i.id::text")))
                .param(actor).param(utc(now)).param(p).update();
        jdbc.sql("""
                insert into confirm_recipient (round_id, user_id) select r.id, ? from confirm_round r where r.project_id = ?""")
                .param(actor).param(p).update();

        List<Long> sources = jdbc.sql("select id from item where project_id = ? and item_type = 'TABLE' and parent_id is null order by id limit 30")
                .param(p).query(Long.class).list();
        jdbc.sql("""
                with picked as (
                  select i.id, (?::bigint[])[1 + i.id %% 30] as source from item i
                  where i.project_id = ? and i.item_type = 'PROGRAM' and i.parent_id is null order by abs(hashtext(i.id::text)), i.id limit 3000)
                insert into impact_raise (project_id, item_id, source_id, actor_id, at)
                select ?, id, source, ?, %s from picked""".formatted(at.formatted("id::text")))
                .param(sources.toArray(Long[]::new)).param(p).param(p).param(actor).param(utc(now)).update();
        jdbc.sql("""
                insert into impact_flag (item_id, source_id, project_id, item_type, actor_id, at)
                select r.item_id, r.source_id, r.project_id, 'PROGRAM', r.actor_id, r.at from impact_raise r
                where r.project_id = ? and r.item_id % 3 <> 0""").param(p).update();
        jdbc.sql("""
                insert into item_history (item_id, batch_id, changed_by, changed_at, op, field, old_value)
                select r.item_id, gen_random_uuid(), ?, r.at + interval '2 days', 'EVENT', 'impact', jsonb_build_object('sources', jsonb_build_array(s.code))
                from impact_raise r join item s on s.id = r.source_id where r.project_id = ? and r.item_id % 3 = 0""")
                .param(actor).param(p).update();
    }

    /** One status row to {@code label} for each item of the type matching {@code which}, {@code step} days into its life. */
    private void status(long p, long actor, Instant now, String type, String which, String label, int step) {
        jdbc.sql("""
                insert into item_history (item_id, batch_id, changed_by, changed_at, op, field, new_value, cause)
                select i.id, gen_random_uuid(), ?, ?::timestamptz - make_interval(secs => abs(hashtext(i.id::text)) %% ?) + make_interval(days => ?),
                  'UPDATE', 'status', to_jsonb(?::text), 'SEED'
                from item i where i.project_id = ? and i.item_type = ? and %s""".formatted(which))
                .param(actor).param(utc(now)).param(SPAN_SECONDS - 3 * 86_400).param(step).param(label).param(p).param(type).update();
    }

    private String sizes(long p) {
        return jdbc.sql("""
                select (select count(*) from item_history h join item i on i.id = h.item_id where i.project_id = ?) || ' history rows, '
                  || (select count(*) from impact_raise where project_id = ?) || ' raises, '
                  || (select count(*) from impact_flag where project_id = ?) || ' open flags'""")
                .param(p).param(p).param(p).query(String.class).single();
    }

    private List<String> explain(long p, Instant now) {
        SeoulWeek w = SeoulWeek.of(now).minus(1);
        return jdbc.sql("explain (analyze, buffers off, costs off, timing off, summary on) select h.id from item_history h join item i on i.id = h.item_id "
                + "where h.changed_at >= ? and h.changed_at < ? and " + StatusRepository.Rows.ALL.where + " and i.project_id = ?")
                .param(utc(w.from())).param(utc(w.to())).param(p)
                .query(String.class).list();
    }
}

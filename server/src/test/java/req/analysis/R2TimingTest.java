package req.analysis;

import static org.assertj.core.api.Assertions.assertThat;

import java.lang.management.ManagementFactory;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.condition.EnabledIfEnvironmentVariable;
import org.springframework.beans.factory.annotation.Autowired;
import req.auth.UserDirectory;
import req.auth.UserPrincipal;
import req.baseline.BaselineService;
import req.meta.ItemType;
import req.project.ProjectService;
import req.support.IntegrationTest;
import req.support.ProjectSeed;
import req.support.TestResponse;
import req.support.TestSession;
import req.template.TemplateService;

/**
 * The user's two rulings of 2026-11-28 at full size (50,050 items): a paste of 200 관련 요구사항 cells on 화면 before and
 * after a 설계 확정 기준선 of the whole project (the write now asks which ends the 기준선 keeps), and the read that finds
 * what a rerun no longer has, for the 업무 with the most 프로그램 against a file of every 프로그램 but 100 of that 업무.
 * Prints R2_TIMING lines. Minutes long: only with IMPORT_TIMING_50K=1.
 */
@EnabledIfEnvironmentVariable(named = "IMPORT_TIMING_50K", matches = "1")
class R2TimingTest extends IntegrationTest {

    private static final int N = 200;

    @Autowired ProjectService projects;
    @Autowired TemplateService templates;
    @Autowired UserDirectory directory;
    @Autowired BaselineService baselines;
    @Autowired AnalysisRepository repo;

    private final List<String> out = new ArrayList<>();

    @Test
    void linksPast설계확정AndWhatARerunNoLongerHas() {
        ProjectSeed seed = null;
        try {
            UserPrincipal admin = directory.principal(jdbc.sql("select id from app_user where login = 'admin'").query(Long.class).single());
            long p = projects.createProject("RT" + UUID.randomUUID().toString().substring(0, 6), "R2 시간", null);
            seed = new ProjectSeed(jdbc, jsonMapper, projects, templates, admin, p);
            seed.seed();
            jdbc.sql("vacuum (analyze) item").update();
            jdbc.sql("vacuum (analyze) link").update();
            out.add("R2_TIMING items %,d, links %,d | %s".formatted(jdbc.sql("select count(*) from item where project_id = ?").param(p).query(Long.class)
                    .single(), jdbc.sql("select count(*) from link where project_id = ?").param(p).query(Long.class).single(), load()));

            // ---- links past 설계 확정
            List<String> ba = codes(seed.ids(ItemType.BA_REQ));
            List<Long> screens = seed.ids(ItemType.SCREEN).subList(0, N);
            TestSession paster = admin();
            String path = "/api/projects/" + p + "/link-cells";
            out.add("R2_TIMING paste %d 화면 cells, before 설계 확정, HTTP p50 / max: %s | %s".formatted(N, pastes(paster, path, screens, ba, 0), load()));
            long stage = jdbc.sql("select id from baseline_stage where project_id = ? and name = '설계 확정'").param(p).query(Long.class).single();
            long b0 = System.nanoTime();
            baselines.create(admin, p, "설계 확정 R2", stage, null);
            out.add("R2_TIMING 설계 확정 기준선 of the project taken in %.0f ms | %s".formatted((System.nanoTime() - b0) / 1e6, load()));
            out.add("R2_TIMING paste %d 화면 cells, past 설계 확정, HTTP p50 / max: %s | %s".formatted(N, pastes(paster, path, screens, ba, 20), load()));
            List<Long> some = seed.ids(ItemType.SCREEN).subList(0, 1_000);
            List<Double> asks = new ArrayList<>();
            for (int run = 0; run < 11; run++) {
                long t0 = System.nanoTime();
                assertThat(baselines.designConfirmed(p, some)).hasSize(1_000);
                asks.add((System.nanoTime() - t0) / 1e6);
            }
            asks.remove(0);
            out.add("R2_TIMING which of 1,000 ends a 설계 확정 기준선 keeps, p50 / max: %s | %s".formatted(stats(asks), load()));

            // ---- what a rerun no longer has
            long user = admin.id();
            long run = jdbc.sql("""
                    insert into analysis_run (project_id, user_id, file_name, label, state, started_at) values (?, ?, 'r2.json', '현행 분석 R2', 'DONE', now())
                    returning id""").param(p).param(user).query(Long.class).single();
            int made = jdbc.sql("""
                    insert into analysis_item (item_id, project_id, item_type, run_id, made)
                    select id, project_id, item_type, ? , true from item where project_id = ? and item_type = 'PROGRAM' and parent_id is null""")
                    .param(run).param(p).update();
            jdbc.sql("vacuum (analyze) analysis_item").update();
            Map<String, Object> top = jdbc.sql("""
                    select biz_id, count(*) as n from item where project_id = ? and item_type = 'PROGRAM' and parent_id is null
                    group by biz_id order by n desc limit 1""").param(p).query().singleRow();
            long biz = ((Number) top.get("biz_id")).longValue();
            List<String> all = jdbc.sql("select code from item where project_id = ? and item_type = 'PROGRAM' and parent_id is null order by id").param(p)
                    .query(String.class).list();
            List<String> gone = jdbc.sql("select code from item where project_id = ? and item_type = 'PROGRAM' and biz_id = ? order by id limit 100")
                    .param(p).param(biz).query(String.class).list();
            List<String> file = all.stream().filter(c -> !gone.contains(c)).toList();
            List<Double> reads = new ArrayList<>();
            for (int i = 0; i < 11; i++) {
                long t0 = System.nanoTime();
                assertThat(repo.absent(p, biz, ItemType.PROGRAM, null, file, AnalysisRunner.CHUNK_ROWS)).hasSize(100);
                reads.add((System.nanoTime() - t0) / 1e6);
            }
            reads.remove(0);
            out.add("R2_TIMING what a rerun no longer has: %,d analysis rows made, %s 프로그램 in the 업무, a file of %,d codes, 100 gone, p50 / max: %s | %s"
                    .formatted(made, top.get("n"), file.size(), stats(reads), load()));
            jdbc.sql("explain (analyze, buffers) select a.item_id from analysis_item a join item i on i.id = a.item_id"
                    + " where a.project_id = ? and a.item_type = 'PROGRAM' and a.made and a.seen -> 'absent' is null"
                    + " and i.parent_id is null and i.deleted_at is null and i.biz_id = ? and i.code <> all(?) order by a.item_id limit 300")
                    .param(p).param(biz).param(file.toArray(String[]::new)).query(String.class).list().forEach(l -> out.add("R2_TIMING   " + l));
        } finally {
            out.forEach(System.out::println);
            if (seed != null) seed.delete();
        }
    }

    /** Nine pastes of 200 관련 요구사항 cells, alternating two code sets; the first is the warm-up. */
    private String pastes(TestSession s, String path, List<Long> screens, List<String> ba, int base) {
        List<Double> http = new ArrayList<>();
        for (int run = 0; run < 9; run++) {
            int shift = base + (run % 2 == 0 ? 0 : 2);
            List<Map<String, Object>> body = new ArrayList<>();
            for (int i = 0; i < N; i++) {
                body.add(Map.of("itemId", screens.get(i), "column", "link:REQ_ITEM:in", "text", ba.get(i + shift) + "\n" + ba.get(i + shift + 1)));
            }
            long t0 = System.nanoTime();
            TestResponse r = s.post(path, Map.of("cells", body));
            double ms = (System.nanoTime() - t0) / 1e6;
            assertThat(r.status()).isEqualTo(200);
            if (run > 0) http.add(ms);
        }
        return stats(http);
    }

    private List<String> codes(List<Long> ids) {
        Map<Long, String> byId = new java.util.HashMap<>();
        jdbc.sql("select id, code from item where id = any(?)").param(ids.toArray(Long[]::new)).query((rs, n) -> byId.put(rs.getLong(1), rs.getString(2)))
                .list();
        return ids.stream().map(byId::get).toList();
    }

    private static String stats(List<Double> xs) {
        double[] a = xs.stream().mapToDouble(Double::doubleValue).sorted().toArray();
        return "%.1f / %.1f ms".formatted(a[a.length / 2], a[a.length - 1]);
    }

    private static String load() {
        return "load %.2f".formatted(ManagementFactory.getOperatingSystemMXBean().getSystemLoadAverage());
    }
}

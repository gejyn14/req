package req.search;

import static org.assertj.core.api.Assertions.assertThat;

import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;
import java.util.Set;
import java.util.UUID;
import java.util.function.Supplier;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.condition.EnabledIfEnvironmentVariable;
import org.springframework.beans.factory.annotation.Autowired;
import req.auth.UserDirectory;
import req.auth.UserPrincipal;
import req.meta.ItemType;
import req.project.ProjectService;
import req.support.IntegrationTest;
import req.support.ProjectSeed;
import req.template.TemplateService;

/**
 * The top bar's two searches on U1's 50,050-item project, one in seven items named with 증거금 일일 정산 내역 조회: every
 * type (20 hits, with comments) and the 요구사항 beside it (5, without); and a code typed without its zeros. 20 timed runs
 * after 12 warm-ups, p95 under 300 ms each. Prints SEARCH_TIMING lines. Only with IMPORT_TIMING_50K=1.
 */
@EnabledIfEnvironmentVariable(named = "IMPORT_TIMING_50K", matches = "1")
class SearchTimingTest extends IntegrationTest {

    private static final int RUNS = 20;

    @Autowired ProjectService projects;
    @Autowired TemplateService templates;
    @Autowired UserDirectory directory;
    @Autowired SearchService search;

    @Test
    void theTopBarSearchesOfA50kProjectReadInTime() {
        UserPrincipal admin = directory.principal(jdbc.sql("select id from app_user where login = 'admin'").query(Long.class).single());
        long p = projects.createProject("SR" + UUID.randomUUID().toString().substring(0, 6), "검색 시간", null);
        ProjectSeed seed = new ProjectSeed(jdbc, jsonMapper, projects, templates, admin, p);
        List<String> out = new ArrayList<>();
        try {
            seed.seed();
            // The seed writes rows straight in; its search text as the app would write it near enough: code, name, values.
            jdbc.sql("update item set search_text = lower(code || ' ' || coalesce(name, '') || ' ' || fields::text) where project_id = ?").param(p).update();
            jdbc.sql("vacuum (analyze) item").update();
            Set<ItemType> reqs = Set.of(ItemType.BIZ_REQ, ItemType.BA_REQ);
            SearchResult every = search.search(p, "정산 내역", Set.of(), 20);
            SearchResult req = search.search(p, "정산 내역", reqs, 5, false);
            out.add("SEARCH_TIMING   every type: " + every.items().stream().map(h -> h.item().type().name()).distinct().toList()
                    + ", 요구사항: " + req.items().stream().map(h -> h.item().code()).toList());
            assertThat(req.items()).isNotEmpty();
            String program = jdbc.sql("select code from item where project_id = ? and item_type = 'PROGRAM' and code like '%-00009'").param(p)
                    .query(String.class).single();
            String bare = program.replaceFirst("-0+", "-");
            out.add("SEARCH_TIMING   " + bare + " finds " + search.search(p, bare, Set.of(), 20).items().getFirst().item().code());
            assertThat(search.search(p, bare, Set.of(), 20).items().getFirst().item().code()).isEqualTo(program);

            out.add(time("every type, 20 with comments: 정산 내역", () -> search.search(p, "정산 내역", Set.of(), 20)));
            out.add(time("요구사항, 5 without comments: 정산 내역", () -> search.search(p, "정산 내역", reqs, 5, false)));
            out.add(time("every type, 20: 계좌별 (most items)", () -> search.search(p, "계좌별", Set.of(), 20)));
            out.add(time("요구사항, 5: 계좌별 (most items)", () -> search.search(p, "계좌별", reqs, 5, false)));
            out.add(time("every type, 20: " + bare, () -> search.search(p, bare, Set.of(), 20)));
        } finally {
            out.forEach(System.out::println);
            seed.delete();
        }
    }

    /** RUNS timed searches after 12 warm-ups (past the driver's and the plan cache's thresholds); p95 under 300 ms. */
    private static String time(String name, Supplier<SearchResult> read) {
        for (int i = 0; i < 12; i++) read.get();
        long[] us = new long[RUNS];
        for (int i = 0; i < RUNS; i++) {
            long t0 = System.nanoTime();
            read.get();
            us[i] = (System.nanoTime() - t0) / 1_000;
        }
        Arrays.sort(us);
        long p95 = us[(int) Math.ceil(RUNS * 0.95) - 1];
        assertThat(p95).as(name).isLessThan(300_000);
        return "SEARCH_TIMING %-45s p50=%.1f p95=%.1f max=%.1f ms".formatted(name, us[RUNS / 2] / 1000.0, p95 / 1000.0, us[RUNS - 1] / 1000.0);
    }
}

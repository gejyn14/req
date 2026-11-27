package req.search;

import static org.assertj.core.api.Assertions.assertThat;

import java.lang.management.ManagementFactory;
import java.net.URLEncoder;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;
import java.util.Locale;
import java.util.Set;
import java.util.UUID;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.condition.EnabledIfEnvironmentVariable;
import org.springframework.beans.factory.annotation.Autowired;
import req.auth.Role;
import req.auth.UserDirectory;
import req.auth.UserPrincipal;
import req.meta.ItemType;
import req.project.ProjectService;
import req.support.IntegrationTest;
import req.support.ProjectSeed;
import req.support.RequirementCorpus;
import req.support.RequirementCorpus.Req;
import req.support.TestResponse;
import req.support.TestSession;
import req.template.TemplateService;

/**
 * 비슷한 요구사항 on U1's 50,050-item project, its 2,000 requirements written as the synthetic corpus writes them (each
 * body three of its bodies) and every item's search text filled: GET /items/similar as a 현업 types, p95 under 150 ms
 * over 100 reads of 20 requirements being written, over 20 reads of one at the text's bound, and over 100 reads of the
 * 20 bodies without their names (every live requirement scored).
 * Prints SIMILAR_TIMING lines with the load average and the plan. Only with IMPORT_TIMING_50K=1.
 */
@EnabledIfEnvironmentVariable(named = "IMPORT_TIMING_50K", matches = "1")
class SimilarTimingTest extends IntegrationTest {

    private static final int RUNS = 100;

    @Autowired ProjectService projects;
    @Autowired TemplateService templates;
    @Autowired UserDirectory directory;

    @Test
    void aRequirementBeingWrittenFindsItsLikesInUnder150ms() {
        UserPrincipal admin = directory.principal(jdbc.sql("select id from app_user where login = 'admin'").query(Long.class).single());
        long p = projects.createProject("ST" + UUID.randomUUID().toString().substring(0, 6).toUpperCase(), "유사 시간", null);
        ProjectSeed seed = new ProjectSeed(jdbc, jsonMapper, projects, templates, admin, p);
        List<String> out = new ArrayList<>();
        try {
            seed.seed();
            write(p, seed);
            jdbc.sql("vacuum (analyze) item").update();
            out.add("SIMILAR_TIMING requirements: %d, search text %s characters (min/avg/max)".formatted(
                    jdbc.sql("select count(*) from item where project_id = ? and item_type in ('BIZ_REQ', 'BA_REQ')").param(p).query(Long.class).single(),
                    jdbc.sql("""
                            select min(length(search_text)) || '/' || round(avg(length(search_text))) || '/' || max(length(search_text))
                            from item where project_id = ? and item_type in ('BIZ_REQ', 'BA_REQ')""").param(p).query(String.class).single()));

            TestSession s = loginFresh(uniqueLogin(), Role.BUSINESS);
            RequirementCorpus.Corpus c = new RequirementCorpus(5).corpus(20, 0);
            List<String> paths = c.queries().stream().map(q -> path(p, q.name(), q.body())).toList();
            Req q0 = c.queries().getFirst();
            String atBound = path(p, q0.name(), (q0.body() + " ").repeat(20).substring(0, SearchService.TEXT_MAX));
            for (String path : paths) assertThat(s.get(path).status()).isEqualTo(200);

            long[] ms = time(s, paths, RUNS);
            out.add(line("20 requirements, name and body", ms));
            long[] bound = time(s, List.of(atBound), 20);
            out.add(line("one at the 500-character bound", bound));
            List<String> bodies = c.queries().stream().map(q -> path(p, "", q.body())).toList();
            long[] nameless = time(s, bodies, RUNS);
            out.add(line("20 bodies without a name", nameless));
            out.add("SIMILAR_TIMING load average (1 min) %.2f on %d cores".formatted(ManagementFactory.getOperatingSystemMXBean().getSystemLoadAverage(),
                    Runtime.getRuntime().availableProcessors()));
            String whole = q0.name() + "\n" + q0.body();
            List<String> plan = jdbc.sql("explain (analyze, buffers) " + SearchRepository.similarSql(Set.of(ItemType.BIZ_REQ, ItemType.BA_REQ), true, 5))
                    .param(p).param(0L).param(0L).param(q0.name()).param(q0.name()).param(whole).query(String.class).list();
            plan.forEach(l -> out.add("SIMILAR_TIMING   " + l));
            assertThat(String.join("\n", plan)).contains("Index Scan using item_req_name");
            assertThat(p95(ms)).as("ms for GET /items/similar on 2,000 requirements of 50,050 items").isLessThan(150);
            assertThat(p95(bound)).as("ms at the text's bound").isLessThan(150);
            assertThat(p95(nameless)).as("ms for a body without a name, every live requirement scored").isLessThan(150);
        } finally {
            out.forEach(System.out::println);
            seed.delete();
        }
    }

    /** The seed's requirements become the corpus's; every item gets its search text from its code, name and fields. */
    private void write(long p, ProjectSeed seed) {
        List<Long> ids = new ArrayList<>(seed.ids(ItemType.BIZ_REQ));
        ids.addAll(seed.ids(ItemType.BA_REQ));
        List<Req> reqs = new RequirementCorpus(3).requirements(ids.size() * 3);
        String[] names = new String[ids.size()];
        String[] bodies = new String[ids.size()];
        for (int k = 0; k < ids.size(); k++) {
            names[k] = reqs.get(k).name();
            bodies[k] = reqs.get(k).body() + " " + reqs.get(ids.size() + k).body() + " " + reqs.get(2 * ids.size() + k).body();
        }
        jdbc.sql("""
                update item i set name = t.name, fields = jsonb_set(i.fields, '{content}', to_jsonb(t.body))
                from unnest(?::bigint[], ?::text[], ?::text[]) t(id, name, body) where i.id = t.id""")
                .param(ids.toArray(Long[]::new)).param(names).param(bodies).update();
        jdbc.sql("""
                update item set search_text = lower(code || ' ' || coalesce(name, '') || ' '
                  || coalesce((select string_agg(value, ' ') from jsonb_each_text(fields)), ''))
                where project_id = ?""").param(p).update();
        // half past 작성중, as in a project at work; the rest are another person's drafts, which the walk passes over
        jdbc.sql("""
                update item set status = case item_type when 'BIZ_REQ' then '제출' else '확인요청' end
                where project_id = ? and item_type in ('BIZ_REQ', 'BA_REQ') and id % 2 = 0""").param(p).update();
    }

    private static String path(long p, String name, String text) {
        return "/api/projects/" + p + "/items/similar?types=BIZ_REQ,BA_REQ&name=" + URLEncoder.encode(name, StandardCharsets.UTF_8) + "&text="
                + URLEncoder.encode(text, StandardCharsets.UTF_8);
    }

    private static long[] time(TestSession s, List<String> paths, int runs) {
        long[] ms = new long[runs];
        for (int i = 0; i < runs; i++) {
            long start = System.nanoTime();
            TestResponse r = s.get(paths.get(i % paths.size()));
            ms[i] = (System.nanoTime() - start) / 1_000_000;
            assertThat(r.status()).isEqualTo(200);
        }
        Arrays.sort(ms);
        return ms;
    }

    private static long p95(long[] sorted) {
        return sorted[(int) Math.ceil(sorted.length * 0.95) - 1];
    }

    private static String line(String what, long[] ms) {
        return String.format(Locale.ROOT, "SIMILAR_TIMING GET /items/similar, %s: p50=%d ms p95=%d ms max=%d ms", what, ms[ms.length / 2], p95(ms),
                ms[ms.length - 1]);
    }
}

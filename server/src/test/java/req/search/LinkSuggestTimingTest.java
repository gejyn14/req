package req.search;

import static org.assertj.core.api.Assertions.assertThat;

import java.lang.management.ManagementFactory;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.UUID;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.condition.EnabledIfEnvironmentVariable;
import org.springframework.beans.factory.annotation.Autowired;
import req.auth.Role;
import req.auth.UserDirectory;
import req.auth.UserPrincipal;
import req.meta.ItemType;
import req.meta.LinkType;
import req.project.ProjectService;
import req.support.IntegrationTest;
import req.support.ProjectSeed;
import req.support.TestResponse;
import req.support.TestSession;
import req.template.TemplateService;

/**
 * 연결 추천 on U1's 50,050-item project (about 150,000 links, hub tables used by 2,000 to 6,000 programs, every item's
 * search text filled): GET /link-suggestions as a BA opens 연결 추가, for each pair of types the 추적표 traces (RFP 요구사항,
 * 현업 and BA 요구사항, 반영 항목, 단위테스트), each way, p95 under 150 ms over 20 reads of 10 items. Prints
 * LINK_TIMING lines with the load average and the slowest pair's plan. Only with IMPORT_TIMING_50K=1.
 */
@EnabledIfEnvironmentVariable(named = "IMPORT_TIMING_50K", matches = "1")
class LinkSuggestTimingTest extends IntegrationTest {

    private static final LinkType[] TRACED = {LinkType.GOAL_REQ, LinkType.REFINES, LinkType.REQ_ITEM, LinkType.TESTS};
    private static final int SUBJECTS = 10;
    private static final int RUNS = 20;

    @Autowired ProjectService projects;
    @Autowired TemplateService templates;
    @Autowired UserDirectory directory;

    /** 연결 추가 on an item of {@code subject} for a {@code type} link to an item of {@code other}, the item at its from end when {@code out}. */
    record Ask(LinkType type, boolean out, ItemType subject, ItemType other) {
        String label() {
            return type + " " + subject + (out ? " → " : " ← ") + other;
        }
    }

    @Test
    void everyTracedPairSuggestsInUnder150ms() {
        UserPrincipal admin = directory.principal(jdbc.sql("select id from app_user where login = 'admin'").query(Long.class).single());
        long p = projects.createProject("LT" + UUID.randomUUID().toString().substring(0, 6).toUpperCase(), "추천 시간", null);
        ProjectSeed seed = new ProjectSeed(jdbc, jsonMapper, projects, templates, admin, p);
        List<String> out = new ArrayList<>();
        try {
            seed.seed();
            jdbc.sql("""
                    update item set search_text = lower(code || ' ' || coalesce(name, '') || ' '
                      || coalesce((select string_agg(value, ' ') from jsonb_each_text(fields)), ''))
                    where project_id = ?""").param(p).update();
            jdbc.sql("vacuum (analyze) item").update();
            jdbc.sql("vacuum (analyze) link").update();

            List<Ask> asks = new ArrayList<>();
            for (LinkType t : TRACED) {
                for (LinkType.Pair pair : t.allowedPairs()) {
                    asks.add(new Ask(t, true, pair.from(), pair.to()));
                    asks.add(new Ask(t, false, pair.to(), pair.from()));
                }
            }
            TestSession s = loginFresh(uniqueLogin(), Role.BA);
            Map<Ask, long[]> times = new LinkedHashMap<>();
            Map<Ask, Long> firstOf = new LinkedHashMap<>();
            for (Ask a : asks) {
                List<Long> ids = seed.ids(a.subject());
                List<String> paths = new ArrayList<>();
                for (int k = 0; k < SUBJECTS; k++) {
                    long id = ids.get((int) ((long) k * ids.size() / SUBJECTS));
                    paths.add("/api/items/" + id + "/link-suggestions?type=" + a.type() + "&dir=" + (a.out() ? "out" : "in") + "&other=" + a.other());
                }
                firstOf.put(a, ids.getFirst());
                for (String path : paths) assertThat(s.get(path).status()).as(path).isEqualTo(200);
                long[] ms = time(s, paths);
                times.put(a, ms);
                out.add(String.format(Locale.ROOT, "LINK_TIMING %-34s p50=%d ms p95=%d ms max=%d ms, %d suggested", a.label(), ms[ms.length / 2], p95(ms),
                        ms[ms.length - 1], s.get(paths.getFirst()).json().size()));
            }
            long[] all = times.values().stream().flatMapToLong(Arrays::stream).sorted().toArray();
            out.add(String.format(Locale.ROOT, "LINK_TIMING all %d reads: p50=%d ms p95=%d ms max=%d ms", all.length, all[all.length / 2], p95(all),
                    all[all.length - 1]));
            out.add("LINK_TIMING load average (1 min) %.2f on %d cores".formatted(ManagementFactory.getOperatingSystemMXBean().getSystemLoadAverage(),
                    Runtime.getRuntime().availableProcessors()));

            Ask slowest = times.entrySet().stream().max((x, y) -> Long.compare(p95(x.getValue()), p95(y.getValue()))).orElseThrow().getKey();
            out.add("LINK_TIMING plan of the slowest, " + slowest.label() + ":");
            plan(slowest, firstOf.get(slowest)).forEach(l -> out.add("LINK_TIMING   " + l));
            times.forEach((a, ms) -> assertThat(p95(ms)).as("p95 ms of " + a.label()).isLessThan(150));
        } finally {
            out.forEach(System.out::println);
            seed.delete();
        }
    }

    private List<String> plan(Ask a, long id) {
        SearchRepository.Subject x = jdbc.sql("select id, project_id, item_type, biz_id, coalesce(name, '') from item where id = ?").param(id)
                .query((rs, n) -> new SearchRepository.Subject(rs.getLong(1), rs.getLong(2), ItemType.valueOf(rs.getString(3)),
                        rs.getObject(4, Long.class), rs.getString(5), ""))
                .single();
        return jdbc.sql("explain (analyze, buffers) " + SearchRepository.linkCandidatesSql(a.type(), a.out(), a.other(), true))
                .param("x", x.id()).param("p", x.projectId()).param("key", x.name()).param("name", x.name()).param("whole", x.name())
                .query(String.class).list();
    }

    private static long[] time(TestSession s, List<String> paths) {
        long[] ms = new long[RUNS];
        for (int i = 0; i < RUNS; i++) {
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
}

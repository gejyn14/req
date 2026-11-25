package req.search;

import static org.assertj.core.api.Assertions.assertThat;

import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.transaction.support.TransactionTemplate;
import req.auth.UserDirectory;
import req.auth.UserPrincipal;
import req.item.Batch;
import req.item.BatchResult;
import req.item.ItemService;
import req.item.NewItem;
import req.meta.ItemType;
import req.project.ProjectService;
import req.support.IntegrationTest;

/** One- and two-character queries order by code alone: the exact code, then codes that start with it, then the rest by code. */
class ShortSearchTest extends IntegrationTest {

    @Autowired SearchService search;
    @Autowired ItemService items;
    @Autowired ProjectService projects;
    @Autowired UserDirectory directory;
    @Autowired TransactionTemplate tx;

    private long screen(UserPrincipal admin, long p, String code, String name) {
        BatchResult r = items.apply(admin, p, new Batch(List.of(new NewItem(ItemType.SCREEN, null, null, Map.of("code", code, "name", name))),
                List.of(), List.of(), List.of(), List.of()));
        assertThat(r.rejected()).isEmpty();
        return r.createdIds().get(0);
    }

    private static List<String> codes(SearchResult r) {
        return r.items().stream().map(h -> h.item().code()).toList();
    }

    @Test
    void shortQueriesOrderByCodeAlone() {
        UserPrincipal admin = directory.principal(jdbc.sql("select id from app_user where login = 'admin'").query(Long.class).single());
        long p = projects.createProject("SS" + UUID.randomUUID().toString().substring(0, 6).toUpperCase(), "짧은 검색", null);
        screen(admin, p, "C1", "ab"); // the closest text, but a later code
        screen(admin, p, "B1", "ab 가나다라마바사아자차카타파하 아주 긴 이름의 화면 설명");
        screen(admin, p, "AB2", "ab");
        screen(admin, p, "AB1", "가나다라마바사아자차카타파하 아주 긴 이름의 화면 ab");
        screen(admin, p, "AB", "정확한 코드");
        screen(admin, p, "D1", "없음");

        assertThat(codes(search.search(p, "ab", Set.of(), 50))).containsExactly("AB", "AB1", "AB2", "B1", "C1");
        assertThat(codes(search.search(p, " a ", Set.of(), 50))).containsExactly("AB", "AB1", "AB2", "B1", "C1");
        assertThat(codes(search.search(p, "ab", Set.of(), 3))).containsExactly("AB", "AB1", "AB2");
        // three or more characters keep the closest text first after the code matches
        screen(admin, p, "X9", "abc");
        screen(admin, p, "X1", "abc 가나다라마바사아자차카타파하 아주 긴 이름의 화면 설명");
        assertThat(codes(search.search(p, "abc", Set.of(), 50))).containsExactly("X9", "X1");
    }

    /** Median of 21 runs, on one connection as a busy server would, of a 2-character query every item matches. */
    @Test
    void twoCharacterQueryMatchingAll50kItems() {
        long uid = jdbc.sql("select id from app_user where login = 'admin'").query(Long.class).single();
        long proj = projects.createProject("SM" + UUID.randomUUID().toString().replace("-", "").substring(0, 8).toUpperCase(), "검색성능", null);
        jdbc.sql("""
                insert into item (project_id, item_type, code, name, sort_key, search_text, created_by, updated_by)
                select ?, 'SCREEN', 'PERF-' || n, '증권 주문 화면 ' || n || ' 명세', lpad(n::text, 8, '0'),
                  lower('perf-' || n || ' 증권 주문 화면 ' || n || ' 명세 설명 ' || md5(n::text)), ?, ?
                from generate_series(1, 50000) n""").param(proj).param(uid).param(uid).update();
        jdbc.sql("vacuum analyze item").update(); // rows other tests deleted would otherwise be scanned too
        try {
            long[] us = tx.execute(st -> {
                for (int i = 0; i < 12; i++) search.search(proj, "명세", Set.of(), 50); // past the driver's and the plan cache's thresholds
                long[] t = new long[21];
                for (int i = 0; i < t.length; i++) {
                    long t0 = System.nanoTime();
                    assertThat(search.search(proj, "명세", Set.of(), 50).items()).hasSize(50);
                    t[i] = (System.nanoTime() - t0) / 1_000;
                }
                return t;
            });
            java.util.Arrays.sort(us);
            System.out.printf("SHORT-SEARCH-TIMING 50k items, 2-char matching all: median %.1f ms, min %.1f, max %.1f over %d runs%n",
                    us[10] / 1000.0, us[0] / 1000.0, us[20] / 1000.0, us.length);
            assertThat(us[10]).isLessThan(3_000_000);
        } finally {
            jdbc.sql("delete from item where project_id = ?").param(proj).update();
        }
    }

    /**
     * A plan cached for any text, which the driver and PostgreSQL switch to after a few runs of a statement on one
     * connection, cannot use the trigram indexes and sorts every match of a short query: each search is planned for its own
     * text however often the connection ran it (no search statement is prepared on the server with a generic plan).
     */
    @Test
    void searchesArePlannedForTheirOwnTextEveryTime() {
        UserPrincipal admin = directory.principal(jdbc.sql("select id from app_user where login = 'admin'").query(Long.class).single());
        long p = projects.createProject("SP" + UUID.randomUUID().toString().substring(0, 6).toUpperCase(), "계획", null);
        screen(admin, p, "PL1", "계획 화면");
        List<long[]> plans = tx.execute(st -> { // one connection for every run
            for (int i = 0; i < 15; i++) {
                search.search(p, "계획", Set.of(), 50);
                search.search(p, "계획 화", Set.of(), 50);
            }
            return jdbc.sql("select generic_plans, custom_plans from pg_prepared_statements where statement like '%search_text ilike%' "
                    + "or statement like '%search_body ilike%'").query((rs, n) -> new long[] {rs.getLong(1), rs.getLong(2)}).list();
        });
        assertThat(plans).allSatisfy(x -> assertThat(x[0]).as("generic plans").isZero());
    }
}

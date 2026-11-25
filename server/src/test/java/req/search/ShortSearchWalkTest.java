package req.search;

import static org.assertj.core.api.Assertions.assertThat;

import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;
import java.util.Locale;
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

/**
 * A one- or two-character query reads about as many items as it shows, not every live item of the project: the exact
 * code, then codes that start with it, then the rest, each walked in code order and cut at what the limit still needs.
 */
class ShortSearchWalkTest extends IntegrationTest {

    @Autowired SearchService search;
    @Autowired ItemService items;
    @Autowired ProjectService projects;
    @Autowired UserDirectory directory;
    @Autowired TransactionTemplate tx;

    private long project(String prefix) {
        return projects.createProject(prefix + UUID.randomUUID().toString().replace("-", "").substring(0, 8).toUpperCase(), "짧은 검색", null);
    }

    private void fill(long proj, int n) {
        long uid = jdbc.sql("select id from app_user where login = 'admin'").query(Long.class).single();
        jdbc.sql("""
                insert into item (project_id, item_type, code, name, sort_key, search_text, created_by, updated_by)
                select ?, 'SCREEN', 'PERF-' || n, '증권 주문 화면 ' || n || ' 명세', lpad(n::text, 8, '0'),
                  lower('perf-' || n || ' 증권 주문 화면 ' || n || ' 명세 설명 ' || md5(n::text)), ?, ?
                from generate_series(1, ?) n""").param(proj).param(uid).param(uid).param(n).update();
    }

    /** Median of 21 runs on one connection, as a busy server would, of a 2-character query every item of a 50,000-item project matches. */
    @Test
    void aTwoCharacterQueryEveryItemMatchesReadsAboutTheLimit() {
        long proj = project("SW");
        long beside = project("SB");
        fill(beside, 50_000);
        fill(proj, 50_000);
        jdbc.sql("vacuum analyze item").update();
        try {
            long[] us = tx.execute(st -> {
                for (int i = 0; i < 12; i++) search.search(proj, "명세", Set.of(), 50);
                long[] t = new long[21];
                for (int i = 0; i < t.length; i++) {
                    long t0 = System.nanoTime();
                    assertThat(search.search(proj, "명세", Set.of(), 50).items()).hasSize(50);
                    t[i] = (System.nanoTime() - t0) / 1_000;
                }
                return t;
            });
            Arrays.sort(us);
            System.out.printf("SHORT-SEARCH-WALK 50k items beside 50k, 2-char matching all: median %.1f ms, min %.1f, max %.1f over %d runs%n",
                    us[10] / 1000.0, us[0] / 1000.0, us[20] / 1000.0, us.length);
            assertThat(us[10]).as("median microseconds").isLessThan(30_000);
        } finally {
            jdbc.sql("delete from item where project_id in (?, ?)").param(proj).param(beside).update();
        }
    }

    private static final String ORACLE = """
            select i.code from item i left join item p on p.id = i.parent_id
            where i.project_id = ? and i.search_text ilike ? escape '\\' and i.deleted_at is null and (i.parent_id is null or p.deleted_at is null)
            order by (lower(i.code) = ?) desc, (lower(i.code) like ? escape '\\') desc, i.code limit ?""";

    /** The order the one statement before gave: exact code, code prefix, then by code. */
    private List<String> oracle(long p, String q, int limit) {
        String text = q.strip().toLowerCase(Locale.ROOT);
        String escaped = SearchService.escape(text);
        return jdbc.sql(ORACLE).param(p).param("%" + escaped + "%").param(text).param(escaped + "%").param(limit).query(String.class).list();
    }

    private long create(UserPrincipal admin, long p, NewItem n) {
        BatchResult r = items.apply(admin, p, new Batch(List.of(n), List.of(), List.of(), List.of(), List.of()));
        assertThat(r.rejected()).isEmpty();
        return r.createdIds().get(0);
    }

    @Test
    void theOrderIsTheExactCodeThenItsPrefixThenTheRestByCodeAtEveryLimit() {
        UserPrincipal admin = directory.principal(jdbc.sql("select id from app_user where login = 'admin'").query(Long.class).single());
        long p = project("SO");
        create(admin, p, new NewItem(ItemType.SCREEN, null, null, Map.of("code", "AB", "name", "가")));
        create(admin, p, new NewItem(ItemType.PROGRAM, null, null, Map.of("code", "ab-x", "name", "가")));
        for (int i = 1; i <= 60; i++) create(admin, p, new NewItem(ItemType.SCREEN, null, null, Map.of("code", "AB" + i, "name", "ab 화면 " + i)));
        for (int i = 1; i <= 30; i++) create(admin, p, new NewItem(ItemType.SCREEN, null, null, Map.of("code", "X" + i, "name", "ab 이름 " + i)));
        long parent = create(admin, p, new NewItem(ItemType.SCREEN, null, null, Map.of("code", "PAR", "name", "ab 부모")));
        long gone = create(admin, p, new NewItem(ItemType.SCREEN, null, null, Map.of("code", "GONE", "name", "ab 지운 부모")));
        for (int i = 1; i <= 5; i++) {
            create(admin, p, new NewItem(ItemType.SCREEN_IO, parent, null, Map.of("code", "AB-IO" + i, "name", "항목")));
            create(admin, p, new NewItem(ItemType.SCREEN_IO, gone, null, Map.of("code", "AB-DEAD" + i, "name", "항목")));
        }
        items.apply(admin, p, new Batch(List.of(), List.of(), List.of(gone), List.of(), List.of()));

        List<String> checked = new ArrayList<>();
        for (String q : List.of("ab", "AB", "a", "b", "1", "12", "x", "io", "zz", "ab ", "가")) {
            for (int limit : List.of(1, 3, 50, 61, 200)) {
                List<String> got = search.search(p, q, Set.of(), limit).items().stream().map(h -> h.item().code()).toList();
                assertThat(got).as("q=%s limit=%d", q, limit).isEqualTo(oracle(p, q, limit));
                checked.add(q);
            }
        }
        assertThat(oracle(p, "ab", 200)).contains("AB", "ab-x", "AB60", "X30", "AB-IO1").doesNotContain("AB-DEAD1", "GONE");
        assertThat(checked).hasSize(55);
    }
}

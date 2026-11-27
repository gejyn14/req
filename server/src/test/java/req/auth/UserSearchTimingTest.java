package req.auth;

import static org.assertj.core.api.Assertions.assertThat;

import java.util.Arrays;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.condition.EnabledIfEnvironmentVariable;
import org.springframework.beans.factory.annotation.Autowired;
import req.item.Batch;
import req.item.ItemService;
import req.item.NewItem;
import req.meta.ItemType;
import req.project.ProjectService;
import req.support.IntegrationTest;

/**
 * The @ picker on a 화면 whose document holds 10,000 updates and 3 snapshots, with 500 active people matching what was
 * typed: who wrote on the item is found for each of them. 20 timed searches after 12 warm-ups, p95 under 100 ms. Prints
 * USER_SEARCH_TIMING. Only with IMPORT_TIMING_50K=1.
 */
@EnabledIfEnvironmentVariable(named = "IMPORT_TIMING_50K", matches = "1")
class UserSearchTimingTest extends IntegrationTest {

    private static final int RUNS = 20;

    @Autowired ProjectService projects;
    @Autowired ItemService items;
    @Autowired UserDirectory directory;
    @Autowired UserRepository users;

    @Test
    void whoWroteOnABigDocumentRanksFiveHundredPeopleInTime() {
        String tok = uniqueLogin().substring(1, 9);
        long p = projects.createProject("US" + UUID.randomUUID().toString().substring(0, 6), "사람 시간", null);
        projects.createBiz(p, "UT", "시간");
        long admin = jdbc.sql("select id from app_user where login = 'admin'").query(Long.class).single();
        long item = items.applyImport(directory.principal(admin), p, new Batch(List.of(new NewItem(ItemType.SCREEN, null, null,
                Map.of("name", "큰 문서 화면", "biz", "UT"))), List.of(), List.of(), List.of(), List.of())).createdIds().getFirst();
        int people = jdbc.sql("""
                insert into app_user (login, display_name, department, password_hash, role, active, must_change_password)
                select 't' || ? || g, '시간 ' || ? || ' ' || lpad(g::text, 3, '0'), '조회팀', 'x', 'BA', true, false
                from generate_series(1, 500) g""").param(tok).param(tok).update();
        long writer = jdbc.sql("select id from app_user where login = ?").param("t" + tok + "250").query(Long.class).single();
        jdbc.sql("insert into doc (item_id) values (?)").param(item).update();
        jdbc.sql("""
                insert into doc_update (item_id, seq, data, user_id, at)
                select ?, g, '\\x00'::bytea, ?, now() from generate_series(1, 10000) g""").param(item).param(writer).update();
        jdbc.sql("""
                insert into doc_snapshot (item_id, seq, data, state_vector, made_by, made_at, people)
                select ?, g * 3000, '\\x00'::bytea, '\\x00'::bytea, ?, now(), array[?::bigint] from generate_series(1, 3) g""")
                .param(item).param(writer).param(writer).update();
        jdbc.sql("vacuum (analyze) doc_update").update();
        jdbc.sql("vacuum (analyze) app_user").update();

        for (int i = 0; i < 12; i++) users.searchActive(tok, item, false, 20);
        long[] us = new long[RUNS];
        for (int i = 0; i < RUNS; i++) {
            long t0 = System.nanoTime();
            assertThat(users.searchActive(tok, item, false, 20).getFirst().id()).isEqualTo(writer);
            us[i] = (System.nanoTime() - t0) / 1_000;
        }
        Arrays.sort(us);
        long p95 = us[(int) Math.ceil(RUNS * 0.95) - 1];
        System.out.printf("USER_SEARCH_TIMING %d people matching, a document of 10,000 updates: p50=%.1f p95=%.1f max=%.1f ms%n", people,
                us[RUNS / 2] / 1000.0, p95 / 1000.0, us[RUNS - 1] / 1000.0);
        assertThat(p95).isLessThan(100_000);
    }
}

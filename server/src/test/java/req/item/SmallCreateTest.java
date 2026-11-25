package req.item;

import static org.assertj.core.api.Assertions.assertThat;

import java.util.ArrayList;
import java.util.Arrays;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.context.annotation.Import;
import org.springframework.test.context.TestPropertySource;
import req.auth.UserDirectory;
import req.auth.UserPrincipal;
import req.meta.ItemType;
import req.project.ProjectService;
import req.support.IntegrationTest;
import req.support.SqlRecorder;

/**
 * Small create batches look up only the codes they could take: a one-row create on a large list reads a handful of
 * rows, not the list, and the codes it gets are the ones reading the whole list would give.
 */
@Import(SqlRecorder.class)
@TestPropertySource(properties = SqlRecorder.POOL)
class SmallCreateTest extends IntegrationTest {

    private static final String SCR = ItemType.SCREEN.autoPrefix();
    private static final String SIO = ItemType.SCREEN_IO.autoPrefix();

    @Autowired ItemService items;
    @Autowired ProjectService projects;
    @Autowired UserDirectory directory;

    private UserPrincipal adminUser() {
        return directory.principal(jdbc.sql("select id from app_user where login = 'admin'").query(Long.class).single());
    }

    private long newProject() {
        return projects.createProject("Q" + UUID.randomUUID().toString().substring(0, 8), "작은 배치", null);
    }

    private static NewItem screen(String code) {
        Map<String, Object> v = new HashMap<>(Map.of("name", "화면"));
        if (code != null) v.put("code", code);
        return new NewItem(ItemType.SCREEN, null, null, v);
    }

    private static NewItem io(long parent, String code) {
        return new NewItem(ItemType.SCREEN_IO, parent, null, code == null ? Map.of() : Map.of("code", code));
    }

    private static Batch creates(NewItem... n) {
        return new Batch(List.of(n), List.of(), List.of(), List.of(), List.of());
    }

    private static Batch deletes(long... ids) {
        return new Batch(List.of(), List.of(), Arrays.stream(ids).boxed().toList(), List.of(), List.of());
    }

    private static List<String> codes(BatchResult r) {
        return r.changed().stream().map(ItemDto::code).toList();
    }

    /** {@code n} screens L00000.. with valid sort keys, analyzed. */
    private void seed(long p, int n, long userId) {
        String d = SortKeys.DIGITS;
        String[] codes = new String[n];
        String[] keys = new String[n];
        for (int i = 0; i < n; i++) {
            codes[i] = String.format("L%05d", i);
            keys[i] = "c" + d.charAt(i / (62 * 62)) + d.charAt(i / 62 % 62) + d.charAt(i % 62);
        }
        jdbc.sql("""
                insert into item (project_id, item_type, code, name, sort_key, created_by, updated_by)
                select ?, 'SCREEN', t.code, t.code, t.key, ?, ? from unnest(?::text[], ?::text[]) as t(code, key)""")
                .param(p).param(userId).param(userId).param(codes).param(keys).update();
        jdbc.sql("analyze item").update();
    }

    private void drop(long p) {
        jdbc.sql("delete from item_history where item_id in (select id from item where project_id = ?)").param(p).update();
        jdbc.sql("delete from item where project_id = ? and parent_id is not null").param(p).update();
        jdbc.sql("delete from item where project_id = ?").param(p).update();
    }

    @Test
    void oneRowCreateOnA50kListReadsAHandfulOfRows() {
        UserPrincipal admin = adminUser();
        long p = newProject();
        seed(p, 50_000, admin.id());
        try {
            SqlRecorder.Recording<BatchResult> auto = SqlRecorder.record(() -> items.apply(admin, p, creates(screen(null))));
            assertThat(codes(auto.result())).containsExactly(SCR + "0001");
            assertThat(auto.rows()).as("rows the batch read: %s", auto.statements()).isLessThan(100);

            SqlRecorder.Recording<BatchResult> typed = SqlRecorder.record(() -> items.apply(admin, p, creates(screen("NEW1"))));
            assertThat(codes(typed.result())).containsExactly("NEW1");
            assertThat(typed.rows()).as("rows the batch read: %s", typed.statements()).isLessThan(100);

            SqlRecorder.Recording<BatchResult> taken = SqlRecorder.record(() -> items.apply(admin, p, creates(screen("L04242"))));
            assertThat(taken.result().rejected()).singleElement().satisfies(x -> {
                assertThat(x.createIndex()).isZero();
                assertThat(x.code()).isEqualTo("DUPLICATE_CODE");
            });
            assertThat(taken.rows()).as("rows the batch read: %s", taken.statements()).isLessThan(100);

            long[] us = new long[21];
            for (int i = 0; i < us.length; i++) {
                long t0 = System.nanoTime();
                assertThat(items.apply(admin, p, creates(screen(null))).rejected()).isEmpty();
                us[i] = (System.nanoTime() - t0) / 1_000;
            }
            Arrays.sort(us);
            System.out.printf("SMALL_CREATE 1-row create (automatic code) on a 50,000-item list: median %.2f ms over %d runs%n",
                    us[us.length / 2] / 1000.0, us.length);
        } finally {
            drop(p);
        }
    }

    @Test
    void automaticCodesSkipEveryCodeTypedInByHand() {
        UserPrincipal admin = adminUser();
        long p = newProject();
        List<NewItem> typed = new ArrayList<>();
        for (int i = 1; i <= 40; i++) typed.add(screen(SCR + "%04d".formatted(i)));
        assertThat(items.apply(admin, p, new Batch(typed, List.of(), List.of(), List.of(), List.of())).rejected()).isEmpty();

        assertThat(codes(items.apply(admin, p, creates(screen(null))))).containsExactly(SCR + "0041");
        // the batch's own codes are taken too, typed or automatic
        assertThat(codes(items.apply(admin, p, creates(screen(null), screen(SCR + "0043"), screen(null), screen(null)))))
                .containsExactly(SCR + "0042", SCR + "0043", SCR + "0044", SCR + "0045");
        assertThat(jdbc.sql("select next_value from code_seq where project_id = ? and item_type = 'SCREEN'").param(p).query(Long.class).single())
                .isEqualTo(46L);

        // children: codes are per parent, the counter per type
        long a = items.apply(admin, p, creates(screen("A"))).createdIds().get(0);
        long b = items.apply(admin, p, creates(screen("B"))).createdIds().get(0);
        List<NewItem> ios = new ArrayList<>();
        for (int i = 1; i <= 20; i++) ios.add(io(a, SIO + "%04d".formatted(i)));
        assertThat(items.apply(admin, p, new Batch(ios, List.of(), List.of(), List.of(), List.of())).rejected()).isEmpty();
        assertThat(codes(items.apply(admin, p, creates(io(a, null), io(b, null), io(a, null))))).containsExactly(SIO + "0021", SIO + "0022",
                SIO + "0023");
        assertThat(codes(items.apply(admin, p, creates(io(b, SIO + "0024"), io(b, null))))).containsExactly(SIO + "0024", SIO + "0025");
    }

    @Test
    void aDeletedItemsCodeIsFreeAndALiveOneIsNot() {
        UserPrincipal admin = adminUser();
        long p = newProject();
        long x = items.apply(admin, p, creates(screen("X"))).createdIds().get(0);
        long parent = items.apply(admin, p, creates(screen("P"))).createdIds().get(0);
        long c = items.apply(admin, p, creates(io(parent, "C"))).createdIds().get(0);
        assertThat(items.apply(admin, p, deletes(x, c)).rejected()).isEmpty();

        BatchResult again = items.apply(admin, p, creates(screen("X"), io(parent, "C")));
        assertThat(again.rejected()).isEmpty();
        assertThat(codes(again)).containsExactly("X", "C");

        BatchResult twice = items.apply(admin, p, creates(screen("X"), io(parent, "C"), screen("P")));
        assertThat(twice.rejected()).extracting(Rejection::createIndex, Rejection::code).containsExactly(
                org.assertj.core.groups.Tuple.tuple(0, "DUPLICATE_CODE"), org.assertj.core.groups.Tuple.tuple(1, "DUPLICATE_CODE"),
                org.assertj.core.groups.Tuple.tuple(2, "DUPLICATE_CODE"));
    }
}

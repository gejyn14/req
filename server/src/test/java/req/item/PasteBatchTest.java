package req.item;

import static org.assertj.core.api.Assertions.assertThat;

import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.TreeSet;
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
 * Creates placed after an item, as the grid's paste sends them (every row after the list's last row), get exactly the
 * keys they got when each one read its place from the database, in a number of statements that does not grow with
 * the rows.
 */
@Import(SqlRecorder.class)
@TestPropertySource(properties = SqlRecorder.POOL)
class PasteBatchTest extends IntegrationTest {

    private static final long MISSING = 999_999_999L;

    @Autowired ItemService items;
    @Autowired ProjectService projects;
    @Autowired UserDirectory directory;

    private UserPrincipal adminUser() {
        return directory.principal(jdbc.sql("select id from app_user where login = 'admin'").query(Long.class).single());
    }

    private long newProject() {
        return projects.createProject("V" + UUID.randomUUID().toString().substring(0, 8), "붙여넣기", null);
    }

    private static NewItem screen(String code, Long afterId) {
        return new NewItem(ItemType.SCREEN, null, afterId, Map.of("code", code, "name", "화면 " + code));
    }

    private static Batch creates(List<NewItem> n) {
        return new Batch(n, List.of(), List.of(), List.of(), List.of());
    }

    /** Appends screens with these codes; their ids by code. */
    private Map<String, Long> rows(UserPrincipal admin, long p, String... codes) {
        List<NewItem> n = new ArrayList<>();
        for (String c : codes) n.add(screen(c, null));
        BatchResult r = items.apply(admin, p, creates(n));
        assertThat(r.rejected()).isEmpty();
        Map<String, Long> ids = new HashMap<>();
        for (int i = 0; i < codes.length; i++) ids.put(codes[i], r.createdIds().get(i));
        return ids;
    }

    private List<String> codes(long p) {
        return items.list(p, ItemType.SCREEN, null).stream().map(ItemDto::code).toList();
    }

    private List<String> keys(BatchResult r) {
        return r.changed().stream().map(ItemDto::sortKey).toList();
    }

    /**
     * The keys the creates get when each reads its place from the database: after its anchor (or after the creates
     * before it with the same anchor), before the next key of the list; without a live anchor, after the list's last key.
     */
    private List<String> perRowKeys(long p, List<NewItem> creates) {
        TreeSet<String> live = new TreeSet<>(items.list(p, ItemType.SCREEN, null).stream().map(ItemDto::sortKey).toList());
        Map<Long, String> anchors = new HashMap<>();
        items.list(p, ItemType.SCREEN, null).forEach(d -> anchors.put(d.id(), d.sortKey()));
        Map<Long, String> lastAfter = new HashMap<>();
        String last = live.isEmpty() ? null : live.last();
        List<String> out = new ArrayList<>();
        for (NewItem n : creates) {
            String key = null;
            if (n.afterId() != null && anchors.containsKey(n.afterId())) {
                String lo = lastAfter.getOrDefault(n.afterId(), anchors.get(n.afterId()));
                key = SortKeys.between(lo, live.higher(lo));
                lastAfter.put(n.afterId(), key);
            }
            if (key == null) key = SortKeys.between(last, null);
            if (last == null || key.compareTo(last) > 0) last = key;
            live.add(key);
            out.add(key);
        }
        return out;
    }

    @Test
    void pasteAfterTheLastRowGetsThePerRowKeysInAFewStatements() {
        UserPrincipal admin = adminUser();
        long p = newProject();
        long c = rows(admin, p, "A", "B", "C").get("C");
        List<NewItem> paste = new ArrayList<>();
        for (int i = 0; i < 5_000; i++) paste.add(screen(String.format("P%04d", i), c));
        List<String> expected = perRowKeys(p, paste);

        SqlRecorder.Recording<BatchResult> r = SqlRecorder.record(() -> items.apply(admin, p, creates(paste)));

        assertThat(r.result().rejected()).isEmpty();
        assertThat(keys(r.result())).containsExactlyElementsOf(expected);
        for (int i = 1; i < expected.size(); i++) assertThat(expected.get(i)).isGreaterThan(expected.get(i - 1));
        List<String> order = new ArrayList<>(List.of("A", "B", "C"));
        paste.forEach(n -> order.add((String) n.values().get("code")));
        assertThat(codes(p)).containsExactlyElementsOf(order);
        assertThat(r.statements().size()).as("statements: %s", r.statements().size() > 60 ? r.statements().subList(0, 60) : r.statements())
                .isLessThan(40);
    }

    @Test
    void createsAfterSeveralAnchorsGetThePerRowKeys() {
        UserPrincipal admin = adminUser();
        int small = anchoredBatch(admin, 300);
        int large = anchoredBatch(admin, 3_000);
        String counts = "statements for 300 creates: %d, for 3,000: %d".formatted(small, large);
        assertThat(small).as(counts).isLessThan(40);
        assertThat(large).as(counts).isLessThanOrEqualTo(small + 3_000 / BatchRun.INSERT_ROWS);
    }

    /**
     * {@code n} creates after the first, a middle and the last row, appended, and after an item that is not there; their
     * keys and the list's order must be the per-row ones. Gives the statements the batch ran.
     */
    private int anchoredBatch(UserPrincipal admin, int n) {
        long p = newProject();
        Map<String, Long> ids = rows(admin, p, "R0", "R1", "R2", "R3", "R4", "R5", "R6", "R7", "R8", "R9");
        Long[] after = {ids.get("R0"), ids.get("R4"), ids.get("R9"), null, ids.get("R4"), MISSING};
        List<NewItem> batch = new ArrayList<>();
        for (int i = 0; i < n; i++) batch.add(screen(String.format("N%04d", i), after[i % after.length]));
        List<String> expected = perRowKeys(p, batch);

        SqlRecorder.Recording<BatchResult> r = SqlRecorder.record(() -> items.apply(admin, p, creates(batch)));

        assertThat(r.result().rejected()).isEmpty();
        assertThat(keys(r.result())).containsExactlyElementsOf(expected);
        Map<String, String> keyOf = new HashMap<>();
        items.list(p, ItemType.SCREEN, null).forEach(d -> keyOf.put(d.code(), d.sortKey()));
        List<String> byKey = new ArrayList<>(keyOf.keySet());
        byKey.sort((x, y) -> keyOf.get(x).compareTo(keyOf.get(y)));
        assertThat(codes(p)).containsExactlyElementsOf(byKey);
        return r.statements().size();
    }

    @Test
    void createsAndMovesInOneBatchKeepTheirOrder() {
        UserPrincipal admin = adminUser();
        long p = newProject();
        Map<String, Long> id = rows(admin, p, "A", "B", "C", "D", "E");
        BatchResult r = items.apply(admin, p, new Batch(
                List.of(screen("X", id.get("B")), screen("Y", null), screen("Z", id.get("E")), screen("W", id.get("B"))),
                List.of(), List.of(), List.of(),
                List.of(new Move(id.get("E"), id.get("A")), new Move(id.get("B"), null), new Move(id.get("A"), id.get("D")))));
        assertThat(r.rejected()).isEmpty();
        // creates first: A B X W C D E Z Y; then E after A, B first, A after D
        assertThat(codes(p)).containsExactly("B", "E", "X", "W", "C", "D", "A", "Z", "Y");
    }
}

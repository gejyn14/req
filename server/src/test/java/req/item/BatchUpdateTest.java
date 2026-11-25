package req.item;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.groups.Tuple.tuple;

import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.assertj.core.groups.Tuple;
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
import req.template.TemplateService;

/**
 * Cell edits land as they did one statement per cell: the same values, versions, search texts and history rows in the
 * same order, and the same refusals, while the number of statements does not grow with the cells.
 */
@Import(SqlRecorder.class)
@TestPropertySource(properties = SqlRecorder.POOL)
class BatchUpdateTest extends IntegrationTest {

    @Autowired ItemService items;
    @Autowired ProjectService projects;
    @Autowired TemplateService templates;
    @Autowired UserDirectory directory;

    private UserPrincipal adminUser() {
        return directory.principal(jdbc.sql("select id from app_user where login = 'admin'").query(Long.class).single());
    }

    private long newProject() {
        return projects.createProject("U" + UUID.randomUUID().toString().substring(0, 8), "고치기", null);
    }

    private long biz(long project, String code) {
        jdbc.sql("""
                insert into biz (project_id, code, name, sort_key)
                values (?, ?, ?, lpad((select count(*) + 1 from biz where project_id = ?)::text, 8, '0'))
                on conflict (project_id, code) do nothing""").param(project).param(code).param(code).param(project).update();
        return jdbc.sql("select id from biz where project_id = ? and code = ?").param(project).param(code).query(Long.class).single();
    }

    private long create(UserPrincipal u, long p, ItemType type, Long parent, Map<String, Object> values) {
        BatchResult r = items.apply(u, p, new Batch(List.of(new NewItem(type, parent, null, values)), List.of(), List.of(), List.of(), List.of()));
        assertThat(r.rejected()).isEmpty();
        return r.createdIds().get(0);
    }

    private static Batch edits(List<FieldEdit> e) {
        return new Batch(List.of(), e, List.of(), List.of(), List.of());
    }

    private static FieldEdit edit(long id, String field, Object value) {
        return new FieldEdit(id, field, value);
    }

    /** The batch's history rows in id order: item, op, field, old and new value as text. */
    private List<Tuple> history(UUID batchId) {
        return jdbc.sql("select item_id, op, field, old_value #>> '{}' as o, new_value #>> '{}' as n from item_history where batch_id = ? "
                        + "order by id").param(batchId)
                .query((rs, i) -> tuple(rs.getLong("item_id"), rs.getString("op"), rs.getString("field"), rs.getString("o"), rs.getString("n")))
                .list();
    }

    private String searchText(long id) {
        return jdbc.sql("select search_text from item where id = ?").param(id).query(String.class).single();
    }

    /** The search text the item's current values give. */
    private String expectedSearchText(long p, ItemDto d) {
        return SearchText.of(d, templates.resolve(p, d.type(), d.bizId()));
    }

    @Test
    void twoThousandUpdatesTakeAFewStatementsAndLandAsPerCellWrites() {
        UserPrincipal admin = adminUser();
        int small = updates(admin, 100);
        int large = updates(admin, 1_000);
        String counts = "statements for 200 cells: %d, for 2,000: %d".formatted(small, large);
        assertThat(small).as(counts).isLessThan(30);
        assertThat(large).as(counts).isLessThanOrEqualTo(small + 2);
    }

    /** Name and menu path of {@code n} screens changed in one batch; the statements it ran. */
    private int updates(UserPrincipal admin, int n) {
        long p = newProject();
        List<NewItem> c = new ArrayList<>();
        for (int i = 0; i < n; i++) {
            c.add(new NewItem(ItemType.SCREEN, null, null, Map.of("code", String.format("U%04d", i), "name", "이름 " + i, "fields.menu_path", "메뉴 " + i)));
        }
        List<Long> ids = items.applySystem(admin, p, new Batch(c, List.of(), List.of(), List.of(), List.of())).createdIds();
        List<FieldEdit> e = new ArrayList<>();
        List<Tuple> expected = new ArrayList<>();
        for (int i = 0; i < n; i++) {
            long id = ids.get(i);
            e.add(edit(id, "name", "새 이름 " + i));
            e.add(edit(id, "fields.menu_path", "새 메뉴 " + i));
            expected.add(tuple(id, "UPDATE", "name", "이름 " + i, "새 이름 " + i));
            expected.add(tuple(id, "UPDATE", "fields.menu_path", "메뉴 " + i, "새 메뉴 " + i));
        }

        SqlRecorder.Recording<BatchResult> r = SqlRecorder.record(() -> items.apply(admin, p, edits(e)));

        assertThat(r.result().rejected()).isEmpty();
        assertThat(r.result().changed()).extracting(ItemDto::id).containsExactlyElementsOf(ids);
        assertThat(r.result().changed()).extracting(ItemDto::version).containsOnly(3L);
        assertThat(history(r.result().batchId())).containsExactlyElementsOf(expected);
        for (int i = 0; i < n; i++) {
            ItemDto d = items.get(ids.get(i));
            assertThat(d.name()).isEqualTo("새 이름 " + i);
            assertThat(d.fields()).isEqualTo(Map.of("menu_path", "새 메뉴 " + i));
            assertThat(d.version()).isEqualTo(3);
            assertThat(d.updatedBy()).isEqualTo(admin.id());
            assertThat(searchText(d.id())).isEqualTo(expectedSearchText(p, d));
        }
        return r.statements().size();
    }

    @Test
    void mixedEditsLandAsTheyDidOneCellAtATime() {
        UserPrincipal admin = adminUser();
        long p = newProject();
        long b1 = biz(p, "B1");
        long b2 = biz(p, "B2");
        long s = create(admin, p, ItemType.SCREEN, null, Map.of("code", "S1", "name", "처음", "biz", b1, "fields.menu_path", "메뉴"));
        long t = create(admin, p, ItemType.SCREEN, null, Map.of("code", "T1", "name", "다른", "biz", b1));
        long e = create(admin, p, ItemType.ENTITY, null, Map.of("code", "E1", "name", "엔터티", "biz", b1));
        long a1 = create(admin, p, ItemType.ENTITY_ATTR, e, Map.of("code", "A1", "name", "속성1"));
        long a2 = create(admin, p, ItemType.ENTITY_ATTR, e, Map.of("code", "A2", "name", "속성2"));
        List<FieldEdit> batch = new ArrayList<>();
        batch.add(edit(s, "name", "가"));
        batch.add(edit(s, "fields.content", "내용"));
        batch.add(edit(s, "name", "나"));
        batch.add(edit(s, "name", "나")); // unchanged: skipped
        batch.add(edit(s, "fields.content", null)); // the key goes
        batch.add(edit(s, "nope", "x"));
        batch.add(edit(s, "code", "S2"));
        batch.add(edit(t, "code", "S1")); // free since the edit above
        batch.add(edit(s, "origin", "신규"));
        batch.add(edit(e, "biz", b2)); // the children follow
        batch.add(edit(a1, "name", "속성 하나"));
        batch.add(edit(e, "name", "엔터티 둘"));
        batch.add(edit(s, "status", "검토중"));
        batch.add(edit(t, "code", "S2")); // taken by s
        batch.add(edit(a2, "biz", b1)); // a child's 업무 is its parent's
        batch.add(edit(s, "fields.menu_path", "새 메뉴"));

        BatchResult r = items.apply(admin, p, edits(batch));

        assertThat(r.rejected()).extracting(Rejection::itemId, Rejection::field, Rejection::code).containsExactly(
                tuple(s, "nope", "UNKNOWN_FIELD"), tuple(t, "code", "DUPLICATE_CODE"), tuple(a2, "biz", "FORBIDDEN"));
        assertThat(r.changed()).extracting(ItemDto::id).containsExactly(s, t, e, a1, a2);
        assertThat(history(r.batchId())).containsExactly(
                tuple(s, "UPDATE", "name", "처음", "가"),
                tuple(s, "UPDATE", "fields.content", null, "내용"),
                tuple(s, "UPDATE", "name", "가", "나"),
                tuple(s, "UPDATE", "fields.content", "내용", null),
                tuple(s, "UPDATE", "code", "S1", "S2"),
                tuple(t, "UPDATE", "code", "T1", "S1"),
                tuple(s, "UPDATE", "origin", "CURRENT", "NEW"),
                tuple(e, "UPDATE", "biz", String.valueOf(b1), String.valueOf(b2)),
                tuple(a1, "UPDATE", "biz", String.valueOf(b1), String.valueOf(b2)),
                tuple(a2, "UPDATE", "biz", String.valueOf(b1), String.valueOf(b2)),
                tuple(a1, "UPDATE", "name", "속성1", "속성 하나"),
                tuple(e, "UPDATE", "name", "엔터티", "엔터티 둘"),
                tuple(s, "UPDATE", "status", "작성중", "검토중"),
                tuple(s, "UPDATE", "fields.menu_path", "메뉴", "새 메뉴"));

        ItemDto ds = items.get(s);
        assertThat(ds).extracting(ItemDto::code, ItemDto::name, ItemDto::origin, ItemDto::status, ItemDto::bizId, ItemDto::version)
                .containsExactly("S2", "나", "NEW", "검토중", b1, 9L);
        assertThat(ds.fields()).isEqualTo(Map.of("menu_path", "새 메뉴"));
        assertThat(items.get(t)).extracting(ItemDto::code, ItemDto::name, ItemDto::version).containsExactly("S1", "다른", 2L);
        assertThat(items.get(e)).extracting(ItemDto::name, ItemDto::bizId, ItemDto::version).containsExactly("엔터티 둘", b2, 3L);
        assertThat(items.get(a1)).extracting(ItemDto::name, ItemDto::bizId, ItemDto::version).containsExactly("속성 하나", b2, 3L);
        assertThat(items.get(a2)).extracting(ItemDto::name, ItemDto::bizId, ItemDto::version).containsExactly("속성2", b2, 2L);
        for (long id : new long[] {s, t, e, a1, a2}) {
            ItemDto d = items.get(id);
            assertThat(d.updatedBy()).isEqualTo(admin.id());
            assertThat(searchText(id)).as("search text of %s", d.code()).isEqualTo(expectedSearchText(p, d));
        }
        // the result carries the rows as they are now
        Map<Long, Long> versions = new HashMap<>();
        r.changed().forEach(d -> versions.put(d.id(), d.version()));
        assertThat(versions).containsExactlyInAnyOrderEntriesOf(Map.of(s, 9L, t, 2L, e, 3L, a1, 3L, a2, 2L));
    }
}
